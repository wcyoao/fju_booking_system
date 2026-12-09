# 測試計畫（Test Plan）

## 1. 測試環境
* **正式伺服器**：Azure App Service (`https://fjudb10-hmgegah0e8emdrfu.eastasia-01.azurewebsites.net/`)
* **資料庫**：Azure SQL Database (`fjusql.database.windows.net` / `DB`)

## 2. 功能測試案例（待擴充）

| 編號 | 測試項目 | 輸入條件 | 預期結果 | 狀態 |
| :--- | :--- | :--- | :--- | :--- |
| TC-01 | 伺服器與資料庫連通測試 | 呼叫 `GET /api/health` | 回傳 HTTP 200 且 `database: "connected"` | ✅ 通過 |
| TC-02 | 車次查詢（JOIN） | 選擇起訖站與乘車日期 | 顯示符合方向與日期之班次與票價 | 待測 |
| TC-03 | 線上訂票與防超賣（Transaction / SP） | 同時預訂同班次同座位 | 僅一筆成功，另一筆回傳座位已被預訂 | 待測 |
| TC-04 | 訂單修改與退票（UPDATE / DELETE） | 輸入有效訂位代號取消 | 訂單狀態更新且 Trigger 寫入異動紀錄 | 待測 |
| TC-05 | 營運統計分析（Aggregate / GROUP BY） | 開啟統計頁面 | 正確顯示各站營收、訂票數與熱門車次 | 待測 |
| TC-06 | 索引效能實驗（Index Optimization） | 比較建索引前後 `STATISTICS IO` | 查詢邏輯讀取頁數與耗時顯著下降 | 待測 |
| TC-07 | AI 自然語言查詢（NL2SQL） | 輸入自然語言查票問題 | 產生合法唯讀 `SELECT` SQL 並回傳結果 | 待測 |
