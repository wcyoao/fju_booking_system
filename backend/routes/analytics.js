const express = require('express');
const thsrService = require('../services/thsrService');

const router = express.Router();

// GET /api/analytics/summary - 取得營運統計儀表板資料與對應 SQL Server 展示語法
router.get('/summary', async (req, res) => {
  try {
    const { minTicketHaving } = req.query;
    const summary = await thsrService.getAnalyticsSummary({ minTicketHaving });
    res.json({ ok: true, ...summary });
  } catch (err) {
    res.status(500).json({ ok: false, message: err.message });
  }
});

module.exports = router;
