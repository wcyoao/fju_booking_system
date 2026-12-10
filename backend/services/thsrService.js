/**
 * thsrService.js
 * 資料服務抽象層（Repository / Service Layer）
 * 目前預設運行於 Mock 模式（讀寫 thsrStore 16 張記憶體資料表），
 * 待團隊將 SQL 匯入 Azure SQL Database 後，只需在此層切換為 pool.request().query(...)，
 * 前端與 API 路由完全不需修改！
 */

const {
  db,
  seq,
  PASSENGER_DISCOUNTS,
  calculateFare,
  ensureScheduleForDate,
  getSeatPositionType,
  isSeatOccupiedInSegment,
} = require('./thsrStore');

function getDataMode() {
  return process.env.DATA_MODE === 'sql' ? 'sql' : 'mock';
}

function getStationById(stationId) {
  return db.Station.find((s) => s.Station_ID === Number(stationId)) || null;
}

// ===== 1. 車站與票價 =====
async function listStations() {
  return [...db.Station].sort((a, b) => a.Station_ID - b.Station_ID);
}

// ===== 2. 會員 (Users) 與常用乘客 (Passenger) =====
async function listUsers() {
  return db.Users.map(({ Password, ...safeUser }) => ({
    ...safeUser,
    passengerCount: db.Passenger.filter((p) => p.Users_ID === safeUser.Users_ID).length,
    reservationCount: db.Reservation.filter((r) => r.Users_ID === safeUser.Users_ID).length,
  }));
}

async function createOrLoginUser({ account, name, email, phone }) {
  const cleanAcc = String(account || '').trim();
  if (!cleanAcc) throw new Error('請輸入會員帳號 (Account)');

  let user = db.Users.find((u) => u.Account.toLowerCase() === cleanAcc.toLowerCase());
  if (!user) {
    user = {
      Users_ID: seq.Users_ID++,
      Account: cleanAcc,
      Password: 'hashed_password',
      Name: String(name || cleanAcc).trim(),
      Email: String(email || `${cleanAcc}@example.com`).trim(),
      Phone: String(phone || '0900-000-000').trim(),
      Created_At: new Date().toISOString(),
      Account_Status: 'ACTIVE',
    };
    db.Users.push(user);

    // 自動建立本人為第一筆常用乘客
    db.Passenger.push({
      Passenger_ID: ++seq.Passenger_ID,
      Users_ID: user.Users_ID,
      Name: user.Name,
      ID_Number: 'A129999999',
      Phone: user.Phone,
      Passenger_Type: 'Adult',
    });
  }

  const { Password, ...safeUser } = user;
  return safeUser;
}

async function listPassengers(usersId) {
  return db.Passenger.filter((p) => p.Users_ID === Number(usersId));
}

async function addPassenger({ usersId, name, idNumber, phone, passengerType }) {
  const user = db.Users.find((u) => u.Users_ID === Number(usersId));
  if (!user) throw new Error('找不到對應的會員 (Users_ID)');
  if (!name || !idNumber) throw new Error('請填寫乘客姓名與身分證字號');

  const pType = PASSENGER_DISCOUNTS[passengerType] ? passengerType : 'Adult';
  const passenger = {
    Passenger_ID: ++seq.Passenger_ID,
    Users_ID: user.Users_ID,
    Name: String(name).trim(),
    ID_Number: String(idNumber).trim().toUpperCase(),
    Phone: String(phone || user.Phone || '').trim(),
    Passenger_Type: pType,
  };
  db.Passenger.push(passenger);
  return passenger;
}

// ===== 3. 車次查詢與區間座位圖 (Train_Run + Train_Stop + Seat + Seat_Assignment) =====
function computeDurationMinutes(depIso, arrIso) {
  const diffMs = new Date(arrIso).getTime() - new Date(depIso).getTime();
  return Math.max(1, Math.round(diffMs / 60000));
}

async function searchTrainRuns({
  travelDate,
  fromStationId,
  toStationId,
  seatClass = 'Standard',
  departureAfter = '00:00',
}) {
  const fromId = Number(fromStationId);
  const toId = Number(toStationId);
  if (!travelDate || !fromId || !toId) {
    throw new Error('請選擇乘車日期、起程站與到達站');
  }
  if (fromId === toId) {
    throw new Error('起程站與到達站不可相同');
  }

  ensureScheduleForDate(travelDate);

  const runsOnDate = db.Train_Run.filter(
    (r) => r.Travel_Date === travelDate && r.Run_Status === 'SCHEDULED'
  );

  const results = [];
  for (const run of runsOnDate) {
    const stops = db.Train_Stop.filter((s) => s.Run_ID === run.Run_ID).sort(
      (a, b) => a.Stop_Sequence - b.Stop_Sequence
    );
    const bStop = stops.find((s) => s.Station_ID === fromId);
    const aStop = stops.find((s) => s.Station_ID === toId);

    // 必須同方向且起站順序 < 訖站順序
    if (!bStop || !aStop || bStop.Stop_Sequence >= aStop.Stop_Sequence) continue;

    const depHHMM = bStop.Departure_Time.slice(11, 16);
    if (departureAfter && depHHMM < departureAfter) continue;

    const classSeats = db.Seat.filter(
      (s) => s.Run_ID === run.Run_ID && s.Seat_Class === seatClass
    );
    const availableSeats = classSeats.filter(
      (s) => !isSeatOccupiedInSegment(s.Seat_ID, bStop.Stop_Sequence, aStop.Stop_Sequence)
    );

    const intermediateStops = stops
      .filter(
        (s) =>
          s.Stop_Sequence >= bStop.Stop_Sequence && s.Stop_Sequence <= aStop.Stop_Sequence
      )
      .map((s) => ({
        Stop_ID: s.Stop_ID,
        Stop_Sequence: s.Stop_Sequence,
        Station_ID: s.Station_ID,
        Station_Name: getStationById(s.Station_ID)?.Station_Name,
        Arrival_Time: s.Arrival_Time.slice(11, 16),
        Departure_Time: s.Departure_Time.slice(11, 16),
      }));

    results.push({
      Run_ID: run.Run_ID,
      Train_No: run.Train_No,
      Travel_Date: run.Travel_Date,
      Run_Status: run.Run_Status,
      Car_Count: run.Car_Count,
      Service_Label: run._Service_Label || '一般車次',
      Direction: fromId < toId ? '南下' : '北上',
      Boarding_Stop_ID: bStop.Stop_ID,
      Boarding_Station_ID: fromId,
      Boarding_Station_Name: getStationById(fromId)?.Station_Name,
      Boarding_Sequence: bStop.Stop_Sequence,
      Departure_Time: bStop.Departure_Time.slice(11, 16),
      Alighting_Stop_ID: aStop.Stop_ID,
      Alighting_Station_ID: toId,
      Alighting_Station_Name: getStationById(toId)?.Station_Name,
      Alighting_Sequence: aStop.Stop_Sequence,
      Arrival_Time: aStop.Arrival_Time.slice(11, 16),
      Duration_Minutes: computeDurationMinutes(bStop.Departure_Time, aStop.Arrival_Time),
      Seat_Class: seatClass,
      Standard_Adult_Fare: calculateFare(fromId, toId, 'Standard', 'Adult'),
      Business_Adult_Fare: calculateFare(fromId, toId, 'Business', 'Adult'),
      Base_Adult_Fare: calculateFare(fromId, toId, seatClass, 'Adult'),
      Total_Seats: classSeats.length,
      Available_Seats: availableSeats.length,
      Stops: intermediateStops,
    });
  }

  results.sort((a, b) => a.Departure_Time.localeCompare(b.Departure_Time));
  return results;
}

async function getRunSeatMap({ runId, fromStationId, toStationId, seatClass = 'Standard' }) {
  const run = db.Train_Run.find((r) => r.Run_ID === Number(runId));
  if (!run) throw new Error('找不到該班次 (Run_ID)');

  const bStop = db.Train_Stop.find(
    (s) => s.Run_ID === run.Run_ID && s.Station_ID === Number(fromStationId)
  );
  const aStop = db.Train_Stop.find(
    (s) => s.Run_ID === run.Run_ID && s.Station_ID === Number(toStationId)
  );
  if (!bStop || !aStop || bStop.Stop_Sequence >= aStop.Stop_Sequence) {
    throw new Error('該班次未停靠指定起訖區間');
  }

  const seats = db.Seat.filter(
    (s) => s.Run_ID === run.Run_ID && s.Seat_Class === seatClass
  ).map((s) => ({
    Seat_ID: s.Seat_ID,
    Car_No: s.Car_No,
    Seat_No: s.Seat_No,
    Seat_Class: s.Seat_Class,
    Position: getSeatPositionType(s.Seat_No),
    Occupied: isSeatOccupiedInSegment(
      s.Seat_ID,
      bStop.Stop_Sequence,
      aStop.Stop_Sequence
    ),
  }));

  return {
    Run_ID: run.Run_ID,
    Train_No: run.Train_No,
    Travel_Date: run.Travel_Date,
    Seat_Class: seatClass,
    Boarding_Sequence: bStop.Stop_Sequence,
    Alighting_Sequence: aStop.Stop_Sequence,
    Seats: seats,
  };
}

// ===== 4. 建立訂位 (Reservation + Reservation_Detail + Seat_Assignment + Reservation_Log) =====
async function createReservation({
  usersId,
  runId,
  fromStationId,
  toStationId,
  seatClass = 'Standard',
  assignmentMode = 'AUTO', // AUTO | WINDOW | AISLE | MANUAL
  passengers = [],
}) {
  const user = db.Users.find((u) => u.Users_ID === Number(usersId));
  if (!user) throw new Error('找不到訂票會員，請先選擇或登入會員');

  const run = db.Train_Run.find((r) => r.Run_ID === Number(runId));
  if (!run) throw new Error('找不到指定班次 (Run_ID)');

  if (!Array.isArray(passengers) || passengers.length === 0) {
    throw new Error('請至少新增 1 位乘車旅客');
  }
  if (passengers.length > 10) {
    throw new Error('單筆訂位最多可預訂 10 位旅客');
  }

  const bStop = db.Train_Stop.find(
    (s) => s.Run_ID === run.Run_ID && s.Station_ID === Number(fromStationId)
  );
  const aStop = db.Train_Stop.find(
    (s) => s.Run_ID === run.Run_ID && s.Station_ID === Number(toStationId)
  );
  if (!bStop || !aStop || bStop.Stop_Sequence >= aStop.Stop_Sequence) {
    throw new Error('起訖站停靠順序無效');
  }

  // 取得此區間目前所有可用座位（Transaction 防超賣核心檢查）
  const candidateSeats = db.Seat.filter(
    (s) =>
      s.Run_ID === run.Run_ID &&
      s.Seat_Class === seatClass &&
      !isSeatOccupiedInSegment(s.Seat_ID, bStop.Stop_Sequence, aStop.Stop_Sequence)
  );

  if (candidateSeats.length < passengers.length) {
    throw new Error(
      `此區間剩餘座位不足（需求 ${passengers.length} 席，僅剩 ${candidateSeats.length} 席）`
    );
  }

  // 配位邏輯（支援 MANUAL 手動指定 Seat_ID，或 WINDOW / AISLE / AUTO 偏好）
  const chosenSeats = [];
  const usedSeatIds = new Set();

  for (const paxInput of passengers) {
    let picked = null;
    if (assignmentMode === 'MANUAL' && paxInput.seatId) {
      picked = candidateSeats.find(
        (s) => s.Seat_ID === Number(paxInput.seatId) && !usedSeatIds.has(s.Seat_ID)
      );
      if (!picked) {
        throw new Error('您選擇的座位剛被預訂或重複選取，請重新選擇座位');
      }
    } else if (assignmentMode === 'WINDOW' || assignmentMode === 'AISLE') {
      picked =
        candidateSeats.find(
          (s) =>
            !usedSeatIds.has(s.Seat_ID) && getSeatPositionType(s.Seat_No) === assignmentMode
        ) || candidateSeats.find((s) => !usedSeatIds.has(s.Seat_ID));
    } else {
      picked = candidateSeats.find((s) => !usedSeatIds.has(s.Seat_ID));
    }

    if (!picked) throw new Error('無法分配座位，請重試');
    usedSeatIds.add(picked.Seat_ID);
    chosenSeats.push(picked);
  }

  // 解析或新增 Passenger 紀錄
  const resolvedPassengers = passengers.map((p) => {
    if (p.passengerId) {
      const existing = db.Passenger.find(
        (ep) => ep.Passenger_ID === Number(p.passengerId)
      );
      if (existing) return existing;
    }
    if (!p.name || !p.idNumber) {
      throw new Error('每位乘客皆須填寫姓名與身分證字號');
    }
    const pType = PASSENGER_DISCOUNTS[p.passengerType] ? p.passengerType : 'Adult';
    const created = {
      Passenger_ID: ++seq.Passenger_ID,
      Users_ID: user.Users_ID,
      Name: String(p.name).trim(),
      ID_Number: String(p.idNumber).trim().toUpperCase(),
      Phone: String(p.phone || user.Phone || '').trim(),
      Passenger_Type: pType,
    };
    db.Passenger.push(created);
    return created;
  });

  const nowIso = new Date().toISOString();
  const expireIso = new Date(Date.now() + 30 * 60 * 1000).toISOString(); // 30 分鐘付款鎖位期限
  const resId = seq.Reservation_ID++;

  let totalAmount = 0;
  const detailRows = [];
  const assignmentRows = [];

  resolvedPassengers.forEach((pax, idx) => {
    const seat = chosenSeats[idx];
    const fare = calculateFare(fromStationId, toStationId, seatClass, pax.Passenger_Type);
    totalAmount += fare;

    const detailId = ++seq.Detail_ID;
    detailRows.push({
      Detail_ID: detailId,
      Reservation_ID: resId,
      Passenger_ID: pax.Passenger_ID,
      Run_ID: run.Run_ID,
      Boarding_Stop_ID: bStop.Stop_ID,
      Alighting_Stop_ID: aStop.Stop_ID,
      Boarding_Sequence: bStop.Stop_Sequence,
      Alighting_Sequence: aStop.Stop_Sequence,
      Fare: fare,
      Detail_Status: 'RESERVED',
    });

    assignmentRows.push({
      Assignment_ID: ++seq.Assignment_ID,
      Detail_ID: detailId,
      Seat_ID: seat.Seat_ID,
      Assignment_Mode: assignmentMode,
      Assignment_Status: 'HELD',
      Assigned_At: nowIso,
      Released_At: null,
      Hold_Expire_Time: expireIso,
    });
  });

  db.Reservation.push({
    Reservation_ID: resId,
    Users_ID: user.Users_ID,
    Reservation_Time: nowIso,
    Reservation_Status: 'PENDING_PAYMENT',
    Expire_Time: expireIso,
    Total_Amount: totalAmount,
  });
  db.Reservation_Detail.push(...detailRows);
  db.Seat_Assignment.push(...assignmentRows);
  db.Reservation_Log.push({
    Reservation_Log_ID: ++seq.Reservation_Log_ID,
    Reservation_ID: resId,
    Old_Status: 'NONE',
    New_Status: 'PENDING_PAYMENT',
    Changed_At: nowIso,
    Change_Reason: `建立訂位（共 ${detailRows.length} 張車票，鎖位 30 分鐘）`,
  });

  return getReservationById(resId);
}

// ===== 5. 查詢訂單完整 16 表關聯視圖 =====
function hydrateReservation(resRow) {
  const user = db.Users.find((u) => u.Users_ID === resRow.Users_ID);
  const details = db.Reservation_Detail.filter(
    (d) => d.Reservation_ID === resRow.Reservation_ID
  ).map((d) => {
    const pax = db.Passenger.find((p) => p.Passenger_ID === d.Passenger_ID);
    const run = db.Train_Run.find((r) => r.Run_ID === d.Run_ID);
    const bStop = db.Train_Stop.find((s) => s.Stop_ID === d.Boarding_Stop_ID);
    const aStop = db.Train_Stop.find((s) => s.Stop_ID === d.Alighting_Stop_ID);
    const bStation = bStop ? getStationById(bStop.Station_ID) : null;
    const aStation = aStop ? getStationById(aStop.Station_ID) : null;
    const sa = db.Seat_Assignment.find((a) => a.Detail_ID === d.Detail_ID);
    const seat = sa ? db.Seat.find((s) => s.Seat_ID === sa.Seat_ID) : null;
    const ticket = db.Ticket.find((t) => t.Detail_ID === d.Detail_ID) || null;
    const cancelItem =
      db.Cancellation_Item.find((ci) => ci.Detail_ID === d.Detail_ID) || null;
    const refund = cancelItem
      ? db.Refund.find((rf) => rf.Cancellation_Item_ID === cancelItem.Cancellation_Item_ID) ||
        null
      : null;

    return {
      ...d,
      Passenger_Name: pax?.Name,
      ID_Number: pax?.ID_Number,
      Passenger_Type: pax?.Passenger_Type,
      Passenger_Type_Label: PASSENGER_DISCOUNTS[pax?.Passenger_Type]?.label || pax?.Passenger_Type,
      Train_No: run?.Train_No,
      Travel_Date: run?.Travel_Date,
      Boarding_Station_Name: bStation?.Station_Name,
      Departure_Time: bStop?.Departure_Time?.slice(11, 16),
      Alighting_Station_Name: aStation?.Station_Name,
      Arrival_Time: aStop?.Arrival_Time?.slice(11, 16),
      Seat_Assignment: sa || null,
      Car_No: seat?.Car_No,
      Seat_No: seat?.Seat_No,
      Seat_Class: seat?.Seat_Class,
      Ticket: ticket,
      Cancellation_Item: cancelItem,
      Refund: refund,
    };
  });

  const payments = db.Payment.filter(
    (p) => p.Reservation_ID === resRow.Reservation_ID
  ).map((p) => ({
    ...p,
    Logs: db.Payment_Log.filter((pl) => pl.Payment_ID === p.Payment_ID),
  }));

  const cancellations = db.Cancellation.filter(
    (c) => c.Reservation_ID === resRow.Reservation_ID
  ).map((c) => ({
    ...c,
    Items: db.Cancellation_Item.filter((ci) => ci.Cancellation_ID === c.Cancellation_ID),
  }));

  const logs = db.Reservation_Log.filter(
    (l) => l.Reservation_ID === resRow.Reservation_ID
  ).sort((a, b) => new Date(a.Changed_At) - new Date(b.Changed_At));

  return {
    ...resRow,
    User_Name: user?.Name,
    User_Account: user?.Account,
    Details: details,
    Payments: payments,
    Cancellations: cancellations,
    Reservation_Logs: logs,
  };
}

async function listReservations({ usersId, reservationId, status } = {}) {
  let rows = [...db.Reservation];
  if (reservationId) {
    rows = rows.filter((r) => String(r.Reservation_ID) === String(reservationId).trim());
  }
  if (usersId) {
    rows = rows.filter((r) => r.Users_ID === Number(usersId));
  }
  if (status) {
    rows = rows.filter((r) => r.Reservation_Status === status);
  }
  rows.sort((a, b) => new Date(b.Reservation_Time) - new Date(a.Reservation_Time));
  return rows.map(hydrateReservation);
}

async function getReservationById(reservationId) {
  const row = db.Reservation.find(
    (r) => String(r.Reservation_ID) === String(reservationId).trim()
  );
  if (!row) throw new Error(`找不到訂位代號 ${reservationId}`);
  return hydrateReservation(row);
}

// ===== 6. 線上付款並開立車票 (Payment + Payment_Log + Ticket + Seat_Assignment + Reservation_Log) =====
async function payReservation(
  reservationId,
  { paymentMethod = 'CREDIT_CARD', simulateFailure = false } = {}
) {
  const resRow = db.Reservation.find(
    (r) => String(r.Reservation_ID) === String(reservationId).trim()
  );
  if (!resRow) throw new Error(`找不到訂位代號 ${reservationId}`);
  if (resRow.Reservation_Status !== 'PENDING_PAYMENT') {
    throw new Error(`此訂單目前狀態為 ${resRow.Reservation_Status}，無須重複付款`);
  }

  const nowIso = new Date().toISOString();
  const prevFailedPayments = db.Payment.filter(
    (p) => p.Reservation_ID === resRow.Reservation_ID && p.Payment_Status === 'FAILED'
  ).length;

  const payId = ++seq.Payment_ID;

  if (simulateFailure) {
    db.Payment.push({
      Payment_ID: payId,
      Reservation_ID: resRow.Reservation_ID,
      Payment_Method: paymentMethod,
      Payment_Amount: resRow.Total_Amount,
      Payment_Status: 'FAILED',
      Transaction_No: `TXN-ERR-${resRow.Reservation_ID}-${payId}`,
      Payment_Time: nowIso,
    });
    db.Payment_Log.push({
      Payment_Log_ID: ++seq.Payment_Log_ID,
      Payment_ID: payId,
      Response_Code: 'E51',
      Response_Message: '模擬發卡行授權拒絕 (Insufficient Funds / Timeout)',
      Logged_At: nowIso,
      Retry_Count: prevFailedPayments + 1,
    });
    return getReservationById(resRow.Reservation_ID);
  }

  // 付款成功：更新 Payment, Payment_Log, Reservation, Reservation_Detail, Seat_Assignment, 並核發 Ticket
  db.Payment.push({
    Payment_ID: payId,
    Reservation_ID: resRow.Reservation_ID,
    Payment_Method: paymentMethod,
    Payment_Amount: resRow.Total_Amount,
    Payment_Status: 'SUCCESS',
    Transaction_No: `TXN-${resRow.Reservation_ID}-${payId}`,
    Payment_Time: nowIso,
  });
  db.Payment_Log.push({
    Payment_Log_ID: ++seq.Payment_Log_ID,
    Payment_ID: payId,
    Response_Code: '00',
    Response_Message: `${paymentMethod} 交易授權成功`,
    Logged_At: nowIso,
    Retry_Count: prevFailedPayments,
  });

  const oldStatus = resRow.Reservation_Status;
  resRow.Reservation_Status = 'PAID';

  const activeDetails = db.Reservation_Detail.filter(
    (d) =>
      d.Reservation_ID === resRow.Reservation_ID && d.Detail_Status !== 'CANCELLED'
  );
  for (const d of activeDetails) {
    d.Detail_Status = 'TICKETED';
    const sa = db.Seat_Assignment.find((a) => a.Detail_ID === d.Detail_ID);
    if (sa) {
      sa.Assignment_Status = 'CONFIRMED';
      sa.Hold_Expire_Time = null;
    }
    db.Ticket.push({
      Ticket_ID: ++seq.Ticket_ID,
      Detail_ID: d.Detail_ID,
      QR_Code: `THSR-QR-${resRow.Reservation_ID}-${d.Detail_ID}`,
      Issue_Time: nowIso,
      Ticket_Status: 'ISSUED',
    });
  }

  db.Reservation_Log.push({
    Reservation_Log_ID: ++seq.Reservation_Log_ID,
    Reservation_ID: resRow.Reservation_ID,
    Old_Status: oldStatus,
    New_Status: 'PAID',
    Changed_At: nowIso,
    Change_Reason: `以 ${paymentMethod} 完成付款並核發 ${activeDetails.length} 張電子車票`,
  });

  return getReservationById(resRow.Reservation_ID);
}

// ===== 7. 退票與退款 (支援單張部分退票或整筆取消：Cancellation + Cancellation_Item + Refund + 釋放座位) =====
async function cancelReservation(
  reservationId,
  { detailIds = [], reason = '旅客線上申請退票' } = {}
) {
  const resRow = db.Reservation.find(
    (r) => String(r.Reservation_ID) === String(reservationId).trim()
  );
  if (!resRow) throw new Error(`找不到訂位代號 ${reservationId}`);
  if (resRow.Reservation_Status === 'CANCELLED') {
    throw new Error('此訂單已全部取消');
  }

  const allDetails = db.Reservation_Detail.filter(
    (d) => d.Reservation_ID === resRow.Reservation_ID
  );
  const cancellableDetails = allDetails.filter((d) => d.Detail_Status !== 'CANCELLED');

  const targetDetails =
    Array.isArray(detailIds) && detailIds.length > 0
      ? cancellableDetails.filter((d) => detailIds.map(Number).includes(d.Detail_ID))
      : cancellableDetails;

  if (targetDetails.length === 0) {
    throw new Error('沒有可退票的車票明細');
  }

  const nowIso = new Date().toISOString();
  const wasPaid =
    resRow.Reservation_Status === 'PAID' ||
    resRow.Reservation_Status === 'PARTIALLY_CANCELLED';
  const successPayment = db.Payment.find(
    (p) =>
      p.Reservation_ID === resRow.Reservation_ID &&
      (p.Payment_Status === 'SUCCESS' || p.Payment_Status === 'PARTIAL_REFUNDED')
  );

  const cancelId = ++seq.Cancellation_ID;
  db.Cancellation.push({
    Cancellation_ID: cancelId,
    Reservation_ID: resRow.Reservation_ID,
    Cancellation_Time: nowIso,
    Cancellation_Reason: String(reason || '旅客線上申請退票').trim(),
    Cancellation_Status: 'COMPLETED',
  });

  for (const d of targetDetails) {
    d.Detail_Status = 'CANCELLED';

    // 釋放座位 (Seat_Assignment -> RELEASED)，讓該區間座位重新可被其他旅客預訂！
    const sa = db.Seat_Assignment.find((a) => a.Detail_ID === d.Detail_ID);
    if (sa) {
      sa.Assignment_Status = 'RELEASED';
      sa.Released_At = nowIso;
      sa.Hold_Expire_Time = null;
    }

    // 作廢電子車票 (Ticket -> VOIDED)
    const ticket = db.Ticket.find((t) => t.Detail_ID === d.Detail_ID);
    if (ticket) {
      ticket.Ticket_Status = 'VOIDED';
    }

    const fee = wasPaid ? 20 : 0; // 高鐵規定已付款每張收 NT$20 退票手續費，未付款取消免手續費
    const ciId = ++seq.Cancellation_Item_ID;
    db.Cancellation_Item.push({
      Cancellation_Item_ID: ciId,
      Cancellation_ID: cancelId,
      Detail_ID: d.Detail_ID,
      Cancellation_Fee: fee,
      Item_Status: 'CANCELLED',
    });

    if (wasPaid && successPayment) {
      db.Refund.push({
        Refund_ID: ++seq.Refund_ID,
        Payment_ID: successPayment.Payment_ID,
        Cancellation_Item_ID: ciId,
        Refund_Amount: Math.max(0, d.Fare - fee),
        Refund_Status: 'COMPLETED',
        Refund_Time: nowIso,
        Refund_Transaction_No: `RFD-${resRow.Reservation_ID}-${ciId}`,
        Refund_Reason: `退還票款 NT$${d.Fare} - 手續費 NT$${fee}`,
      });
    }
  }

  const remainingActive = allDetails.filter((d) => d.Detail_Status !== 'CANCELLED');
  const oldStatus = resRow.Reservation_Status;
  resRow.Reservation_Status =
    remainingActive.length === 0 ? 'CANCELLED' : 'PARTIALLY_CANCELLED';

  if (wasPaid && successPayment) {
    successPayment.Payment_Status =
      remainingActive.length === 0 ? 'REFUNDED' : 'PARTIAL_REFUNDED';
  }

  db.Reservation_Log.push({
    Reservation_Log_ID: ++seq.Reservation_Log_ID,
    Reservation_ID: resRow.Reservation_ID,
    Old_Status: oldStatus,
    New_Status: resRow.Reservation_Status,
    Changed_At: nowIso,
    Change_Reason: `取消 ${targetDetails.length} 張車票（原因：${reason}）`,
  });

  return getReservationById(resRow.Reservation_ID);
}

// ===== 8. 營運數據統計分析 (對應課程規格書 JOIN, COUNT/SUM/AVG/MAX/MIN, GROUP BY / HAVING) =====
async function getAnalyticsSummary({ minTicketHaving = 1 } = {}) {
  const activeDetails = db.Reservation_Detail.filter(
    (d) => d.Detail_Status !== 'CANCELLED'
  );
  const ticketedDetails = db.Reservation_Detail.filter(
    (d) => d.Detail_Status === 'TICKETED'
  );

  const fares = activeDetails.map((d) => d.Fare);
  const grossTicketRevenue = ticketedDetails.reduce((acc, d) => acc + d.Fare, 0);
  const cancellationFeeRevenue = db.Cancellation_Item.reduce(
    (acc, ci) => acc + ci.Cancellation_Fee,
    0
  );
  const totalRefunded = db.Refund.reduce((acc, rf) => acc + rf.Refund_Amount, 0);

  // 聚合 1：各起程站訂票數與營收排行 (JOIN Reservation_Detail + Train_Stop + Station, GROUP BY Station)
  const stationMap = new Map();
  for (const st of db.Station) {
    stationMap.set(st.Station_ID, {
      Station_ID: st.Station_ID,
      Station_Name: st.Station_Name,
      Station_Code: st.Station_Code,
      Ticket_Count: 0,
      Total_Revenue: 0,
      Avg_Fare: 0,
    });
  }
  for (const d of activeDetails) {
    const bStop = db.Train_Stop.find((s) => s.Stop_ID === d.Boarding_Stop_ID);
    if (!bStop) continue;
    const entry = stationMap.get(bStop.Station_ID);
    if (entry) {
      entry.Ticket_Count += 1;
      entry.Total_Revenue += d.Fare;
    }
  }
  const stationStats = Array.from(stationMap.values())
    .map((s) => ({
      ...s,
      Avg_Fare: s.Ticket_Count > 0 ? Math.round(s.Total_Revenue / s.Ticket_Count) : 0,
    }))
    .filter((s) => s.Ticket_Count > 0)
    .sort((a, b) => b.Total_Revenue - a.Total_Revenue);

  // 聚合 2：熱門車次統計 (JOIN Train_Run + Reservation_Detail, GROUP BY Train_No HAVING COUNT(*) >= minTicketHaving)
  const trainMap = new Map();
  for (const d of activeDetails) {
    const run = db.Train_Run.find((r) => r.Run_ID === d.Run_ID);
    if (!run) continue;
    if (!trainMap.has(run.Train_No)) {
      trainMap.set(run.Train_No, {
        Train_No: run.Train_No,
        Active_Tickets: 0,
        Revenue: 0,
        Max_Fare: 0,
        Min_Fare: Infinity,
      });
    }
    const t = trainMap.get(run.Train_No);
    t.Active_Tickets += 1;
    t.Revenue += d.Fare;
    t.Max_Fare = Math.max(t.Max_Fare, d.Fare);
    t.Min_Fare = Math.min(t.Min_Fare, d.Fare);
  }
  const havingThreshold = Math.max(1, Number(minTicketHaving) || 1);
  const trainStats = Array.from(trainMap.values())
    .filter((t) => t.Active_Tickets >= havingThreshold)
    .map((t) => ({
      ...t,
      Min_Fare: t.Min_Fare === Infinity ? 0 : t.Min_Fare,
      Avg_Fare: Math.round(t.Revenue / t.Active_Tickets),
    }))
    .sort((a, b) => b.Active_Tickets - a.Active_Tickets || b.Revenue - a.Revenue);

  // 聚合 3：乘客票種分佈 (JOIN Reservation_Detail + Passenger, GROUP BY Passenger_Type)
  const typeMap = new Map();
  for (const d of activeDetails) {
    const pax = db.Passenger.find((p) => p.Passenger_ID === d.Passenger_ID);
    const pType = pax?.Passenger_Type || 'Adult';
    if (!typeMap.has(pType)) {
      typeMap.set(pType, {
        Passenger_Type: pType,
        Label: PASSENGER_DISCOUNTS[pType]?.label || pType,
        Count: 0,
        Revenue: 0,
      });
    }
    const row = typeMap.get(pType);
    row.Count += 1;
    row.Revenue += d.Fare;
  }

  return {
    dataMode: getDataMode(),
    kpis: {
      Total_Reservations: db.Reservation.length,
      Active_Tickets: activeDetails.length,
      Issued_QR_Tickets: db.Ticket.filter((t) => t.Ticket_Status === 'ISSUED').length,
      Paid_Revenue: grossTicketRevenue,
      Cancellation_Fee_Income: cancellationFeeRevenue,
      Total_Refunded: totalRefunded,
      Avg_Ticket_Fare: fares.length
        ? Math.round(fares.reduce((a, b) => a + b, 0) / fares.length)
        : 0,
      Max_Ticket_Fare: fares.length ? Math.max(...fares) : 0,
      Min_Ticket_Fare: fares.length ? Math.min(...fares) : 0,
    },
    stationStats,
    trainStats,
    passengerTypeStats: Array.from(typeMap.values()).sort((a, b) => b.Count - a.Count),
    sqlShowcases: [
      {
        title: '1. 多表 JOIN 車次與區間停靠查詢（5 Tables JOIN）',
        tags: ['JOIN x4', 'WHERE', 'ORDER BY'],
        sql: `SELECT r.Run_ID, r.Train_No, r.Travel_Date,
       st1.Station_Name AS Boarding_Station, ts1.Departure_Time,
       st2.Station_Name AS Alighting_Station, ts2.Arrival_Time
FROM Train_Run r
JOIN Train_Stop ts1 ON r.Run_ID = ts1.Run_ID
JOIN Station st1    ON ts1.Station_ID = st1.Station_ID
JOIN Train_Stop ts2 ON r.Run_ID = ts2.Run_ID
JOIN Station st2    ON ts2.Station_ID = st2.Station_ID
WHERE r.Travel_Date = @TravelDate
  AND st1.Station_ID = @FromStationID
  AND st2.Station_ID = @ToStationID
  AND ts1.Stop_Sequence < ts2.Stop_Sequence
ORDER BY ts1.Departure_Time;`,
      },
      {
        title: '2. 各起程站訂票營收統計（JOIN + COUNT / SUM / AVG + GROUP BY）',
        tags: ['JOIN x3', 'COUNT()', 'SUM()', 'AVG()', 'GROUP BY'],
        sql: `SELECT st.Station_Name,
       COUNT(rd.Detail_ID) AS Ticket_Count,
       SUM(rd.Fare)        AS Total_Revenue,
       AVG(rd.Fare)        AS Avg_Fare
FROM Reservation_Detail rd
JOIN Train_Stop ts ON rd.Boarding_Stop_ID = ts.Stop_ID
JOIN Station st    ON ts.Station_ID = st.Station_ID
WHERE rd.Detail_Status <> 'CANCELLED'
GROUP BY st.Station_ID, st.Station_Name
ORDER BY Total_Revenue DESC;`,
      },
      {
        title: '3. 熱門車次篩選（JOIN + COUNT / SUM / MAX / MIN + GROUP BY + HAVING）',
        tags: ['JOIN', 'MAX()', 'MIN()', 'GROUP BY', 'HAVING'],
        sql: `SELECT r.Train_No,
       COUNT(rd.Detail_ID) AS Active_Tickets,
       SUM(rd.Fare)        AS Revenue,
       MAX(rd.Fare)        AS Max_Fare,
       MIN(rd.Fare)        AS Min_Fare
FROM Train_Run r
JOIN Reservation_Detail rd ON r.Run_ID = rd.Run_ID
WHERE rd.Detail_Status <> 'CANCELLED'
GROUP BY r.Train_No
HAVING COUNT(rd.Detail_ID) >= @MinTicketHaving
ORDER BY Active_Tickets DESC, Revenue DESC;`,
      },
    ],
  };
}

module.exports = {
  getDataMode,
  PASSENGER_DISCOUNTS,
  calculateFare,
  listStations,
  listUsers,
  createOrLoginUser,
  listPassengers,
  addPassenger,
  searchTrainRuns,
  getRunSeatMap,
  createReservation,
  listReservations,
  getReservationById,
  payReservation,
  cancelReservation,
  getAnalyticsSummary,
};
