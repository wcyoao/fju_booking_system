const express = require('express');
const thsrService = require('../services/thsrService');
const { signToken, requireAuth, isAdminAccount } = require('../utils/auth');

const router = express.Router();

function attachRole(user) {
  return {
    ...user,
    isAdmin: isAdminAccount(user.Account),
  };
}

// POST /api/auth/register - 註冊新會員（明碼寫入 Users.Password）
router.post('/register', async (req, res) => {
  try {
    const user = attachRole(await thsrService.registerUser(req.body || {}));
    const token = signToken(user);
    res.status(201).json({ ok: true, token, user });
  } catch (err) {
    res.status(400).json({ ok: false, message: err.message });
  }
});

// POST /api/auth/login - 會員帳號密碼登入
router.post('/login', async (req, res) => {
  try {
    const user = attachRole(await thsrService.loginUser(req.body || {}));
    const token = signToken(user);
    res.json({ ok: true, token, user });
  } catch (err) {
    res.status(401).json({ ok: false, message: err.message });
  }
});

// GET /api/auth/me - 驗證目前登入狀態並取得會員資料
router.get('/me', requireAuth, async (req, res) => {
  try {
    const user = attachRole(await thsrService.getUserById(req.user.Users_ID));
    res.json({ ok: true, user });
  } catch (err) {
    res.status(401).json({ ok: false, message: err.message });
  }
});

module.exports = router;
