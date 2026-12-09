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
        資料庫名稱：<code>${data.databaseName}</code><br />
        伺服器時間：<code>${new Date(data.serverTime).toLocaleString('zh-TW')}</code><br />
        版本：<code>${data.version}</code>
      `;
    } else {
      statusBox.className = 'status-box status-error';
      statusBox.innerHTML = `
        <strong>尚未連線成功</strong><br />
        訊息：${data.message || '未知錯誤'}
        ${data.hint ? `<br /><small>${data.hint}</small>` : ''}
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
