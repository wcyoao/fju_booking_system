const express = require('express');
const { GoogleGenAI } = require('@google/genai');
const { retrieveRelevantRules } = require('../services/knowledgeBase');

const router = express.Router();

const DEFAULT_MODEL = process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite';

function getAiClient() {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) return null;
  return new GoogleGenAI({ apiKey });
}

// GET /api/ai/status - 讓前端檢查 AI 功能是否已設定金鑰
router.get('/status', (req, res) => {
  res.json({
    configured: Boolean(process.env.GEMINI_API_KEY),
    model: DEFAULT_MODEL,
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

  const ai = getAiClient();
  if (!ai) {
    return res.status(503).json({
      ok: false,
      code: 'AI_NOT_CONFIGURED',
      message:
        '尚未設定 GEMINI_API_KEY 環境變數。請至 Azure App Service「設定 → 環境變數」新增 GEMINI_API_KEY 後即可啟用 AI 客服！',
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
            parts: [{ text: item.text.trim() }],
          }))
      : [];

    const contents = [
      ...recentHistory,
      { role: 'user', parts: [{ text: userQuestion }] },
    ];

    const response = await ai.models.generateContent({
      model: DEFAULT_MODEL,
      contents,
      config: {
        systemInstruction,
        temperature: 0.3,
      },
    });

    const reply = response.text || '抱歉，我暫時無法產生回覆，請稍後再試一次。';

    res.json({
      ok: true,
      reply,
      sources,
      model: DEFAULT_MODEL,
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
