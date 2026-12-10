/**
 * aiBookingAgent.js
 * 高鐵 AI 智慧客服「查班次 + 自動訂票 + 查詢個人訂單」語意解析與資料庫執行引擎
 * 支援單輪與多輪對話上下文記憶，並透過 thsrService 讀寫真實 Azure SQL Database。
 */

const thsrService = require('./thsrService');

const STATION_ALIASES = [
  { id: 1, names: ['南港'] },
  { id: 2, names: ['台北', '臺北'] },
  { id: 3, names: ['板橋'] },
  { id: 4, names: ['桃園'] },
  { id: 5, names: ['新竹'] },
  { id: 6, names: ['苗栗'] },
  { id: 7, names: ['台中', '臺中'] },
  { id: 8, names: ['彰化'] },
  { id: 9, names: ['雲林'] },
  { id: 10, names: ['嘉義'] },
  { id: 11, names: ['台南', '臺南'] },
  { id: 12, names: ['左營', '高雄'] },
];

const CN_NUM_MAP = {
  一: 1, 壹: 1,
  二: 2, 兩: 2, 貳: 2,
  三: 3, 參: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9,
  十: 10,
};

function parseChineseOrDigitNumber(raw) {
  if (!raw) return null;
  const s = String(raw).trim();
  if (/^\d+$/.test(s)) return Number(s);
  if (CN_NUM_MAP[s] !== undefined) return CN_NUM_MAP[s];
  return null;
}

function getStationName(stationId) {
  const hit = STATION_ALIASES.find((s) => s.id === Number(stationId));
  return hit ? hit.names[0] : '';
}

/**
 * 從文字中擷取起程站與到達站
 */
function extractStations(text) {
  const src = String(text || '');
  const found = [];

  for (const st of STATION_ALIASES) {
    let bestIdx = Infinity;
    for (const alias of st.names) {
      const idx = src.indexOf(alias);
      if (idx !== -1 && idx < bestIdx) bestIdx = idx;
    }
    if (bestIdx !== Infinity) {
      found.push({ id: st.id, idx: bestIdx });
    }
  }

  found.sort((a, b) => a.idx - b.idx);
  if (found.length >= 2) {
    return { fromStationId: found[0].id, toStationId: found[1].id };
  }
  return { fromStationId: null, toStationId: null };
}

/**
 * 從文字中擷取乘車日期（支援 YYYY-MM-DD, MM/DD, M月D日/號, 今天/明天/後天）
 */
function extractDate(text, referenceYear = 2026) {
  const src = String(text || '');

  const isoMatch = src.match(/(20\d{2})[-/.](\d{1,2})[-/.](\d{1,2})/);
  if (isoMatch) {
    const y = isoMatch[1];
    const m = isoMatch[2].padStart(2, '0');
    const d = isoMatch[3].padStart(2, '0');
    return `${y}-${m}-${d}`;
  }

  const mdCnMatch = src.match(/(\d{1,2})\s*月\s*(\d{1,2})\s*[日號]?/);
  if (mdCnMatch) {
    const m = mdCnMatch[1].padStart(2, '0');
    const d = mdCnMatch[2].padStart(2, '0');
    return `${referenceYear}-${m}-${d}`;
  }

  const mdSlashMatch = src.match(/(?:^|[^\d])(\d{1,2})\/(\d{1,2})(?:[^\d]|$)/);
  if (mdSlashMatch) {
    const m = Number(mdSlashMatch[1]);
    const d = Number(mdSlashMatch[2]);
    if (m >= 1 && m <= 12 && d >= 1 && d <= 31) {
      return `${referenceYear}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    }
  }

  const now = new Date();
  const fmt = (dt) => {
    const y = dt.getFullYear();
    const m = String(dt.getMonth() + 1).padStart(2, '0');
    const d = String(dt.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  };

  if (src.includes('後天')) return fmt(new Date(now.getTime() + 2 * 86400000));
  if (src.includes('明天') || src.includes('明日')) return fmt(new Date(now.getTime() + 86400000));
  if (src.includes('今天') || src.includes('今日')) return fmt(now);

  return null;
}

/**
 * 擷取時段篩選 (departureAfter)
 */
function extractDepartureTime(text) {
  const src = String(text || '');

  const hhmm = src.match(/(\d{1,2}):(\d{2})/);
  if (hhmm) {
    let h = Number(hhmm[1]);
    const m = hhmm[2];
    if ((src.includes('下午') || src.includes('晚上')) && h < 12) h += 12;
    if (h >= 0 && h <= 23) return `${String(h).padStart(2, '0')}:${m}`;
  }

  const hourCn = src.match(/(早上|上午|中午|下午|傍晚|晚上)?\s*(\d{1,2}|[一二兩三四五六七八九十])\s*點/);
  if (hourCn) {
    const period = hourCn[1] || '';
    let h = parseChineseOrDigitNumber(hourCn[2]);
    if (h !== null) {
      if ((period === '下午' || period === '傍晚' || period === '晚上') && h < 12) h += 12;
      if (period === '中午' && h < 11) h += 12;
      if (h >= 0 && h <= 23) return `${String(h).padStart(2, '0')}:00`;
    }
  }

  if (src.includes('早上') || src.includes('早晨') || src.includes('上午')) return '06:00';
  if (src.includes('中午')) return '11:00';
  if (src.includes('下午') || src.includes('午後')) return '12:00';
  if (src.includes('傍晚') || src.includes('晚上') || src.includes('夜間')) return '17:00';

  return null;
}

/**
 * 擷取車次編號（如 0101 / 101車次 / 第一班）
 */
function extractTrainSelection(text) {
  // 先移除日期避免把 2026 或 12/15 誤判成車次
  const cleaned = String(text || '')
    .replace(/20\d{2}[-/.]\d{1,2}[-/.]\d{1,2}/g, ' ')
    .replace(/\d{1,2}\s*月\s*\d{1,2}\s*[日號]?/g, ' ')
    .replace(/\d{1,2}\/\d{1,2}/g, ' ');

  const explicitTrain =
    cleaned.match(/(?:車次|#)\s*(0?\d{3})\b/) ||
    cleaned.match(/\b(0\d{3})\b/) ||
    cleaned.match(/\b(\d{3,4})\s*(?:車次|班次|次|號車|號)/);

  if (explicitTrain) {
    return { trainNo: explicitTrain[1].padStart(4, '0'), ordinalIndex: null };
  }

  // 若句子裡有「訂 615」或「訂 101」這類簡寫
  const verbTrain = cleaned.match(/(?:訂|買|搭|選)\s*(0?\d{3})\b/);
  if (verbTrain) {
    return { trainNo: verbTrain[1].padStart(4, '0'), ordinalIndex: null };
  }

  if (/第\s*[1一]\s*班|最早那班|第一班/.test(cleaned)) return { trainNo: null, ordinalIndex: 0 };
  if (/第\s*[2二]\s*班|第二班/.test(cleaned)) return { trainNo: null, ordinalIndex: 1 };
  if (/第\s*[3三]\s*班|第三班/.test(cleaned)) return { trainNo: null, ordinalIndex: 2 };
  if (/最後一班|最晚那班/.test(cleaned)) return { trainNo: null, ordinalIndex: -1 };

  return { trainNo: null, ordinalIndex: null };
}

/**
 * 擷取張數與票種組合（支援例如「2張全票1張孩童」、「三張票」、「一張敬老票」）
 */
function extractTickets(text) {
  const src = String(text || '');
  const tickets = [];

  const typePatterns = [
    { type: 'ADULT', regex: /(\d+|[一二兩三四五六七八九十])\s*張?\s*(?:全票|成人票|大人)/g },
    { type: 'CHILD', regex: /(\d+|[一二兩三四五六七八九十])\s*張?\s*(?:孩童票?|兒童票?|小孩)/g },
    { type: 'SENIOR', regex: /(\d+|[一二兩三四五六七八九十])\s*張?\s*(?:敬老票?|老人票?|長輩)/g },
    { type: 'DISABLED', regex: /(\d+|[一二兩三四五六七八九十])\s*張?\s*(?:愛心票?|身障票?|博愛票?)/g },
  ];

  for (const tp of typePatterns) {
    let m;
    while ((m = tp.regex.exec(src)) !== null) {
      const cnt = Math.min(10, Math.max(1, parseChineseOrDigitNumber(m[1]) || 1));
      for (let i = 0; i < cnt && tickets.length < 10; i++) {
        tickets.push(tp.type);
      }
    }
  }

  if (tickets.length > 0) return { tickets, explicit: true };

  // 若沒寫數量但有提單一票種（例如「幫我訂敬老票」）
  if (/孩童票|兒童票/.test(src)) return { tickets: ['CHILD'], explicit: true };
  if (/敬老票/.test(src)) return { tickets: ['SENIOR'], explicit: true };
  if (/愛心票/.test(src)) return { tickets: ['DISABLED'], explicit: true };

  // 若只寫「3張」或「買兩張票」預設全票
  const genericCnt = src.match(/(\d+|[一二兩三四五六七八九十])\s*張(?:車票|票)?/);
  if (genericCnt) {
    const cnt = Math.min(10, Math.max(1, parseChineseOrDigitNumber(genericCnt[1]) || 1));
    return { tickets: Array(cnt).fill('ADULT'), explicit: true };
  }

  return { tickets: ['ADULT'], explicit: false };
}

function extractSeatClassAndMode(text) {
  const src = String(text || '');
  const seatClass = src.includes('商務') ? 'BUSINESS' : src.includes('標準') ? 'STANDARD' : null;
  let assignmentMode = null;
  if (src.includes('靠窗')) assignmentMode = 'WINDOW';
  else if (src.includes('走道')) assignmentMode = 'AISLE';
  return { seatClass, assignmentMode };
}

/**
 * 判斷使用者意圖並合併多輪對話上下文
 */
function analyzeConversation(userQuestion, history = [], availableDates = []) {
  const refYear = availableDates[0] ? Number(availableDates[0].slice(0, 4)) : 2026;
  const q = String(userQuestion || '').trim();

  // 是否為規則問答（避免「退票手續費多少」、「早鳥票規定」被誤判成訂票！）
  const isRuleQuestion =
    /(手續費|規定|規範|規則|怎麼算|可以帶|寵物|行李|賠償|誤點|多久前|幾折|資格|罰款|取票方式|超商)/.test(
      q
    ) && !/(幫我訂|我要訂|幫我買|我要買|立即預訂)/.test(q);

  if (isRuleQuestion) {
    return { intent: 'QA' };
  }

  // 查詢個人訂單意圖
  if (/(我的訂單|我的訂位|我訂了什麼|查訂單|訂位紀錄)/.test(q)) {
    return { intent: 'MY_ORDERS' };
  }

  // 更換座位意圖（例如：「那我要靠走道的」、「幫我換靠窗」、「訂單 #3607 改座位到 2C」）
  const hasChangeSeatPhrase =
    /(換座位|改座位|換位|改位|換成靠窗|換成靠走道|換靠窗|換靠走道|改靠窗|改靠走道)/.test(q) ||
    (/(我要|想要|改成|換成|幫我換|幫我改)/.test(q) &&
      /(靠窗|靠走道|走道|\b\d{1,2}[A-Da-d]\b)/.test(q) &&
      !/(幫我訂|我要訂|幫我買|我要買|查|找|班次)/.test(q));

  if (hasChangeSeatPhrase) {
    const resIdMatch = q.match(/#?\b(\d{4,})\b/);
    let targetResId = resIdMatch ? Number(resIdMatch[1]) : null;
    if (!targetResId && Array.isArray(history)) {
      const reversed = [...history].reverse();
      for (const h of reversed) {
        const m = String(h?.text || '').match(/#(\d{3,})/);
        if (m) {
          targetResId = Number(m[1]);
          break;
        }
      }
    }
    const seatNoMatch = q.match(/\b(\d{1,2}[A-Da-d])\b/);
    const preference = q.includes('靠窗') ? 'WINDOW' : q.includes('走道') ? 'AISLE' : null;
    return {
      intent: 'CHANGE_SEAT',
      slots: {
        reservationId: targetResId,
        preference: preference || 'AISLE',
        seatNo: seatNoMatch ? seatNoMatch[1].toUpperCase() : null,
      },
    };
  }

  // 先解析本輪抽取的條件
  const curStations = extractStations(q);
  const curDate = extractDate(q, refYear);
  const curTime = extractDepartureTime(q);
  const curTrain = extractTrainSelection(q);
  const curTickets = extractTickets(q);
  const curSeat = extractSeatClassAndMode(q);

  // 從歷史對話（由新到舊）補齊缺漏的日期、起訖站、車廂
  let ctxFrom = curStations.fromStationId;
  let ctxTo = curStations.toStationId;
  let ctxDate = curDate;
  let ctxSeatClass = curSeat.seatClass;
  let ctxTime = curTime;

  const userTurns = [...(Array.isArray(history) ? history : [])]
    .filter((h) => h && h.role === 'user' && typeof h.text === 'string')
    .reverse();

  for (const turn of userTurns) {
    if (!ctxFrom || !ctxTo) {
      const st = extractStations(turn.text);
      if (st.fromStationId && st.toStationId) {
        ctxFrom = st.fromStationId;
        ctxTo = st.toStationId;
      }
    }
    if (!ctxDate) {
      const dt = extractDate(turn.text, refYear);
      if (dt) ctxDate = dt;
    }
    if (!ctxSeatClass) {
      const sc = extractSeatClassAndMode(turn.text).seatClass;
      if (sc) ctxSeatClass = sc;
    }
    if (!ctxTime) {
      const tm = extractDepartureTime(turn.text);
      if (tm) ctxTime = tm;
    }
  }

  const hasBookKeyword = /(幫我訂|我要訂|請訂|幫我買|我要買|預訂|訂這班|買這班|訂\s*0?\d{3}|訂第\s*[123一二三]\s*班|訂最後一班)/.test(
    q
  );
  const hasSearchKeyword = /(查|找|班次|時刻|幾點|有哪些車|有什麼車|有車嗎|車票)/.test(q);

  if (hasBookKeyword) {
    return {
      intent: 'BOOK',
      slots: {
        fromStationId: ctxFrom,
        toStationId: ctxTo,
        travelDate: ctxDate,
        departureAfter: ctxTime || '00:00',
        seatClass: ctxSeatClass || 'STANDARD',
        assignmentMode: curSeat.assignmentMode || 'AUTO',
        trainNo: curTrain.trainNo,
        ordinalIndex: curTrain.ordinalIndex,
        tickets: curTickets.tickets,
      },
    };
  }

  if ((curStations.fromStationId && curStations.toStationId) || (hasSearchKeyword && ctxFrom && ctxTo)) {
    return {
      intent: 'SEARCH',
      slots: {
        fromStationId: curStations.fromStationId || ctxFrom,
        toStationId: curStations.toStationId || ctxTo,
        travelDate: curDate || ctxDate,
        departureAfter: curTime || '00:00',
        seatClass: curSeat.seatClass || ctxSeatClass || 'STANDARD',
      },
    };
  }

  // 若使用者只說「我想訂票」但還沒給起訖站
  if (/(想訂票|要訂票|怎麼訂票|幫我訂票)/.test(q)) {
    return {
      intent: 'BOOK_GUIDANCE',
      availableDates,
    };
  }

  return { intent: 'QA' };
}

/**
 * 執行 AI 查班次 / 訂票 / 查訂單動作
 * 回傳 null 表示交由一般 RAG 規則問答處理
 */
async function tryHandleBookingAction({ userQuestion, history = [], currentUser = null, directBook = null }) {
  const { availableDates } = await thsrService.listStations();
  const defaultDate = availableDates[Math.min(1, Math.max(0, availableDates.length - 1))] || '2026-12-11';

  // 0. 前端對話框內班次卡片「一鍵訂這班」按鈕直通模式
  if (directBook && typeof directBook === 'object') {
    if (!currentUser) {
      return {
        handled: true,
        reply: '沒問題！為了將訂位寫入您的會員帳戶，請先點擊下方按鈕登入會員，登入後再點一次「訂這班」即可立刻完成訂位！',
        sources: ['線上訂位系統'],
        requireLogin: true,
      };
    }

    const paxList = await thsrService.listPassengers(currentUser.Users_ID);
    const primaryPax = paxList[0] || {
      name: currentUser.Name,
      idNumber: `A${String(100000000 + currentUser.Users_ID * 137).slice(0, 9)}`,
      phone: currentUser.Phone || '0900-000-000',
      passengerType: 'ADULT',
    };

    const qty = Math.min(10, Math.max(1, Number(directBook.quantity) || 1));
    const pType = String(directBook.passengerType || 'ADULT').toUpperCase();
    const passengers = Array.from({ length: qty }, () => ({
      passengerId: primaryPax.Passenger_ID || undefined,
      name: primaryPax.Name || primaryPax.name,
      idNumber: primaryPax.ID_Number || primaryPax.idNumber,
      phone: primaryPax.Phone || primaryPax.phone,
      passengerType: pType,
    }));

    const reservation = await thsrService.createReservation({
      usersId: currentUser.Users_ID,
      runId: Number(directBook.runId),
      fromStationId: Number(directBook.fromStationId),
      toStationId: Number(directBook.toStationId),
      seatClass: directBook.seatClass || 'STANDARD',
      assignmentMode: directBook.assignmentMode || 'AUTO',
      passengers,
    });

    const d0 = reservation.Details[0];
    const seatSummary = reservation.Details.map(
      (d) => `${d.Car_No}車${d.Seat_No}(${d.Passenger_Type_Label} NT$${d.Fare})`
    ).join('、');

    return {
      handled: true,
      reply:
        `已為您完成訂位！🎉\n` +
        `• **訂位代號**：#${reservation.Reservation_ID}\n` +
        `• **搭乘班次**：${d0.Travel_Date}｜${d0.Train_No} 車次（${d0.Boarding_Station_Name} ${d0.Departure_Time} → ${d0.Alighting_Station_Name} ${d0.Arrival_Time}）\n` +
        `• **座位與票價**：${seatSummary}\n` +
        `• **應付總額**：NT$ ${reservation.Total_Amount.toLocaleString()}\n\n` +
        `座位已為您保留 15 分鐘，請點擊下方按鈕前往完成線上付款取票！`,
      sources: ['線上訂位系統'],
      bookingResult: reservation,
    };
  }

  const analysis = analyzeConversation(userQuestion, history, availableDates);

  // 1. 引導訂票
  if (analysis.intent === 'BOOK_GUIDANCE') {
    const minD = availableDates[0] || '2026-12-10';
    const maxD = availableDates[availableDates.length - 1] || '2026-12-21';
    return {
      handled: true,
      reply:
        `沒問題，我可以幫您查詢即時班次並直接訂票！🚄\n` +
        `目前開放預訂的乘車日期為 **${minD} ～ ${maxD}**。\n\n` +
        `您可以直接這樣告訴我：\n` +
        `1. 先查車次：「**幫我查 12/15 早上台北到左營的車**」\n` +
        `2. 直接訂票：「**幫我訂 12/15 台北到左營 0101 車次 2 張全票靠窗**」`,
      sources: ['AI 訂票引導'],
    };
  }

  // 2. 查詢個人訂單
  if (analysis.intent === 'MY_ORDERS') {
    if (!currentUser) {
      return {
        handled: true,
        reply: '請先登入您的會員帳號，登入後我就能立即為您查詢名下的訂位紀錄！',
        sources: ['訂單查詢系統'],
        requireLogin: true,
      };
    }
    const orders = await thsrService.listReservations({ usersId: currentUser.Users_ID });
    if (orders.length === 0) {
      return {
        handled: true,
        reply: `${currentUser.Name} 您好，您目前尚無任何訂位紀錄。需要我幫您查詢車次並訂票嗎？`,
        sources: ['訂單查詢系統'],
      };
    }
    const topOrders = orders.slice(0, 5);
    const lines = topOrders.map((o) => {
      const d0 = o.Details[0];
      const route = d0
        ? `${d0.Travel_Date} ${d0.Train_No}車次（${d0.Boarding_Station_Name}→${d0.Alighting_Station_Name}，共 ${o.Details.length} 張）`
        : '';
      return `• **#${o.Reservation_ID}**｜${route}｜NT$ ${o.Total_Amount.toLocaleString()}｜狀態：**${o.Reservation_Status}**`;
    });
    return {
      handled: true,
      reply:
        `${currentUser.Name} 您好，為您查到最近 ${topOrders.length} 筆訂位紀錄：\n` +
        lines.join('\n') +
        `\n\n您可切換至上方「**訂單管理與退票**」分頁辦理線上付款、檢視電子車票或退票。`,
      sources: ['訂單查詢系統'],
      showOrdersLink: true,
    };
  }

  // 2B. 更換已訂位之座位（真實更新 Azure SQL Seat_Assignment）
  if (analysis.intent === 'CHANGE_SEAT') {
    if (!currentUser) {
      return {
        handled: true,
        reply: '請先登入會員後，我才能幫您修改名下訂單的座位喔！',
        sources: ['線上訂位系統'],
        requireLogin: true,
      };
    }

    let targetResId = analysis.slots.reservationId;
    if (!targetResId) {
      const myOrders = await thsrService.listReservations({ usersId: currentUser.Users_ID });
      const latestEditable = myOrders.find(
        (o) => o.Raw_Reservation_Status === 'PENDING' || o.Raw_Reservation_Status === 'PAID'
      );
      if (latestEditable) targetResId = latestEditable.Reservation_ID;
    }

    if (!targetResId) {
      return {
        handled: true,
        reply: '查無您名下可更換座位的有效訂單，請先建立訂位或提供訂位代號（例如：#3607）。',
        sources: ['線上訂位系統'],
      };
    }

    const { reservation, changes } = await thsrService.changeReservationSeat(
      targetResId,
      currentUser.Users_ID,
      {
        preference: analysis.slots.preference,
        seatNo: analysis.slots.seatNo,
      }
    );

    const changeLines = changes.map((c) => `• ${c.Old_Seat} → **${c.New_Seat}**`);
    const prefLabel = analysis.slots.seatNo
      ? `指定座位 ${analysis.slots.seatNo}`
      : analysis.slots.preference === 'WINDOW'
      ? '靠窗座位'
      : '靠走道座位';

    return {
      handled: true,
      reply:
        `已成功在資料庫為您更新訂單 **#${reservation.Reservation_ID}** 的座位（${prefLabel}）！✅\n` +
        changeLines.join('\n') +
        `\n\n請點擊下方按鈕前往「訂單管理與退票」確認最新座位並完成付款！`,
      sources: ['線上訂位系統'],
      bookingResult: reservation,
    };
  }

  // 3. 查詢即時班次
  if (analysis.intent === 'SEARCH') {
    const { fromStationId, toStationId, seatClass, departureAfter } = analysis.slots;
    const travelDate = analysis.slots.travelDate || defaultDate;

    if (availableDates.length > 0 && !availableDates.includes(travelDate)) {
      return {
        handled: true,
        reply: `抱歉，您查詢的日期 **${travelDate}** 目前尚未開放或無班次資料。目前系統可預訂的乘車日期為 **${availableDates[0]} ～ ${availableDates[availableDates.length - 1]}**，請換一個日期試試看！`,
        sources: ['即時班次資料庫'],
      };
    }

    const runs = await thsrService.searchTrainRuns({
      travelDate,
      fromStationId,
      toStationId,
      seatClass,
      departureAfter,
    });

    const fromName = getStationName(fromStationId);
    const toName = getStationName(toStationId);
    const classLabel = seatClass === 'BUSINESS' ? '商務車廂' : '標準車廂';

    if (runs.length === 0) {
      return {
        handled: true,
        reply: `為您查詢 **${travelDate}** 從 **${fromName}** 往 **${toName}**（${departureAfter} 後出發・${classLabel}），目前沒有符合條件的班次，建議調整出發時段再查詢。`,
        sources: ['即時班次資料庫'],
      };
    }

    const lines = runs.map(
      (r) =>
        `• **${r.Train_No} 車次**（${r.Service_Label}）：**${r.Departure_Time}** ${r.Boarding_Station_Name} → **${r.Arrival_Time}** ${r.Alighting_Station_Name}（${r.Duration_Minutes} 分鐘）｜全票 NT$${r.Base_Adult_Fare}｜餘位 **${r.Available_Seats}** 席`
    );

    return {
      handled: true,
      reply:
        `為您查到 **${travelDate}** 從 **${fromName}** 前往 **${toName}**（${classLabel}）共 **${runs.length} 班**可訂列車：\n` +
        lines.join('\n') +
        `\n\n您可以直接點擊下方班次卡片快速訂位，或直接輸入例如：「**幫我訂 ${runs[0].Train_No} 車次 2 張全票靠窗**」！`,
      sources: ['即時班次資料庫'],
      trainCards: runs,
    };
  }

  // 4. 對話直接訂票
  if (analysis.intent === 'BOOK') {
    const {
      fromStationId,
      toStationId,
      seatClass,
      departureAfter,
      assignmentMode,
      trainNo,
      ordinalIndex,
      tickets,
    } = analysis.slots;
    const travelDate = analysis.slots.travelDate || defaultDate;

    if (!currentUser) {
      return {
        handled: true,
        reply: '沒問題，我可以立即幫您訂票！請先點擊下方按鈕**登入會員**，登入後再告訴我一次即可直接為您完成劃位！',
        sources: ['線上訂位系統'],
        requireLogin: true,
      };
    }

    if (!fromStationId || !toStationId) {
      return {
        handled: true,
        reply: '請問您要從**哪一站出發**、前往**哪一站**呢？（例如：「幫我訂 12/15 **台北到左營** 0101 車次 2 張全票」）',
        sources: ['AI 訂票引導'],
      };
    }

    if (availableDates.length > 0 && !availableDates.includes(travelDate)) {
      return {
        handled: true,
        reply: `抱歉，您指定的日期 **${travelDate}** 不在目前開放訂位區間（**${availableDates[0]} ～ ${availableDates[availableDates.length - 1]}**）內，請更換乘車日期！`,
        sources: ['線上訂位系統'],
      };
    }

    const runs = await thsrService.searchTrainRuns({
      travelDate,
      fromStationId,
      toStationId,
      seatClass,
      departureAfter: trainNo ? '00:00' : departureAfter,
    });

    if (runs.length === 0) {
      return {
        handled: true,
        reply: `抱歉，**${travelDate}** 從 **${getStationName(fromStationId)}** 到 **${getStationName(toStationId)}** 查無可預訂班次。`,
        sources: ['即時班次資料庫'],
      };
    }

    let targetRun = null;
    if (trainNo) {
      targetRun = runs.find((r) => r.Train_No === trainNo);
      if (!targetRun) {
        const availNos = runs.map((r) => `${r.Train_No} (${r.Departure_Time})`).join('、');
        return {
          handled: true,
          reply: `在 **${travelDate}** ${getStationName(fromStationId)} → ${getStationName(toStationId)} 的班次中找不到 **${trainNo}** 車次。\n當日可選車次有：${availNos}。\n您可以改說「**幫我訂 ${runs[0].Train_No} 車次**」或點選下方卡片訂位！`,
          sources: ['即時班次資料庫'],
          trainCards: runs,
        };
      }
    } else if (ordinalIndex !== null) {
      targetRun =
        ordinalIndex === -1 ? runs[runs.length - 1] : runs[ordinalIndex] || runs[0];
    } else {
      // 未指定車次編號時，先列出當日班次卡片讓旅客確認車次，避免誤訂錯時間！
      const lines = runs.map(
        (r) =>
          `• **${r.Train_No} 車次**：${r.Departure_Time} → ${r.Arrival_Time}（全票 NT$${r.Base_Adult_Fare}，餘 ${r.Available_Seats} 席）`
      );
      return {
        handled: true,
        reply:
          `為您找到 **${travelDate}** ${getStationName(fromStationId)} → ${getStationName(toStationId)} 以下班次，請問您想預訂哪一班呢？\n` +
          lines.join('\n') +
          `\n\n您可以直接回覆「**幫我訂 ${runs[0].Train_No}**」或點選下方按鈕一鍵預訂！`,
        sources: ['即時班次資料庫'],
        trainCards: runs,
      };
    }

    // 準備乘客資料並呼叫真實 Stored Procedure 建立訂位！
    const paxList = await thsrService.listPassengers(currentUser.Users_ID);
    const primaryPax = paxList[0] || {
      name: currentUser.Name,
      idNumber: `A${String(100000000 + currentUser.Users_ID * 137).slice(0, 9)}`,
      phone: currentUser.Phone || '0900-000-000',
    };

    const passengers = tickets.map((tType) => ({
      passengerId:
        primaryPax.Passenger_ID && primaryPax.Passenger_Type === tType
          ? primaryPax.Passenger_ID
          : undefined,
      name: primaryPax.Name || primaryPax.name,
      idNumber: primaryPax.ID_Number || primaryPax.idNumber,
      phone: primaryPax.Phone || primaryPax.phone,
      passengerType: tType,
    }));

    const reservation = await thsrService.createReservation({
      usersId: currentUser.Users_ID,
      runId: targetRun.Run_ID,
      fromStationId,
      toStationId,
      seatClass,
      assignmentMode,
      passengers,
    });

    const d0 = reservation.Details[0];
    const modeLabel =
      assignmentMode === 'WINDOW'
        ? '靠窗優先'
        : assignmentMode === 'AISLE'
        ? '走道優先'
        : '系統自動配位';
    const seatSummary = reservation.Details.map(
      (d) => `${d.Car_No}車${d.Seat_No}（${d.Passenger_Type_Label} NT$${d.Fare}）`
    ).join('、');

    return {
      handled: true,
      reply:
        `太好了！已為您預訂完成並劃好座位 🎉\n` +
        `• **訂位代號**：#${reservation.Reservation_ID}\n` +
        `• **行程車次**：${d0.Travel_Date}｜**${d0.Train_No} 車次**（${d0.Boarding_Station_Name} ${d0.Departure_Time} → ${d0.Alighting_Station_Name} ${d0.Arrival_Time}）\n` +
        `• **劃位方式**：${modeLabel}\n` +
        `• **座位與票價（共 ${reservation.Details.length} 張）**：${seatSummary}\n` +
        `• **應付總金額**：**NT$ ${reservation.Total_Amount.toLocaleString()}**\n\n` +
        `座位已為您保留 15 分鐘，請點擊下方按鈕前往付款取票！`,
      sources: ['線上訂位系統'],
      bookingResult: reservation,
    };
  }

  return null;
}

module.exports = {
  tryHandleBookingAction,
};
