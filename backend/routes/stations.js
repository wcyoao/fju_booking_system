const express = require('express');
const thsrService = require('../services/thsrService');

const router = express.Router();

// GET /api/stations - 取得台灣高鐵 12 站列表與目前可查詢日期範圍
router.get('/', async (req, res) => {
  try {
    const { stations, availableDates } = await thsrService.listStations();
    res.json({
      ok: true,
      dataMode: thsrService.getDataMode(),
      passengerDiscounts: thsrService.PASSENGER_DISCOUNTS,
      stations,
      availableDates,
    });
  } catch (err) {
    res.status(500).json({ ok: false, message: err.message });
  }
});

// GET /api/stations/fare - 試算區間票價
router.get('/fare', (req, res) => {
  const { fromStationId, toStationId, seatClass = 'STANDARD', passengerType = 'ADULT' } = req.query;
  const fare = thsrService.calculateFare(fromStationId, toStationId, seatClass, passengerType);
  res.json({ ok: true, fare });
});

module.exports = router;
