// ===== 全域狀態 =====
const state = {
  stations: [],
  passengerDiscounts: {
    Adult: { label: '全票', rate: 1.0 },
    Student: { label: '大學生優惠 (75折)', rate: 0.75 },
    Senior: { label: '敬老票 (5折)', rate: 0.5 },
    Child: { label: '孩童票 (5折)', rate: 0.5 },
    Disabled: { label: '愛心票 (5折)', rate: 0.5 },
  },
  users: [],
  currentUserId: null,
  savedPassengers: [],
  lastSearchRuns: [],
  selectedRun: null,
  seatMapSeats: [],
  pickedSeatIds: [],
  draftPassengers: [],
};

function escapeHtml(text) {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function showToast(msg, isError = false) {
  const el = document.getElementById('globalToast');
  if (!el) return;
  el.textContent = msg;
  el.className = `toast ${isError ? 'toast-err' : 'toast-ok'}`;
  clearTimeout(showToast._timer);
  showToast._timer = setTimeout(() => {
    el.classList.add('hidden');
  }, 5000);
}

// ===== Tab 導覽切換 =====
const navTabs = document.querySelectorAll('.nav-tab');
const tabPanels = document.querySelectorAll('.tab-panel');

function switchTab(tabId) {
  navTabs.forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.tab === tabId);
  });
  tabPanels.forEach((panel) => {
    panel.classList.toggle('active', panel.id === tabId);
  });

  if (tabId === 'tab-orders') loadOrders();
  if (tabId === 'tab-analytics') loadAnalytics();
}

navTabs.forEach((btn) => {
  btn.addEventListener('click', () => switchTab(btn.dataset.tab));
});

// ===== 初始化車站與會員 =====
async function initApp() {
  // 預設乘車日期為明天
  const tomorrow = new Date(Date.now() + 86400000);
  const yyyy = tomorrow.getFullYear();
  const mm = String(tomorrow.getMonth() + 1).padStart(2, '0');
  const dd = String(tomorrow.getDate()).padStart(2, '0');
  const dateInput = document.getElementById('travelDateInput');
  if (dateInput) dateInput.value = `${yyyy}-${mm}-${dd}`;

  try {
    const [stRes, userRes] = await Promise.all([
      fetch('/api/stations'),
      fetch('/api/users'),
    ]);
    const stData = await stRes.json();
    const userData = await userRes.json();

    if (stData.ok) {
      state.stations = stData.stations;
      state.passengerDiscounts = stData.passengerDiscounts || state.passengerDiscounts;
      const modeBadge = document.getElementById('dataModeBadge');
      if (modeBadge) {
        modeBadge.textContent =
          stData.dataMode === 'sql'
            ? '資料模式：Azure SQL 直連'
            : '資料模式：Mock 模擬引擎 (16 表 Schema 對齊)';
      }
      renderStationDropdowns();
    }

    if (userData.ok && userData.users.length > 0) {
      state.users = userData.users;
      state.currentUserId = userData.users[0].Users_ID;
      renderUserSelect();
      await loadCurrentUsersPassengers();
    }

    await runTrainSearch();
  } catch (err) {
    showToast('初始化載入失敗：' + err.message, true);
  }
}

function renderStationDropdowns() {
  const fromSel = document.getElementById('fromStationSelect');
  const toSel = document.getElementById('toStationSelect');
  if (!fromSel || !toSel) return;

  const optsHtml = state.stations
    .map(
      (s) =>
        `<option value="${s.Station_ID}">${escapeHtml(s.Station_Name)} (${escapeHtml(
          s.Station_Code
        )})</option>`
    )
    .join('');

  fromSel.innerHTML = optsHtml;
  toSel.innerHTML = optsHtml;
  fromSel.value = '2'; // 預設台北
  toSel.value = '12'; // 預設左營
}

function renderUserSelect() {
  const sel = document.getElementById('currentUserSelect');
  if (!sel) return;
  sel.innerHTML = state.users
    .map(
      (u) =>
        `<option value="${u.Users_ID}">${escapeHtml(u.Name)} (${escapeHtml(
          u.Account
        )})</option>`
    )
    .join('');
  if (state.currentUserId) sel.value = String(state.currentUserId);
}

async function loadCurrentUsersPassengers() {
  if (!state.currentUserId) return;
  const res = await fetch(`/api/users/${state.currentUserId}/passengers`);
  const data = await res.json();
  if (data.ok) {
    state.savedPassengers = data.passengers;
    renderSavedPassengerChips();
  }
}

document.getElementById('currentUserSelect')?.addEventListener('change', async (e) => {
  state.currentUserId = Number(e.target.value);
  await loadCurrentUsersPassengers();
  if (document.getElementById('tab-orders')?.classList.contains('active')) {
    loadOrders();
  }
});

// ===== 新會員 Modal =====
const userModal = document.getElementById('userModal');
document.getElementById('openNewUserBtn')?.addEventListener('click', () => {
  userModal?.classList.remove('hidden');
});
document.getElementById('closeUserModalBtn')?.addEventListener('click', () => {
  userModal?.classList.add('hidden');
});
document.getElementById('cancelUserModalBtn')?.addEventListener('click', () => {
  userModal?.classList.add('hidden');
});
document.getElementById('newUserForm')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const payload = {
    account: document.getElementById('newUserAccount').value,
    name: document.getElementById('newUserName').value,
    email: document.getElementById('newUserEmail').value,
    phone: document.getElementById('newUserPhone').value,
  };
  try {
    const res = await fetch('/api/users/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const data = await res.json();
    if (!res.ok || !data.ok) throw new Error(data.message || '建立會員失敗');

    const uRes = await fetch('/api/users');
    const uData = await uRes.json();
    state.users = uData.users || state.users;
    state.currentUserId = data.user.Users_ID;
    renderUserSelect();
    await loadCurrentUsersPassengers();
    userModal?.classList.add('hidden');
    e.target.reset();
    showToast(`已切換至會員：${data.user.Name} (${data.user.Account})`);
  } catch (err) {
    showToast(err.message, true);
  }
});

// ===== TAB 1: 車次查詢與訂位 =====
document.getElementById('swapStationBtn')?.addEventListener('click', () => {
  const fromSel = document.getElementById('fromStationSelect');
  const toSel = document.getElementById('toStationSelect');
  const tmp = fromSel.value;
  fromSel.value = toSel.value;
  toSel.value = tmp;
});

document.getElementById('searchTrainForm')?.addEventListener('submit', (e) => {
  e.preventDefault();
  runTrainSearch();
});

async function runTrainSearch() {
  const fromStationId = document.getElementById('fromStationSelect').value;
  const toStationId = document.getElementById('toStationSelect').value;
  const travelDate = document.getElementById('travelDateInput').value;
  const departureAfter = document.getElementById('departureAfterInput').value;
  const seatClass = document.getElementById('seatClassSelect').value;

  const listEl = document.getElementById('trainResultsList');
  const metaEl = document.getElementById('trainResultsMeta');
  document.getElementById('bookingComposerCard')?.classList.add('hidden');
  state.selectedRun = null;

  listEl.innerHTML = '<p class="muted">正在查詢班次與區間剩餘座位...</p>';

  try {
    const qs = new URLSearchParams({
      travelDate,
      fromStationId,
      toStationId,
      seatClass,
      departureAfter,
    });
    const res = await fetch(`/api/trains/search?${qs}`);
    const data = await res.json();
    if (!res.ok || !data.ok) throw new Error(data.message || '查詢失敗');

    state.lastSearchRuns = data.runs;
    metaEl.textContent = `共找到 ${data.runs.length} 班可搭乘列車（${
      seatClass === 'Business' ? '商務車廂' : '標準車廂'
    }）`;

    if (data.runs.length === 0) {
      listEl.innerHTML =
        '<p class="muted">此時段無符合條件之直達班次，請調整出發時段或起訖站。</p>';
      return;
    }

    listEl.innerHTML = data.runs
      .map((r) => {
        const stopNames = r.Stops.map((s) => s.Station_Name).join(' → ');
        const lowClass = r.Available_Seats <= 5 ? 'low' : '';
        return `
        <div class="train-item" data-run-id="${r.Run_ID}">
          <div class="train-no-box">
            <div class="train-no">${escapeHtml(r.Train_No)} 車次</div>
            <span class="service-tag">${escapeHtml(r.Direction)}・${escapeHtml(
          r.Service_Label
        )}</span>
          </div>

          <div class="train-times">
            <div class="time-point">
              <strong>${escapeHtml(r.Departure_Time)}</strong>
              <span>${escapeHtml(r.Boarding_Station_Name)} (Seq ${r.Boarding_Sequence})</span>
            </div>
            <div class="duration-arrow">
              <div>${r.Duration_Minutes} 分鐘</div>
              <div class="duration-line"></div>
              <div>${r.Stops.length - 1} 站區間</div>
            </div>
            <div class="time-point">
              <strong>${escapeHtml(r.Arrival_Time)}</strong>
              <span>${escapeHtml(r.Alighting_Station_Name)} (Seq ${r.Alighting_Sequence})</span>
            </div>
          </div>

          <div class="stops-line">
            區間停靠：${escapeHtml(stopNames)}
          </div>

          <div class="train-price-col">
            <div class="price-tag">NT$ ${r.Base_Adult_Fare.toLocaleString()} <small>全票</small></div>
            <div class="seat-remain ${lowClass}">區間餘位：${r.Available_Seats} / ${
          r.Total_Seats
        } 席</div>
          </div>

          <div>
            <button type="button" class="btn-primary select-run-btn" data-run-id="${r.Run_ID}" ${
          r.Available_Seats === 0 ? 'disabled' : ''
        }>
              ${r.Available_Seats === 0 ? '已客滿' : '選擇班次'}
            </button>
          </div>
        </div>`;
      })
      .join('');

    listEl.querySelectorAll('.select-run-btn').forEach((btn) => {
      btn.addEventListener('click', () => openBookingComposer(Number(btn.dataset.runId)));
    });
  } catch (err) {
    listEl.innerHTML = `<p class="muted" style="color:#b91c1c;">${escapeHtml(err.message)}</p>`;
  }
}

async function openBookingComposer(runId) {
  const run = state.lastSearchRuns.find((r) => r.Run_ID === runId);
  if (!run) return;
  state.selectedRun = run;
  state.pickedSeatIds = [];

  document.querySelectorAll('.train-item').forEach((el) => {
    el.classList.toggle('selected', Number(el.dataset.runId) === runId);
  });

  // 預設帶入第一位常用乘客，若無則給一列空白
  if (state.savedPassengers.length > 0) {
    const p = state.savedPassengers[0];
    state.draftPassengers = [
      {
        passengerId: p.Passenger_ID,
        name: p.Name,
        idNumber: p.ID_Number,
        phone: p.Phone,
        passengerType: p.Passenger_Type,
      },
    ];
  } else {
    state.draftPassengers = [
      { passengerId: null, name: '', idNumber: '', phone: '', passengerType: 'Adult' },
    ];
  }

  document.getElementById('selectedRunSummary').textContent = `${run.Travel_Date}｜${
    run.Train_No
  } 車次｜${run.Boarding_Station_Name} (${run.Departure_Time}) → ${
    run.Alighting_Station_Name
  } (${run.Arrival_Time})｜${run.Seat_Class === 'Business' ? '商務車廂' : '標準車廂'}`;

  const card = document.getElementById('bookingComposerCard');
  card.classList.remove('hidden');

  renderSavedPassengerChips();
  renderDraftPassengers();
  await loadSeatMapForSelectedRun();
  updateSeatMapVisibility();
  card.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

document.getElementById('closeComposerBtn')?.addEventListener('click', () => {
  document.getElementById('bookingComposerCard')?.classList.add('hidden');
});

function getSelectedAssignmentMode() {
  const checked = document.querySelector('input[name="assignmentMode"]:checked');
  return checked ? checked.value : 'AUTO';
}

document.querySelectorAll('input[name="assignmentMode"]').forEach((radio) => {
  radio.addEventListener('change', () => {
    updateSeatMapVisibility();
  });
});

async function loadSeatMapForSelectedRun() {
  if (!state.selectedRun) return;
  const r = state.selectedRun;
  const qs = new URLSearchParams({
    fromStationId: r.Boarding_Station_ID,
    toStationId: r.Alighting_Station_ID,
    seatClass: r.Seat_Class,
  });
  const res = await fetch(`/api/trains/${r.Run_ID}/seats?${qs}`);
  const data = await res.json();
  if (data.ok) {
    state.seatMapSeats = data.Seats;
    renderSeatMap();
  }
}

function updateSeatMapVisibility() {
  const mode = getSelectedAssignmentMode();
  const panel = document.getElementById('seatMapPanel');
  if (!panel) return;
  panel.classList.toggle('hidden', mode !== 'MANUAL');
  renderSeatMap();
}

function renderSeatMap() {
  const container = document.getElementById('seatMapContainer');
  if (!container) return;

  const reqCount = state.draftPassengers.length;
  if (state.pickedSeatIds.length > reqCount) {
    state.pickedSeatIds = state.pickedSeatIds.slice(0, reqCount);
  }
  document.getElementById('selectedSeatCount').textContent = String(
    state.pickedSeatIds.length
  );
  document.getElementById('requiredSeatCount').textContent = String(reqCount);

  const carsMap = new Map();
  for (const s of state.seatMapSeats) {
    if (!carsMap.has(s.Car_No)) carsMap.set(s.Car_No, []);
    carsMap.get(s.Car_No).push(s);
  }

  let html = '';
  for (const [carNo, seats] of carsMap.entries()) {
    const rowsMap = new Map();
    seats.forEach((s) => {
      const rowNum = s.Seat_No.slice(0, -1);
      if (!rowsMap.has(rowNum)) rowsMap.set(rowNum, {});
      rowsMap.get(rowNum)[s.Seat_No.slice(-1)] = s;
    });

    let rowsHtml = '';
    for (const [rowNum, cols] of rowsMap.entries()) {
      const renderBtn = (col) => {
        const seat = cols[col];
        if (!seat) return '<span></span>';
        const isPicked = state.pickedSeatIds.includes(seat.Seat_ID);
        return `<button type="button" class="seat-btn ${
          isPicked ? 'picked' : ''
        }" data-seat-id="${seat.Seat_ID}" ${seat.Occupied ? 'disabled' : ''}>${escapeHtml(
          seat.Seat_No
        )}</button>`;
      };
      rowsHtml += `
        <div class="seat-row">
          ${renderBtn('A')}
          ${renderBtn('C')}
          <span class="aisle-label">走道</span>
          ${renderBtn('D')}
          ${renderBtn('E')}
        </div>`;
    }

    html += `
      <div class="car-box">
        <div class="car-title">第 ${carNo} 車廂（A/E 靠窗・C/D 走道）</div>
        ${rowsHtml}
      </div>`;
  }

  container.innerHTML = html;
  container.querySelectorAll('.seat-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const seatId = Number(btn.dataset.seatId);
      const idx = state.pickedSeatIds.indexOf(seatId);
      if (idx >= 0) {
        state.pickedSeatIds.splice(idx, 1);
      } else {
        if (state.pickedSeatIds.length >= state.draftPassengers.length) {
          state.pickedSeatIds.shift();
        }
        state.pickedSeatIds.push(seatId);
      }
      renderSeatMap();
    });
  });
}

function renderSavedPassengerChips() {
  const wrap = document.getElementById('savedPassengerChips');
  if (!wrap) return;
  if (state.savedPassengers.length === 0) {
    wrap.innerHTML = '<span class="muted">尚無常用乘客，可直接於下方填寫自動儲存</span>';
    return;
  }
  wrap.innerHTML = state.savedPassengers
    .map((p) => {
      const typeLabel = state.passengerDiscounts[p.Passenger_Type]?.label || p.Passenger_Type;
      return `<button type="button" class="chip add-saved-pax-btn" data-pax-id="${
        p.Passenger_ID
      }">+ 帶入 ${escapeHtml(p.Name)} (${escapeHtml(typeLabel)})</button>`;
    })
    .join('');

  wrap.querySelectorAll('.add-saved-pax-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const pax = state.savedPassengers.find(
        (p) => p.Passenger_ID === Number(btn.dataset.paxId)
      );
      if (!pax) return;
      if (state.draftPassengers.some((dp) => dp.idNumber === pax.ID_Number)) {
        showToast(`${pax.Name} 已在乘車名單中`, true);
        return;
      }
      state.draftPassengers.push({
        passengerId: pax.Passenger_ID,
        name: pax.Name,
        idNumber: pax.ID_Number,
        phone: pax.Phone,
        passengerType: pax.Passenger_Type,
      });
      renderDraftPassengers();
      renderSeatMap();
    });
  });
}

document.getElementById('addBlankPaxBtn')?.addEventListener('click', () => {
  if (state.draftPassengers.length >= 6) {
    showToast('單次展示建議最多新增 6 位旅客', true);
    return;
  }
  state.draftPassengers.push({
    passengerId: null,
    name: '',
    idNumber: '',
    phone: '',
    passengerType: 'Adult',
  });
  renderDraftPassengers();
  renderSeatMap();
});

function estimatePaxFare(passengerType) {
  if (!state.selectedRun) return 0;
  const base = state.selectedRun.Base_Adult_Fare;
  const rate = state.passengerDiscounts[passengerType]?.rate ?? 1.0;
  return Math.round((base * rate) / 5) * 5;
}

function renderDraftPassengers() {
  const container = document.getElementById('passengerRowsContainer');
  if (!container) return;

  const typeOptions = Object.entries(state.passengerDiscounts)
    .map(([k, v]) => `<option value="${k}">${escapeHtml(v.label)}</option>`)
    .join('');

  let total = 0;
  container.innerHTML = state.draftPassengers
    .map((p, idx) => {
      const fare = estimatePaxFare(p.passengerType);
      total += fare;
      return `
      <div class="pax-row" data-idx="${idx}">
        <input type="text" class="pax-name" placeholder="乘客姓名 *" value="${escapeHtml(
          p.name
        )}" required />
        <input type="text" class="pax-idnum" placeholder="身分證 / 護照號碼 *" value="${escapeHtml(
          p.idNumber
        )}" required />
        <input type="text" class="pax-phone" placeholder="聯絡電話" value="${escapeHtml(
          p.phone
        )}" />
        <select class="pax-type">${typeOptions}</select>
        <span class="pax-fare-tag">NT$ ${fare.toLocaleString()}</span>
        <button type="button" class="btn-danger-sm remove-pax-btn" ${
          state.draftPassengers.length === 1 ? 'disabled' : ''
        }>移除</button>
      </div>`;
    })
    .join('');

  document.getElementById('composerTotalFare').textContent = `NT$ ${total.toLocaleString()}`;

  container.querySelectorAll('.pax-row').forEach((rowEl) => {
    const idx = Number(rowEl.dataset.idx);
    const sel = rowEl.querySelector('.pax-type');
    sel.value = state.draftPassengers[idx].passengerType;

    rowEl.querySelector('.pax-name').addEventListener('input', (e) => {
      state.draftPassengers[idx].name = e.target.value;
      state.draftPassengers[idx].passengerId = null;
    });
    rowEl.querySelector('.pax-idnum').addEventListener('input', (e) => {
      state.draftPassengers[idx].idNumber = e.target.value;
      state.draftPassengers[idx].passengerId = null;
    });
    rowEl.querySelector('.pax-phone').addEventListener('input', (e) => {
      state.draftPassengers[idx].phone = e.target.value;
    });
    sel.addEventListener('change', (e) => {
      state.draftPassengers[idx].passengerType = e.target.value;
      state.draftPassengers[idx].passengerId = null;
      renderDraftPassengers();
    });
    rowEl.querySelector('.remove-pax-btn').addEventListener('click', () => {
      state.draftPassengers.splice(idx, 1);
      renderDraftPassengers();
      renderSeatMap();
    });
  });
}

document.getElementById('submitReservationBtn')?.addEventListener('click', async () => {
  if (!state.selectedRun) return;
  const mode = getSelectedAssignmentMode();

  if (mode === 'MANUAL' && state.pickedSeatIds.length !== state.draftPassengers.length) {
    showToast(
      `手動選位模式下，請在座位圖點選 ${state.draftPassengers.length} 個座位（目前已選 ${state.pickedSeatIds.length} 個）`,
      true
    );
    return;
  }

  for (const p of state.draftPassengers) {
    if (!p.name.trim() || !p.idNumber.trim()) {
      showToast('請填妥每位乘車旅客的姓名與身分證字號', true);
      return;
    }
  }

  const btn = document.getElementById('submitReservationBtn');
  btn.disabled = true;
  btn.textContent = '訂位處理中...';

  try {
    const passengersPayload = state.draftPassengers.map((p, idx) => ({
      ...p,
      seatId: mode === 'MANUAL' ? state.pickedSeatIds[idx] : undefined,
    }));

    const res = await fetch('/api/reservations', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        usersId: state.currentUserId,
        runId: state.selectedRun.Run_ID,
        fromStationId: state.selectedRun.Boarding_Station_ID,
        toStationId: state.selectedRun.Alighting_Station_ID,
        seatClass: state.selectedRun.Seat_Class,
        assignmentMode: mode,
        passengers: passengersPayload,
      }),
    });
    const data = await res.json();
    if (!res.ok || !data.ok) throw new Error(data.message || '訂位失敗');

    await loadCurrentUsersPassengers();
    showToast(
      `訂位成功！訂位代號 #${data.reservation.Reservation_ID}（已鎖定座位，請完成付款開票）`
    );
    document.getElementById('orderScopeSelect').value = 'all';
    document.getElementById('orderStatusFilter').value = '';
    document.getElementById('orderIdSearchInput').value = '';
    switchTab('tab-orders');
  } catch (err) {
    showToast(err.message, true);
  } finally {
    btn.disabled = false;
    btn.textContent = '確認送出訂位';
  }
});

// ===== TAB 2: 訂單管理、付款與退票 =====
const STATUS_LABELS = {
  PENDING_PAYMENT: '待付款 (鎖位中)',
  PAID: '已付款・已開立車票',
  PARTIALLY_CANCELLED: '部分車票已退票',
  CANCELLED: '已全部取消退票',
};

document.getElementById('refreshOrdersBtn')?.addEventListener('click', loadOrders);
document.getElementById('orderScopeSelect')?.addEventListener('change', loadOrders);
document.getElementById('orderStatusFilter')?.addEventListener('change', loadOrders);
document.getElementById('orderIdSearchBtn')?.addEventListener('click', loadOrders);

async function loadOrders() {
  const container = document.getElementById('ordersListContainer');
  if (!container) return;

  const scope = document.getElementById('orderScopeSelect').value;
  const status = document.getElementById('orderStatusFilter').value;
  const reservationId = document.getElementById('orderIdSearchInput').value.trim();

  const qs = new URLSearchParams();
  if (scope === 'mine' && state.currentUserId) qs.set('usersId', state.currentUserId);
  if (status) qs.set('status', status);
  if (reservationId) qs.set('reservationId', reservationId);

  container.innerHTML = '<div class="card muted">正在載入訂單與 16 表關聯紀錄...</div>';

  try {
    const res = await fetch(`/api/reservations?${qs}`);
    const data = await res.json();
    if (!res.ok || !data.ok) throw new Error(data.message || '讀取訂單失敗');

    if (data.reservations.length === 0) {
      container.innerHTML = '<div class="card muted">查無符合條件的訂單紀錄。</div>';
      return;
    }

    container.innerHTML = data.reservations.map(renderOrderCardHtml).join('');
    bindOrderCardEvents(container, data.reservations);
  } catch (err) {
    container.innerHTML = `<div class="card" style="color:#b91c1c;">${escapeHtml(
      err.message
    )}</div>`;
  }
}

function renderOrderCardHtml(r) {
  const statusText = STATUS_LABELS[r.Reservation_Status] || r.Reservation_Status;
  const canPay = r.Reservation_Status === 'PENDING_PAYMENT';
  const activeDetails = r.Details.filter((d) => d.Detail_Status !== 'CANCELLED');
  const canCancel = activeDetails.length > 0 && r.Reservation_Status !== 'CANCELLED';

  const rowsHtml = r.Details.map((d) => {
    const isCancelled = d.Detail_Status === 'CANCELLED';
    const seatLabel = d.Car_No
      ? `${d.Car_No} 車 ${d.Seat_No} (${d.Seat_Class === 'Business' ? '商務' : '標準'})`
      : '未配位';
    const saStatus = d.Seat_Assignment?.Assignment_Status || '-';

    let ticketCell = '<span class="muted">付款後核發</span>';
    if (d.Ticket && d.Ticket.Ticket_Status === 'ISSUED') {
      ticketCell = `<button type="button" class="qr-btn view-qr-btn" data-res-id="${
        r.Reservation_ID
      }" data-detail-id="${d.Detail_ID}">檢視 QR 車票</button>`;
    } else if (isCancelled) {
      const fee = d.Cancellation_Item?.Cancellation_Fee ?? 0;
      const rfd = d.Refund ? `退款 NT$${d.Refund.Refund_Amount}` : '未付款免退費';
      ticketCell = `<span class="muted">已作廢（手續費 NT$${fee} / ${rfd}）</span>`;
    }

    return `
      <tr style="${isCancelled ? 'opacity:0.58;' : ''}">
        <td>
          ${
            !isCancelled
              ? `<input type="checkbox" class="cancel-detail-cb" data-res-id="${r.Reservation_ID}" value="${d.Detail_ID}" checked />`
              : '—'
          }
        </td>
        <td><strong>${escapeHtml(d.Passenger_Name)}</strong><br/><small class="muted">${escapeHtml(
      d.Passenger_Type_Label
    )}</small></td>
        <td><strong>${escapeHtml(d.Train_No)} 車次</strong><br/><small class="muted">${escapeHtml(
      d.Travel_Date
    )}</small></td>
        <td>${escapeHtml(d.Boarding_Station_Name)} ${escapeHtml(
      d.Departure_Time
    )} → ${escapeHtml(d.Alighting_Station_Name)} ${escapeHtml(
      d.Arrival_Time
    )}<br/><small class="muted">站序 Seq ${d.Boarding_Sequence} → ${
      d.Alighting_Sequence
    }</small></td>
        <td>${escapeHtml(seatLabel)}<br/><small class="muted">鎖位狀態: ${escapeHtml(
      saStatus
    )}</small></td>
        <td><strong>NT$ ${d.Fare.toLocaleString()}</strong></td>
        <td>${ticketCell}</td>
      </tr>`;
  }).join('');

  const resLogsHtml = r.Reservation_Logs.map(
    (l) =>
      `<li><code>${new Date(l.Changed_At).toLocaleString('zh-TW')}</code> [${escapeHtml(
        l.Old_Status
      )} → <strong>${escapeHtml(l.New_Status)}</strong>] ${escapeHtml(l.Change_Reason)}</li>`
  ).join('');

  const payLogsHtml = r.Payments.flatMap((p) =>
    p.Logs.map(
      (pl) =>
        `<li><code>${new Date(pl.Logged_At).toLocaleString('zh-TW')}</code> 金流單 <code>${escapeHtml(
          p.Transaction_No
        )}</code> (${escapeHtml(p.Payment_Method)}) — 回應碼 <code>${escapeHtml(
          pl.Response_Code
        )}</code>: ${escapeHtml(pl.Response_Message)} (Retry: ${pl.Retry_Count})</li>`
    )
  ).join('');

  return `
    <article class="order-card" data-res-id="${r.Reservation_ID}">
      <div class="order-card-head">
        <div>
          <strong>訂位代號：#${r.Reservation_ID}</strong>
          <span class="muted" style="margin-left:10px;">訂票會員：${escapeHtml(
            r.User_Name
          )} (${escapeHtml(r.User_Account)})</span>
          <div class="muted">建立時間：${new Date(r.Reservation_Time).toLocaleString(
            'zh-TW'
          )}</div>
        </div>
        <div style="text-align:right;">
          <span class="status-pill st-${escapeHtml(r.Reservation_Status)}">${escapeHtml(
    statusText
  )}</span>
          <div style="margin-top:4px;font-weight:800;color:#c2410c;">訂單總額：NT$ ${r.Total_Amount.toLocaleString()}</div>
        </div>
      </div>

      <div class="order-card-body">
        <div class="table-wrap">
          <table class="data-table">
            <thead>
              <tr>
                <th>選取</th>
                <th>乘客 / 票種</th>
                <th>車次 / 日期</th>
                <th>起訖區間</th>
                <th>座位 / 配位狀態</th>
                <th>票價</th>
                <th>電子車票 / 退票狀態</th>
              </tr>
            </thead>
            <tbody>${rowsHtml}</tbody>
          </table>
        </div>

        ${
          canPay || canCancel
            ? `
        <div class="order-actions-bar">
          <div class="pay-group">
            ${
              canPay
                ? `
              <select class="pay-method-sel" data-res-id="${r.Reservation_ID}">
                <option value="CREDIT_CARD">信用卡一次付清</option>
                <option value="LINE_PAY">LINE Pay</option>
                <option value="APPLE_PAY">Apple Pay</option>
                <option value="ATM">ATM 虛擬帳號</option>
              </select>
              <button type="button" class="btn-primary pay-order-btn" data-res-id="${r.Reservation_ID}">立即付款並開票</button>
              <button type="button" class="btn-outline-sm fail-pay-btn" data-res-id="${r.Reservation_ID}" title="寫入一筆失敗紀錄至 Payment_Log 以展示 Retry_Count">模擬刷卡失敗</button>
            `
                : '<span class="muted">已完成付款作業</span>'
            }
          </div>

          <div class="cancel-group">
            ${
              canCancel
                ? `
              <input type="text" class="cancel-reason-input" data-res-id="${r.Reservation_ID}" placeholder="退票原因（選填）" value="行程異動線上退票" />
              <button type="button" class="btn-danger-sm cancel-selected-btn" data-res-id="${r.Reservation_ID}">退勾選車票（釋放座位）</button>
            `
                : ''
            }
          </div>
        </div>`
            : ''
        }

        <details class="audit-details">
          <summary>展開稽核紀錄（Reservation_Log ${r.Reservation_Logs.length} 筆・Payment_Log ${
    r.Payments.length
  } 筆）</summary>
          <ul class="audit-list">
            ${resLogsHtml}
            ${payLogsHtml}
          </ul>
        </details>
      </div>
    </article>`;
}

function bindOrderCardEvents(container, reservations) {
  container.querySelectorAll('.pay-order-btn').forEach((btn) => {
    btn.addEventListener('click', () => handlePayOrder(btn.dataset.resId, false));
  });
  container.querySelectorAll('.fail-pay-btn').forEach((btn) => {
    btn.addEventListener('click', () => handlePayOrder(btn.dataset.resId, true));
  });
  container.querySelectorAll('.cancel-selected-btn').forEach((btn) => {
    btn.addEventListener('click', () => handleCancelOrder(btn.dataset.resId));
  });
  container.querySelectorAll('.view-qr-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const resObj = reservations.find(
        (r) => String(r.Reservation_ID) === String(btn.dataset.resId)
      );
      const detail = resObj?.Details.find(
        (d) => d.Detail_ID === Number(btn.dataset.detailId)
      );
      if (resObj && detail) openQrModal(resObj, detail);
    });
  });
}

async function handlePayOrder(resId, simulateFailure) {
  const sel = document.querySelector(`.pay-method-sel[data-res-id="${resId}"]`);
  const paymentMethod = sel ? sel.value : 'CREDIT_CARD';
  try {
    const res = await fetch(`/api/reservations/${resId}/pay`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ paymentMethod, simulateFailure }),
    });
    const data = await res.json();
    if (!res.ok || !data.ok) throw new Error(data.message || '付款失敗');

    if (simulateFailure) {
      showToast(
        `已模擬刷卡失敗並寫入 Payment_Log（展開下方稽核紀錄即可查看 Retry_Count）`,
        true
      );
    } else {
      showToast(`訂單 #${resId} 付款成功！已開立 QR Code 電子車票`);
    }
    loadOrders();
  } catch (err) {
    showToast(err.message, true);
  }
}

async function handleCancelOrder(resId) {
  const cbs = document.querySelectorAll(
    `.cancel-detail-cb[data-res-id="${resId}"]:checked`
  );
  const detailIds = Array.from(cbs).map((cb) => Number(cb.value));
  if (detailIds.length === 0) {
    showToast('請至少勾選 1 張要退票的車票明細', true);
    return;
  }
  const reasonInput = document.querySelector(
    `.cancel-reason-input[data-res-id="${resId}"]`
  );
  const reason = reasonInput ? reasonInput.value : '旅客線上退票';

  try {
    const res = await fetch(`/api/reservations/${resId}/cancel`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ detailIds, reason }),
    });
    const data = await res.json();
    if (!res.ok || !data.ok) throw new Error(data.message || '退票失敗');

    showToast(
      `訂單 #${resId} 已完成 ${detailIds.length} 張車票退票，座位已即時釋放回車廂座位池！`
    );
    loadOrders();
  } catch (err) {
    showToast(err.message, true);
  }
}

// ===== QR Code 電子票彈窗 =====
const qrModal = document.getElementById('qrModal');
document.getElementById('closeQrModalBtn')?.addEventListener('click', () => {
  qrModal?.classList.add('hidden');
});

function openQrModal(resObj, detail) {
  const body = document.getElementById('qrModalBody');
  if (!body || !detail.Ticket) return;
  body.innerHTML = `
    <div class="qr-ticket-visual">
      <div style="font-weight:800;font-size:1.1rem;color:#111827;">
        ${escapeHtml(detail.Travel_Date)}｜高鐵 ${escapeHtml(detail.Train_No)} 車次
      </div>
      <div style="font-size:1.15rem;font-weight:800;color:#c2410c;margin:6px 0;">
        ${escapeHtml(detail.Boarding_Station_Name)} (${escapeHtml(
    detail.Departure_Time
  )}) → ${escapeHtml(detail.Alighting_Station_Name)} (${escapeHtml(detail.Arrival_Time)})
      </div>
      <div>${detail.Car_No} 車 ${escapeHtml(detail.Seat_No)} 座｜${escapeHtml(
    detail.Passenger_Name
  )} (${escapeHtml(detail.Passenger_Type_Label)})</div>
      <div class="qr-fake-matrix" aria-hidden="true"></div>
      <div><code>${escapeHtml(detail.Ticket.QR_Code)}</code></div>
      <div class="muted" style="margin-top:6px;">Ticket_ID: #${
        detail.Ticket.Ticket_ID
      }｜狀態: ${escapeHtml(detail.Ticket.Ticket_Status)}</div>
    </div>`;
  qrModal?.classList.remove('hidden');
}

// ===== TAB 3: 營運統計儀表板 =====
document.getElementById('refreshAnalyticsBtn')?.addEventListener('click', loadAnalytics);
document.getElementById('havingInput')?.addEventListener('change', loadAnalytics);

async function loadAnalytics() {
  const minTicketHaving = document.getElementById('havingInput')?.value || 1;
  try {
    const res = await fetch(
      `/api/analytics/summary?minTicketHaving=${encodeURIComponent(minTicketHaving)}`
    );
    const data = await res.json();
    if (!res.ok || !data.ok) throw new Error(data.message || '載入統計失敗');

    const k = data.kpis;
    document.getElementById('kpiCardsGrid').innerHTML = `
      <div class="kpi-box"><div class="kpi-label">總訂位筆數</div><div class="kpi-val">${k.Total_Reservations}</div><div class="kpi-fn">COUNT(Reservation_ID)</div></div>
      <div class="kpi-box"><div class="kpi-label">有效車票張數</div><div class="kpi-val">${k.Active_Tickets}</div><div class="kpi-fn">COUNT(Detail_ID)</div></div>
      <div class="kpi-box"><div class="kpi-label">已開票實收營收</div><div class="kpi-val">NT$ ${k.Paid_Revenue.toLocaleString()}</div><div class="kpi-fn">SUM(Fare)</div></div>
      <div class="kpi-box"><div class="kpi-label">平均單張票價</div><div class="kpi-val">NT$ ${k.Avg_Ticket_Fare.toLocaleString()}</div><div class="kpi-fn">AVG(Fare)</div></div>
      <div class="kpi-box"><div class="kpi-label">最高 / 最低票價</div><div class="kpi-val">NT$ ${k.Max_Ticket_Fare} / ${k.Min_Ticket_Fare}</div><div class="kpi-fn">MAX(Fare) / MIN(Fare)</div></div>
      <div class="kpi-box"><div class="kpi-label">退票手續費 / 累計退款</div><div class="kpi-val">NT$ ${k.Cancellation_Fee_Income} / ${k.Total_Refunded}</div><div class="kpi-fn">SUM(Cancellation_Fee / Refund)</div></div>
    `;

    document.getElementById('stationStatsTableWrap').innerHTML = data.stationStats.length
      ? `<table class="data-table">
          <thead><tr><th>起程站</th><th>票數 COUNT</th><th>總營收 SUM</th><th>均價 AVG</th></tr></thead>
          <tbody>
            ${data.stationStats
              .map(
                (s) =>
                  `<tr><td><strong>${escapeHtml(s.Station_Name)}</strong> (${escapeHtml(
                    s.Station_Code
                  )})</td><td>${s.Ticket_Count} 張</td><td>NT$ ${s.Total_Revenue.toLocaleString()}</td><td>NT$ ${s.Avg_Fare.toLocaleString()}</td></tr>`
              )
              .join('')}
          </tbody>
        </table>`
      : '<p class="muted">尚無有效訂票資料</p>';

    document.getElementById('trainStatsTableWrap').innerHTML = data.trainStats.length
      ? `<table class="data-table">
          <thead><tr><th>車次</th><th>票數</th><th>總營收</th><th>最高 / 最低票價</th></tr></thead>
          <tbody>
            ${data.trainStats
              .map(
                (t) =>
                  `<tr><td><strong>${escapeHtml(
                    t.Train_No
                  )}</strong></td><td>${t.Active_Tickets} 張</td><td>NT$ ${t.Revenue.toLocaleString()}</td><td>NT$ ${
                    t.Max_Fare
                  } / ${t.Min_Fare}</td></tr>`
              )
              .join('')}
          </tbody>
        </table>`
      : `<p class="muted">無符合 HAVING COUNT &gt;= ${escapeHtml(
          minTicketHaving
        )} 的車次</p>`;

    const maxPaxCount = Math.max(1, ...data.passengerTypeStats.map((p) => p.Count));
    document.getElementById('paxTypeBarsWrap').innerHTML = data.passengerTypeStats
      .map((p) => {
        const pct = Math.round((p.Count / maxPaxCount) * 100);
        return `
          <div>
            <div class="bar-item-head">
              <strong>${escapeHtml(p.Label)} (<code>${escapeHtml(
          p.Passenger_Type
        )}</code>)</strong>
              <span>${p.Count} 張｜NT$ ${p.Revenue.toLocaleString()}</span>
            </div>
            <div class="bar-track"><div class="bar-fill" style="width:${pct}%"></div></div>
          </div>`;
      })
      .join('');

    document.getElementById('sqlShowcaseContainer').innerHTML = data.sqlShowcases
      .map(
        (item) => `
        <div class="sql-block">
          <div class="sql-block-head">
            <span>${escapeHtml(item.title)}</span>
            <div>${item.tags
              .map((t) => `<span class="badge-sql" style="margin-left:4px;">${escapeHtml(t)}</span>`)
              .join('')}</div>
          </div>
          <pre class="sql-pre">${escapeHtml(item.sql)}</pre>
        </div>`
      )
      .join('');
  } catch (err) {
    showToast(err.message, true);
  }
}

// ===== TAB 4: 高鐵 AI 規則助手（RAG Chatbot） =====
const aiBadge = document.getElementById('aiBadge');
const chatMessages = document.getElementById('chatMessages');
const chatForm = document.getElementById('chatForm');
const chatInput = document.getElementById('chatInput');
const chatSendBtn = document.getElementById('chatSendBtn');
const quickChips = document.querySelectorAll('#tab-ai .chip');
const chatHistory = [];

function formatBotText(text) {
  return escapeHtml(text)
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    .replace(/\n/g, '<br />');
}

function appendMessage(role, text, options = {}) {
  const wrapper = document.createElement('div');
  wrapper.className = `msg ${role === 'user' ? 'msg-user' : 'msg-bot'}${
    options.isError ? ' msg-error' : ''
  }`;

  const bubble = document.createElement('div');
  bubble.className = 'msg-bubble';
  if (role === 'user') {
    bubble.textContent = text;
  } else {
    bubble.innerHTML = formatBotText(text);
  }
  wrapper.appendChild(bubble);

  if (Array.isArray(options.sources) && options.sources.length > 0) {
    const sourcesDiv = document.createElement('div');
    sourcesDiv.className = 'msg-sources';
    options.sources.forEach((src) => {
      const tag = document.createElement('span');
      tag.className = 'source-tag';
      tag.textContent = `參考規則：${src}`;
      sourcesDiv.appendChild(tag);
    });
    wrapper.appendChild(sourcesDiv);
  }

  chatMessages.appendChild(wrapper);
  chatMessages.scrollTop = chatMessages.scrollHeight;
  return wrapper;
}

async function checkAiStatus() {
  if (!aiBadge) return;
  try {
    const res = await fetch('/api/ai/status');
    const data = await res.json();
    if (data.configured) {
      aiBadge.className = 'ai-badge ai-badge-ready';
      aiBadge.textContent = `AI 已就緒（${data.model}）`;
    } else {
      aiBadge.className = 'ai-badge ai-badge-warn';
      aiBadge.textContent = '尚未設定 AI 金鑰';
    }
  } catch {
    aiBadge.className = 'ai-badge ai-badge-warn';
    aiBadge.textContent = '無法取得 AI 狀態';
  }
}

async function sendChatMessage(question) {
  const trimmed = question.trim();
  if (!trimmed) return;

  appendMessage('user', trimmed);
  chatInput.value = '';
  chatInput.disabled = true;
  chatSendBtn.disabled = true;
  chatSendBtn.textContent = '思考中...';

  const loadingNode = appendMessage('bot', '正在檢索高鐵規則知識庫並整理回答...');

  try {
    const res = await fetch('/api/ai/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        message: trimmed,
        history: chatHistory,
      }),
    });
    const data = await res.json();
    loadingNode.remove();

    if (res.ok && data.ok) {
      appendMessage('bot', data.reply, { sources: data.sources });
      chatHistory.push({ role: 'user', text: trimmed });
      chatHistory.push({ role: 'model', text: data.reply });
      if (chatHistory.length > 12) {
        chatHistory.splice(0, chatHistory.length - 12);
      }
    } else {
      appendMessage('bot', data.message || '無法取得 AI 回覆，請稍後再試。', {
        isError: true,
      });
    }
  } catch (err) {
    loadingNode.remove();
    appendMessage('bot', '連線失敗：' + err.message, { isError: true });
  } finally {
    chatInput.disabled = false;
    chatSendBtn.disabled = false;
    chatSendBtn.textContent = '送出';
    chatInput.focus();
  }
}

if (chatForm) {
  chatForm.addEventListener('submit', (e) => {
    e.preventDefault();
    sendChatMessage(chatInput.value);
  });
}

quickChips.forEach((chip) => {
  chip.addEventListener('click', () => {
    if (chatSendBtn.disabled) return;
    const q = chip.getAttribute('data-q');
    if (q) sendChatMessage(q);
  });
});

// ===== TAB 5: Azure SQL Database 連線檢查 =====
const checkBtn = document.getElementById('checkBtn');
const statusBox = document.getElementById('statusBox');

async function checkHealth() {
  checkBtn.disabled = true;
  checkBtn.textContent = '連線測試中...';
  statusBox.className = 'status-box status-loading';
  statusBox.textContent =
    '正在連線至 Azure SQL Database（若資料庫剛從休眠喚醒可能需要 15~30 秒）...';

  try {
    const res = await fetch('/api/health');
    const data = await res.json();

    if (res.ok && data.ok) {
      statusBox.className = 'status-box status-ok';
      statusBox.innerHTML = `
        <strong>連線成功！</strong><br />
        資料庫名稱：<code>${escapeHtml(data.databaseName)}</code><br />
        伺服器時間：<code>${new Date(data.serverTime).toLocaleString('zh-TW')}</code><br />
        版本：<code>${escapeHtml(data.version)}</code>
      `;
    } else {
      statusBox.className = 'status-box status-error';
      statusBox.innerHTML = `
        <strong>尚未連線成功</strong><br />
        訊息：${escapeHtml(data.message || '未知錯誤')}
        ${data.hint ? `<br /><small>${escapeHtml(data.hint)}</small>` : ''}
      `;
    }
  } catch (err) {
    statusBox.className = 'status-box status-error';
    statusBox.textContent = '無法連線至後端 API：' + err.message;
  } finally {
    checkBtn.disabled = false;
    checkBtn.textContent = '測試 Azure SQL 連線';
  }
}

if (checkBtn) {
  checkBtn.addEventListener('click', checkHealth);
}

// 啟動頁面初始化
initApp();
checkAiStatus();
