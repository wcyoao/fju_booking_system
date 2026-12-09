require('dotenv').config();
const path = require('path');
const express = require('express');
const healthRoutes = require('./routes/health');
const aiRoutes = require('./routes/ai');

const app = express();
const PORT = process.env.PORT || 3000;
const FRONTEND_DIR = path.join(__dirname, '..', 'frontend');

app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(express.static(FRONTEND_DIR));

// API 路由
app.use('/api/health', healthRoutes);
app.use('/api/ai', aiRoutes);

// 之後可在此掛載高鐵業務 API：
// app.use('/api/trains', require('./routes/trains'));
// app.use('/api/bookings', require('./routes/bookings'));
// app.use('/api/analytics', require('./routes/analytics'));

app.listen(PORT, () => {
  console.log(`THSR Booking Server is running on port ${PORT}`);
});
