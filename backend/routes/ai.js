/**
 * ============================================================================
 * 檔案：backend/routes/ai.js（高鐵 AI 智慧客服與對話訂票路由）
 *
 * 【DEMO 導覽重點 — 混合式 AI 代理架構（Intent Routing + 參數化 SQL + RAG）】
 *  1. 交易／查詢類意圖：先由 aiBookingAgent.js 解析起訖站、日期、車次、張數與改座需求，
 *     直接透過參數化 SQL 與 sp_CreateReservation 讀寫真實 Azure SQL（零幻覺、防 SQL Injection）。
 *  2. 規範問答類意圖：交由 knowledgeBase.js 進行中文 N-gram RAG 檢索，將高鐵規則 Top-3 段落
 *     連同「防幻覺 System Prompt」送至外部 LLM（OpenRouter / Groq / Gemini）生成回答。
 * ============================================================================
 */

const express = require('express');
const { GoogleGenAI } = require('@google/genai');
const { retrieveRelevantRules } = require('../services/knowledgeBase');
const { tryHandleBookingAction } = require('../services/aiBookingAgent');
const { verifyToken } = require('../utils/auth');

const router = express.Router();

const GROQ_URL = 'https://api.groq.com/openai/v1/chat/completions';
const OPENROUTER_URL = 'https://openrouter.ai/api/v1/chat/completions';

const DEFAULT_GROQ_MODEL = process.env.GROQ_MODEL || 'llama-3.3-70b-versatile';
const DEFAULT_OPENROUTER_MODEL = process.env.OPENROUTER_MODEL || 'openrouter/free';
const DEFAULT_GEMINI_MODEL = process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite';

function getActiveProvider() {
  if (process.env.GROQ_API_KEY) {
    return { provider: 'groq', model: DEFAULT_GROQ_MODEL };
  }
  if (process.env.OPENROUTER_API_KEY) {
    return { provider: 'openrouter', model: DEFAULT_OPENROUTER_MODEL };
  }
  if (process.env.GEMINI_API_KEY) {
    return { provider: 'gemini', model: DEFAULT_GEMINI_MODEL };
  }
  return { provider: null, model: null };
}

function getOptionalUser(req) {
  const authHeader = req.headers.authorization || '';
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : null;
  return verifyToken(token);
}

async function callOpenAICompatible({
  url,
  apiKey,
  model,
  providerLabel,
  extraHeaders = {},
  systemInstruction,
  recentHistory,
  userQuestion,
}) {
  const messages = [
    { role: 'system', content: systemInstruction },
    ...recentHistory.map((item) => ({
      role: item.role === 'model' ? 'assistant' : 'user',
      content: item.text,
    })),
    { role: 'user', content: userQuestion },
  ];

  const response = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
      ...extraHeaders,
    },
    body: JSON.stringify({
      model,
      messages,
      temperature: 0.3,
    }),
  });

  const rawText = await response.text();
  let data;
  try {
    data = JSON.parse(rawText);
  } catch {
    throw new Error(
      `${providerLabel} 回傳非 JSON 內容 (HTTP ${response.status})：${rawText.slice(0, 120)}`
    );
  }

  if (!response.ok) {
    const errMsg =
      data?.error?.message || data?.message || JSON.stringify(data) || `HTTP ${response.status}`;
    throw new Error(`${providerLabel} 錯誤 (${response.status}): ${errMsg}`);
  }

  const content = data?.choices?.[0]?.message?.content;
  if (!content || !content.trim()) {
    const finishReason = data?.choices?.[0]?.finish_reason || 'unknown';
    throw new Error(`${providerLabel} 未回傳文字內容（finish_reason: ${finishReason}）`);
  }

  return content.trim();
}

async function callGemini({ systemInstruction, recentHistory, userQuestion, model }) {
  const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });
  const contents = [
    ...recentHistory.map((item) => ({
      role: item.role,
      parts: [{ text: item.text }],
    })),
    { role: 'user', parts: [{ text: userQuestion }] },
  ];

  const response = await ai.models.generateContent({
    model,
    contents,
    config: {
      systemInstruction,
      temperature: 0.3,
    },
  });

  if (!response.text || !response.text.trim()) {
    throw new Error('Gemini 未回傳文字內容');
  }
  return response.text.trim();
}

// GET /api/ai/status
router.get('/status', (req, res) => {
  const { provider, model } = getActiveProvider();
  res.json({
    configured: true, // 即使未設定外部 LLM Key，查車次與訂票 Agent 仍可運作
    llmConfigured: Boolean(provider),
    provider,
    model,
    mode: 'booking_agent_and_rag',
  });
});

// POST /api/ai/chat - 三合一高鐵 AI 客服（查真實班次 + 對話自動訂票 + 規則問答 RAG）
router.post('/chat', async (req, res) => {
  const { message, history = [], directBook = null } = req.body || {};
  const currentUser = getOptionalUser(req);

  if (!directBook && (!message || typeof message !== 'string' || !message.trim())) {
    return res.status(400).json({
      ok: false,
      message: '請輸入想要詢問或預訂的高鐵需求。',
    });
  }

  try {
    const userQuestion = String(message || '').trim();

    // 1. 優先嘗試由「AI 查班次 / 自動訂票 / 查訂單引擎」連接真實 Azure SQL 處理
    const agentOutcome = await tryHandleBookingAction({
      userQuestion,
      history,
      currentUser,
      directBook,
    });

    if (agentOutcome && agentOutcome.handled) {
      return res.json({
        ok: true,
        reply: agentOutcome.reply,
        sources: agentOutcome.sources || [],
        trainCards: agentOutcome.trainCards || null,
        bookingResult: agentOutcome.bookingResult || null,
        requireLogin: Boolean(agentOutcome.requireLogin),
        showOrdersLink: Boolean(agentOutcome.showOrdersLink),
      });
    }

    // 2. 一般高鐵乘車與退改票規範問答：走 RAG 知識庫 + LLM
    const { provider, model } = getActiveProvider();
    if (!provider) {
      return res.status(503).json({
        ok: false,
        code: 'AI_NOT_CONFIGURED',
        message:
          '尚未設定 AI 金鑰環境變數。不過您仍可直接輸入「查 12/15 台北到左營的車」使用即時查票與訂票功能！',
      });
    }

    const retrievedChunks = retrieveRelevantRules(userQuestion, 3);
    const contextText = retrievedChunks.map((c) => c.fullText).join('\n\n---\n\n');
    const sources = retrievedChunks.map((c) => c.title);

    const systemInstruction = [
      '你是「台灣高鐵網路訂票系統」的親切 AI 智慧客服，請一律使用繁體中文回答。',
      '本系統已整合真實班次查詢、對話訂票與更換座位功能：若旅客想查車次、訂票或改座位，你可以引導他說出「日期、起程站、到達站、張數」或「幫我換靠窗／靠走道座位」。',
      '【重要防幻覺規則】：你本身無法直接修改資料庫。如果使用者要求你進行「付款、退票、改車次、修改訂單」等動作而沒有進入系統交易流程，絕對禁止說「我已經幫您完成修改／更改座位／退款」，請誠實引導使用者前往「訂單管理與退票」分頁操作，或輸入明確指令。',
      '針對高鐵乘車、優惠與退改票規範，請優先根據下方提供的【高鐵規則知識庫】精準條列作答，切勿捏造不存在的規定。',
      '',
      '=== 高鐵規則知識庫（RAG 檢索結果）===',
      contextText,
    ].join('\n');

    const recentHistory = Array.isArray(history)
      ? history
          .slice(-6)
          .filter(
            (item) =>
              item &&
              (item.role === 'user' || item.role === 'model') &&
              typeof item.text === 'string' &&
              item.text.trim()
          )
          .map((item) => ({
            role: item.role,
            text: item.text.trim(),
          }))
      : [];

    let reply;
    if (provider === 'groq') {
      reply = await callOpenAICompatible({
        url: GROQ_URL,
        apiKey: process.env.GROQ_API_KEY,
        model,
        providerLabel: 'Groq API',
        systemInstruction,
        recentHistory,
        userQuestion,
      });
    } else if (provider === 'openrouter') {
      reply = await callOpenAICompatible({
        url: OPENROUTER_URL,
        apiKey: process.env.OPENROUTER_API_KEY,
        model,
        providerLabel: 'OpenRouter API',
        extraHeaders: {
          'HTTP-Referer': 'https://fjudb10-hmgegah0e8emdrfu.eastasia-01.azurewebsites.net',
          'X-Title': 'FJU THSR Booking System',
        },
        systemInstruction,
        recentHistory,
        userQuestion,
      });
    } else {
      reply = await callGemini({ systemInstruction, recentHistory, userQuestion, model });
    }

    res.json({
      ok: true,
      reply,
      sources,
      provider,
      model,
    });
  } catch (err) {
    console.error('[AI Chat Error]', err);
    res.status(500).json({
      ok: false,
      message: err.message || '處理您的請求時發生錯誤，請稍後再試。',
    });
  }
});

module.exports = router;
