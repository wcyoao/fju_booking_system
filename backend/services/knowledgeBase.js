const fs = require('fs');
const path = require('path');

const RULES_PATH = path.join(__dirname, '..', 'data', 'thsr_rules.md');

let cachedChunks = null;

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
 * 輕量級中文關鍵字 + N-gram 檢索（Lightweight RAG Retriever）
 * 依使用者問題選出最相關的高鐵規則段落，並回傳引用來源標題。
 */
function retrieveRelevantRules(query, topK = 3) {
  const chunks = loadRuleChunks();
  const normalized = (query || '').toLowerCase().replace(/\s+/g, '');

  if (!normalized) {
    return chunks.slice(0, topK);
  }

  // 產生 2-gram 與 3-gram 詞片以支援中文子字串比對
  const grams = new Set();
  for (let i = 0; i < normalized.length; i++) {
    if (i + 2 <= normalized.length) grams.add(normalized.slice(i, i + 2));
    if (i + 3 <= normalized.length) grams.add(normalized.slice(i, i + 3));
  }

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

  // 若問題太廣泛導致關鍵字命中數為 0，則提供全部摘要讓 LLM 自行判斷
  if (matched.length === 0) {
    return chunks;
  }

  return matched.map((item) => item.chunk);
}

module.exports = {
  loadRuleChunks,
  retrieveRelevantRules,
};
