/**
 * ============================================================================
 * 檔案：frontend/js/main.js（前端單頁應用主控制腳本）
 *
 * 【DEMO 導覽目錄】
 *  1. 會員認證模組（authFetch / 登入 / 註冊 / 登出 / RBAC 管理員分頁自動顯示）
 *  2. 車次查詢與線上訂位（起訖站互換、區間餘位顯示、車廂座位圖手動選位、一人多張票）
 *  3. 訂單管理、付款與退票（線上付款核發 QR 電子車票、勾選單張部分退票或整筆退票）
 *  4. 營運統計儀表板（管理員專屬，呼叫受 requireAdmin 保護的聚合查詢 API）
 *  5. AI 智慧客服（對話查班次互動卡片、一鍵訂票、對話換座位與 RAG 規則問答）
 *  6. 關於本專題（Azure SQL 即時連通檢查與 ER 圖展示）
 * ============================================================================
 */

const AUTH_TOKEN_KEY = 'thsr_auth_token';

// ===== 全域狀態 =====
const state = {
  stations: [],
  availableDates: [],
  passengerDiscounts: {
    ADULT: { label: '全票', rate: 1.0 },
    CHILD: { label: '孩童票 (5折)', rate: 0.5 },
    SENIOR: { label: '敬老票 (5折)', rate: 0.5 },
    DISABLED: { label: '愛心票 (5折)', rate: 0.5 },
  },
  token: localStorage.getItem(AUTH_TOKEN_KEY) || null,
  currentUser: null,
  savedPassengers: [],
  lastSearchRuns: [],
  selectedRun: null,
  seatMapSeats: [],
  pickedSeatIds: [],
  draftPassengers: [],
};

function authFetch(url, options = {}) {
  const headers = { ...(options.headers || {}) };
  if (state.token) {
    headers.Authorization = `Bearer ${state.token}`;
  }
  return fetch(url, { ...options, headers });
}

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

// ===== 初始化車站與會員登入狀態 =====
async function initApp() {
  const tomorrow = new Date(Date.now() + 86400000);
  const yyyy = tomorrow.getFullYear();
  const mm = String(tomorrow.getMonth() + 1).padStart(2, '0');
  const dd = String(tomorrow.getDate()).padStart(2, '0');
  const dateInput = document.getElementById('travelDateInput');
  if (dateInput) dateInput.value = `${yyyy}-${mm}-${dd}`;

  try {
    const stRes = await fetch('/api/stations');
    const stData = await stRes.json();

    if (stData.ok) {
      state.stations = stData.stations;
      state.availableDates = stData.availableDates || [];
      state.passengerDiscounts = stData.passengerDiscounts || state.passengerDiscounts;
      if (dateInput && state.availableDates.length > 0) {
        dateInput.min = state.availableDates[0];
        dateInput.max = state.availableDates[state.availableDates.length - 1];
        if (!state.availableDates.includes(dateInput.value)) {
          dateInput.value = state.availableDates[Math.min(1, state.availableDates.length - 1)];
        }
      }
      renderStationDropdowns();
    }

    await restoreAuthSession();
    await runTrainSearch();
  } catch (err) {
    showToast('載入資料失敗：' + err.message, true);
  }
}

async function restoreAuthSession() {
  if (!state.token) {
    renderAuthBar();
    return;
  }
  try {
    const res = await authFetch('/api/auth/me');
    const data = await res.json();
    if (res.ok && data.ok) {
      state.currentUser = data.user;
      await loadCurrentUsersPassengers();
    } else {
      clearAuthSession();
    }
  } catch {
    clearAuthSession();
  }
  renderAuthBar();
}

function setAuthSession(token, user) {
  state.token = token;
  state.currentUser = user;
  localStorage.setItem(AUTH_TOKEN_KEY, token);
  renderAuthBar();
}

function clearAuthSession() {
  state.token = null;
  state.currentUser = null;
  state.savedPassengers = [];
  localStorage.removeItem(AUTH_TOKEN_KEY);
  renderAuthBar();
  renderSavedPassengerChips();
}

function renderAuthBar() {
  const guestBar = document.getElementById('authGuestBar');
  const memberBar = document.getElementById('authMemberBar');
  const greeting = document.getElementById('currentUserGreeting');
  const adminTabBtn = document.getElementById('adminAnalyticsTabBtn');
  if (!guestBar || !memberBar) return;

  const isAdmin = Boolean(state.currentUser?.isAdmin);
  adminTabBtn?.classList.toggle('hidden', !isAdmin);

  if (!isAdmin && document.getElementById('tab-analytics')?.classList.contains('active')) {
    switchTab('tab-booking');
  }

  if (state.currentUser) {
    guestBar.classList.add('hidden');
    memberBar.classList.remove('hidden');
    greeting.textContent = isAdmin
      ? `您好，${state.currentUser.Name}（管理員）`
      : `您好，${state.currentUser.Name}`;
  } else {
    guestBar.classList.remove('hidden');
    memberBar.classList.add('hidden');
    greeting.textContent = '';
  }
}

function renderStationDropdowns() {
  const fromSel = document.getElementById('fromStationSelect');
  const toSel = document.getElementById('toStationSelect');
  if (!fromSel || !toSel) return;

  const optsHtml = state.stations
    .map((s) => `<option value="${s.Station_ID}">${escapeHtml(s.Station_Name)}</option>`)
    .join('');

  fromSel.innerHTML = optsHtml;
  toSel.innerHTML = optsHtml;
  fromSel.value = '2'; // 預設台北
  toSel.value = '12'; // 預設左營
}

async function loadCurrentUsersPassengers() {
  if (!state.currentUser) {
    state.savedPassengers = [];
    renderSavedPassengerChips();
    return;
  }
  const res = await authFetch('/api/users/me/passengers');
  const data = await res.json();
  if (res.ok && data.ok) {
    state.savedPassengers = data.passengers;
    renderSavedPassengerChips();
  }
}

// ===== 正式會員登入 / 註冊 / 登出 Modal =====
const authModal = document.getElementById('authModal');
const loginForm = document.getElementById('loginForm');
const registerForm = document.getElementById('registerForm');
const authModalError = document.getElementById('authModalError');
const switchToLoginTab = document.getElementById('switchToLoginTab');
const switchToRegisterTab = document.getElementById('switchToRegisterTab');

function setAuthModalMode(mode) {
  const isLogin = mode === 'login';
  switchToLoginTab?.classList.toggle('active', isLogin);
  switchToRegisterTab?.classList.toggle('active', !isLogin);
  loginForm?.classList.toggle('hidden', !isLogin);
  registerForm?.classList.toggle('hidden', isLogin);
  authModalError?.classList.add('hidden');
}

function openAuthModal(mode = 'login') {
  setAuthModalMode(mode);
  authModal?.classList.remove('hidden');
}

function closeAuthModal() {
  authModal?.classList.add('hidden');
  authModalError?.classList.add('hidden');
}

function showAuthError(msg) {
  if (!authModalError) return;
  authModalError.textContent = msg;
  authModalError.classList.remove('hidden');
}

document.getElementById('openLoginBtn')?.addEventListener('click', () => openAuthModal('login'));
document.getElementById('openRegisterBtn')?.addEventListener('click', () => openAuthModal('register'));
document.getElementById('closeAuthModalBtn')?.addEventListener('click', closeAuthModal);
switchToLoginTab?.addEventListener('click', () => setAuthModalMode('login'));
switchToRegisterTab?.addEventListener('click', () => setAuthModalMode('register'));

document.getElementById('logoutBtn')?.addEventListener('click', () => {
  clearAuthSession();
  showToast('您已安全登出會員');
  if (document.getElementById('tab-orders')?.classList.contains('active')) {
    loadOrders();
  }
});

loginForm?.addEventListener('submit', async (e) => {
  e.preventDefault();
  authModalError?.classList.add('hidden');
  const btn = document.getElementById('loginSubmitBtn');
  btn.disabled = true;
  btn.textContent = '登入中...';

  try {
    const res = await fetch('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        account: document.getElementById('loginAccount').value,
        password: document.getElementById('loginPassword').value,
      }),
    });
    const data = await res.json();
    if (!res.ok || !data.ok) throw new Error(data.message || '登入失敗');

    setAuthSession(data.token, data.user);
    await loadCurrentUsersPassengers();
    closeAuthModal();
    e.target.reset();
    showToast(`歡迎回來，${data.user.Name}！`);

    if (document.getElementById('tab-orders')?.classList.contains('active')) {
      loadOrders();
    }
  } catch (err) {
    showAuthError(err.message);
  } finally {
    btn.disabled = false;
    btn.textContent = '登入';
  }
});

registerForm?.addEventListener('submit', async (e) => {
  e.preventDefault();
  authModalError?.classList.add('hidden');

  const password = document.getElementById('regPassword').value;
  const confirmPwd = document.getElementById('regPasswordConfirm').value;
  if (password !== confirmPwd) {
    showAuthError('兩次輸入的密碼不一致，請重新確認');
    return;
  }

  const btn = document.getElementById('registerSubmitBtn');
  btn.disabled = true;
  btn.textContent = '註冊中...';

  try {
    const res = await fetch('/api/auth/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        account: document.getElementById('regAccount').value,
        password,
        name: document.getElementById('regName').value,
        email: document.getElementById('regEmail').value,
        phone: document.getElementById('regPhone').value,
      }),
    });
    const data = await res.json();
    if (!res.ok || !data.ok) throw new Error(data.message || '註冊失敗');

    setAuthSession(data.token, data.user);
    await loadCurrentUsersPassengers();
    closeAuthModal();
    e.target.reset();
    showToast(`註冊成功！歡迎加入，${data.user.Name}`);

    if (document.getElementById('tab-orders')?.classList.contains('active')) {
      loadOrders();
    }
  } catch (err) {
    showAuthError(err.message);
  } finally {
    btn.disabled = false;
    btn.textContent = '完成註冊並登入';
  }
});

// ===== TAB 1: 車次查詢與訂票 =====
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

  listEl.innerHTML = '<p class="muted">正在查詢可預訂班次...</p>';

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
    metaEl.textContent = `共 ${data.runs.length} 班可預訂列車（${
      seatClass === 'BUSINESS' ? '商務車廂' : '標準車廂'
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
              <span>${escapeHtml(r.Boarding_Station_Name)}</span>
            </div>
            <div class="duration-arrow">
              <div>${r.Duration_Minutes} 分鐘</div>
              <div class="duration-line"></div>
              <div>直達</div>
            </div>
            <div class="time-point">
              <strong>${escapeHtml(r.Arrival_Time)}</strong>
              <span>${escapeHtml(r.Alighting_Station_Name)}</span>
            </div>
          </div>

          <div class="stops-line">
            停靠站：${escapeHtml(stopNames)}
          </div>

          <div class="train-price-col">
            <div class="price-tag">NT$ ${r.Base_Adult_Fare.toLocaleString()} <small>起</small></div>
            <div class="seat-remain ${lowClass}">尚有 ${r.Available_Seats} 席</div>
          </div>

          <div>
            <button type="button" class="btn-primary select-run-btn" data-run-id="${r.Run_ID}" ${
          r.Available_Seats === 0 ? 'disabled' : ''
        }>
              ${r.Available_Seats === 0 ? '已客滿' : '選擇此班次'}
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
      { passengerId: null, name: '', idNumber: '', phone: '', passengerType: 'ADULT' },
    ];
  }

  document.getElementById('selectedRunSummary').textContent = `${run.Travel_Date}｜${
    run.Train_No
  } 車次｜${run.Boarding_Station_Name} (${run.Departure_Time}) → ${
    run.Alighting_Station_Name
  } (${run.Arrival_Time})｜${run.Seat_Class === 'BUSINESS' ? '商務車廂' : '標準車廂'}`;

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
    const sortedRows = Array.from(rowsMap.entries()).sort((a, b) => Number(a[0]) - Number(b[0]));
    for (const [rowNum, cols] of sortedRows) {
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
          ${renderBtn('B')}
          <span class="aisle-label">走道</span>
          ${renderBtn('C')}
          ${renderBtn('D')}
        </div>`;
    }

    html += `
      <div class="car-box">
        <div class="car-title">第 ${carNo} 車廂（A/D 靠窗・B/C 走道）</div>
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
    wrap.innerHTML = '<span class="muted">請於下方填寫乘車旅客資料</span>';
    return;
  }
  wrap.innerHTML = state.savedPassengers
    .map((p) => {
      const typeLabel = state.passengerDiscounts[p.Passenger_Type]?.label || p.Passenger_Type;
      return `<button type="button" class="chip add-saved-pax-btn" data-pax-id="${
        p.Passenger_ID
      }">+ 帶入常用乘客：${escapeHtml(p.Name)} (${escapeHtml(typeLabel)})</button>`;
    })
    .join('');

  wrap.querySelectorAll('.add-saved-pax-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (state.draftPassengers.length >= 10) {
        showToast('單筆訂位最多可預訂 10 張車票', true);
        return;
      }
      const pax = state.savedPassengers.find(
        (p) => p.Passenger_ID === Number(btn.dataset.paxId)
      );
      if (!pax) return;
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

document.getElementById('addSamePaxBtn')?.addEventListener('click', () => {
  if (state.draftPassengers.length >= 10) {
    showToast('單筆訂位最多可預訂 10 張車票', true);
    return;
  }
  const base = state.draftPassengers[0] || {
    passengerId: null,
    name: state.currentUser?.Name || '',
    idNumber: '',
    phone: state.currentUser?.Phone || '',
    passengerType: 'ADULT',
  };
  state.draftPassengers.push({ ...base });
  renderDraftPassengers();
  renderSeatMap();
});

document.getElementById('addBlankPaxBtn')?.addEventListener('click', () => {
  if (state.draftPassengers.length >= 10) {
    showToast('單筆訂位最多可預訂 10 位旅客', true);
    return;
  }
  state.draftPassengers.push({
    passengerId: null,
    name: '',
    idNumber: '',
    phone: '',
    passengerType: 'ADULT',
  });
  renderDraftPassengers();
  renderSeatMap();
});

function estimatePaxFare(passengerType) {
  if (!state.selectedRun) return 0;
  const base = state.selectedRun.Base_Adult_Fare;
  const rate = state.passengerDiscounts[passengerType]?.rate ?? 1.0;
  return Math.round(base * rate);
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
  if (!state.currentUser) {
    showToast('請先登入會員後再送出訂位', true);
    openAuthModal('login');
    return;
  }
  const mode = getSelectedAssignmentMode();

  if (mode === 'MANUAL' && state.pickedSeatIds.length !== state.draftPassengers.length) {
    showToast(
      `請在車廂座位圖選擇 ${state.draftPassengers.length} 個座位（目前已選 ${state.pickedSeatIds.length} 個）`,
      true
    );
    return;
  }

  for (const p of state.draftPassengers) {
    if (!p.name.trim() || !p.idNumber.trim()) {
      showToast('請填寫每位旅客的姓名與身分證字號', true);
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

    const res = await authFetch('/api/reservations', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        runId: state.selectedRun.Run_ID,
        fromStationId: state.selectedRun.Boarding_Station_ID,
        toStationId: state.selectedRun.Alighting_Station_ID,
        seatClass: state.selectedRun.Seat_Class,
        assignmentMode: mode,
        passengers: passengersPayload,
      }),
    });
    const data = await res.json();
    if (res.status === 401) {
      clearAuthSession();
      openAuthModal('login');
      throw new Error(data.message || '請重新登入會員');
    }
    if (!res.ok || !data.ok) throw new Error(data.message || '訂位失敗');

    await loadCurrentUsersPassengers();
    showToast(
      `訂位成功！您的訂位代號為 #${data.reservation.Reservation_ID}，請於期限內完成付款`
    );
    document.getElementById('orderStatusFilter').value = '';
    document.getElementById('orderIdSearchInput').value = '';
    switchTab('tab-orders');
  } catch (err) {
    showToast(err.message, true);
  } finally {
    btn.disabled = false;
    btn.textContent = '確認訂位';
  }
});

// ===== TAB 2: 訂單管理與退票 =====
const STATUS_LABELS = {
  PENDING: '待付款',
  PENDING_PAYMENT: '待付款',
  PAID: '已付款',
  PARTIALLY_CANCELLED: '部分退票',
  CANCELLED: '已取消',
  EXPIRED: '已逾期',
};

const SEAT_STATUS_LABELS = {
  HELD: '已保留座位',
  CONFIRMED: '已確認座位',
  RELEASED: '已釋放',
};

document.getElementById('refreshOrdersBtn')?.addEventListener('click', loadOrders);
document.getElementById('orderStatusFilter')?.addEventListener('change', loadOrders);
document.getElementById('orderIdSearchBtn')?.addEventListener('click', loadOrders);

async function loadOrders() {
  const container = document.getElementById('ordersListContainer');
  if (!container) return;

  if (!state.currentUser) {
    container.innerHTML = `
      <div class="card login-prompt-card">
        <p>請先登入會員帳號，即可查看您的訂位紀錄、完成線上付款或辦理退票。</p>
        <button type="button" id="ordersPromptLoginBtn" class="btn-primary">立即登入 / 註冊</button>
      </div>`;
    document.getElementById('ordersPromptLoginBtn')?.addEventListener('click', () => {
      openAuthModal('login');
    });
    return;
  }

  const status = document.getElementById('orderStatusFilter').value;
  const reservationId = document.getElementById('orderIdSearchInput').value.trim();

  const qs = new URLSearchParams();
  if (status) qs.set('status', status);
  if (reservationId) qs.set('reservationId', reservationId);

  container.innerHTML = '<div class="card muted">正在載入您的訂單資料...</div>';

  try {
    const res = await authFetch(`/api/reservations?${qs}`);
    const data = await res.json();
    if (res.status === 401) {
      clearAuthSession();
      loadOrders();
      return;
    }
    if (!res.ok || !data.ok) throw new Error(data.message || '讀取訂單失敗');

    if (data.reservations.length === 0) {
      container.innerHTML = '<div class="card muted">您目前尚無符合條件的訂位紀錄。</div>';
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
  const canPay = r.Reservation_Status === 'PENDING' || r.Reservation_Status === 'PENDING_PAYMENT';
  const activeDetails = r.Details.filter((d) => d.Detail_Status !== 'CANCELLED');
  const canCancel =
    activeDetails.length > 0 &&
    r.Reservation_Status !== 'CANCELLED' &&
    r.Reservation_Status !== 'EXPIRED';

  const rowsHtml = r.Details.map((d) => {
    const isCancelled = d.Detail_Status === 'CANCELLED';
    const seatLabel = d.Car_No
      ? `${d.Car_No} 車 ${d.Seat_No} (${d.Seat_Class === 'BUSINESS' ? '商務' : '標準'})`
      : '尚未劃位';
    const saStatusText =
      SEAT_STATUS_LABELS[d.Seat_Assignment?.Assignment_Status] || '';

    let ticketCell = '<span class="muted">付款後核發</span>';
    if (d.Ticket && (d.Ticket.Ticket_Status === 'VALID' || d.Ticket.Ticket_Status === 'ISSUED')) {
      ticketCell = `<button type="button" class="qr-btn view-qr-btn" data-res-id="${
        r.Reservation_ID
      }" data-detail-id="${d.Detail_ID}">檢視電子車票</button>`;
    } else if (d.Ticket && d.Ticket.Ticket_Status === 'USED') {
      ticketCell = '<span class="muted">已使用搭乘</span>';
    } else if (isCancelled) {
      const fee = d.Cancellation_Item?.Cancellation_Fee ?? 0;
      const rfd = d.Refund ? `已退款 NT$${d.Refund.Refund_Amount}` : '未付款取消';
      ticketCell = `<span class="muted">已退票（手續費 NT$${fee}・${rfd}）</span>`;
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
    )} → ${escapeHtml(d.Alighting_Station_Name)} ${escapeHtml(d.Arrival_Time)}</td>
        <td>${escapeHtml(seatLabel)}<br/><small class="muted">${escapeHtml(
      saStatusText
    )}</small></td>
        <td><strong>NT$ ${d.Fare.toLocaleString()}</strong></td>
        <td>${ticketCell}</td>
      </tr>`;
  }).join('');

  const resLogsHtml = r.Reservation_Logs.map(
    (l) =>
      `<li>${new Date(l.Changed_At).toLocaleString('zh-TW')} — ${escapeHtml(
        l.Change_Reason
      )}</li>`
  ).join('');

  return `
    <article class="order-card" data-res-id="${r.Reservation_ID}">
      <div class="order-card-head">
        <div>
          <strong>訂位代號：#${r.Reservation_ID}</strong>
          <span class="muted" style="margin-left:10px;">訂購人：${escapeHtml(
            r.User_Name
          )}</span>
          <div class="muted">訂位時間：${new Date(r.Reservation_Time).toLocaleString(
            'zh-TW'
          )}</div>
        </div>
        <div style="text-align:right;">
          <span class="status-pill st-${escapeHtml(r.Reservation_Status)}">${escapeHtml(
    statusText
  )}</span>
          <div style="margin-top:4px;font-weight:800;color:#c2410c;">總金額：NT$ ${r.Total_Amount.toLocaleString()}</div>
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
                <th>座位</th>
                <th>票價</th>
                <th>電子車票 / 狀態</th>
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
                <option value="ATM">ATM 轉帳</option>
              </select>
              <button type="button" class="btn-primary pay-order-btn" data-res-id="${r.Reservation_ID}">立即付款取票</button>
            `
                : '<span class="muted">已完成付款</span>'
            }
          </div>

          <div class="cancel-group">
            ${
              canCancel
                ? `
              <input type="text" class="cancel-reason-input" data-res-id="${r.Reservation_ID}" placeholder="退票原因（選填）" value="行程異動" />
              <button type="button" class="btn-danger-sm cancel-selected-btn" data-res-id="${r.Reservation_ID}">退勾選車票</button>
            `
                : ''
            }
          </div>
        </div>`
            : ''
        }

        <details class="audit-details">
          <summary>查看訂單異動紀錄（${r.Reservation_Logs.length} 筆）</summary>
          <ul class="audit-list">${resLogsHtml}</ul>
        </details>
      </div>
    </article>`;
}

function bindOrderCardEvents(container, reservations) {
  container.querySelectorAll('.pay-order-btn').forEach((btn) => {
    btn.addEventListener('click', () => handlePayOrder(btn.dataset.resId));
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

async function handlePayOrder(resId) {
  const sel = document.querySelector(`.pay-method-sel[data-res-id="${resId}"]`);
  const paymentMethod = sel ? sel.value : 'CREDIT_CARD';
  try {
    const res = await authFetch(`/api/reservations/${resId}/pay`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ paymentMethod }),
    });
    const data = await res.json();
    if (!res.ok || !data.ok) throw new Error(data.message || '付款失敗');

    showToast(`訂單 #${resId} 付款成功！已為您核發行動電子車票`);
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
    showToast('請至少勾選 1 張要退票的車票', true);
    return;
  }
  const reasonInput = document.querySelector(
    `.cancel-reason-input[data-res-id="${resId}"]`
  );
  const reason = reasonInput ? reasonInput.value : '旅客線上退票';

  try {
    const res = await authFetch(`/api/reservations/${resId}/cancel`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ detailIds, reason }),
    });
    const data = await res.json();
    if (!res.ok || !data.ok) throw new Error(data.message || '退票失敗');

    showToast(`訂單 #${resId} 已完成 ${detailIds.length} 張車票退票作業`);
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
      <div class="muted" style="margin-top:6px;">電子票號 #${detail.Ticket.Ticket_ID}｜請於閘門感應進站</div>
    </div>`;
  qrModal?.classList.remove('hidden');
}

// ===== ADMIN ONLY: 營運統計儀表板 =====
document.getElementById('refreshAnalyticsBtn')?.addEventListener('click', loadAnalytics);
document.getElementById('havingInput')?.addEventListener('change', loadAnalytics);

async function loadAnalytics() {
  if (!state.currentUser?.isAdmin) {
    showToast('此功能僅限營運管理員帳號檢視', true);
    switchTab('tab-booking');
    return;
  }

  const minTicketHaving = document.getElementById('havingInput')?.value || 1;
  try {
    const res = await authFetch(
      `/api/analytics/summary?minTicketHaving=${encodeURIComponent(minTicketHaving)}`
    );
    const data = await res.json();
    if (!res.ok || !data.ok) throw new Error(data.message || '載入營運統計失敗');

    const k = data.kpis;
    document.getElementById('kpiCardsGrid').innerHTML = `
      <div class="kpi-box"><div class="kpi-label">總訂位筆數</div><div class="kpi-val">${k.Total_Reservations.toLocaleString()} 筆</div></div>
      <div class="kpi-box"><div class="kpi-label">有效車票張數</div><div class="kpi-val">${k.Active_Tickets.toLocaleString()} 張</div></div>
      <div class="kpi-box"><div class="kpi-label">實收票款營收</div><div class="kpi-val">NT$ ${k.Paid_Revenue.toLocaleString()}</div></div>
      <div class="kpi-box"><div class="kpi-label">平均單張票價</div><div class="kpi-val">NT$ ${k.Avg_Ticket_Fare.toLocaleString()}</div></div>
      <div class="kpi-box"><div class="kpi-label">最高 / 最低票價</div><div class="kpi-val">NT$ ${k.Max_Ticket_Fare} / ${k.Min_Ticket_Fare}</div></div>
      <div class="kpi-box"><div class="kpi-label">退票手續費 / 累計退款</div><div class="kpi-val">NT$ ${k.Cancellation_Fee_Income.toLocaleString()} / ${k.Total_Refunded.toLocaleString()}</div></div>
    `;

    document.getElementById('stationStatsTableWrap').innerHTML = data.stationStats.length
      ? `<table class="data-table">
          <thead><tr><th>起程站</th><th>票數</th><th>總營收</th><th>平均票價</th></tr></thead>
          <tbody>
            ${data.stationStats
              .map(
                (s) =>
                  `<tr><td><strong>${escapeHtml(s.Station_Name)}</strong></td><td>${s.Ticket_Count.toLocaleString()} 張</td><td>NT$ ${s.Total_Revenue.toLocaleString()}</td><td>NT$ ${s.Avg_Fare.toLocaleString()}</td></tr>`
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
                  `<tr><td><strong>${escapeHtml(t.Train_No)}</strong></td><td>${t.Active_Tickets.toLocaleString()} 張</td><td>NT$ ${t.Revenue.toLocaleString()}</td><td>NT$ ${t.Max_Fare} / ${t.Min_Fare}</td></tr>`
              )
              .join('')}
          </tbody>
        </table>`
      : `<p class="muted">無符合最少 ${escapeHtml(minTicketHaving)} 張票數條件的車次</p>`;

    const maxPaxCount = Math.max(1, ...data.passengerTypeStats.map((p) => p.Count));
    document.getElementById('paxTypeBarsWrap').innerHTML = data.passengerTypeStats
      .map((p) => {
        const pct = Math.round((p.Count / maxPaxCount) * 100);
        return `
          <div>
            <div class="bar-item-head">
              <strong>${escapeHtml(p.Label)}</strong>
              <span>${p.Count.toLocaleString()} 張｜NT$ ${p.Revenue.toLocaleString()}</span>
            </div>
            <div class="bar-track"><div class="bar-fill" style="width:${pct}%"></div></div>
          </div>`;
      })
      .join('');
  } catch (err) {
    showToast(err.message, true);
  }
}

// ===== TAB 3: AI 智慧客服 =====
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

  // 互動班次快速訂票卡片
  if (Array.isArray(options.trainCards) && options.trainCards.length > 0) {
    const cardsBox = document.createElement('div');
    cardsBox.className = 'chat-extra-cards';
    options.trainCards.forEach((r) => {
      const card = document.createElement('div');
      card.className = 'chat-train-card';
      card.innerHTML = `
        <div>
          <strong>${escapeHtml(r.Train_No)} 車次</strong>（${escapeHtml(r.Service_Label)}）｜
          <strong>${escapeHtml(r.Departure_Time)}</strong> ${escapeHtml(r.Boarding_Station_Name)} →
          <strong>${escapeHtml(r.Arrival_Time)}</strong> ${escapeHtml(r.Alighting_Station_Name)}
          <div class="muted">全票 NT$${r.Base_Adult_Fare}｜尚有 ${r.Available_Seats} 席</div>
        </div>
        <button type="button" class="btn-primary btn-sm chat-quick-book-btn" ${
          r.Available_Seats === 0 ? 'disabled' : ''
        }>
          ${r.Available_Seats === 0 ? '已客滿' : '訂這班 (1張全票)'}
        </button>
      `;
      const btn = card.querySelector('.chat-quick-book-btn');
      btn?.addEventListener('click', () => {
        if (chatSendBtn.disabled) return;
        sendChatMessage(
          `請幫我預訂 ${r.Travel_Date} ${r.Boarding_Station_Name}到${r.Alighting_Station_Name} ${r.Train_No} 車次 1 張全票`,
          {
            runId: r.Run_ID,
            fromStationId: r.Boarding_Station_ID,
            toStationId: r.Alighting_Station_ID,
            seatClass: r.Seat_Class,
            quantity: 1,
            passengerType: 'ADULT',
          }
        );
      });
      cardsBox.appendChild(card);
    });
    wrapper.appendChild(cardsBox);
  }

  // 需登入或跳轉訂單按鈕
  if (options.requireLogin || options.bookingResult || options.showOrdersLink) {
    const actRow = document.createElement('div');
    actRow.className = 'chat-action-row';

    if (options.requireLogin) {
      const loginBtn = document.createElement('button');
      loginBtn.type = 'button';
      loginBtn.className = 'btn-primary btn-sm';
      loginBtn.textContent = '立即登入 / 註冊會員';
      loginBtn.addEventListener('click', () => openAuthModal('login'));
      actRow.appendChild(loginBtn);
    }

    if (options.bookingResult || options.showOrdersLink) {
      const goOrdersBtn = document.createElement('button');
      goOrdersBtn.type = 'button';
      goOrdersBtn.className = 'btn-primary btn-sm';
      goOrdersBtn.textContent = options.bookingResult
        ? `前往付款取票（#${options.bookingResult.Reservation_ID}）→`
        : '前往訂單管理 →';
      goOrdersBtn.addEventListener('click', () => {
        document.getElementById('orderStatusFilter').value = '';
        document.getElementById('orderIdSearchInput').value = '';
        switchTab('tab-orders');
      });
      actRow.appendChild(goOrdersBtn);
    }

    wrapper.appendChild(actRow);
  }

  if (Array.isArray(options.sources) && options.sources.length > 0) {
    const sourcesDiv = document.createElement('div');
    sourcesDiv.className = 'msg-sources';
    options.sources.forEach((src) => {
      const tag = document.createElement('span');
      tag.className = 'source-tag';
      tag.textContent = `來源：${src}`;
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
      aiBadge.textContent = 'AI 客服線上服務中';
    } else {
      aiBadge.className = 'ai-badge ai-badge-warn';
      aiBadge.textContent = 'AI 服務維護中';
    }
  } catch {
    aiBadge.className = 'ai-badge ai-badge-warn';
    aiBadge.textContent = '暫時離線';
  }
}

async function sendChatMessage(question, directBook = null) {
  const trimmed = String(question || '').trim();
  if (!trimmed && !directBook) return;

  appendMessage('user', trimmed);
  chatInput.value = '';
  chatInput.disabled = true;
  chatSendBtn.disabled = true;
  chatSendBtn.textContent = '處理中...';

  const loadingNode = appendMessage('bot', '正在為您查詢與處理中...');

  try {
    const res = await authFetch('/api/ai/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        message: trimmed,
        history: chatHistory,
        directBook,
      }),
    });
    const data = await res.json();
    loadingNode.remove();

    if (res.ok && data.ok) {
      appendMessage('bot', data.reply, {
        sources: data.sources,
        trainCards: data.trainCards,
        bookingResult: data.bookingResult,
        requireLogin: data.requireLogin,
        showOrdersLink: data.showOrdersLink,
      });
      chatHistory.push({ role: 'user', text: trimmed });
      chatHistory.push({ role: 'model', text: data.reply });
      if (chatHistory.length > 12) {
        chatHistory.splice(0, chatHistory.length - 12);
      }
      if (data.bookingResult) {
        await loadCurrentUsersPassengers();
      }
    } else {
      appendMessage('bot', data.message || '暫時無法回覆，請稍後再試。', {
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

// ===== TAB 5: 資料庫連線檢查 =====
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
    checkBtn.textContent = '測試資料庫連線';
  }
}

if (checkBtn) {
  checkBtn.addEventListener('click', checkHealth);
}

// 啟動頁面初始化
initApp();
checkAiStatus();
