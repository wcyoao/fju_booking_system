const express = require('express');
const { GoogleGenAI } = require('@google/genai');
const { retrieveRelevantRules } = require('../services/knowledgeBase');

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

// GET /api/ai/status - 讓前端檢查 AI 功能是否已設定金鑰
router.get('/status', (req, res) => {
  const { provider, model } = getActiveProvider();
  res.json({
    configured: Boolean(provider),
    provider,
    model,
    mode: 'rag_rules', // Phase 2 擴充資料庫後將升級為 rag_rules + nl2sql
  });
});

// POST /api/ai/chat - 高鐵規則問答機器人（Phase 1: RAG；Phase 2 可擴充 NL2SQL）
router.post('/chat', async (req, res) => {
  const { message, history = [] } = req.body || {};

  if (!message || typeof message !== 'string' || !message.trim()) {
    return res.status(400).json({
      ok: false,
      message: '請輸入想要詢問的高鐵問題。',
    });
  }

  const { provider, model } = getActiveProvider();
  if (!provider) {
    return res.status(503).json({
      ok: false,
      code: 'AI_NOT_CONFIGURED',
      message:
        '尚未設定 AI 金鑰環境變數。請至 Azure App Service「設定 → 環境變數」新增 GROQ_API_KEY 或 OPENROUTER_API_KEY 後即可啟用 AI 客服！',
    });
  }

  try {
    const userQuestion = message.trim();

    // 1. RAG 檢索：從高鐵規則知識庫找出最相關段落
    const retrievedChunks = retrieveRelevantRules(userQuestion, 3);
    const contextText = retrievedChunks.map((c) => c.fullText).join('\n\n---\n\n');
    const sources = retrievedChunks.map((c) => c.title);

    // TODO (Phase 2): 等 Azure SQL 高鐵資料表建好後，可在此加入 NL2SQL 分支：
    // 若使用者詢問即時車次、票價、剩餘座位或營運統計，改由 LLM 產生唯讀 T-SQL 查詢 Azure SQL Database！

    const systemInstruction = [
      '你是「高鐵訂票系統」的親切 AI 客服助手，請一律使用繁體中文回答。',
      '請優先根據下方提供的【高鐵規則知識庫】精準作答，回答請條列清楚、簡潔好讀。',
      '如果使用者的問題超出知識庫範圍（例如要求查詢即時車次時刻、剩餘座位或個人訂位紀錄），請誠實說明「目前此助手僅提供高鐵乘車與訂票規則查詢，待資料庫上線後將支援即時車次查詢」，切勿憑空捏造時刻表或不存在的規則。',
      '',
      '=== 高鐵規則知識庫（RAG 檢索結果）===',
      contextText,
    ].join('\n');

    // 保留最近 6 則對話紀錄，控制免費額度 token 消耗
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
      message: 'AI 服務暫時發生錯誤：' + (err.message || '未知錯誤'),
    });
  }
});

module.exports = router;
