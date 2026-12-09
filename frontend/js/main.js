// ===== 1. Azure SQL Database 連線檢查 =====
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

// ===== 2. 高鐵 AI 規則助手（RAG Chatbot） =====
const aiBadge = document.getElementById('aiBadge');
const chatMessages = document.getElementById('chatMessages');
const chatForm = document.getElementById('chatForm');
const chatInput = document.getElementById('chatInput');
const chatSendBtn = document.getElementById('chatSendBtn');
const quickChips = document.querySelectorAll('.chip');

const chatHistory = [];

function escapeHtml(text) {
  return String(text || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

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
      aiBadge.textContent = '尚未設定 GEMINI_API_KEY';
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

checkAiStatus();
