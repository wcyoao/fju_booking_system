const express = require('express');
const thsrService = require('../services/thsrService');

const router = express.Router();

// GET /api/trains/search - 查詢符合起訖站與日期的班次與區間剩餘座位
router.get('/search', async (req, res) => {
  try {
    const { travelDate, fromStationId, toStationId, seatClass, departureAfter } = req.query;
    const runs = await thsrService.searchTrainRuns({
      travelDate,
      fromStationId,
      toStationId,
      seatClass,
      departureAfter,
    });
    res.json({ ok: true, runs });
  } catch (err) {
    res.status(400).json({ ok: false, message: err.message });
  }
});

// GET /api/trains/:runId/seats - 查詢指定班次在此起訖區間的車廂座位佔用狀態
router.get('/:runId/seats', async (req, res) => {
  try {
    const { fromStationId, toStationId, seatClass } = req.query;
    const seatMap = await thsrService.getRunSeatMap({
      runId: req.params.runId,
      fromStationId,
      toStationId,
      seatClass,
    });
    res.json({ ok: true, ...seatMap });
  } catch (err) {
    res.status(400).json({ ok: false, message: err.message });
  }
});

module.exports = router;
