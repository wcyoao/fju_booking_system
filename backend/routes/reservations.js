const express = require('express');
const thsrService = require('../services/thsrService');

const router = express.Router();

// GET /api/reservations - 查詢訂單列表（可篩選 usersId / reservationId / status）
router.get('/', async (req, res) => {
  try {
    const { usersId, reservationId, status } = req.query;
    const reservations = await thsrService.listReservations({
      usersId,
      reservationId,
      status,
    });
    res.json({ ok: true, reservations });
  } catch (err) {
    res.status(500).json({ ok: false, message: err.message });
  }
});

// GET /api/reservations/:id - 查詢單筆訂單完整關聯明細
router.get('/:id', async (req, res) => {
  try {
    const reservation = await thsrService.getReservationById(req.params.id);
    res.json({ ok: true, reservation });
  } catch (err) {
    res.status(404).json({ ok: false, message: err.message });
  }
});

// POST /api/reservations - 建立新訂位（含區間選位與防超賣）
router.post('/', async (req, res) => {
  try {
    const reservation = await thsrService.createReservation(req.body || {});
    res.status(201).json({ ok: true, reservation });
  } catch (err) {
    res.status(400).json({ ok: false, message: err.message });
  }
});

// POST /api/reservations/:id/pay - 線上付款並開立 QR Code 電子車票
router.post('/:id/pay', async (req, res) => {
  try {
    const reservation = await thsrService.payReservation(req.params.id, req.body || {});
    res.json({ ok: true, reservation });
  } catch (err) {
    res.status(400).json({ ok: false, message: err.message });
  }
});

// POST /api/reservations/:id/cancel - 辦理單張部分退票或整筆退票與退款
router.post('/:id/cancel', async (req, res) => {
  try {
    const reservation = await thsrService.cancelReservation(req.params.id, req.body || {});
    res.json({ ok: true, reservation });
  } catch (err) {
    res.status(400).json({ ok: false, message: err.message });
  }
});

module.exports = router;
