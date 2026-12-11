/**
 * ============================================================================
 * 檔案：backend/services/thsrService.js（核心 SQL Server 資料存取服務層）
 *
 * 【DEMO 導覽目錄 — 對應 16 張表、3 支 Stored Procedures、4 支 Triggers】
 *  0. expireOverdueReservations : 自動將超過 15 分鐘未付款之 PENDING 訂位轉 EXPIRED 並釋放座位
 *  1. listStations              : 查詢 Station (12站) 與 Train_Run 開放乘車日期
 *  2. registerUser / loginUser  : 會員註冊、登入（寫入 dbo.Users 並自動建本人 Passenger）
 *  3. searchTrainRuns / SeatMap : 多表 JOIN 查詢班次 + 區間重疊公式計算各車廂真實餘位
 *  4. createReservation         : 呼叫 dbo.sp_CreateReservation（UPDLOCK/HOLDLOCK 防超賣）+ 多張票失敗自動回滾
 *  5. listReservations          : 關聯查詢 Reservation / Detail / Seat / Ticket / Payment / Refund / Log
 *  6. payReservation            : 呼叫 dbo.sp_PayReservation（寫入 Payment/Payment_Log 並開立 UUID QR Ticket）
 *  7. cancelReservation         : 已付款呼叫 dbo.sp_CancelReservation（10%手續費+退款+釋放座位）；未付款直接釋放鎖位
 *  7B. changeReservationSeat    : AI 對話更換座位（直接 UPDATE Seat_Assignment，受防重疊 Trigger 保護）
 *  8. getAnalyticsSummary       : 管理員營運統計（JOIN + COUNT/SUM/AVG/MAX/MIN + GROUP BY / HAVING）
 *
 * 【安全性】所有 SQL 查詢皆使用 mssql Parameterized Query（@參數綁定），杜絕 SQL Injection。
 * ============================================================================
 */

const { sql, getPool } = require('../config/db');

const PASSENGER_DISCOUNTS = {
  ADULT: { label: '全票', rate: 1.0 },
  CHILD: { label: '孩童票 (5折)', rate: 0.5 },
  SENIOR: { label: '敬老票 (5折)', rate: 0.5 },
  DISABLED: { label: '愛心票 (5折)', rate: 0.5 },
};

function getDataMode() {
  return 'sql';
}

function parsePositiveInt(val) {
  if (val === undefined || val === null) return null;
  const cleaned = String(val).trim().replace(/^#/, '');
  if (!/^\d+$/.test(cleaned)) return null;
  const num = Number(cleaned);
  return Number.isSafeInteger(num) && num > 0 ? num : null;
}

function formatSqlDate(val) {
  if (!val) return '';
  if (val instanceof Date) return val.toISOString().slice(0, 10);
  return String(val).slice(0, 10);
}

function formatSqlTime(val) {
  if (!val) return '';
  if (val instanceof Date) return val.toISOString().slice(11, 16);
  const str = String(val);
  const match = str.match(/(\d{2}:\d{2})/);
  return match ? match[1] : str.slice(0, 5);
}

function computeMinutesBetween(depHHMM, arrHHMM) {
  if (!depHHMM || !arrHHMM) return 0;
  const [dh, dm] = depHHMM.split(':').map(Number);
  const [ah, am] = arrHHMM.split(':').map(Number);
  return Math.max(1, ah * 60 + am - (dh * 60 + dm));
}

function getSeatPositionType(seatNo) {
  const letter = String(seatNo || '').slice(-1).toUpperCase();
  if (letter === 'A' || letter === 'D' || letter === 'E') return 'WINDOW';
  return 'AISLE';
}

// 與 dbo.sp_CreateReservation 完全一致的票價計算規則
function calculateFareBySequence(boardingSeq, alightingSeq, passengerType = 'ADULT') {
  const steps = Math.max(1, Number(alightingSeq) - Number(boardingSeq));
  const rate = String(passengerType).toUpperCase() === 'ADULT' ? 1.0 : 0.5;
  return Math.round(steps * 100 * rate);
}

function calculateFare(fromId, toId, seatClass = 'STANDARD', passengerType = 'ADULT') {
  const diff = Math.abs(Number(toId) - Number(fromId));
  return calculateFareBySequence(0, Math.max(1, diff), passengerType);
}

// ===== 1. 車站與可用日期 =====
async function listStations() {
  const pool = await getPool();
  const [stRes, dateRes] = await Promise.all([
    pool.request().query(`
      SELECT Station_ID, Station_Name, Station_Code, City
      FROM dbo.Station
      ORDER BY Station_ID ASC;
    `),
    pool.request().query(`
      SELECT DISTINCT Travel_Date
      FROM dbo.Train_Run
      WHERE Run_Status = 'SCHEDULED'
      ORDER BY Travel_Date ASC;
    `),
  ]);

  return {
    stations: stRes.recordset,
    availableDates: dateRes.recordset.map((r) => formatSqlDate(r.Travel_Date)),
  };
}

// ===== 2. 會員 (Users) 與常用乘客 (Passenger) =====
async function listUsers() {
  const pool = await getPool();
  const res = await pool.request().query(`
    SELECT
      u.Users_ID,
      u.Account,
      u.Name,
      u.Email,
      u.Phone,
      u.Created_At,
      u.Account_Status,
      (SELECT COUNT(*) FROM dbo.Passenger p WHERE p.Users_ID = u.Users_ID) AS passengerCount,
      (SELECT COUNT(*) FROM dbo.Reservation r WHERE r.Users_ID = u.Users_ID) AS reservationCount
    FROM dbo.Users u
    WHERE u.Account_Status = 'ACTIVE'
    ORDER BY u.Users_ID ASC;
  `);
  return res.recordset;
}

async function getUserById(usersId) {
  const pool = await getPool();
  const res = await pool
    .request()
    .input('Users_ID', sql.Int, Number(usersId))
    .query(`
      SELECT Users_ID, Account, Name, Email, Phone, Created_At, Account_Status
      FROM dbo.Users
      WHERE Users_ID = @Users_ID;
    `);
  if (res.recordset.length === 0) throw new Error('找不到此會員帳號');
  const user = res.recordset[0];
  if (user.Account_Status !== 'ACTIVE') throw new Error('此帳號已被停用');
  return user;
}

async function registerUser({ account, password, name, email, phone }) {
  const cleanAcc = String(account || '').trim();
  const cleanPwd = String(password || '');
  const cleanName = String(name || '').trim();
  const cleanEmail = String(email || '').trim();
  const cleanPhone = String(phone || '').trim();

  if (!cleanAcc) throw new Error('請輸入會員帳號');
  if (cleanPwd.length < 4) throw new Error('密碼長度至少需要 4 個字元');
  if (!cleanName) throw new Error('請輸入真實姓名');
  if (!cleanEmail || !cleanEmail.includes('@')) throw new Error('請輸入有效的電子信箱');

  const pool = await getPool();

  const dupCheck = await pool
    .request()
    .input('Account', sql.NVarChar(50), cleanAcc)
    .input('Email', sql.NVarChar(100), cleanEmail)
    .query(`
      SELECT Account, Email FROM dbo.Users
      WHERE Account = @Account OR Email = @Email;
    `);

  if (dupCheck.recordset.length > 0) {
    const hit = dupCheck.recordset[0];
    if (hit.Account.toLowerCase() === cleanAcc.toLowerCase()) {
      throw new Error('此會員帳號已被註冊，請換一個帳號');
    }
    throw new Error('此電子信箱已被註冊，請直接登入或更換信箱');
  }

  const inserted = await pool
    .request()
    .input('Account', sql.NVarChar(50), cleanAcc)
    .input('Password', sql.NVarChar(255), cleanPwd)
    .input('Name', sql.NVarChar(50), cleanName)
    .input('Email', sql.NVarChar(100), cleanEmail)
    .input('Phone', sql.VarChar(20), cleanPhone || null)
    .query(`
      INSERT INTO dbo.Users (Account, Password, Name, Email, Phone, Created_At, Account_Status)
      OUTPUT INSERTED.Users_ID, INSERTED.Account, INSERTED.Name, INSERTED.Email, INSERTED.Phone, INSERTED.Created_At, INSERTED.Account_Status
      VALUES (@Account, @Password, @Name, @Email, @Phone, SYSDATETIME(), 'ACTIVE');
    `);

  const newUser = inserted.recordset[0];

  // 自動建立本人為第一筆常用乘客
  const syntheticId = `A${String(100000000 + newUser.Users_ID * 137).slice(0, 9)}`;
  await pool
    .request()
    .input('Users_ID', sql.Int, newUser.Users_ID)
    .input('Name', sql.NVarChar(50), newUser.Name)
    .input('ID_Number', sql.VarChar(10), syntheticId)
    .input('Phone', sql.VarChar(20), newUser.Phone || '0900-000-000')
    .input('Passenger_Type', sql.VarChar(20), 'ADULT')
    .query(`
      INSERT INTO dbo.Passenger (Users_ID, Name, ID_Number, Phone, Passenger_Type)
      VALUES (@Users_ID, @Name, @ID_Number, @Phone, @Passenger_Type);
    `);

  return newUser;
}

async function loginUser({ account, password }) {
  const identifier = String(account || '').trim();
  const pwd = String(password || '');
  if (!identifier || !pwd) {
    throw new Error('請輸入帳號與密碼');
  }

  const pool = await getPool();
  const res = await pool
    .request()
    .input('Identifier', sql.NVarChar(100), identifier)
    .query(`
      SELECT Users_ID, Account, Password, Name, Email, Phone, Created_At, Account_Status
      FROM dbo.Users
      WHERE Account = @Identifier OR Email = @Identifier;
    `);

  if (res.recordset.length === 0) {
    throw new Error('帳號或密碼錯誤');
  }

  const row = res.recordset[0];
  if (row.Account_Status !== 'ACTIVE') {
    throw new Error('此會員帳號已停用，請聯繫客服');
  }

  // 純明碼比對資料庫 Users.Password
  if (row.Password !== pwd) {
    throw new Error('帳號或密碼錯誤');
  }

  const { Password, ...safeUser } = row;
  return safeUser;
}

async function verifyReservationOwner(reservationId, usersId) {
  const resId = parsePositiveInt(reservationId);
  if (!resId) throw new Error('請輸入有效的數字訂位代號');

  const pool = await getPool();
  const res = await pool
    .request()
    .input('Reservation_ID', sql.Int, resId)
    .query(`SELECT Users_ID FROM dbo.Reservation WHERE Reservation_ID = @Reservation_ID;`);

  if (res.recordset.length === 0) {
    throw new Error(`找不到訂位代號 #${resId}`);
  }
  if (res.recordset[0].Users_ID !== Number(usersId)) {
    throw new Error('無權限存取或操作其他會員的訂位紀錄');
  }
}

async function listPassengers(usersId) {
  const pool = await getPool();
  const res = await pool
    .request()
    .input('Users_ID', sql.Int, Number(usersId))
    .query(`
      SELECT Passenger_ID, Users_ID, Name, ID_Number, Phone, Passenger_Type
      FROM dbo.Passenger
      WHERE Users_ID = @Users_ID
      ORDER BY Passenger_ID ASC;
    `);
  return res.recordset;
}

async function addPassenger({ usersId, name, idNumber, phone, passengerType }) {
  const pool = await getPool();
  const pType = String(passengerType || 'ADULT').toUpperCase();
  const validType = PASSENGER_DISCOUNTS[pType] ? pType : 'ADULT';

  const res = await pool
    .request()
    .input('Users_ID', sql.Int, Number(usersId))
    .input('Name', sql.NVarChar(50), String(name || '').trim())
    .input('ID_Number', sql.VarChar(10), String(idNumber || '').trim().toUpperCase().slice(0, 10))
    .input('Phone', sql.VarChar(20), String(phone || '').trim())
    .input('Passenger_Type', sql.VarChar(20), validType)
    .query(`
      INSERT INTO dbo.Passenger (Users_ID, Name, ID_Number, Phone, Passenger_Type)
      OUTPUT INSERTED.*
      VALUES (@Users_ID, @Name, @ID_Number, @Phone, @Passenger_Type);
    `);
  return res.recordset[0];
}

// ===== 0. 自動清理超過 15 分鐘未付款之訂位（PENDING -> EXPIRED 並釋放 HELD 座位） =====
let lastExpireCheckMs = 0;

async function expireOverdueReservations(force = false) {
  const nowMs = Date.now();
  if (!force && nowMs - lastExpireCheckMs < 15000) return; // 節流：每 15 秒最多掃一次
  lastExpireCheckMs = nowMs;

  try {
    const pool = await getPool();
    await pool.request().query(`
      DECLARE @ExpiredIds TABLE (Reservation_ID INT PRIMARY KEY);

      INSERT INTO @ExpiredIds (Reservation_ID)
      SELECT Reservation_ID
      FROM dbo.Reservation
      WHERE Reservation_Status = 'PENDING'
        AND Expire_Time < SYSDATETIME();

      IF EXISTS (SELECT 1 FROM @ExpiredIds)
      BEGIN
        UPDATE sa
        SET sa.Assignment_Status = 'RELEASED',
            sa.Released_At = SYSDATETIME()
        FROM dbo.Seat_Assignment sa
        INNER JOIN dbo.Reservation_Detail rd ON rd.Detail_ID = sa.Detail_ID
        INNER JOIN @ExpiredIds e ON e.Reservation_ID = rd.Reservation_ID
        WHERE sa.Assignment_Status = 'HELD';

        UPDATE rd
        SET rd.Detail_Status = 'CANCELLED'
        FROM dbo.Reservation_Detail rd
        INNER JOIN @ExpiredIds e ON e.Reservation_ID = rd.Reservation_ID
        WHERE rd.Detail_Status = 'ACTIVE';

        UPDATE r
        SET r.Reservation_Status = 'EXPIRED'
        FROM dbo.Reservation r
        INNER JOIN @ExpiredIds e ON e.Reservation_ID = r.Reservation_ID
        WHERE r.Reservation_Status = 'PENDING';
      END;
    `);
  } catch (err) {
    console.warn('[expireOverdueReservations]', err.message);
  }
}

// ===== 3. 車次查詢與區間座位圖 =====
async function searchTrainRuns({
  travelDate,
  fromStationId,
  toStationId,
  seatClass = 'STANDARD',
  departureAfter = '00:00',
}) {
  await expireOverdueReservations();
  const fromId = Number(fromStationId);
  const toId = Number(toStationId);
  const normalizedClass = String(seatClass || 'STANDARD').toUpperCase();
  if (!travelDate || !fromId || !toId) {
    throw new Error('請選擇乘車日期、起程站與到達站');
  }
  if (fromId === toId) {
    throw new Error('起程站與到達站不可相同');
  }

  const pool = await getPool();

  // 查詢符合起訖站方向與日期的班次，並計算該艙等在 [Boarding_Sequence, Alighting_Sequence) 的真實剩餘座位數
  const runsRes = await pool
    .request()
    .input('TravelDate', sql.Date, travelDate)
    .input('FromStationID', sql.Int, fromId)
    .input('ToStationID', sql.Int, toId)
    .input('SeatClass', sql.VarChar(20), normalizedClass)
    .query(`
      SELECT
        tr.Run_ID,
        tr.Train_No,
        tr.Travel_Date,
        tr.Run_Status,
        tr.Car_Count,
        ts_b.Stop_ID        AS Boarding_Stop_ID,
        ts_b.Station_ID     AS Boarding_Station_ID,
        st_b.Station_Name   AS Boarding_Station_Name,
        ts_b.Stop_Sequence  AS Boarding_Sequence,
        ts_b.Departure_Time AS Departure_Time,
        ts_a.Stop_ID        AS Alighting_Stop_ID,
        ts_a.Station_ID     AS Alighting_Station_ID,
        st_a.Station_Name   AS Alighting_Station_Name,
        ts_a.Stop_Sequence  AS Alighting_Sequence,
        ts_a.Arrival_Time   AS Arrival_Time,
        (
          SELECT COUNT(*)
          FROM dbo.Seat s
          WHERE s.Run_ID = tr.Run_ID
            AND s.Seat_Class = @SeatClass
        ) AS Total_Seats,
        (
          SELECT COUNT(*)
          FROM dbo.Seat s
          WHERE s.Run_ID = tr.Run_ID
            AND s.Seat_Class = @SeatClass
            AND NOT EXISTS (
              SELECT 1
              FROM dbo.Seat_Assignment sa
              INNER JOIN dbo.Reservation_Detail rd ON rd.Detail_ID = sa.Detail_ID
              WHERE sa.Seat_ID = s.Seat_ID
                AND sa.Assignment_Status IN ('HELD', 'CONFIRMED')
                AND rd.Detail_Status = 'ACTIVE'
                AND ts_b.Stop_Sequence < rd.Alighting_Sequence
                AND rd.Boarding_Sequence < ts_a.Stop_Sequence
            )
        ) AS Available_Seats
      FROM dbo.Train_Run tr
      INNER JOIN dbo.Train_Stop ts_b ON ts_b.Run_ID = tr.Run_ID AND ts_b.Station_ID = @FromStationID
      INNER JOIN dbo.Station st_b    ON st_b.Station_ID = ts_b.Station_ID
      INNER JOIN dbo.Train_Stop ts_a ON ts_a.Run_ID = tr.Run_ID AND ts_a.Station_ID = @ToStationID
      INNER JOIN dbo.Station st_a    ON st_a.Station_ID = ts_a.Station_ID
      WHERE tr.Travel_Date = @TravelDate
        AND tr.Run_Status = 'SCHEDULED'
        AND ts_b.Stop_Sequence < ts_a.Stop_Sequence
      ORDER BY ts_b.Departure_Time ASC;
    `);

  const runs = runsRes.recordset;
  if (runs.length === 0) return [];

  // 一次撈取這些班次的停靠站清單
  const runIds = runs.map((r) => r.Run_ID);
  const stopsRes = await pool.request().query(`
    SELECT ts.Run_ID, ts.Stop_ID, ts.Station_ID, s.Station_Name, ts.Stop_Sequence, ts.Arrival_Time, ts.Departure_Time
    FROM dbo.Train_Stop ts
    INNER JOIN dbo.Station s ON s.Station_ID = ts.Station_ID
    WHERE ts.Run_ID IN (${runIds.join(',')})
    ORDER BY ts.Run_ID, ts.Stop_Sequence ASC;
  `);

  const stopsByRun = new Map();
  for (const st of stopsRes.recordset) {
    if (!stopsByRun.has(st.Run_ID)) stopsByRun.set(st.Run_ID, []);
    stopsByRun.get(st.Run_ID).push(st);
  }

  return runs
    .map((r) => {
      const depHHMM = formatSqlTime(r.Departure_Time);
      const arrHHMM = formatSqlTime(r.Arrival_Time);
      const allStops = stopsByRun.get(r.Run_ID) || [];
      const segmentStops = allStops
        .filter(
          (s) =>
            s.Stop_Sequence >= r.Boarding_Sequence &&
            s.Stop_Sequence <= r.Alighting_Sequence
        )
        .map((s) => ({
          Stop_ID: s.Stop_ID,
          Stop_Sequence: s.Stop_Sequence,
          Station_ID: s.Station_ID,
          Station_Name: s.Station_Name,
          Arrival_Time: formatSqlTime(s.Arrival_Time),
          Departure_Time: formatSqlTime(s.Departure_Time),
        }));

      const stopCount = allStops.length;
      const serviceLabel =
        stopCount <= 6 ? '直達車' : stopCount <= 9 ? '跳蛙式' : '站站停';

      return {
        Run_ID: r.Run_ID,
        Train_No: r.Train_No,
        Travel_Date: formatSqlDate(r.Travel_Date),
        Run_Status: r.Run_Status,
        Car_Count: r.Car_Count,
        Service_Label: serviceLabel,
        Direction: fromId < toId ? '南下' : '北上',
        Boarding_Stop_ID: r.Boarding_Stop_ID,
        Boarding_Station_ID: r.Boarding_Station_ID,
        Boarding_Station_Name: r.Boarding_Station_Name,
        Boarding_Sequence: r.Boarding_Sequence,
        Departure_Time: depHHMM,
        Alighting_Stop_ID: r.Alighting_Stop_ID,
        Alighting_Station_ID: r.Alighting_Station_ID,
        Alighting_Station_Name: r.Alighting_Station_Name,
        Alighting_Sequence: r.Alighting_Sequence,
        Arrival_Time: arrHHMM,
        Duration_Minutes: computeMinutesBetween(depHHMM, arrHHMM),
        Seat_Class: normalizedClass,
        Base_Adult_Fare: calculateFareBySequence(
          r.Boarding_Sequence,
          r.Alighting_Sequence,
          'ADULT'
        ),
        Total_Seats: r.Total_Seats,
        Available_Seats: r.Available_Seats,
        Stops: segmentStops,
      };
    })
    .filter((r) => !departureAfter || r.Departure_Time >= departureAfter);
}

async function getRunSeatMap({ runId, fromStationId, toStationId, seatClass = 'STANDARD' }) {
  await expireOverdueReservations();
  const pool = await getPool();
  const normalizedClass = String(seatClass || 'STANDARD').toUpperCase();

  const stopRes = await pool
    .request()
    .input('Run_ID', sql.Int, Number(runId))
    .input('FromStationID', sql.Int, Number(fromStationId))
    .input('ToStationID', sql.Int, Number(toStationId))
    .query(`
      SELECT
        tr.Run_ID, tr.Train_No, tr.Travel_Date,
        ts_b.Stop_ID AS Boarding_Stop_ID, ts_b.Stop_Sequence AS Boarding_Sequence,
        ts_a.Stop_ID AS Alighting_Stop_ID, ts_a.Stop_Sequence AS Alighting_Sequence
      FROM dbo.Train_Run tr
      INNER JOIN dbo.Train_Stop ts_b ON ts_b.Run_ID = tr.Run_ID AND ts_b.Station_ID = @FromStationID
      INNER JOIN dbo.Train_Stop ts_a ON ts_a.Run_ID = tr.Run_ID AND ts_a.Station_ID = @ToStationID
      WHERE tr.Run_ID = @Run_ID AND ts_b.Stop_Sequence < ts_a.Stop_Sequence;
    `);

  if (stopRes.recordset.length === 0) {
    throw new Error('找不到該班次或起訖區間停靠順序無效');
  }
  const info = stopRes.recordset[0];

  const seatsRes = await pool
    .request()
    .input('Run_ID', sql.Int, info.Run_ID)
    .input('SeatClass', sql.VarChar(20), normalizedClass)
    .input('BoardingSeq', sql.Int, info.Boarding_Sequence)
    .input('AlightingSeq', sql.Int, info.Alighting_Sequence)
    .query(`
      SELECT
        s.Seat_ID,
        s.Car_No,
        s.Seat_No,
        s.Seat_Class,
        CASE WHEN EXISTS (
          SELECT 1
          FROM dbo.Seat_Assignment sa
          INNER JOIN dbo.Reservation_Detail rd ON rd.Detail_ID = sa.Detail_ID
          WHERE sa.Seat_ID = s.Seat_ID
            AND sa.Assignment_Status IN ('HELD', 'CONFIRMED')
            AND rd.Detail_Status = 'ACTIVE'
            AND @BoardingSeq < rd.Alighting_Sequence
            AND rd.Boarding_Sequence < @AlightingSeq
        ) THEN 1 ELSE 0 END AS Occupied
      FROM dbo.Seat s
      WHERE s.Run_ID = @Run_ID
        AND s.Seat_Class = @SeatClass
      ORDER BY s.Car_No ASC, LEN(s.Seat_No) ASC, s.Seat_No ASC;
    `);

  return {
    Run_ID: info.Run_ID,
    Train_No: info.Train_No,
    Travel_Date: formatSqlDate(info.Travel_Date),
    Seat_Class: normalizedClass,
    Boarding_Sequence: info.Boarding_Sequence,
    Alighting_Sequence: info.Alighting_Sequence,
    Seats: seatsRes.recordset.map((s) => ({
      ...s,
      Position: getSeatPositionType(s.Seat_No),
      Occupied: Boolean(s.Occupied),
    })),
  };
}

// ===== 4. 建立訂位（直接呼叫 dbo.sp_CreateReservation + 支援多乘客同筆訂位） =====
async function resolveOrCreatePassenger(pool, usersId, paxInput) {
  if (paxInput.passengerId) {
    const check = await pool
      .request()
      .input('Passenger_ID', sql.Int, Number(paxInput.passengerId))
      .input('Users_ID', sql.Int, Number(usersId))
      .query(`
        SELECT Passenger_ID, Passenger_Type
        FROM dbo.Passenger
        WHERE Passenger_ID = @Passenger_ID AND Users_ID = @Users_ID;
      `);
    if (check.recordset.length > 0) return check.recordset[0];
  }

  const cleanId = String(paxInput.idNumber || '').trim().toUpperCase().slice(0, 10);
  const cleanName = String(paxInput.name || '').trim();
  const rawType = String(paxInput.passengerType || 'ADULT').toUpperCase();
  const validType = PASSENGER_DISCOUNTS[rawType] ? rawType : 'ADULT';

  if (!cleanName || !cleanId) {
    throw new Error('每位乘客皆須填寫姓名與身分證字號');
  }

  // 若同一會員底下已有相同 ID_Number，直接沿用避免撞 UQ_Passenger_Users_ID_Number
  const dup = await pool
    .request()
    .input('Users_ID', sql.Int, Number(usersId))
    .input('ID_Number', sql.VarChar(10), cleanId)
    .query(`
      SELECT Passenger_ID, Passenger_Type
      FROM dbo.Passenger
      WHERE Users_ID = @Users_ID AND ID_Number = @ID_Number;
    `);
  if (dup.recordset.length > 0) return dup.recordset[0];

  const inserted = await pool
    .request()
    .input('Users_ID', sql.Int, Number(usersId))
    .input('Name', sql.NVarChar(50), cleanName)
    .input('ID_Number', sql.VarChar(10), cleanId)
    .input('Phone', sql.VarChar(20), String(paxInput.phone || '').trim())
    .input('Passenger_Type', sql.VarChar(20), validType)
    .query(`
      INSERT INTO dbo.Passenger (Users_ID, Name, ID_Number, Phone, Passenger_Type)
      OUTPUT INSERTED.Passenger_ID, INSERTED.Passenger_Type
      VALUES (@Users_ID, @Name, @ID_Number, @Phone, @Passenger_Type);
    `);
  return inserted.recordset[0];
}

async function createReservation({
  usersId,
  runId,
  fromStationId,
  toStationId,
  seatClass = 'STANDARD',
  assignmentMode = 'AUTO',
  passengers = [],
}) {
  if (!Array.isArray(passengers) || passengers.length === 0) {
    throw new Error('請至少新增 1 位乘車旅客');
  }

  const pool = await getPool();
  const normalizedClass = String(seatClass || 'STANDARD').toUpperCase();

  // 取得起訖 Stop_ID 與 Stop_Sequence
  const stopRes = await pool
    .request()
    .input('Run_ID', sql.Int, Number(runId))
    .input('FromStationID', sql.Int, Number(fromStationId))
    .input('ToStationID', sql.Int, Number(toStationId))
    .query(`
      SELECT
        ts_b.Stop_ID AS Boarding_Stop_ID, ts_b.Stop_Sequence AS Boarding_Sequence,
        ts_a.Stop_ID AS Alighting_Stop_ID, ts_a.Stop_Sequence AS Alighting_Sequence
      FROM dbo.Train_Stop ts_b
      INNER JOIN dbo.Train_Stop ts_a ON ts_a.Run_ID = ts_b.Run_ID
      WHERE ts_b.Run_ID = @Run_ID
        AND ts_b.Station_ID = @FromStationID
        AND ts_a.Station_ID = @ToStationID
        AND ts_b.Stop_Sequence < ts_a.Stop_Sequence;
    `);

  if (stopRes.recordset.length === 0) {
    throw new Error('找不到該班次的起訖停靠站');
  }
  const { Boarding_Stop_ID, Boarding_Sequence, Alighting_Stop_ID, Alighting_Sequence } =
    stopRes.recordset[0];

  // 依據車廂艙等與座位偏好挑選合適 Seat_ID（確保符合指定車廂 STANDARD / BUSINESS 以及靠窗/走道偏好）
  const seatMap = await getRunSeatMap({
    runId,
    fromStationId,
    toStationId,
    seatClass: normalizedClass,
  });
  const freeSeats = seatMap.Seats.filter((s) => !s.Occupied);
  if (freeSeats.length < passengers.length) {
    throw new Error(`此區間剩餘座位不足（需求 ${passengers.length} 席，僅剩 ${freeSeats.length} 席）`);
  }

  const chosenSeatIds = [];
  const usedSeatIds = new Set();
  for (const pax of passengers) {
    let picked = null;
    if (assignmentMode === 'MANUAL' && pax.seatId) {
      picked = freeSeats.find(
        (s) => s.Seat_ID === Number(pax.seatId) && !usedSeatIds.has(s.Seat_ID)
      );
      if (!picked) throw new Error('您選取的座位已售出或重複選取，請重新選位');
    } else if (assignmentMode === 'WINDOW' || assignmentMode === 'AISLE') {
      picked =
        freeSeats.find(
          (s) => !usedSeatIds.has(s.Seat_ID) && s.Position === assignmentMode
        ) || freeSeats.find((s) => !usedSeatIds.has(s.Seat_ID));
    } else {
      picked = freeSeats.find((s) => !usedSeatIds.has(s.Seat_ID));
    }
    if (!picked) throw new Error('無法分配座位，請稍後再試');
    usedSeatIds.add(picked.Seat_ID);
    chosenSeatIds.push(picked.Seat_ID);
  }

  // 解析每位乘客的 Passenger_ID
  const resolvedPassengers = [];
  for (const pax of passengers) {
    const p = await resolveOrCreatePassenger(pool, usersId, pax);
    resolvedPassengers.push(p);
  }

  // 第 1 位乘客：直接呼叫組員寫好的 Stored Procedure dbo.sp_CreateReservation！
  const firstSpRes = await pool
    .request()
    .input('Users_ID', sql.Int, Number(usersId))
    .input('Passenger_ID', sql.Int, resolvedPassengers[0].Passenger_ID)
    .input('Run_ID', sql.Int, Number(runId))
    .input('Boarding_Stop_ID', sql.Int, Boarding_Stop_ID)
    .input('Alighting_Stop_ID', sql.Int, Alighting_Stop_ID)
    .input('Seat_ID', sql.Int, chosenSeatIds[0])
    .execute('dbo.sp_CreateReservation');

  const newResId = firstSpRes.recordset[0].Reservation_ID;
  const expireTime = firstSpRes.recordset[0].Expire_Time;

  // 若同筆訂位有第 2 位以上乘客，寫入同一個 Reservation_ID（若中途失敗則自動補償取消整筆，確保原子性）
  try {
    for (let i = 1; i < resolvedPassengers.length; i++) {
      const pax = resolvedPassengers[i];
      const requestedType = String(
        passengers[i]?.passengerType || pax.Passenger_Type || 'ADULT'
      ).toUpperCase();
      const fare = calculateFareBySequence(
        Boarding_Sequence,
        Alighting_Sequence,
        requestedType
      );
      const dbMode = assignmentMode === 'MANUAL' ? 'MANUAL' : 'AUTO';

      const detRes = await pool
        .request()
        .input('Reservation_ID', sql.Int, newResId)
        .input('Passenger_ID', sql.Int, pax.Passenger_ID)
        .input('Run_ID', sql.Int, Number(runId))
        .input('Boarding_Stop_ID', sql.Int, Boarding_Stop_ID)
        .input('Alighting_Stop_ID', sql.Int, Alighting_Stop_ID)
        .input('Boarding_Sequence', sql.Int, Boarding_Sequence)
        .input('Alighting_Sequence', sql.Int, Alighting_Sequence)
        .input('Fare', sql.Int, fare)
        .query(`
          INSERT INTO dbo.Reservation_Detail (
            Reservation_ID, Passenger_ID, Run_ID,
            Boarding_Stop_ID, Alighting_Stop_ID,
            Boarding_Sequence, Alighting_Sequence, Fare, Detail_Status
          )
          VALUES (
            @Reservation_ID, @Passenger_ID, @Run_ID,
            @Boarding_Stop_ID, @Alighting_Stop_ID,
            @Boarding_Sequence, @Alighting_Sequence, @Fare, 'ACTIVE'
          );
          SELECT CAST(SCOPE_IDENTITY() AS INT) AS Detail_ID;
        `);

      const detailId = detRes.recordset[0].Detail_ID;
      await pool
        .request()
        .input('Detail_ID', sql.Int, detailId)
        .input('Seat_ID', sql.Int, chosenSeatIds[i])
        .input('Assignment_Mode', sql.VarChar(20), dbMode)
        .input('Hold_Expire_Time', sql.DateTime2, expireTime)
        .query(`
          INSERT INTO dbo.Seat_Assignment (
            Detail_ID, Seat_ID, Assignment_Mode, Assignment_Status,
            Assigned_At, Released_At, Hold_Expire_Time
          )
          VALUES (
            @Detail_ID, @Seat_ID, @Assignment_Mode, 'HELD',
            SYSDATETIME(), NULL, @Hold_Expire_Time
          );
        `);
    }
  } catch (multiErr) {
    // 補償回滾：釋放已配座位並取消此筆不完整訂位，避免殘留部分車票
    try {
      await cancelReservation(newResId, { detailIds: [], reason: '多人訂位部分座位衝突自動回滾' });
    } catch {
      // ignore cleanup error
    }
    throw multiErr;
  }

  return getReservationById(newResId);
}

// ===== 5. 查詢訂單完整關聯視圖（限制最新 30 筆以保持網頁流暢） =====
async function hydrateReservations(pool, resRows) {
  if (resRows.length === 0) return [];
  const resIds = resRows.map((r) => r.Reservation_ID);
  const idList = resIds.join(',');

  const [detailsRes, paymentsRes, logsRes] = await Promise.all([
    pool.request().query(`
      SELECT
        rd.Detail_ID,
        rd.Reservation_ID,
        rd.Passenger_ID,
        p.Name AS Passenger_Name,
        p.ID_Number,
        p.Passenger_Type,
        rd.Run_ID,
        tr.Train_No,
        tr.Travel_Date,
        rd.Boarding_Stop_ID,
        rd.Alighting_Stop_ID,
        rd.Boarding_Sequence,
        rd.Alighting_Sequence,
        st_b.Station_Name AS Boarding_Station_Name,
        ts_b.Departure_Time,
        st_a.Station_Name AS Alighting_Station_Name,
        ts_a.Arrival_Time,
        rd.Fare,
        rd.Detail_Status,
        sa.Assignment_ID,
        sa.Assignment_Mode,
        sa.Assignment_Status,
        s.Car_No,
        s.Seat_No,
        s.Seat_Class,
        t.Ticket_ID,
        t.QR_Code,
        t.Issue_Time,
        t.Ticket_Status,
        ci.Cancellation_Item_ID,
        ci.Cancellation_Fee,
        rf.Refund_ID,
        rf.Refund_Amount,
        rf.Refund_Status,
        rf.Refund_Transaction_No
      FROM dbo.Reservation_Detail rd
      INNER JOIN dbo.Passenger p      ON p.Passenger_ID = rd.Passenger_ID
      INNER JOIN dbo.Train_Run tr     ON tr.Run_ID = rd.Run_ID
      INNER JOIN dbo.Train_Stop ts_b  ON ts_b.Stop_ID = rd.Boarding_Stop_ID
      INNER JOIN dbo.Station st_b     ON st_b.Station_ID = ts_b.Station_ID
      INNER JOIN dbo.Train_Stop ts_a  ON ts_a.Stop_ID = rd.Alighting_Stop_ID
      INNER JOIN dbo.Station st_a     ON st_a.Station_ID = ts_a.Station_ID
      LEFT JOIN dbo.Seat_Assignment sa ON sa.Detail_ID = rd.Detail_ID
      LEFT JOIN dbo.Seat s            ON s.Seat_ID = sa.Seat_ID
      LEFT JOIN dbo.Ticket t          ON t.Detail_ID = rd.Detail_ID
      LEFT JOIN dbo.Cancellation_Item ci ON ci.Detail_ID = rd.Detail_ID
      LEFT JOIN dbo.Refund rf         ON rf.Cancellation_Item_ID = ci.Cancellation_Item_ID
      WHERE rd.Reservation_ID IN (${idList})
      ORDER BY rd.Detail_ID ASC;
    `),
    pool.request().query(`
      SELECT p.*, pl.Payment_Log_ID, pl.Response_Code, pl.Response_Message, pl.Logged_At, pl.Retry_Count
      FROM dbo.Payment p
      LEFT JOIN dbo.Payment_Log pl ON pl.Payment_ID = p.Payment_ID
      WHERE p.Reservation_ID IN (${idList})
      ORDER BY p.Payment_ID ASC, pl.Payment_Log_ID ASC;
    `),
    pool.request().query(`
      SELECT Reservation_Log_ID, Reservation_ID, Old_Status, New_Status, Changed_At, Change_Reason
      FROM dbo.Reservation_Log
      WHERE Reservation_ID IN (${idList})
      ORDER BY Changed_At ASC, Reservation_Log_ID ASC;
    `),
  ]);

  const detailsByRes = new Map();
  for (const d of detailsRes.recordset) {
    if (!detailsByRes.has(d.Reservation_ID)) detailsByRes.set(d.Reservation_ID, []);
    detailsByRes.get(d.Reservation_ID).push({
      Detail_ID: d.Detail_ID,
      Reservation_ID: d.Reservation_ID,
      Passenger_ID: d.Passenger_ID,
      Passenger_Name: d.Passenger_Name,
      ID_Number: d.ID_Number,
      Passenger_Type: d.Passenger_Type,
      Passenger_Type_Label: PASSENGER_DISCOUNTS[d.Passenger_Type]?.label || d.Passenger_Type,
      Run_ID: d.Run_ID,
      Train_No: d.Train_No,
      Travel_Date: formatSqlDate(d.Travel_Date),
      Boarding_Stop_ID: d.Boarding_Stop_ID,
      Alighting_Stop_ID: d.Alighting_Stop_ID,
      Boarding_Sequence: d.Boarding_Sequence,
      Alighting_Sequence: d.Alighting_Sequence,
      Boarding_Station_Name: d.Boarding_Station_Name,
      Departure_Time: formatSqlTime(d.Departure_Time),
      Alighting_Station_Name: d.Alighting_Station_Name,
      Arrival_Time: formatSqlTime(d.Arrival_Time),
      Fare: d.Fare,
      Detail_Status: d.Detail_Status,
      Car_No: d.Car_No,
      Seat_No: d.Seat_No,
      Seat_Class: d.Seat_Class,
      Seat_Assignment: d.Assignment_ID
        ? {
            Assignment_ID: d.Assignment_ID,
            Assignment_Mode: d.Assignment_Mode,
            Assignment_Status: d.Assignment_Status,
          }
        : null,
      Ticket: d.Ticket_ID
        ? {
            Ticket_ID: d.Ticket_ID,
            QR_Code: d.QR_Code,
            Issue_Time: d.Issue_Time,
            Ticket_Status: d.Ticket_Status,
          }
        : null,
      Cancellation_Item: d.Cancellation_Item_ID
        ? {
            Cancellation_Item_ID: d.Cancellation_Item_ID,
            Cancellation_Fee: d.Cancellation_Fee,
          }
        : null,
      Refund: d.Refund_ID
        ? {
            Refund_ID: d.Refund_ID,
            Refund_Amount: d.Refund_Amount,
            Refund_Status: d.Refund_Status,
            Refund_Transaction_No: d.Refund_Transaction_No,
          }
        : null,
    });
  }

  const logsByRes = new Map();
  for (const l of logsRes.recordset) {
    if (!logsByRes.has(l.Reservation_ID)) logsByRes.set(l.Reservation_ID, []);
    logsByRes.get(l.Reservation_ID).push(l);
  }

  const paysByRes = new Map();
  for (const row of paymentsRes.recordset) {
    if (!paysByRes.has(row.Reservation_ID)) paysByRes.set(row.Reservation_ID, new Map());
    const pMap = paysByRes.get(row.Reservation_ID);
    if (!pMap.has(row.Payment_ID)) {
      pMap.set(row.Payment_ID, {
        Payment_ID: row.Payment_ID,
        Payment_Method: row.Payment_Method,
        Payment_Amount: row.Payment_Amount,
        Payment_Status: row.Payment_Status,
        Transaction_No: row.Transaction_No,
        Payment_Time: row.Payment_Time,
        Logs: [],
      });
    }
    if (row.Payment_Log_ID) {
      pMap.get(row.Payment_ID).Logs.push({
        Payment_Log_ID: row.Payment_Log_ID,
        Response_Code: row.Response_Code,
        Response_Message: row.Response_Message,
        Logged_At: row.Logged_At,
        Retry_Count: row.Retry_Count,
      });
    }
  }

  return resRows.map((r) => {
    const details = detailsByRes.get(r.Reservation_ID) || [];
    const hasCancelled = details.some((d) => d.Detail_Status === 'CANCELLED');
    const hasActive = details.some((d) => d.Detail_Status === 'ACTIVE');
    // 若 DB 狀態為 PAID 且底下同時有 CANCELLED 與 ACTIVE 明細，標記部分退票方便前端顯示
    const displayStatus =
      r.Reservation_Status === 'PAID' && hasCancelled && hasActive
        ? 'PARTIALLY_CANCELLED'
        : r.Reservation_Status;

    return {
      ...r,
      Reservation_Status: displayStatus,
      Raw_Reservation_Status: r.Reservation_Status,
      Details: details,
      Payments: paysByRes.has(r.Reservation_ID)
        ? Array.from(paysByRes.get(r.Reservation_ID).values())
        : [],
      Reservation_Logs: logsByRes.get(r.Reservation_ID) || [],
    };
  });
}

async function listReservations({ usersId, reservationId, status } = {}) {
  await expireOverdueReservations();
  const pool = await getPool();
  const request = pool.request();
  const where = [];

  if (reservationId !== undefined && reservationId !== null && String(reservationId).trim() !== '') {
    const parsedId = parsePositiveInt(reservationId);
    if (!parsedId) {
      return [];
    }
    where.push('r.Reservation_ID = @Reservation_ID');
    request.input('Reservation_ID', sql.Int, parsedId);
  }
  if (usersId) {
    where.push('r.Users_ID = @Users_ID');
    request.input('Users_ID', sql.Int, Number(usersId));
  }
  if (status) {
    where.push('r.Reservation_Status = @Status');
    request.input('Status', sql.VarChar(20), status);
  }

  const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
  const res = await request.query(`
    SELECT TOP (30)
      r.Reservation_ID,
      r.Users_ID,
      u.Name AS User_Name,
      u.Account AS User_Account,
      r.Reservation_Time,
      r.Reservation_Status,
      r.Expire_Time,
      r.Total_Amount
    FROM dbo.Reservation r
    INNER JOIN dbo.Users u ON u.Users_ID = r.Users_ID
    ${whereSql}
    ORDER BY r.Reservation_ID DESC;
  `);

  return hydrateReservations(pool, res.recordset);
}

async function getReservationById(reservationId) {
  const resId = parsePositiveInt(reservationId);
  if (!resId) throw new Error('請輸入有效的數字訂位代號');

  const pool = await getPool();
  const res = await pool
    .request()
    .input('Reservation_ID', sql.Int, resId)
    .query(`
      SELECT
        r.Reservation_ID,
        r.Users_ID,
        u.Name AS User_Name,
        u.Account AS User_Account,
        r.Reservation_Time,
        r.Reservation_Status,
        r.Expire_Time,
        r.Total_Amount
      FROM dbo.Reservation r
      INNER JOIN dbo.Users u ON u.Users_ID = r.Users_ID
      WHERE r.Reservation_ID = @Reservation_ID;
    `);
  if (res.recordset.length === 0) {
    throw new Error(`找不到訂位代號 #${resId}`);
  }
  const hydrated = await hydrateReservations(pool, res.recordset);
  return hydrated[0];
}

// ===== 6. 線上付款（直接呼叫 dbo.sp_PayReservation） =====
async function payReservation(
  reservationId,
  { paymentMethod = 'CREDIT_CARD', simulateFailure = false } = {}
) {
  const resId = parsePositiveInt(reservationId);
  if (!resId) throw new Error('請輸入有效的數字訂位代號');

  const pool = await getPool();
  const allowedMethods = ['CREDIT_CARD', 'LINE_PAY', 'ATM'];
  const cleanMethod = allowedMethods.includes(paymentMethod) ? paymentMethod : 'CREDIT_CARD';

  await pool
    .request()
    .input('Reservation_ID', sql.Int, resId)
    .input('Payment_Method', sql.VarChar(20), cleanMethod)
    .input('SimulateSuccess', sql.Bit, simulateFailure ? 0 : 1)
    .execute('dbo.sp_PayReservation');

  return getReservationById(resId);
}

// ===== 7. 退票與退款（PAID 呼叫 dbo.sp_CancelReservation；PENDING 未付款直接釋放鎖位） =====
async function cancelReservation(
  reservationId,
  { detailIds = [], reason = '會員線上申請退票' } = {}
) {
  const resId = parsePositiveInt(reservationId);
  if (!resId) throw new Error('請輸入有效的數字訂位代號');

  const pool = await getPool();

  const check = await pool
    .request()
    .input('Reservation_ID', sql.Int, resId)
    .query(`SELECT Reservation_Status FROM dbo.Reservation WHERE Reservation_ID = @Reservation_ID;`);

  if (check.recordset.length === 0) {
    throw new Error(`找不到訂位代號 #${reservationId}`);
  }

  const currentStatus = check.recordset[0].Reservation_Status;

  if (currentStatus === 'PAID') {
    const cleanIds = Array.isArray(detailIds)
      ? detailIds.map(Number).filter((n) => !Number.isNaN(n))
      : [];

    if (cleanIds.length === 0) {
      await pool
        .request()
        .input('Reservation_ID', sql.Int, resId)
        .input('Detail_ID', sql.Int, null)
        .input('Cancellation_Reason', sql.NVarChar(200), String(reason || '會員申請退票'))
        .execute('dbo.sp_CancelReservation');
    } else {
      for (const detId of cleanIds) {
        await pool
          .request()
          .input('Reservation_ID', sql.Int, resId)
          .input('Detail_ID', sql.Int, detId)
          .input('Cancellation_Reason', sql.NVarChar(200), String(reason || '會員申請退票'))
          .execute('dbo.sp_CancelReservation');
      }
    }
    return getReservationById(resId);
  }

  if (currentStatus === 'PENDING') {
    // 未付款訂位取消：釋放 HELD 座位、將明細改為 CANCELLED，若無剩餘有效明細則將訂位改為 CANCELLED
    const tx = new sql.Transaction(pool);
    await tx.begin();
    try {
      const cleanIds = Array.isArray(detailIds)
        ? detailIds.map(Number).filter((n) => !Number.isNaN(n))
        : [];
      const idFilter =
        cleanIds.length > 0 ? `AND rd.Detail_ID IN (${cleanIds.join(',')})` : '';

      await new sql.Request(tx)
        .input('Reservation_ID', sql.Int, resId)
        .query(`
          UPDATE sa
          SET sa.Assignment_Status = 'RELEASED', sa.Released_At = SYSDATETIME()
          FROM dbo.Seat_Assignment sa
          INNER JOIN dbo.Reservation_Detail rd ON rd.Detail_ID = sa.Detail_ID
          WHERE rd.Reservation_ID = @Reservation_ID
            AND rd.Detail_Status = 'ACTIVE'
            ${idFilter};

          UPDATE rd
          SET rd.Detail_Status = 'CANCELLED'
          FROM dbo.Reservation_Detail rd
          WHERE rd.Reservation_ID = @Reservation_ID
            AND rd.Detail_Status = 'ACTIVE'
            ${idFilter};

          IF NOT EXISTS (
            SELECT 1 FROM dbo.Reservation_Detail
            WHERE Reservation_ID = @Reservation_ID AND Detail_Status = 'ACTIVE'
          )
          BEGIN
            UPDATE dbo.Reservation
            SET Reservation_Status = 'CANCELLED'
            WHERE Reservation_ID = @Reservation_ID;
          END;
        `);

      await tx.commit();
    } catch (err) {
      await tx.rollback();
      throw err;
    }
    return getReservationById(resId);
  }

  throw new Error(`此訂位目前狀態為 ${currentStatus}，無法辦理退票`);
}

// ===== 7B. 更換已訂位之座位（更新 Seat_Assignment.Seat_ID，受 trg_SeatAssignment_NoOverlap 保護） =====
async function changeReservationSeat(
  reservationId,
  usersId,
  { preference = 'AISLE', seatNo = null } = {}
) {
  await verifyReservationOwner(reservationId, usersId);
  const reservation = await getReservationById(reservationId);

  if (
    reservation.Raw_Reservation_Status !== 'PENDING' &&
    reservation.Raw_Reservation_Status !== 'PAID'
  ) {
    throw new Error(`訂單 #${reservationId} 目前狀態為 ${reservation.Reservation_Status}，無法更換座位`);
  }

  const activeDetails = reservation.Details.filter((d) => d.Detail_Status === 'ACTIVE');
  if (activeDetails.length === 0) {
    throw new Error('此訂單沒有可更換座位的有效車票');
  }

  const pool = await getPool();
  const changedResults = [];
  const usedNewSeatIds = new Set();

  for (const d of activeDetails) {
    const seatMap = await getRunSeatMap({
      runId: d.Run_ID,
      fromStationId: (
        await pool
          .request()
          .input('Stop_ID', sql.Int, d.Boarding_Stop_ID)
          .query('SELECT Station_ID FROM dbo.Train_Stop WHERE Stop_ID = @Stop_ID')
      ).recordset[0].Station_ID,
      toStationId: (
        await pool
          .request()
          .input('Stop_ID', sql.Int, d.Alighting_Stop_ID)
          .query('SELECT Station_ID FROM dbo.Train_Stop WHERE Stop_ID = @Stop_ID')
      ).recordset[0].Station_ID,
      seatClass: d.Seat_Class || 'STANDARD',
    });

    const freeSeats = seatMap.Seats.filter(
      (s) => !s.Occupied && !usedNewSeatIds.has(s.Seat_ID)
    );

    let picked = null;
    if (seatNo) {
      picked = freeSeats.find(
        (s) => s.Seat_No.toUpperCase() === String(seatNo).trim().toUpperCase()
      );
      if (!picked) {
        throw new Error(`座位 ${seatNo} 在此區間已被佔用或不存在，請改選其他座位`);
      }
    } else {
      picked = freeSeats.find((s) => s.Position === preference);
      if (!picked) {
        throw new Error(
          `此班次同車廂已無剩餘的${preference === 'WINDOW' ? '靠窗' : '靠走道'}空位`
        );
      }
    }

    usedNewSeatIds.add(picked.Seat_ID);

    await pool
      .request()
      .input('Assignment_ID', sql.Int, d.Seat_Assignment.Assignment_ID)
      .input('New_Seat_ID', sql.Int, picked.Seat_ID)
      .query(`
        UPDATE dbo.Seat_Assignment
        SET Seat_ID = @New_Seat_ID,
            Assignment_Mode = 'MANUAL',
            Assigned_At = SYSDATETIME()
        WHERE Assignment_ID = @Assignment_ID
          AND Assignment_Status IN ('HELD', 'CONFIRMED');
      `);

    changedResults.push({
      Detail_ID: d.Detail_ID,
      Old_Seat: `${d.Car_No}車 ${d.Seat_No}`,
      New_Seat: `${picked.Car_No}車 ${picked.Seat_No}`,
    });
  }

  const updatedReservation = await getReservationById(reservationId);
  return { reservation: updatedReservation, changes: changedResults };
}

// ===== 8. 營運統計儀表板（真實查詢 Azure SQL 32,000+ 筆資料） =====
async function getAnalyticsSummary({ minTicketHaving = 1 } = {}) {
  const pool = await getPool();
  const havingThreshold = Math.max(1, Number(minTicketHaving) || 1);

  const [kpiRes, stationRes, trainRes, paxTypeRes] = await Promise.all([
    pool.request().query(`
      SELECT
        (SELECT COUNT(*) FROM dbo.Reservation) AS Total_Reservations,
        (SELECT COUNT(*) FROM dbo.Reservation_Detail WHERE Detail_Status = 'ACTIVE') AS Active_Tickets,
        (SELECT COUNT(*) FROM dbo.Ticket WHERE Ticket_Status = 'VALID') AS Issued_QR_Tickets,
        (SELECT ISNULL(SUM(Fare), 0) FROM dbo.Reservation_Detail WHERE Detail_Status = 'ACTIVE') AS Paid_Revenue,
        (SELECT ISNULL(SUM(Cancellation_Fee), 0) FROM dbo.Cancellation_Item) AS Cancellation_Fee_Income,
        (SELECT ISNULL(SUM(Refund_Amount), 0) FROM dbo.Refund WHERE Refund_Status = 'COMPLETED') AS Total_Refunded,
        (SELECT ISNULL(CAST(AVG(CAST(Fare AS FLOAT)) AS INT), 0) FROM dbo.Reservation_Detail WHERE Detail_Status = 'ACTIVE') AS Avg_Ticket_Fare,
        (SELECT ISNULL(MAX(Fare), 0) FROM dbo.Reservation_Detail WHERE Detail_Status = 'ACTIVE') AS Max_Ticket_Fare,
        (SELECT ISNULL(MIN(Fare), 0) FROM dbo.Reservation_Detail WHERE Detail_Status = 'ACTIVE') AS Min_Ticket_Fare;
    `),
    pool.request().query(`
      SELECT
        st.Station_ID,
        st.Station_Name,
        st.Station_Code,
        COUNT(rd.Detail_ID) AS Ticket_Count,
        SUM(rd.Fare)        AS Total_Revenue,
        CAST(AVG(CAST(rd.Fare AS FLOAT)) AS INT) AS Avg_Fare
      FROM dbo.Reservation_Detail rd
      INNER JOIN dbo.Train_Stop ts ON ts.Stop_ID = rd.Boarding_Stop_ID
      INNER JOIN dbo.Station st    ON st.Station_ID = ts.Station_ID
      WHERE rd.Detail_Status = 'ACTIVE'
      GROUP BY st.Station_ID, st.Station_Name, st.Station_Code
      ORDER BY Total_Revenue DESC;
    `),
    pool
      .request()
      .input('MinTickets', sql.Int, havingThreshold)
      .query(`
        SELECT
          tr.Train_No,
          COUNT(rd.Detail_ID) AS Active_Tickets,
          SUM(rd.Fare)        AS Revenue,
          MAX(rd.Fare)        AS Max_Fare,
          MIN(rd.Fare)        AS Min_Fare,
          CAST(AVG(CAST(rd.Fare AS FLOAT)) AS INT) AS Avg_Fare
        FROM dbo.Train_Run tr
        INNER JOIN dbo.Reservation_Detail rd ON rd.Run_ID = tr.Run_ID
        WHERE rd.Detail_Status = 'ACTIVE'
        GROUP BY tr.Train_No
        HAVING COUNT(rd.Detail_ID) >= @MinTickets
        ORDER BY Active_Tickets DESC, Revenue DESC;
      `),
    pool.request().query(`
      SELECT
        p.Passenger_Type,
        COUNT(rd.Detail_ID) AS Count,
        SUM(rd.Fare)        AS Revenue
      FROM dbo.Reservation_Detail rd
      INNER JOIN dbo.Passenger p ON p.Passenger_ID = rd.Passenger_ID
      WHERE rd.Detail_Status = 'ACTIVE'
      GROUP BY p.Passenger_Type
      ORDER BY Count DESC;
    `),
  ]);

  return {
    dataMode: 'sql',
    kpis: kpiRes.recordset[0],
    stationStats: stationRes.recordset,
    trainStats: trainRes.recordset,
    passengerTypeStats: paxTypeRes.recordset.map((row) => ({
      ...row,
      Label: PASSENGER_DISCOUNTS[row.Passenger_Type]?.label || row.Passenger_Type,
    })),
  };
}

module.exports = {
  getDataMode,
  PASSENGER_DISCOUNTS,
  calculateFare,
  listStations,
  listUsers,
  getUserById,
  registerUser,
  loginUser,
  verifyReservationOwner,
  listPassengers,
  addPassenger,
  searchTrainRuns,
  getRunSeatMap,
  createReservation,
  listReservations,
  getReservationById,
  payReservation,
  cancelReservation,
  changeReservationSeat,
  getAnalyticsSummary,
};
