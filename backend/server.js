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

app.use(express.json());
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

app.listen(PORT, () => {
  console.log(`THSR Booking Server is running on port ${PORT}`);
});
