const express = require('express');
const thsrService = require('../services/thsrService');
const { requireAdmin } = require('../utils/auth');

const router = express.Router();

// GET /api/analytics/summary - 僅限營運管理員存取
router.get('/summary', requireAdmin, async (req, res) => {
  try {
    const { minTicketHaving } = req.query;
    const summary = await thsrService.getAnalyticsSummary({ minTicketHaving });
    res.json({ ok: true, ...summary });
  } catch (err) {
    res.status(500).json({ ok: false, message: err.message });
  }
});

module.exports = router;
