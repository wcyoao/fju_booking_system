/**
 * ============================================================================
 * 檔案：backend/config/db.js（Azure SQL Database 連線池管理）
 *
 * 【DEMO 導覽重點】
 *  1. 安全性：帳號密碼皆透過環境變數（DB_SERVER / DB_NAME / DB_USER / DB_PASSWORD）注入，不寫死於程式碼。
 *  2. 加密傳輸：encrypt: true 強制使用 TLS 加密連線至 Azure SQL Server。
 *  3. 連線池單例（Singleton ConnectionPool）：重複利用最多 10 條連線，避免每次查詢重複建立 TCP 連線。
 *  4. 容錯重連：Azure SQL 免費版無伺服器閒置會自動休眠，設定 30 秒逾時並在斷線時自動重置連線池。
 * ============================================================================
 */

const sql = require('mssql');

const dbConfig = {
  server: process.env.DB_SERVER,
  database: process.env.DB_NAME,
  user: process.env.DB_USER,
  password: process.env.DB_PASSWORD,
  port: Number(process.env.DB_PORT) || 1433,
  connectionTimeout: 30000, // 預留 30 秒等待免費版 Azure SQL 從休眠喚醒
  requestTimeout: 30000,
  options: {
    encrypt: true,              // Azure SQL 強制要求加密連線
    trustServerCertificate: false,
  },
  pool: {
    max: 10,                    // 連線池最大併發連線數
    min: 0,
    idleTimeoutMillis: 30000,
  },
};

let poolPromise = null;

/** 檢查環境變數是否皆已齊備 */
function isDbConfigured() {
  return Boolean(
    process.env.DB_SERVER &&
      process.env.DB_NAME &&
      process.env.DB_USER &&
      process.env.DB_PASSWORD
  );
}

/** 取得共用 SQL Server 連線池（若先前斷線會自動重新建立） */
async function getPool() {
  if (!isDbConfigured()) {
    throw new Error(
      '尚未設定資料庫環境變數（DB_SERVER, DB_NAME, DB_USER, DB_PASSWORD）'
    );
  }

  if (!poolPromise) {
    poolPromise = new sql.ConnectionPool(dbConfig)
      .connect()
      .then((pool) => {
        // 若網路中斷或資料庫休眠，清除快取讓下一次請求自動重連
        pool.on('error', () => {
          poolPromise = null;
        });
        return pool;
      })
      .catch((err) => {
        poolPromise = null;
        throw err;
      });
  }

  const pool = await poolPromise;
  if (!pool.connected) {
    poolPromise = null;
    return getPool();
  }
  return pool;
}

module.exports = {
  sql,
  getPool,
  isDbConfigured,
};
