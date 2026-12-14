/* ==========================================================================
   檔案名稱：04_views_indexes.sql
   專案名稱：高鐵（THSR）訂票系統
   目標環境：Microsoft SQL Server / Azure SQL Database (T-SQL)
   功能說明：
     1. 建立兩個常用檢視表（View）：
        - dbo.vw_ReservationSummary：整合訂位、會員、車次、日期、起訖站名、乘客、票價與狀態。
        - dbo.vw_RunSeatOccupancy  ：統計每個班次的總座位數、已佔用座位數、空位數與有效分段配位數。
     2. 建立 5 個非叢集索引（NONCLUSTERED INDEX），每個索引前皆說明加速對象與原理。
     3. 內建「建立 Index 前 vs 建立 Index 後」效能比較腳本（使用 SET STATISTICS IO ON），
        以系統最核心的「剩餘座位查詢」做公平對照。
     4. 腳本可重複執行（View 用 CREATE OR ALTER VIEW；效能比較前先 DROP INDEX IF EXISTS，
        比較完再以 IF NOT EXISTS 建回全部索引，第二次執行不會報錯）。
   ========================================================================== */

SET ANSI_NULLS ON;
SET QUOTED_IDENTIFIER ON;
SET NOCOUNT ON;
GO


/* ==========================================================================
   第一部分：建立兩個 View（檢視表）
   ========================================================================== */

/* --------------------------------------------------------------------------
   View 1：dbo.vw_ReservationSummary（訂位明細總覽檢視表）
   用途：把散落在 7 張資料表的訂位資訊預先 JOIN 好，讓前端畫面、報表或查詢不用每次重寫
         一堆 JOIN，直接 SELECT * FROM dbo.vw_ReservationSummary WHERE ... 即可取得完整資訊。
   欄位：訂位編號、會員、車次、日期、起訖站名、乘客、票價、狀態。
   -------------------------------------------------------------------------- */
CREATE OR ALTER VIEW dbo.vw_ReservationSummary
AS
SELECT
    r.Reservation_ID,
    u.Users_ID,
    u.Account                AS Member_Account,
    u.Name                   AS Member_Name,
    tr.Run_ID,
    tr.Train_No,
    tr.Travel_Date,
    st_b.Station_Name        AS Boarding_Station,
    rd.Boarding_Sequence,
    st_a.Station_Name        AS Alighting_Station,
    rd.Alighting_Sequence,
    p.Passenger_ID,
    p.Name                   AS Passenger_Name,
    p.Passenger_Type,
    rd.Detail_ID,
    rd.Fare,
    r.Total_Amount           AS Reservation_Total_Amount,
    r.Reservation_Status,
    rd.Detail_Status,
    r.Reservation_Time
FROM dbo.Reservation AS r
INNER JOIN dbo.Users AS u
    ON u.Users_ID = r.Users_ID
INNER JOIN dbo.Reservation_Detail AS rd
    ON rd.Reservation_ID = r.Reservation_ID
INNER JOIN dbo.Passenger AS p
    ON p.Passenger_ID = rd.Passenger_ID
INNER JOIN dbo.Train_Run AS tr
    ON tr.Run_ID = rd.Run_ID
INNER JOIN dbo.Train_Stop AS ts_b
    ON ts_b.Stop_ID = rd.Boarding_Stop_ID
INNER JOIN dbo.Station AS st_b
    ON st_b.Station_ID = ts_b.Station_ID
INNER JOIN dbo.Train_Stop AS ts_a
    ON ts_a.Stop_ID = rd.Alighting_Stop_ID
INNER JOIN dbo.Station AS st_a
    ON st_a.Station_ID = ts_a.Station_ID;
GO

/* --------------------------------------------------------------------------
   View 2：dbo.vw_RunSeatOccupancy（各班次座位佔用統計檢視表）
   用途：快速查看每個班次的總座位數、目前有被佔用的實體座位數（至少有一段 HELD 或 CONFIRMED）、
         完全未被佔用的全程空位數、有效分段配位總數與座位佔用率（%）。
   說明：因為高鐵座位支援「一段一段賣」，同一張實體座位可能同時有「台北→台中」與「台中→左營」
         兩筆配位，所以 Active_Segment_Assignments（有效分段配位數）可能會大於 Occupied_Seats（已佔用椅子數）。
   -------------------------------------------------------------------------- */
CREATE OR ALTER VIEW dbo.vw_RunSeatOccupancy
AS
SELECT
    tr.Run_ID,
    tr.Train_No,
    tr.Travel_Date,
    tr.Run_Status,
    COUNT(DISTINCT s.Seat_ID)                              AS Total_Seats,
    COUNT(DISTINCT sa.Seat_ID)                             AS Occupied_Seats,
    COUNT(DISTINCT s.Seat_ID) - COUNT(DISTINCT sa.Seat_ID) AS Completely_Empty_Seats,
    COUNT(sa.Assignment_ID)                                AS Active_Segment_Assignments,
    CAST(
        CASE
            WHEN COUNT(DISTINCT s.Seat_ID) = 0 THEN 0
            ELSE COUNT(DISTINCT sa.Seat_ID) * 100.0 / COUNT(DISTINCT s.Seat_ID)
        END AS DECIMAL(5, 2)
    ) AS Seat_Occupancy_Pct
FROM dbo.Train_Run AS tr
LEFT JOIN dbo.Seat AS s
    ON s.Run_ID = tr.Run_ID
LEFT JOIN dbo.Seat_Assignment AS sa
    ON sa.Seat_ID = s.Seat_ID
   AND sa.Assignment_Status IN ('HELD', 'CONFIRMED')
GROUP BY tr.Run_ID, tr.Train_No, tr.Travel_Date, tr.Run_Status;
GO

-- 驗證兩個 View 可正常查詢（各取前 10 筆）
SELECT TOP (10) *
FROM dbo.vw_ReservationSummary
ORDER BY Reservation_ID DESC;

SELECT TOP (10) *
FROM dbo.vw_RunSeatOccupancy
ORDER BY Travel_Date, Train_No;
GO


/* ==========================================================================
   第二部分：效能比較（建立 Index 前）
   操作提示（在 SSMS 觀看執行計畫）：
     執行本腳本前，可按 Ctrl + M 開啟「包含實際執行計畫（Include Actual Execution Plan）」，
     執行後切換到「訊息（Messages）」分頁看 logical reads，切換到「執行計畫（Execution Plan）」
     分頁對比「建立 Index 前（Clustered Index Scan）」與「建立 Index 後（Index Seek）」！
   ========================================================================== */

-- 若先前已經執行過本腳本，先移除這 5 個自訂索引，確保「建立 Index 前」的測試是乾淨的基準值
DROP INDEX IF EXISTS IX_Reservation_Detail_Run_Seq    ON dbo.Reservation_Detail;
DROP INDEX IF EXISTS IX_Train_Run_TravelDate_TrainNo  ON dbo.Train_Run;
DROP INDEX IF EXISTS IX_Reservation_Users_Status      ON dbo.Reservation;
DROP INDEX IF EXISTS IX_Seat_Assignment_Seat_Status   ON dbo.Seat_Assignment;
DROP INDEX IF EXISTS IX_Reservation_Status_ExpireTime ON dbo.Reservation;
GO

PRINT N'======================================================================';
PRINT N'【建立 Index 前】剩餘座位查詢 — 請觀察下方 Reservation_Detail 與 Seat_Assignment 的 logical reads';
PRINT N'======================================================================';

DECLARE @BenchRunID_Before INT;
DECLARE @WantBoardSeq_B    INT = 2; -- 台北（站序 2）
DECLARE @WantAlightSeq_B   INT = 4; -- 台中（站序 4）

SELECT @BenchRunID_Before = Run_ID
FROM dbo.Train_Run
WHERE Train_No = '0101'
  AND Travel_Date = DATEADD(DAY, 1, CAST(SYSDATETIME() AS DATE));

SET STATISTICS IO ON;
SET STATISTICS TIME ON;

-- 核心查詢：剩餘座位查詢（建立 Index 前）
SELECT
    s.Seat_ID,
    s.Car_No,
    s.Seat_No,
    s.Seat_Class
FROM dbo.Seat AS s
WHERE s.Run_ID = @BenchRunID_Before
  AND NOT EXISTS (
      SELECT 1
      FROM dbo.Seat_Assignment AS sa
      INNER JOIN dbo.Reservation_Detail AS rd
          ON rd.Detail_ID = sa.Detail_ID
      WHERE sa.Seat_ID = s.Seat_ID
        AND rd.Run_ID = @BenchRunID_Before
        AND sa.Assignment_Status IN ('HELD', 'CONFIRMED')
        AND @WantBoardSeq_B < rd.Alighting_Sequence
        AND rd.Boarding_Sequence < @WantAlightSeq_B
  )
ORDER BY s.Car_No, s.Seat_No;

SET STATISTICS IO OFF;
SET STATISTICS TIME OFF;
GO


/* ==========================================================================
   第三部分：建立 5 個非叢集索引（NONCLUSTERED INDEX）
   ========================================================================== */

/* --------------------------------------------------------------------------
   Index 1：IX_Reservation_Detail_Run_Seq
   加速查詢：
     - 「剩餘座位查詢（B5）」與「防重複配位 Trigger」
     - 「各班次訂位人數統計（C1、D1）」
   為什麼能加速：
     Reservation_Detail 的主鍵是 Detail_ID，原本依 Run_ID 找某班次的明細時必須全表掃描
     （Clustered Index Scan）。建立 (Run_ID, Boarding_Sequence, Alighting_Sequence) 複合索引後，
     資料庫可直接依班次與站序區間做 Index Seek，且因主鍵 Detail_ID 會自動包含在非叢集索引葉節點，
     搭配 INCLUDE (Detail_Status, Fare) 可直接覆蓋查詢而不必回表查詢（免 Key Lookup）。
   -------------------------------------------------------------------------- */
IF NOT EXISTS (
    SELECT 1 FROM sys.indexes
    WHERE name = N'IX_Reservation_Detail_Run_Seq'
      AND object_id = OBJECT_ID(N'dbo.Reservation_Detail')
)
BEGIN
    CREATE NONCLUSTERED INDEX IX_Reservation_Detail_Run_Seq
        ON dbo.Reservation_Detail (Run_ID, Boarding_Sequence, Alighting_Sequence)
        INCLUDE (Detail_Status, Fare);
END;
GO

/* --------------------------------------------------------------------------
   Index 2：IX_Train_Run_TravelDate_TrainNo
   加速查詢：
     - 「查某天從台北到左營的車次（B1）」
     - 「查詢未來幾天班次表（C1）」
   為什麼能加速：
     雖然 Train_Run 原本有 UNIQUE(Train_No, Travel_Date)，但它的第一欄（最左前綴）是 Train_No。
     旅客訂票時通常只知道「哪一天（Travel_Date）」而不知道車次號碼，原本的 UNIQUE 索引無法做 Seek。
     建立以 Travel_Date 為第一欄的 (Travel_Date, Train_No) 索引後，依日期查班次可直接 Index Seek。
   -------------------------------------------------------------------------- */
IF NOT EXISTS (
    SELECT 1 FROM sys.indexes
    WHERE name = N'IX_Train_Run_TravelDate_TrainNo'
      AND object_id = OBJECT_ID(N'dbo.Train_Run')
)
BEGIN
    CREATE NONCLUSTERED INDEX IX_Train_Run_TravelDate_TrainNo
        ON dbo.Train_Run (Travel_Date, Train_No)
        INCLUDE (Run_Status, Car_Count);
END;
GO

/* --------------------------------------------------------------------------
   Index 3：IX_Reservation_Users_Status
   加速查詢：
     - 「某位會員的所有訂位與明細（B2）」
     - 「會員消費統計（D2）」及查詢某會員目前未付款／已付款訂單
   為什麼能加速：
     Reservation 的主鍵是 Reservation_ID，依會員編號 Users_ID 查訂單原本必須掃描全部會員的訂單。
     建立 (Users_ID, Reservation_Status) 索引並 INCLUDE 常用顯示欄位後，可直接定位單一會員的訂單。
   -------------------------------------------------------------------------- */
IF NOT EXISTS (
    SELECT 1 FROM sys.indexes
    WHERE name = N'IX_Reservation_Users_Status'
      AND object_id = OBJECT_ID(N'dbo.Reservation')
)
BEGIN
    CREATE NONCLUSTERED INDEX IX_Reservation_Users_Status
        ON dbo.Reservation (Users_ID, Reservation_Status)
        INCLUDE (Reservation_Time, Expire_Time, Total_Amount);
END;
GO

/* --------------------------------------------------------------------------
   Index 4：IX_Seat_Assignment_Seat_Status
   加速查詢：
     - 「剩餘座位查詢（B5）」
     - 「某車次每個座位使用狀況（B3）」與「vw_RunSeatOccupancy」
     - 「防重疊配位 Trigger（trg_SeatAssignment_NoOverlap）」
   為什麼能加速：
     Seat_Assignment 的主鍵是 Assignment_ID，但幾乎所有核心查詢都是在問「某張 Seat_ID 目前
     有沒有狀態為 HELD 或 CONFIRMED 的紀錄」。建立 (Seat_ID, Assignment_Status) INCLUDE (Detail_ID)
     後，不需要掃描整張包含多個時間欄位的寬表，大幅降低邏輯讀取頁數（logical reads）。
   -------------------------------------------------------------------------- */
IF NOT EXISTS (
    SELECT 1 FROM sys.indexes
    WHERE name = N'IX_Seat_Assignment_Seat_Status'
      AND object_id = OBJECT_ID(N'dbo.Seat_Assignment')
)
BEGIN
    CREATE NONCLUSTERED INDEX IX_Seat_Assignment_Seat_Status
        ON dbo.Seat_Assignment (Seat_ID, Assignment_Status)
        INCLUDE (Detail_ID);
END;
GO

/* --------------------------------------------------------------------------
   Index 5：IX_Reservation_Status_ExpireTime
   加速查詢：
     - 「批次把逾期未付款的訂位改成 EXPIRED（A3b）」
   為什麼能加速：
     系統需要定時掃描 WHERE Reservation_Status = 'PENDING' AND Expire_Time < SYSDATETIME()。
     實務上歷史訂單 99% 都是 PAID 或 EXPIRED，只有極少數是 PENDING；有這個索引後，
     資料庫可直接跳到 PENDING 區段中過期的那幾筆，完全不用掃描幾千幾萬筆歷史已付款訂單。
   -------------------------------------------------------------------------- */
IF NOT EXISTS (
    SELECT 1 FROM sys.indexes
    WHERE name = N'IX_Reservation_Status_ExpireTime'
      AND object_id = OBJECT_ID(N'dbo.Reservation')
)
BEGIN
    CREATE NONCLUSTERED INDEX IX_Reservation_Status_ExpireTime
        ON dbo.Reservation (Reservation_Status, Expire_Time);
END;
GO


/* ==========================================================================
   第四部分：效能比較（建立 Index 後 — 執行完全相同的剩餘座位查詢）
   ========================================================================== */
PRINT N'======================================================================';
PRINT N'【建立 Index 後】剩餘座位查詢 — 請與上方【建立 Index 前】的 logical reads 對比';
PRINT N'======================================================================';

DECLARE @BenchRunID_After INT;
DECLARE @WantBoardSeq_A   INT = 2; -- 台北（站序 2）
DECLARE @WantAlightSeq_A  INT = 4; -- 台中（站序 4）

SELECT @BenchRunID_After = Run_ID
FROM dbo.Train_Run
WHERE Train_No = '0101'
  AND Travel_Date = DATEADD(DAY, 1, CAST(SYSDATETIME() AS DATE));

SET STATISTICS IO ON;
SET STATISTICS TIME ON;

-- 核心查詢：剩餘座位查詢（建立 Index 後，SQL 與上方完全一致）
SELECT
    s.Seat_ID,
    s.Car_No,
    s.Seat_No,
    s.Seat_Class
FROM dbo.Seat AS s
WHERE s.Run_ID = @BenchRunID_After
  AND NOT EXISTS (
      SELECT 1
      FROM dbo.Seat_Assignment AS sa
      INNER JOIN dbo.Reservation_Detail AS rd
          ON rd.Detail_ID = sa.Detail_ID
      WHERE sa.Seat_ID = s.Seat_ID
        AND rd.Run_ID = @BenchRunID_After
        AND sa.Assignment_Status IN ('HELD', 'CONFIRMED')
        AND @WantBoardSeq_A < rd.Alighting_Sequence
        AND rd.Boarding_Sequence < @WantAlightSeq_A
  )
ORDER BY s.Car_No, s.Seat_No;

SET STATISTICS IO OFF;
SET STATISTICS TIME OFF;
GO
