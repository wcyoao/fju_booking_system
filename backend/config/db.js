const sql = require('mssql');

const dbConfig = {
  server: process.env.DB_SERVER,
  database: process.env.DB_NAME,
  user: process.env.DB_USER,
  password: process.env.DB_PASSWORD,
  port: Number(process.env.DB_PORT) || 1433,
  connectionTimeout: 30000,
  requestTimeout: 30000,
  options: {
    encrypt: true, // Azure SQL Database 強制要求加密連線
    trustServerCertificate: false,
  },
  pool: {
    max: 10,
    min: 0,
    idleTimeoutMillis: 30000,
  },
};

let poolPromise = null;

function isDbConfigured() {
  return Boolean(
    process.env.DB_SERVER &&
      process.env.DB_NAME &&
      process.env.DB_USER &&
      process.env.DB_PASSWORD
  );
}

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
