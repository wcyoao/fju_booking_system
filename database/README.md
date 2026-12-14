# Database SQL Scripts（高鐵網路訂票系統 — Azure SQL / SQL Server）

本資料夾包含完整可重複執行的 T-SQL 建置、種子資料、展示查詢、視圖與索引最佳化、預存程序與觸發器，以及自動化驗證腳本。

> **執行提醒**：請先於 SSMS 或 VS Code 連線至目標 SQL Server / Azure SQL Database（`fjusql` / `DB`）後再依序執行；若要重置測試環境，再執行 `00_drop_all.sql`。

## 建議執行順序

| 順序 | 檔案名稱 | 說明 |
| :---: | :--- | :--- |
| 0 | `00_drop_all.sql` | （選用・重置用）依外鍵相依順序安全刪除全部 16 張資料表 |
| 1 | `01_create_tables.sql` | 建立 16 張正規化資料表（PK/NOT NULL/DEFAULT/CHECK/UNIQUE）、2 個 Filtered Unique Index 與 21 條 `ALTER TABLE` 外鍵 |
| 2 | `02_seed_data.sql` | 匯入 12 站、72 班次（12 天）、600 停靠站、5,760 座位、30 會員、50 乘客與 32,000+ 筆完整營運測試資料，附零重疊驗證 |
| 3 | `03_queries.sql` | 課程要求展示查詢：CRUD（含 15 分鐘逾期清理）、5 個多表 `JOIN`（含區間剩餘座位）、5 種聚合函數（`COUNT/SUM/AVG/MAX/MIN`）與 `GROUP BY / HAVING` |
| 4 | `04_views_indexes.sql` | 建立 2 個 View（`vw_ReservationSummary`、`vw_RunSeatOccupancy`）與 5 個查詢優化 Non-Clustered Index，附 `SET STATISTICS IO ON` 建索引前後效能對照 |
| 5 | `05_procedures_triggers.sql` | 建立 4 支 Set-based Triggers（防重疊、站序一致性、總金額自動重算、狀態異動日誌）與 `sp_CreateReservation`（`UPDLOCK/HOLDLOCK` 併發防超賣） |
| 5b | `05b_procedures_payment_cancel.sql` | 建立 `sp_PayReservation`（含失敗重試稽核與 UUID QR 開票）與 `sp_CancelReservation`（整筆／部分退票、10% 手續費、退款與立即釋放座位） |
| 6 | `06_tests.sql` | 7 項自動化端對端驗證（含正向與負向防呆測試），全程包於 `TRANSACTION ... ROLLBACK` 確保種子資料零污染 |
