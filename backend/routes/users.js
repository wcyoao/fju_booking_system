const express = require('express');
const thsrService = require('../services/thsrService');

const router = express.Router();

// GET /api/users - 取得示範會員清單 (Users)
router.get('/', async (req, res) => {
  try {
    const users = await thsrService.listUsers();
    res.json({ ok: true, users });
  } catch (err) {
    res.status(500).json({ ok: false, message: err.message });
  }
});

// POST /api/users/login - 快速切換或註冊新會員 (Users)
router.post('/login', async (req, res) => {
  try {
    const user = await thsrService.createOrLoginUser(req.body || {});
    res.json({ ok: true, user });
  } catch (err) {
    res.status(400).json({ ok: false, message: err.message });
  }
});

// GET /api/users/:usersId/passengers - 取得該會員的常用乘客 (Passenger)
router.get('/:usersId/passengers', async (req, res) => {
  try {
    const passengers = await thsrService.listPassengers(req.params.usersId);
    res.json({ ok: true, passengers });
  } catch (err) {
    res.status(500).json({ ok: false, message: err.message });
  }
});

// POST /api/users/:usersId/passengers - 新增常用乘客 (Passenger)
router.post('/:usersId/passengers', async (req, res) => {
  try {
    const passenger = await thsrService.addPassenger({
      usersId: req.params.usersId,
      ...(req.body || {}),
    });
    res.status(201).json({ ok: true, passenger });
  } catch (err) {
    res.status(400).json({ ok: false, message: err.message });
  }
});

module.exports = router;
