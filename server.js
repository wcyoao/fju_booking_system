require('dotenv').config();
const path = require('path');
const express = require('express');
const { getPool, isDbConfigured } = require('./db');

const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(express.static(path.join(__dirname, 'public')));

// 測試伺服器與 Azure SQL Database 連線狀態
app.get('/api/health', async (req, res) => {
  if (!isDbConfigured()) {
    return res.status(503).json({
      ok: false,
      server: 'running',
      database: 'not_configured',
      message: '網站伺服器運作正常，但尚未設定資料庫環境變數（DB_SERVER / DB_NAME / DB_USER / DB_PASSWORD）。',
    });
  }

  try {
    const pool = await getPool();
    const result = await pool.request().query(`
      SELECT
        DB_NAME() AS databaseName,
        SYSDATETIME() AS serverTime,
        @@VERSION AS version
    `);
    const info = result.recordset[0];

    res.json({
      ok: true,
      server: 'running',
      database: 'connected',
      databaseName: info.databaseName,
      serverTime: info.serverTime,
      version: info.version.split('\n')[0],
    });
  } catch (err) {
    res.status(500).json({
      ok: false,
      server: 'running',
      database: 'error',
      message: err.message,
      hint: '若使用免費版 Azure SQL，首次喚醒可能需要 15~30 秒，請稍候再點一次重新測試；並確認 Azure SQL 防火牆已允許連線。',
    });
  }
});

// 之後高鐵訂票 API 可以寫在這裡（例如 /api/stations, /api/trains, /api/bookings）

app.listen(PORT, () => {
  console.log(`THSR Booking Server is running on port ${PORT}`);
});
