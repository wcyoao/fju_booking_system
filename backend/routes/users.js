const express = require('express');
const thsrService = require('../services/thsrService');
const { requireAuth } = require('../utils/auth');

const router = express.Router();

// GET /api/users/me/passengers - 取得目前登入會員的常用乘客
router.get('/me/passengers', requireAuth, async (req, res) => {
  try {
    const passengers = await thsrService.listPassengers(req.user.Users_ID);
    res.json({ ok: true, passengers });
  } catch (err) {
    res.status(500).json({ ok: false, message: err.message });
  }
});

// POST /api/users/me/passengers - 新增目前登入會員的常用乘客
router.post('/me/passengers', requireAuth, async (req, res) => {
  try {
    const passenger = await thsrService.addPassenger({
      usersId: req.user.Users_ID,
      ...(req.body || {}),
    });
    res.status(201).json({ ok: true, passenger });
  } catch (err) {
    res.status(400).json({ ok: false, message: err.message });
  }
});

module.exports = router;
