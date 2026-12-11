/**
 * ============================================================================
 * 檔案：backend/routes/reservations.js（訂位、付款、退票 API 路由）
 * 權限控制：整組路由套用 requireAuth，並於單筆操作前驗證 verifyReservationOwner，
 *           確保會員只能讀取、付款或退掉「自己名下」的訂位紀錄。
 *
 *  - GET  /api/reservations            : 查詢本人最新訂位列表（支援訂位代號與狀態篩選）
 *  - GET  /api/reservations/:id        : 查詢本人單筆訂位完整明細
 *  - POST /api/reservations            : 建立訂位（底層呼叫 dbo.sp_CreateReservation）
 *  - POST /api/reservations/:id/pay    : 線上付款開票（底層呼叫 dbo.sp_PayReservation）
 *  - POST /api/reservations/:id/cancel : 單張或整筆退票（底層呼叫 dbo.sp_CancelReservation）
 * ============================================================================
 */

const express = require('express');
const thsrService = require('../services/thsrService');
const { requireAuth } = require('../utils/auth');

const router = express.Router();

// 所有訂位查詢、建立、付款與退票皆須登入會員，且僅能操作本人的訂單
router.use(requireAuth);

// GET /api/reservations - 查詢目前登入會員的訂單列表
router.get('/', async (req, res) => {
  try {
    const { reservationId, status } = req.query;
    const reservations = await thsrService.listReservations({
      usersId: req.user.Users_ID,
      reservationId,
      status,
    });
    res.json({ ok: true, reservations });
  } catch (err) {
    res.status(500).json({ ok: false, message: err.message });
  }
});

// GET /api/reservations/:id - 查詢本人單筆訂單完整明細
router.get('/:id', async (req, res) => {
  try {
    await thsrService.verifyReservationOwner(req.params.id, req.user.Users_ID);
    const reservation = await thsrService.getReservationById(req.params.id);
    res.json({ ok: true, reservation });
  } catch (err) {
    res.status(403).json({ ok: false, message: err.message });
  }
});

// POST /api/reservations - 建立新訂位（強制綁定 req.user.Users_ID）
router.post('/', async (req, res) => {
  try {
    const reservation = await thsrService.createReservation({
      ...(req.body || {}),
      usersId: req.user.Users_ID,
    });
    res.status(201).json({ ok: true, reservation });
  } catch (err) {
    res.status(400).json({ ok: false, message: err.message });
  }
});

// POST /api/reservations/:id/pay - 線上付款並開立電子車票
router.post('/:id/pay', async (req, res) => {
  try {
    await thsrService.verifyReservationOwner(req.params.id, req.user.Users_ID);
    const reservation = await thsrService.payReservation(req.params.id, req.body || {});
    res.json({ ok: true, reservation });
  } catch (err) {
    res.status(400).json({ ok: false, message: err.message });
  }
});

// POST /api/reservations/:id/cancel - 辦理單張部分退票或整筆退票
router.post('/:id/cancel', async (req, res) => {
  try {
    await thsrService.verifyReservationOwner(req.params.id, req.user.Users_ID);
    const reservation = await thsrService.cancelReservation(req.params.id, req.body || {});
    res.json({ ok: true, reservation });
  } catch (err) {
    res.status(400).json({ ok: false, message: err.message });
  }
});

module.exports = router;
