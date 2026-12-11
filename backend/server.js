require('dotenv').config();
const path = require('path');
const express = require('express');

const healthRoutes = require('./routes/health');
const aiRoutes = require('./routes/ai');
const authRoutes = require('./routes/auth');
const stationsRoutes = require('./routes/stations');
const usersRoutes = require('./routes/users');
const trainsRoutes = require('./routes/trains');
const reservationsRoutes = require('./routes/reservations');
const analyticsRoutes = require('./routes/analytics');

const app = express();
const PORT = process.env.PORT || 3000;
const FRONTEND_DIR = path.join(__dirname, '..', 'frontend');
const ER_DIAGRAM_DIR = path.join(__dirname, '..', 'docs', 'er-diagram');

app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: true }));
app.use(express.static(FRONTEND_DIR));
app.use('/er-diagram', express.static(ER_DIAGRAM_DIR));

// API 路由
app.use('/api/health', healthRoutes);
app.use('/api/ai', aiRoutes);
app.use('/api/auth', authRoutes);
app.use('/api/stations', stationsRoutes);
app.use('/api/users', usersRoutes);
app.use('/api/trains', trainsRoutes);
app.use('/api/reservations', reservationsRoutes);
app.use('/api/analytics', analyticsRoutes);

// API 統一 404 處理
app.use('/api', (req, res) => {
  res.status(404).json({
    ok: false,
    code: 'NOT_FOUND',
    message: `找不到指定的 API 路徑：${req.method} ${req.originalUrl}`,
  });
});

// 全域錯誤處理 Middleware（攔截格式錯誤 JSON 與未預期錯誤，避免外洩內部堆疊）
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
