/**
 * thsrStore.js
 * 100% 對齊 docs/er-diagram/schema_diagram.drawio 的 16 張關聯式資料表 Mock 引擎
 *
 * 16 Relations:
 *  1. Station            2. Train_Run          3. Train_Stop         4. Seat
 *  5. Users              6. Passenger          7. Reservation        8. Reservation_Detail
 *  9. Seat_Assignment   10. Ticket            11. Payment           12. Payment_Log
 * 13. Cancellation      14. Cancellation_Item 15. Refund            16. Reservation_Log
 */

// 台灣高鐵 12 站（由北至南 Station_ID 1..12）
const STATIONS = [
  { Station_ID: 1, Station_Name: '南港', Station_Code: 'NAG', City: '台北市' },
  { Station_ID: 2, Station_Name: '台北', Station_Code: 'TPE', City: '台北市' },
  { Station_ID: 3, Station_Name: '板橋', Station_Code: 'BAN', City: '新北市' },
  { Station_ID: 4, Station_Name: '桃園', Station_Code: 'TAY', City: '桃園市' },
  { Station_ID: 5, Station_Name: '新竹', Station_Code: 'HSC', City: '新竹縣' },
  { Station_ID: 6, Station_Name: '苗栗', Station_Code: 'MIA', City: '苗栗縣' },
  { Station_ID: 7, Station_Name: '台中', Station_Code: 'TAC', City: '台中市' },
  { Station_ID: 8, Station_Name: '彰化', Station_Code: 'CHA', City: '彰化縣' },
  { Station_ID: 9, Station_Name: '雲林', Station_Code: 'YUN', City: '雲林縣' },
  { Station_ID: 10, Station_Name: '嘉義', Station_Code: 'CHY', City: '嘉義縣' },
  { Station_ID: 11, Station_Name: '台南', Station_Code: 'TNN', City: '台南市' },
  { Station_ID: 12, Station_Name: '左營', Station_Code: 'ZUY', City: '高雄市' },
];

// 各站距南港累計票價基準（近似真實高鐵標準車廂區間票價矩陣）
const STANDARD_FARE_MATRIX = {
  '1-2': 40, '1-3': 70, '1-4': 200, '1-5': 330, '1-6': 480, '1-7': 750, '1-8': 870, '1-9': 970, '1-10': 1120, '1-11': 1390, '1-12': 1530,
  '2-3': 40, '2-4': 160, '2-5': 290, '2-6': 430, '2-7': 700, '2-8': 820, '2-9': 930, '2-10': 1080, '2-11': 1350, '2-12': 1490,
  '3-4': 130, '3-5': 260, '3-6': 400, '3-7': 670, '3-8': 790, '3-9': 900, '3-10': 1050, '3-11': 1320, '3-12': 1460,
  '4-5': 130, '4-6': 280, '4-7': 540, '4-8': 670, '4-9': 780, '4-10': 920, '4-11': 1190, '4-12': 1330,
  '5-6': 140, '5-7': 410, '5-8': 540, '5-9': 640, '5-10': 790, '5-11': 1060, '5-12': 1200,
  '6-7': 270, '6-8': 390, '6-9': 500, '6-10': 640, '6-11': 920, '6-12': 1060,
  '7-8': 130, '7-9': 230, '7-10': 380, '7-11': 650, '7-12': 790,
  '8-9': 110, '8-10': 250, '8-11': 530, '8-12': 670,
  '9-10': 150, '9-11': 420, '9-12': 560,
  '10-11': 280, '10-12': 410,
  '11-12': 140,
};

// 票種折扣設定（對應 Passenger.Passenger_Type）
const PASSENGER_DISCOUNTS = {
  Adult: { label: '全票', rate: 1.0 },
  Student: { label: '大學生優惠 (75折)', rate: 0.75 },
  Senior: { label: '敬老票 (5折)', rate: 0.5 },
  Child: { label: '孩童票 (5折)', rate: 0.5 },
  Disabled: { label: '愛心票 (5折)', rate: 0.5 },
};

function calculateFare(stationA, stationB, seatClass = 'Standard', passengerType = 'Adult') {
  const minId = Math.min(Number(stationA), Number(stationB));
  const maxId = Math.max(Number(stationA), Number(stationB));
  if (minId === maxId) return 0;

  let base = STANDARD_FARE_MATRIX[`${minId}-${maxId}`] || (maxId - minId) * 135;
  if (seatClass === 'Business') {
    base = Math.round((base * 1.62) / 5) * 5;
  }
  const rate = PASSENGER_DISCOUNTS[passengerType]?.rate ?? 1.0;
  // 商務車廂優待票通常以標準全票或商務折算，此處以車廂票價乘以折扣取 5 元整數倍
  return Math.round((base * rate) / 5) * 5;
}

// 班次時刻範本（每日皆可自動展開成 Train_Run + Train_Stop + Seat）
const TRAIN_TEMPLATES = [
  // 南下（奇數車次）
  {
    Train_No: '0105',
    label: '直達車',
    stops: [
      { Station_ID: 1, arr: '07:20', dep: '07:20' },
      { Station_ID: 2, arr: '07:28', dep: '07:31' },
      { Station_ID: 3, arr: '07:39', dep: '07:41' },
      { Station_ID: 7, arr: '08:22', dep: '08:25' },
      { Station_ID: 12, arr: '09:10', dep: '09:10' },
    ],
  },
  {
    Train_No: '0613',
    label: '跳蛙式',
    stops: [
      { Station_ID: 1, arr: '08:35', dep: '08:35' },
      { Station_ID: 2, arr: '08:43', dep: '08:46' },
      { Station_ID: 3, arr: '08:54', dep: '08:56' },
      { Station_ID: 4, arr: '09:10', dep: '09:12' },
      { Station_ID: 5, arr: '09:24', dep: '09:26' },
      { Station_ID: 7, arr: '09:51', dep: '09:54' },
      { Station_ID: 10, arr: '10:19', dep: '10:21' },
      { Station_ID: 11, arr: '10:39', dep: '10:41' },
      { Station_ID: 12, arr: '10:55', dep: '10:55' },
    ],
  },
  {
    Train_No: '0821',
    label: '站站停',
    stops: [
      { Station_ID: 1, arr: '11:00', dep: '11:00' },
      { Station_ID: 2, arr: '11:08', dep: '11:11' },
      { Station_ID: 3, arr: '11:19', dep: '11:21' },
      { Station_ID: 4, arr: '11:35', dep: '11:37' },
      { Station_ID: 5, arr: '11:50', dep: '11:52' },
      { Station_ID: 6, arr: '12:04', dep: '12:06' },
      { Station_ID: 7, arr: '12:25', dep: '12:28' },
      { Station_ID: 8, arr: '12:40', dep: '12:42' },
      { Station_ID: 9, arr: '12:53', dep: '12:55' },
      { Station_ID: 10, arr: '13:09', dep: '13:11' },
      { Station_ID: 11, arr: '13:29', dep: '13:31' },
      { Station_ID: 12, arr: '13:45', dep: '13:45' },
    ],
  },
  {
    Train_No: '0133',
    label: '直達車',
    stops: [
      { Station_ID: 1, arr: '14:20', dep: '14:20' },
      { Station_ID: 2, arr: '14:28', dep: '14:31' },
      { Station_ID: 3, arr: '14:39', dep: '14:41' },
      { Station_ID: 7, arr: '15:22', dep: '15:25' },
      { Station_ID: 11, arr: '16:05', dep: '16:07' },
      { Station_ID: 12, arr: '16:20', dep: '16:20' },
    ],
  },
  {
    Train_No: '0675',
    label: '跳蛙式',
    stops: [
      { Station_ID: 1, arr: '18:35', dep: '18:35' },
      { Station_ID: 2, arr: '18:43', dep: '18:46' },
      { Station_ID: 3, arr: '18:54', dep: '18:56' },
      { Station_ID: 4, arr: '19:10', dep: '19:12' },
      { Station_ID: 5, arr: '19:24', dep: '19:26' },
      { Station_ID: 7, arr: '19:51', dep: '19:54' },
      { Station_ID: 10, arr: '20:19', dep: '20:21' },
      { Station_ID: 11, arr: '20:39', dep: '20:41' },
      { Station_ID: 12, arr: '20:55', dep: '20:55' },
    ],
  },
  // 北上（偶數車次）
  {
    Train_No: '0108',
    label: '直達車',
    stops: [
      { Station_ID: 12, arr: '07:55', dep: '07:55' },
      { Station_ID: 7, arr: '08:40', dep: '08:43' },
      { Station_ID: 3, arr: '09:24', dep: '09:26' },
      { Station_ID: 2, arr: '09:34', dep: '09:37' },
      { Station_ID: 1, arr: '09:45', dep: '09:45' },
    ],
  },
  {
    Train_No: '0624',
    label: '跳蛙式',
    stops: [
      { Station_ID: 12, arr: '10:20', dep: '10:20' },
      { Station_ID: 11, arr: '10:33', dep: '10:35' },
      { Station_ID: 10, arr: '10:53', dep: '10:55' },
      { Station_ID: 7, arr: '11:21', dep: '11:24' },
      { Station_ID: 5, arr: '11:49', dep: '11:51' },
      { Station_ID: 4, arr: '12:03', dep: '12:05' },
      { Station_ID: 3, arr: '12:19', dep: '12:21' },
      { Station_ID: 2, arr: '12:29', dep: '12:32' },
      { Station_ID: 1, arr: '12:40', dep: '12:40' },
    ],
  },
  {
    Train_No: '0836',
    label: '站站停',
    stops: [
      { Station_ID: 12, arr: '13:15', dep: '13:15' },
      { Station_ID: 11, arr: '13:28', dep: '13:30' },
      { Station_ID: 10, arr: '13:48', dep: '13:50' },
      { Station_ID: 9, arr: '14:04', dep: '14:06' },
      { Station_ID: 8, arr: '14:17', dep: '14:19' },
      { Station_ID: 7, arr: '14:31', dep: '14:34' },
      { Station_ID: 6, arr: '14:53', dep: '14:55' },
      { Station_ID: 5, arr: '15:07', dep: '15:09' },
      { Station_ID: 4, arr: '15:22', dep: '15:24' },
      { Station_ID: 3, arr: '15:38', dep: '15:40' },
      { Station_ID: 2, arr: '15:48', dep: '15:51' },
      { Station_ID: 1, arr: '16:00', dep: '16:00' },
    ],
  },
  {
    Train_No: '0672',
    label: '跳蛙式',
    stops: [
      { Station_ID: 12, arr: '17:50', dep: '17:50' },
      { Station_ID: 11, arr: '18:03', dep: '18:05' },
      { Station_ID: 10, arr: '18:23', dep: '18:25' },
      { Station_ID: 7, arr: '18:51', dep: '18:54' },
      { Station_ID: 5, arr: '19:19', dep: '19:21' },
      { Station_ID: 4, arr: '19:33', dep: '19:35' },
      { Station_ID: 3, arr: '19:49', dep: '19:51' },
      { Station_ID: 2, arr: '19:59', dep: '20:02' },
      { Station_ID: 1, arr: '20:10', dep: '20:10' },
    ],
  },
];

// 記憶體關聯式資料表（結構 100% 對齊 16 張表）
const db = {
  Station: [...STATIONS],
  Train_Run: [],
  Train_Stop: [],
  Seat: [],
  Users: [],
  Passenger: [],
  Reservation: [],
  Reservation_Detail: [],
  Seat_Assignment: [],
  Ticket: [],
  Payment: [],
  Payment_Log: [],
  Cancellation: [],
  Cancellation_Item: [],
  Refund: [],
  Reservation_Log: [],
};

const seq = {
  Run_ID: 100,
  Stop_ID: 1000,
  Seat_ID: 5000,
  Users_ID: 1,
  Passenger_ID: 10,
  Reservation_ID: 20260001,
  Detail_ID: 300,
  Assignment_ID: 400,
  Ticket_ID: 500,
  Payment_ID: 600,
  Payment_Log_ID: 700,
  Cancellation_ID: 800,
  Cancellation_Item_ID: 900,
  Refund_ID: 950,
  Reservation_Log_ID: 1100,
};

const generatedDates = new Set();

function formatDateStr(dateObj) {
  const y = dateObj.getFullYear();
  const m = String(dateObj.getMonth() + 1).padStart(2, '0');
  const d = String(dateObj.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/**
 * 確保指定乘車日期已產生對應的 Train_Run, Train_Stop, Seat
 * 每班車建立精簡且真實的代表車廂座位以便選位視覺化與防超賣展示：
 *  - 標準車廂 (Standard): 第 1 車、第 2 車，每車 4 排 x 4 座 (A靠窗, C走道, D走道, E靠窗) = 32 席
 *  - 商務車廂 (Business): 第 6 車，4 排 x 4 座 (A靠窗, C走道, D走道, E靠窗) = 16 席
 */
function ensureScheduleForDate(travelDate) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(travelDate)) return;
  if (generatedDates.has(travelDate)) return;
  generatedDates.add(travelDate);

  for (const tpl of TRAIN_TEMPLATES) {
    const runId = ++seq.Run_ID;
    db.Train_Run.push({
      Run_ID: runId,
      Train_No: tpl.Train_No,
      Travel_Date: travelDate,
      Run_Status: 'SCHEDULED',
      Car_Count: 12,
      _Service_Label: tpl.label,
    });

    tpl.stops.forEach((st, idx) => {
      db.Train_Stop.push({
        Stop_ID: ++seq.Stop_ID,
        Run_ID: runId,
        Station_ID: st.Station_ID,
        Stop_Sequence: idx + 1,
        Arrival_Time: `${travelDate}T${st.arr}:00`,
        Departure_Time: `${travelDate}T${st.dep}:00`,
      });
    });

    // 標準車廂：第 1, 2 車
    for (const carNo of [1, 2]) {
      for (let row = 1; row <= 4; row++) {
        for (const col of ['A', 'C', 'D', 'E']) {
          db.Seat.push({
            Seat_ID: ++seq.Seat_ID,
            Run_ID: runId,
            Car_No: carNo,
            Seat_No: `${row}${col}`,
            Seat_Class: 'Standard',
          });
        }
      }
    }

    // 商務車廂：第 6 車
    for (let row = 1; row <= 4; row++) {
      for (const col of ['A', 'C', 'D', 'E']) {
        db.Seat.push({
          Seat_ID: ++seq.Seat_ID,
          Run_ID: runId,
          Car_No: 6,
          Seat_No: `${row}${col}`,
          Seat_Class: 'Business',
        });
      }
    }
  }
}

function getSeatPositionType(seatNo) {
  const letter = String(seatNo).slice(-1).toUpperCase();
  if (letter === 'A' || letter === 'E') return 'WINDOW';
  if (letter === 'C' || letter === 'D') return 'AISLE';
  return 'MIDDLE';
}

/**
 * 區間重疊檢查：判斷某座位在 [boardingSeq, alightingSeq) 是否已被佔用
 */
function isSeatOccupiedInSegment(seatId, boardingSeq, alightingSeq) {
  const activeAssignments = db.Seat_Assignment.filter(
    (sa) =>
      sa.Seat_ID === seatId &&
      (sa.Assignment_Status === 'HELD' || sa.Assignment_Status === 'CONFIRMED')
  );

  for (const sa of activeAssignments) {
    const detail = db.Reservation_Detail.find((d) => d.Detail_ID === sa.Detail_ID);
    if (!detail || detail.Detail_Status === 'CANCELLED') continue;
    // 區間重疊公式: max(start1, start2) < min(end1, end2)
    if (
      detail.Boarding_Sequence < alightingSeq &&
      boardingSeq < detail.Alighting_Sequence
    ) {
      return true;
    }
  }
  return false;
}

// 初始化預設會員、常用乘客與 4 筆示範訂單（讓訂單管理與營運統計一打開就有豐富真實資料）
function seedInitialData() {
  const now = new Date();
  const today = formatDateStr(now);
  const tomorrowObj = new Date(now.getTime() + 86400000);
  const tomorrow = formatDateStr(tomorrowObj);

  ensureScheduleForDate(today);
  ensureScheduleForDate(tomorrow);

  // 1. Users
  const user1 = {
    Users_ID: seq.Users_ID++,
    Account: 'fju_student',
    Password: 'hashed_demo_password',
    Name: '王小明',
    Email: 'xiaoming@mail.fju.edu.tw',
    Phone: '0912-345-678',
    Created_At: '2026-11-15T09:00:00Z',
    Account_Status: 'ACTIVE',
  };
  const user2 = {
    Users_ID: seq.Users_ID++,
    Account: 'mei_lin',
    Password: 'hashed_demo_password',
    Name: '林美玲',
    Email: 'meiling@example.com',
    Phone: '0928-888-168',
    Created_At: '2026-11-20T14:30:00Z',
    Account_Status: 'ACTIVE',
  };
  const user3 = {
    Users_ID: seq.Users_ID++,
    Account: 'chen_business',
    Password: 'hashed_demo_password',
    Name: '陳志豪',
    Email: 'zhihao.chen@example.com',
    Phone: '0933-777-999',
    Created_At: '2026-12-01T10:15:00Z',
    Account_Status: 'ACTIVE',
  };
  db.Users.push(user1, user2, user3);

  // 2. Passenger
  const p1 = {
    Passenger_ID: ++seq.Passenger_ID,
    Users_ID: user1.Users_ID,
    Name: '王小明',
    ID_Number: 'A123456789',
    Phone: '0912-345-678',
    Passenger_Type: 'Student',
  };
  const p2 = {
    Passenger_ID: ++seq.Passenger_ID,
    Users_ID: user1.Users_ID,
    Name: '王爺爺',
    ID_Number: 'A102345678',
    Phone: '0911-222-333',
    Passenger_Type: 'Senior',
  };
  const p3 = {
    Passenger_ID: ++seq.Passenger_ID,
    Users_ID: user2.Users_ID,
    Name: '林美玲',
    ID_Number: 'F223456789',
    Phone: '0928-888-168',
    Passenger_Type: 'Adult',
  };
  const p4 = {
    Passenger_ID: ++seq.Passenger_ID,
    Users_ID: user2.Users_ID,
    Name: '林小寶',
    ID_Number: 'F135678901',
    Phone: '0928-888-168',
    Passenger_Type: 'Child',
  };
  const p5 = {
    Passenger_ID: ++seq.Passenger_ID,
    Users_ID: user3.Users_ID,
    Name: '陳志豪',
    ID_Number: 'H124567890',
    Phone: '0933-777-999',
    Passenger_Type: 'Adult',
  };
  db.Passenger.push(p1, p2, p3, p4, p5);

  // 找明日 0105 (台北 -> 左營), 0613 (板橋 -> 台中), 0624 (左營 -> 台北) 來建示範訂單
  const run0105 = db.Train_Run.find((r) => r.Travel_Date === tomorrow && r.Train_No === '0105');
  const run0613 = db.Train_Run.find((r) => r.Travel_Date === tomorrow && r.Train_No === '0613');
  const run0624 = db.Train_Run.find((r) => r.Travel_Date === tomorrow && r.Train_No === '0624');

  // 示範訂單 1：王小明 + 王爺爺（台北 -> 左營，已付款並核發 QR Code 電子票）
  if (run0105) {
    const bStop = db.Train_Stop.find((s) => s.Run_ID === run0105.Run_ID && s.Station_ID === 2);
    const aStop = db.Train_Stop.find((s) => s.Run_ID === run0105.Run_ID && s.Station_ID === 12);
    const seats = db.Seat.filter((s) => s.Run_ID === run0105.Run_ID && s.Seat_Class === 'Standard');
    const fare1 = calculateFare(2, 12, 'Standard', 'Student');
    const fare2 = calculateFare(2, 12, 'Standard', 'Senior');
    const resId = seq.Reservation_ID++;
    const bookedAt = new Date(now.getTime() - 7200000).toISOString();

    db.Reservation.push({
      Reservation_ID: resId,
      Users_ID: user1.Users_ID,
      Reservation_Time: bookedAt,
      Reservation_Status: 'PAID',
      Expire_Time: new Date(now.getTime() + 86400000).toISOString(),
      Total_Amount: fare1 + fare2,
    });

    const d1 = ++seq.Detail_ID;
    const d2 = ++seq.Detail_ID;
    db.Reservation_Detail.push(
      {
        Detail_ID: d1,
        Reservation_ID: resId,
        Passenger_ID: p1.Passenger_ID,
        Run_ID: run0105.Run_ID,
        Boarding_Stop_ID: bStop.Stop_ID,
        Alighting_Stop_ID: aStop.Stop_ID,
        Boarding_Sequence: bStop.Stop_Sequence,
        Alighting_Sequence: aStop.Stop_Sequence,
        Fare: fare1,
        Detail_Status: 'TICKETED',
      },
      {
        Detail_ID: d2,
        Reservation_ID: resId,
        Passenger_ID: p2.Passenger_ID,
        Run_ID: run0105.Run_ID,
        Boarding_Stop_ID: bStop.Stop_ID,
        Alighting_Stop_ID: aStop.Stop_ID,
        Boarding_Sequence: bStop.Stop_Sequence,
        Alighting_Sequence: aStop.Stop_Sequence,
        Fare: fare2,
        Detail_Status: 'TICKETED',
      }
    );

    db.Seat_Assignment.push(
      {
        Assignment_ID: ++seq.Assignment_ID,
        Detail_ID: d1,
        Seat_ID: seats[0].Seat_ID,
        Assignment_Mode: 'WINDOW',
        Assignment_Status: 'CONFIRMED',
        Assigned_At: bookedAt,
        Released_At: null,
        Hold_Expire_Time: null,
      },
      {
        Assignment_ID: ++seq.Assignment_ID,
        Detail_ID: d2,
        Seat_ID: seats[1].Seat_ID,
        Assignment_Mode: 'AISLE',
        Assignment_Status: 'CONFIRMED',
        Assigned_At: bookedAt,
        Released_At: null,
        Hold_Expire_Time: null,
      }
    );

    const payId = ++seq.Payment_ID;
    const paidAt = new Date(now.getTime() - 6800000).toISOString();
    db.Payment.push({
      Payment_ID: payId,
      Reservation_ID: resId,
      Payment_Method: 'CREDIT_CARD',
      Payment_Amount: fare1 + fare2,
      Payment_Status: 'SUCCESS',
      Transaction_No: `TXN-${resId}-01`,
      Payment_Time: paidAt,
    });
    db.Payment_Log.push({
      Payment_Log_ID: ++seq.Payment_Log_ID,
      Payment_ID: payId,
      Response_Code: '00',
      Response_Message: '信用卡授權成功 (Approved)',
      Logged_At: paidAt,
      Retry_Count: 0,
    });

    db.Ticket.push(
      {
        Ticket_ID: ++seq.Ticket_ID,
        Detail_ID: d1,
        QR_Code: `THSR-QR-${resId}-${d1}`,
        Issue_Time: paidAt,
        Ticket_Status: 'ISSUED',
      },
      {
        Ticket_ID: ++seq.Ticket_ID,
        Detail_ID: d2,
        QR_Code: `THSR-QR-${resId}-${d2}`,
        Issue_Time: paidAt,
        Ticket_Status: 'ISSUED',
      }
    );

    db.Reservation_Log.push(
      {
        Reservation_Log_ID: ++seq.Reservation_Log_ID,
        Reservation_ID: resId,
        Old_Status: 'NONE',
        New_Status: 'PENDING_PAYMENT',
        Changed_At: bookedAt,
        Change_Reason: '建立新訂位並鎖定座位',
      },
      {
        Reservation_Log_ID: ++seq.Reservation_Log_ID,
        Reservation_ID: resId,
        Old_Status: 'PENDING_PAYMENT',
        New_Status: 'PAID',
        Changed_At: paidAt,
        Change_Reason: '完成線上付款並開立電子車票',
      }
    );
  }

  // 示範訂單 2：王小明（板橋 -> 台中，待付款 PENDING_PAYMENT，方便一鍵測試付款流程！）
  if (run0613) {
    const bStop = db.Train_Stop.find((s) => s.Run_ID === run0613.Run_ID && s.Station_ID === 3);
    const aStop = db.Train_Stop.find((s) => s.Run_ID === run0613.Run_ID && s.Station_ID === 7);
    const seats = db.Seat.filter((s) => s.Run_ID === run0613.Run_ID && s.Seat_Class === 'Standard');
    const fare = calculateFare(3, 7, 'Standard', 'Student');
    const resId = seq.Reservation_ID++;
    const bookedAt = new Date(now.getTime() - 1800000).toISOString();
    const expireAt = new Date(now.getTime() + 7200000).toISOString();

    db.Reservation.push({
      Reservation_ID: resId,
      Users_ID: user1.Users_ID,
      Reservation_Time: bookedAt,
      Reservation_Status: 'PENDING_PAYMENT',
      Expire_Time: expireAt,
      Total_Amount: fare,
    });

    const d1 = ++seq.Detail_ID;
    db.Reservation_Detail.push({
      Detail_ID: d1,
      Reservation_ID: resId,
      Passenger_ID: p1.Passenger_ID,
      Run_ID: run0613.Run_ID,
      Boarding_Stop_ID: bStop.Stop_ID,
      Alighting_Stop_ID: aStop.Stop_ID,
      Boarding_Sequence: bStop.Stop_Sequence,
      Alighting_Sequence: aStop.Stop_Sequence,
      Fare: fare,
      Detail_Status: 'RESERVED',
    });

    db.Seat_Assignment.push({
      Assignment_ID: ++seq.Assignment_ID,
      Detail_ID: d1,
      Seat_ID: seats[2].Seat_ID,
      Assignment_Mode: 'AUTO',
      Assignment_Status: 'HELD',
      Assigned_At: bookedAt,
      Released_At: null,
      Hold_Expire_Time: expireAt,
    });

    db.Reservation_Log.push({
      Reservation_Log_ID: ++seq.Reservation_Log_ID,
      Reservation_ID: resId,
      Old_Status: 'NONE',
      New_Status: 'PENDING_PAYMENT',
      Changed_At: bookedAt,
      Change_Reason: '建立新訂位（等待旅客付款）',
    });
  }

  // 示範訂單 3：林美玲 + 林小寶（左營 -> 台北，已付款後辦理林小寶單張部分退票 PARTIALLY_CANCELLED）
  if (run0624) {
    const bStop = db.Train_Stop.find((s) => s.Run_ID === run0624.Run_ID && s.Station_ID === 12);
    const aStop = db.Train_Stop.find((s) => s.Run_ID === run0624.Run_ID && s.Station_ID === 2);
    const seats = db.Seat.filter((s) => s.Run_ID === run0624.Run_ID && s.Seat_Class === 'Standard');
    const fareAdult = calculateFare(12, 2, 'Standard', 'Adult');
    const fareChild = calculateFare(12, 2, 'Standard', 'Child');
    const resId = seq.Reservation_ID++;
    const bookedAt = new Date(now.getTime() - 14400000).toISOString();
    const paidAt = new Date(now.getTime() - 13800000).toISOString();
    const cancelAt = new Date(now.getTime() - 3600000).toISOString();

    db.Reservation.push({
      Reservation_ID: resId,
      Users_ID: user2.Users_ID,
      Reservation_Time: bookedAt,
      Reservation_Status: 'PARTIALLY_CANCELLED',
      Expire_Time: new Date(now.getTime() + 86400000).toISOString(),
      Total_Amount: fareAdult + fareChild,
    });

    const d1 = ++seq.Detail_ID;
    const d2 = ++seq.Detail_ID;
    db.Reservation_Detail.push(
      {
        Detail_ID: d1,
        Reservation_ID: resId,
        Passenger_ID: p3.Passenger_ID,
        Run_ID: run0624.Run_ID,
        Boarding_Stop_ID: bStop.Stop_ID,
        Alighting_Stop_ID: aStop.Stop_ID,
        Boarding_Sequence: bStop.Stop_Sequence,
        Alighting_Sequence: aStop.Stop_Sequence,
        Fare: fareAdult,
        Detail_Status: 'TICKETED',
      },
      {
        Detail_ID: d2,
        Reservation_ID: resId,
        Passenger_ID: p4.Passenger_ID,
        Run_ID: run0624.Run_ID,
        Boarding_Stop_ID: bStop.Stop_ID,
        Alighting_Stop_ID: aStop.Stop_ID,
        Boarding_Sequence: bStop.Stop_Sequence,
        Alighting_Sequence: aStop.Stop_Sequence,
        Fare: fareChild,
        Detail_Status: 'CANCELLED',
      }
    );

    db.Seat_Assignment.push(
      {
        Assignment_ID: ++seq.Assignment_ID,
        Detail_ID: d1,
        Seat_ID: seats[4].Seat_ID,
        Assignment_Mode: 'WINDOW',
        Assignment_Status: 'CONFIRMED',
        Assigned_At: bookedAt,
        Released_At: null,
        Hold_Expire_Time: null,
      },
      {
        Assignment_ID: ++seq.Assignment_ID,
        Detail_ID: d2,
        Seat_ID: seats[5].Seat_ID,
        Assignment_Mode: 'AISLE',
        Assignment_Status: 'RELEASED',
        Assigned_At: bookedAt,
        Released_At: cancelAt,
        Hold_Expire_Time: null,
      }
    );

    const payId = ++seq.Payment_ID;
    db.Payment.push({
      Payment_ID: payId,
      Reservation_ID: resId,
      Payment_Method: 'LINE_PAY',
      Payment_Amount: fareAdult + fareChild,
      Payment_Status: 'PARTIAL_REFUNDED',
      Transaction_No: `TXN-${resId}-LP`,
      Payment_Time: paidAt,
    });
    db.Payment_Log.push({
      Payment_Log_ID: ++seq.Payment_Log_ID,
      Payment_ID: payId,
      Response_Code: '00',
      Response_Message: 'LINE Pay 扣款成功',
      Logged_At: paidAt,
      Retry_Count: 0,
    });

    db.Ticket.push(
      {
        Ticket_ID: ++seq.Ticket_ID,
        Detail_ID: d1,
        QR_Code: `THSR-QR-${resId}-${d1}`,
        Issue_Time: paidAt,
        Ticket_Status: 'ISSUED',
      },
      {
        Ticket_ID: ++seq.Ticket_ID,
        Detail_ID: d2,
        QR_Code: `THSR-QR-${resId}-${d2}`,
        Issue_Time: paidAt,
        Ticket_Status: 'VOIDED',
      }
    );

    const cancelId = ++seq.Cancellation_ID;
    const cancelItemId = ++seq.Cancellation_Item_ID;
    db.Cancellation.push({
      Cancellation_ID: cancelId,
      Reservation_ID: resId,
      Cancellation_Time: cancelAt,
      Cancellation_Reason: '孩童行程變更單張退票',
      Cancellation_Status: 'COMPLETED',
    });
    db.Cancellation_Item.push({
      Cancellation_Item_ID: cancelItemId,
      Cancellation_ID: cancelId,
      Detail_ID: d2,
      Cancellation_Fee: 20,
      Item_Status: 'CANCELLED',
    });
    db.Refund.push({
      Refund_ID: ++seq.Refund_ID,
      Payment_ID: payId,
      Cancellation_Item_ID: cancelItemId,
      Refund_Amount: Math.max(0, fareChild - 20),
      Refund_Status: 'COMPLETED',
      Refund_Time: cancelAt,
      Refund_Transaction_No: `RFD-${resId}-01`,
      Refund_Reason: '退還票款（扣除手續費 NT$20）',
    });

    db.Reservation_Log.push(
      {
        Reservation_Log_ID: ++seq.Reservation_Log_ID,
        Reservation_ID: resId,
        Old_Status: 'NONE',
        New_Status: 'PENDING_PAYMENT',
        Changed_At: bookedAt,
        Change_Reason: '建立新訂位',
      },
      {
        Reservation_Log_ID: ++seq.Reservation_Log_ID,
        Reservation_ID: resId,
        Old_Status: 'PENDING_PAYMENT',
        New_Status: 'PAID',
        Changed_At: paidAt,
        Change_Reason: 'LINE Pay 付款完成',
      },
      {
        Reservation_Log_ID: ++seq.Reservation_Log_ID,
        Reservation_ID: resId,
        Old_Status: 'PAID',
        New_Status: 'PARTIALLY_CANCELLED',
        Changed_At: cancelAt,
        Change_Reason: '辦理部分車票退票並完成退款',
      }
    );
  }

  // 示範訂單 4：陳志豪（台北 -> 台中 商務車廂，已付款）
  if (run0105) {
    const bStop = db.Train_Stop.find((s) => s.Run_ID === run0105.Run_ID && s.Station_ID === 2);
    const aStop = db.Train_Stop.find((s) => s.Run_ID === run0105.Run_ID && s.Station_ID === 7);
    const bizSeats = db.Seat.filter((s) => s.Run_ID === run0105.Run_ID && s.Seat_Class === 'Business');
    const fare = calculateFare(2, 7, 'Business', 'Adult');
    const resId = seq.Reservation_ID++;
    const bookedAt = new Date(now.getTime() - 10800000).toISOString();
    const paidAt = new Date(now.getTime() - 10500000).toISOString();

    db.Reservation.push({
      Reservation_ID: resId,
      Users_ID: user3.Users_ID,
      Reservation_Time: bookedAt,
      Reservation_Status: 'PAID',
      Expire_Time: new Date(now.getTime() + 86400000).toISOString(),
      Total_Amount: fare,
    });

    const d1 = ++seq.Detail_ID;
    db.Reservation_Detail.push({
      Detail_ID: d1,
      Reservation_ID: resId,
      Passenger_ID: p5.Passenger_ID,
      Run_ID: run0105.Run_ID,
      Boarding_Stop_ID: bStop.Stop_ID,
      Alighting_Stop_ID: aStop.Stop_ID,
      Boarding_Sequence: bStop.Stop_Sequence,
      Alighting_Sequence: aStop.Stop_Sequence,
      Fare: fare,
      Detail_Status: 'TICKETED',
    });

    db.Seat_Assignment.push({
      Assignment_ID: ++seq.Assignment_ID,
      Detail_ID: d1,
      Seat_ID: bizSeats[0].Seat_ID,
      Assignment_Mode: 'MANUAL',
      Assignment_Status: 'CONFIRMED',
      Assigned_At: bookedAt,
      Released_At: null,
      Hold_Expire_Time: null,
    });

    const payId = ++seq.Payment_ID;
    db.Payment.push({
      Payment_ID: payId,
      Reservation_ID: resId,
      Payment_Method: 'APPLE_PAY',
      Payment_Amount: fare,
      Payment_Status: 'SUCCESS',
      Transaction_No: `TXN-${resId}-AP`,
      Payment_Time: paidAt,
    });
    db.Payment_Log.push({
      Payment_Log_ID: ++seq.Payment_Log_ID,
      Payment_ID: payId,
      Response_Code: '00',
      Response_Message: 'Apple Pay 交易授權成功',
      Logged_At: paidAt,
      Retry_Count: 0,
    });
    db.Ticket.push({
      Ticket_ID: ++seq.Ticket_ID,
      Detail_ID: d1,
      QR_Code: `THSR-QR-${resId}-${d1}`,
      Issue_Time: paidAt,
      Ticket_Status: 'ISSUED',
    });
    db.Reservation_Log.push(
      {
        Reservation_Log_ID: ++seq.Reservation_Log_ID,
        Reservation_ID: resId,
        Old_Status: 'NONE',
        New_Status: 'PENDING_PAYMENT',
        Changed_At: bookedAt,
        Change_Reason: '建立商務車廂訂位',
      },
      {
        Reservation_Log_ID: ++seq.Reservation_Log_ID,
        Reservation_ID: resId,
        Old_Status: 'PENDING_PAYMENT',
        New_Status: 'PAID',
        Changed_At: paidAt,
        Change_Reason: 'Apple Pay 付款完成',
      }
    );
  }
}

seedInitialData();

module.exports = {
  db,
  seq,
  PASSENGER_DISCOUNTS,
  calculateFare,
  ensureScheduleForDate,
  getSeatPositionType,
  isSeatOccupiedInSegment,
};
