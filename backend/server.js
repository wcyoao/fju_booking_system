/**
 * ============================================================================
 * 檔案：backend/server.js（後端 Express 應用程式主進入點）
 * 系統架構：Client-Server（Browser Frontend -> Azure App Service -> Azure SQL）
 *
 * 【DEMO 導覽重點】
 *  1. 靜態資源託管：直接提供 frontend/ 網頁與 docs/er-diagram/ 資料庫架構圖。
 *  2. 模組化 REST API 路由：將認證、車站、車次、訂位、營運統計、AI 客服拆分為獨立路由檔。
 *  3. 統一 404 與全域錯誤攔截 Middleware：確保 API 錯誤皆回傳乾淨 JSON，不外洩內部堆疊。
 * ============================================================================
 */

require('dotenv').config(); // 本機開發讀取 .env；部署於 Azure 時自動讀取平台環境變數
const path = require('path');
const express = require('express');

// 匯入各業務模組路由
const healthRoutes = require('./routes/health');             // Azure SQL 即時健康檢查
const aiRoutes = require('./routes/ai');                     // AI 智慧客服（RAG + 查車次 + 訂票 + 改座）
const authRoutes = require('./routes/auth');                 // 會員註冊、登入與憑證驗證
const stationsRoutes = require('./routes/stations');         // 高鐵 12 站列表與開放日期
const usersRoutes = require('./routes/users');               // 會員名下常用乘客管理 (Passenger)
const trainsRoutes = require('./routes/trains');             // 班次查詢與區間車廂座位圖
const reservationsRoutes = require('./routes/reservations'); // 訂位、線上付款、單張／整筆退票
const analyticsRoutes = require('./routes/analytics');       // 管理員專屬營運統計（RBAC 保護）

const app = express();
const PORT = process.env.PORT || 3000; // Azure App Service 會透過環境變數注入 PORT
const FRONTEND_DIR = path.join(__dirname, '..', 'frontend');
const ER_DIAGRAM_DIR = path.join(__dirname, '..', 'docs', 'er-diagram');

// 解析 JSON 與表單內容，並限制單筆請求大小為 1MB
app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: true }));

// 託管前端靜態網頁與 ER Diagram 圖片（供「關於本專題」頁面嵌入展示）
app.use(express.static(FRONTEND_DIR));
app.use('/er-diagram', express.static(ER_DIAGRAM_DIR));

// 掛載 REST API 路由
app.use('/api/health', healthRoutes);
app.use('/api/ai', aiRoutes);
app.use('/api/auth', authRoutes);
app.use('/api/stations', stationsRoutes);
app.use('/api/users', usersRoutes);
app.use('/api/trains', trainsRoutes);
app.use('/api/reservations', reservationsRoutes);
app.use('/api/analytics', analyticsRoutes);

// 統一處理未知的 API 路徑（回傳 JSON 404，而非預設 HTML 錯誤頁）
app.use('/api', (req, res) => {
  res.status(404).json({
    ok: false,
    code: 'NOT_FOUND',
    message: `找不到指定的 API 路徑：${req.method} ${req.originalUrl}`,
  });
});

// 全域錯誤處理 Middleware（攔截格式錯誤 JSON 與未預期例外，避免外洩系統內部資訊）
app.use((err, req, res, next) => {
  if (err && err.type === 'entity.parse.failed') {
    return res.status(400).json({
      ok: false,
      code: 'INVALID_JSON',
      message: '請求內容的 JSON 格式不正確',
    });
  }
  console.error('[Unhandled Express Error]', err);
  res.status(500).json({
    ok: false,
    code: 'INTERNAL_ERROR',
    message: '伺服器處理請求時發生錯誤，請稍後再試',
  });
});

app.listen(PORT, () => {
  console.log(`THSR Booking Server is running on port ${PORT}`);
});
