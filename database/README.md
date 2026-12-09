# Database SQL Scripts

本資料夾依「資料庫系統概論 Term Project 規格書」要求分類，建議按編號順序在 Azure SQL Database (`fjusql` / `DB`) 執行：

1. `01_create_tables.sql` — `CREATE TABLE`（6+ Entities, PK/FK, 正規化資料表定義）
2. `02_alter_tables.sql` — `ALTER TABLE`（補充 Check Constraint / 預設值 / 欄位調整）
3. `03_seed_data.sql` — `INSERT`（台灣高鐵 12 站、車次、時刻、票價與測試資料）
4. `04_views.sql` — `VIEW`（加分 +2：班次時刻表、各站營收統計等視圖）
5. `05_indexes.sql` — `INDEX`（加分 +2：查詢最佳化索引與效能實驗）
6. `06_procedures_triggers.sql` — `Stored Procedure` (+2) 與 `Trigger` (+2)
7. `07_queries.sql` — `QUERY`（CRUD、3+ JOIN、3+ Aggregate、2+ GROUP BY / HAVING 展示查詢）
