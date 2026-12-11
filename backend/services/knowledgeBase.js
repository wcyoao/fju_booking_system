/**
 * ============================================================================
 * 檔案：backend/services/knowledgeBase.js（高鐵規則知識庫 RAG 檢索器）
 *
 * 【DEMO 導覽重點】
 *  1. 文件切分（Chunking）：讀取 backend/data/thsr_rules.md，以「## 標題」切分成 8 個獨立知識段落。
 *  2. 檢索打分（Retrieval）：將使用者問題切出中文 2-gram / 3-gram 詞片，對標題（權重 4）與內文（權重 1）
 *     計算相關度，挑出 Top-3 最相關段落注入 LLM System Prompt，同時回傳引用標題防止 AI 幻覺。
 * ============================================================================
 */

const fs = require('fs');
const path = require('path');

const RULES_PATH = path.join(__dirname, '..', 'data', 'thsr_rules.md');

let cachedChunks = null; // 啟動後快取切分結果，避免每次提問重複讀碟

/** 讀取並以二級標題（##）切分高鐵規則知識庫 */
function loadRuleChunks() {
  if (cachedChunks) return cachedChunks;

  const raw = fs.readFileSync(RULES_PATH, 'utf8');
  const sections = raw.split(/\r?\n(?=## )/);

  cachedChunks = sections
    .map((section) => section.trim())
    .filter((section) => section.startsWith('## '))
    .map((section, idx) => {
      const firstNewline = section.indexOf('\n');
      const title =
        firstNewline === -1
          ? section.replace(/^##\s*/, '').trim()
          : section.slice(0, firstNewline).replace(/^##\s*/, '').trim();
      const content =
        firstNewline === -1 ? '' : section.slice(firstNewline + 1).trim();
      return { id: idx + 1, title, content, fullText: `【${title}】\n${content}` };
    });

  return cachedChunks;
}

/**
 * 輕量級中文 N-gram 檢索器（Lightweight RAG Retriever）
 * 依使用者問題選出最相關的高鐵規則段落（預設 Top-3）並回傳引用來源。
 */
function retrieveRelevantRules(query, topK = 3) {
  const chunks = loadRuleChunks();
  const normalized = (query || '').toLowerCase().replace(/\s+/g, '');

  if (!normalized) {
    return chunks.slice(0, topK);
  }

  // 產生中文 2-gram 與 3-gram 詞片，無須額外中文斷詞庫即可精準比對
  const grams = new Set();
  for (let i = 0; i < normalized.length; i++) {
    if (i + 2 <= normalized.length) grams.add(normalized.slice(i, i + 2));
    if (i + 3 <= normalized.length) grams.add(normalized.slice(i, i + 3));
  }

  // 計算每個知識段落的相關度分數（命中標題 +4 分、命中內文 +1 分）
  const scored = chunks.map((chunk) => {
    const titleText = chunk.title.toLowerCase();
    const bodyText = chunk.content.toLowerCase();
    let score = 0;

    for (const g of grams) {
      if (titleText.includes(g)) score += 4;
      if (bodyText.includes(g)) score += 1;
    }

    return { chunk, score };
  });

  scored.sort((a, b) => b.score - a.score);

  const matched = scored.filter((item) => item.score > 0).slice(0, topK);

  // 若問題過於泛指未命中關鍵字，回傳完整摘要由 LLM 判斷
  if (matched.length === 0) {
    return chunks;
  }

  return matched.map((item) => item.chunk);
}

module.exports = {
  loadRuleChunks,
  retrieveRelevantRules,
};
