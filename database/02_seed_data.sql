/* ==========================================================================
   檔案名稱：02_seed_data.sql
   專案名稱：高鐵（THSR）訂票系統
   目標環境：Microsoft SQL Server / Azure SQL Database (T-SQL)
   功能說明：
     1. 可重複執行：先依外鍵子表→父表順序清空全部 16 張表，並安全重設自動編號（IDENTITY），
        再於同一個 Transaction 內批次匯入所有種子資料（失敗自動 ROLLBACK）。
     2. 嚴格遵守所有業務規則與外鍵順序：
        - 12 座高鐵車站（南港～左營）
        - 6 個代表車次號碼（南下 3、北上 3）× 連續 12 天 = 72 個班次（Car_Count = 4）
        - 依快車／跳站車／站站停慢車產生 600 筆停靠站紀錄（起點 Arrival_Time 為 NULL、終點 Departure_Time 為 NULL）
        - 以 CROSS JOIN 一次產生 72 × 4 × 20 = 5,760 筆實體座位（第 4 車為 BUSINESS，第 1~3 車為 STANDARD）
        - 30 位假會員、50 位假乘客（全部為測試假個資；保留無訂位會員與無訂位乘客供後續 CRUD 測試）
        - 約 2,500 筆訂位、約 2,700 筆明細與座位分配（涵蓋單人、雙人、分段共用同座位、PENDING 未逾期／已逾期、
          EXPIRED 釋放重售、整筆退票釋放重售、部分退票，且營收橫跨 3 個月份），資料量足以呈現 Index 效能差異。
     3. 檔案最後附上「16 張表筆數檢查」與「零座位重疊驗證查詢」。
   ========================================================================== */

SET ANSI_NULLS ON;
SET QUOTED_IDENTIFIER ON;
SET NOCOUNT ON;
SET XACT_ABORT ON;
GO

-- 預先清理可能殘留的暫存表（確保在同一視窗重複執行時不會衝突）
DROP TABLE IF EXISTS #StopTemplate;
DROP TABLE IF EXISTS #RunMeta;
DROP TABLE IF EXISTS #RunSeats;
DROP TABLE IF EXISTS #UserPassengers;
DROP TABLE IF EXISTS #ReservationPlan;
DROP TABLE IF EXISTS #DetailPlan;
GO

BEGIN TRY
    BEGIN TRANSACTION;

    /* ======================================================================
       步驟 0：依外鍵順序清空舊資料（子表 → 父表），並安全重設 IDENTITY 自動編號
       說明：在 SQL Server 中，若新表從未寫入過資料（last_value IS NULL），直接執行
             RESEED, 0 會導致第一筆變成 0；因此加上 last_value IS NOT NULL 判斷，
             確保不論第一次或第 N 次執行，所有主鍵都穩定從 1 開始。
       ====================================================================== */
    DELETE FROM dbo.Refund;
    DELETE FROM dbo.Payment_Log;
    DELETE FROM dbo.Ticket;
    DELETE FROM dbo.Seat_Assignment;
    DELETE FROM dbo.Reservation_Log;
    DELETE FROM dbo.Cancellation_Item;
    DELETE FROM dbo.Payment;
    DELETE FROM dbo.Cancellation;
    DELETE FROM dbo.Reservation_Detail;
    DELETE FROM dbo.Reservation;
    DELETE FROM dbo.Passenger;
    DELETE FROM dbo.Seat;
    DELETE FROM dbo.Train_Stop;
    DELETE FROM dbo.Train_Run;
    DELETE FROM dbo.Station;
    DELETE FROM dbo.Users;

    IF EXISTS (SELECT 1 FROM sys.identity_columns WHERE object_id = OBJECT_ID(N'dbo.Refund') AND last_value IS NOT NULL)
        DBCC CHECKIDENT (N'dbo.Refund', RESEED, 0) WITH NO_INFOMSGS;
    IF EXISTS (SELECT 1 FROM sys.identity_columns WHERE object_id = OBJECT_ID(N'dbo.Payment_Log') AND last_value IS NOT NULL)
        DBCC CHECKIDENT (N'dbo.Payment_Log', RESEED, 0) WITH NO_INFOMSGS;
    IF EXISTS (SELECT 1 FROM sys.identity_columns WHERE object_id = OBJECT_ID(N'dbo.Ticket') AND last_value IS NOT NULL)
        DBCC CHECKIDENT (N'dbo.Ticket', RESEED, 0) WITH NO_INFOMSGS;
    IF EXISTS (SELECT 1 FROM sys.identity_columns WHERE object_id = OBJECT_ID(N'dbo.Seat_Assignment') AND last_value IS NOT NULL)
        DBCC CHECKIDENT (N'dbo.Seat_Assignment', RESEED, 0) WITH NO_INFOMSGS;
    IF EXISTS (SELECT 1 FROM sys.identity_columns WHERE object_id = OBJECT_ID(N'dbo.Reservation_Log') AND last_value IS NOT NULL)
        DBCC CHECKIDENT (N'dbo.Reservation_Log', RESEED, 0) WITH NO_INFOMSGS;
    IF EXISTS (SELECT 1 FROM sys.identity_columns WHERE object_id = OBJECT_ID(N'dbo.Cancellation_Item') AND last_value IS NOT NULL)
        DBCC CHECKIDENT (N'dbo.Cancellation_Item', RESEED, 0) WITH NO_INFOMSGS;
    IF EXISTS (SELECT 1 FROM sys.identity_columns WHERE object_id = OBJECT_ID(N'dbo.Payment') AND last_value IS NOT NULL)
        DBCC CHECKIDENT (N'dbo.Payment', RESEED, 0) WITH NO_INFOMSGS;
    IF EXISTS (SELECT 1 FROM sys.identity_columns WHERE object_id = OBJECT_ID(N'dbo.Cancellation') AND last_value IS NOT NULL)
        DBCC CHECKIDENT (N'dbo.Cancellation', RESEED, 0) WITH NO_INFOMSGS;
    IF EXISTS (SELECT 1 FROM sys.identity_columns WHERE object_id = OBJECT_ID(N'dbo.Reservation_Detail') AND last_value IS NOT NULL)
        DBCC CHECKIDENT (N'dbo.Reservation_Detail', RESEED, 0) WITH NO_INFOMSGS;
    IF EXISTS (SELECT 1 FROM sys.identity_columns WHERE object_id = OBJECT_ID(N'dbo.Reservation') AND last_value IS NOT NULL)
        DBCC CHECKIDENT (N'dbo.Reservation', RESEED, 0) WITH NO_INFOMSGS;
    IF EXISTS (SELECT 1 FROM sys.identity_columns WHERE object_id = OBJECT_ID(N'dbo.Passenger') AND last_value IS NOT NULL)
        DBCC CHECKIDENT (N'dbo.Passenger', RESEED, 0) WITH NO_INFOMSGS;
    IF EXISTS (SELECT 1 FROM sys.identity_columns WHERE object_id = OBJECT_ID(N'dbo.Seat') AND last_value IS NOT NULL)
        DBCC CHECKIDENT (N'dbo.Seat', RESEED, 0) WITH NO_INFOMSGS;
    IF EXISTS (SELECT 1 FROM sys.identity_columns WHERE object_id = OBJECT_ID(N'dbo.Train_Stop') AND last_value IS NOT NULL)
        DBCC CHECKIDENT (N'dbo.Train_Stop', RESEED, 0) WITH NO_INFOMSGS;
    IF EXISTS (SELECT 1 FROM sys.identity_columns WHERE object_id = OBJECT_ID(N'dbo.Train_Run') AND last_value IS NOT NULL)
        DBCC CHECKIDENT (N'dbo.Train_Run', RESEED, 0) WITH NO_INFOMSGS;
    IF EXISTS (SELECT 1 FROM sys.identity_columns WHERE object_id = OBJECT_ID(N'dbo.Station') AND last_value IS NOT NULL)
        DBCC CHECKIDENT (N'dbo.Station', RESEED, 0) WITH NO_INFOMSGS;
    IF EXISTS (SELECT 1 FROM sys.identity_columns WHERE object_id = OBJECT_ID(N'dbo.Users') AND last_value IS NOT NULL)
        DBCC CHECKIDENT (N'dbo.Users', RESEED, 0) WITH NO_INFOMSGS;


    /* ======================================================================
       步驟 1：Station（高鐵全線由北到南共 12 站）
       ====================================================================== */
    INSERT INTO dbo.Station (Station_Name, Station_Code, City)
    VALUES
        (N'南港', 'NAG', N'台北市'),
        (N'台北', 'TPE', N'台北市'),
        (N'板橋', 'BAQ', N'新北市'),
        (N'桃園', 'TAY', N'桃園市'),
        (N'新竹', 'HSC', N'新竹縣'),
        (N'苗栗', 'MIL', N'苗栗縣'),
        (N'台中', 'TXG', N'台中市'),
        (N'彰化', 'CHH', N'彰化縣'),
        (N'雲林', 'YUL', N'雲林縣'),
        (N'嘉義', 'CYI', N'嘉義縣'),
        (N'台南', 'TNN', N'台南市'),
        (N'左營', 'ZUY', N'高雄市');


    /* ======================================================================
       步驟 2：Train_Run（6 個車次號碼：南下 3、北上 3，連續開行今天起未來 12 天 = 72 班次）
       說明：
         - 南下：0101（直達快車 5 站）、0615（跳站車 8 站）、0801（站站停慢車 12 站）
         - 北上：0102（直達快車 5 站）、0616（跳站車 8 站）、0802（站站停慢車 12 站）
         - 涵蓋全部 4 種 Run_Status：今天早班設為 ARRIVED、午班設為 DEPARTED、
           最後一天 0802 設為 CANCELLED、其餘皆為 SCHEDULED。
       ====================================================================== */
    DECLARE @Now   DATETIME2(0) = CAST(SYSDATETIME() AS DATETIME2(0));
    DECLARE @Today DATE         = CAST(@Now AS DATE);

    INSERT INTO dbo.Train_Run (Train_No, Travel_Date, Run_Status, Car_Count)
    SELECT
        t.Train_No,
        DATEADD(DAY, d.DayOffset, @Today) AS Travel_Date,
        CASE
            WHEN d.DayOffset = 0  AND t.Train_No IN ('0101', '0102') THEN 'ARRIVED'
            WHEN d.DayOffset = 0  AND t.Train_No IN ('0615', '0616') THEN 'DEPARTED'
            WHEN d.DayOffset = 11 AND t.Train_No = '0802'            THEN 'CANCELLED'
            ELSE 'SCHEDULED'
        END AS Run_Status,
        4 AS Car_Count
    FROM (VALUES (0),(1),(2),(3),(4),(5),(6),(7),(8),(9),(10),(11)) AS d(DayOffset)
    CROSS JOIN (VALUES ('0101'),('0615'),('0801'),('0102'),('0616'),('0802')) AS t(Train_No)
    ORDER BY d.DayOffset, t.Train_No;


    /* ======================================================================
       步驟 3：Train_Stop（依 6 種車次時刻表範本展開全部班次停靠站，共 600 筆）
       說明：Stop_Sequence 從 1 連續遞增；起點站 Arrival_Time 為 NULL；終點站 Departure_Time 為 NULL。
       ====================================================================== */
    CREATE TABLE #StopTemplate (
        Train_No       VARCHAR(10) NOT NULL,
        Stop_Sequence  INT         NOT NULL,
        Station_Code   VARCHAR(10) NOT NULL,
        Arrival_Time   TIME(0)     NULL,
        Departure_Time TIME(0)     NULL
    );

    INSERT INTO #StopTemplate (Train_No, Stop_Sequence, Station_Code, Arrival_Time, Departure_Time)
    VALUES
        -- 0101 南下直達快車（停 5 站：南港→台北→板橋→台中→左營）
        ('0101',  1, 'NAG', NULL,       '08:00:00'),
        ('0101',  2, 'TPE', '08:08:00', '08:11:00'),
        ('0101',  3, 'BAQ', '08:19:00', '08:21:00'),
        ('0101',  4, 'TXG', '09:00:00', '09:03:00'),
        ('0101',  5, 'ZUY', '09:45:00', NULL),

        -- 0615 南下跳站車（停 8 站）
        ('0615',  1, 'NAG', NULL,       '13:00:00'),
        ('0615',  2, 'TPE', '13:08:00', '13:11:00'),
        ('0615',  3, 'BAQ', '13:19:00', '13:21:00'),
        ('0615',  4, 'TAY', '13:33:00', '13:35:00'),
        ('0615',  5, 'HSC', '13:46:00', '13:48:00'),
        ('0615',  6, 'TXG', '14:15:00', '14:18:00'),
        ('0615',  7, 'TNN', '14:58:00', '15:00:00'),
        ('0615',  8, 'ZUY', '15:15:00', NULL),

        -- 0801 南下站站停慢車（停全部 12 站）
        ('0801',  1, 'NAG', NULL,       '18:00:00'),
        ('0801',  2, 'TPE', '18:08:00', '18:11:00'),
        ('0801',  3, 'BAQ', '18:19:00', '18:21:00'),
        ('0801',  4, 'TAY', '18:33:00', '18:35:00'),
        ('0801',  5, 'HSC', '18:46:00', '18:48:00'),
        ('0801',  6, 'MIL', '18:59:00', '19:01:00'),
        ('0801',  7, 'TXG', '19:18:00', '19:21:00'),
        ('0801',  8, 'CHH', '19:33:00', '19:35:00'),
        ('0801',  9, 'YUL', '19:46:00', '19:48:00'),
        ('0801', 10, 'CYI', '20:01:00', '20:03:00'),
        ('0801', 11, 'TNN', '20:20:00', '20:22:00'),
        ('0801', 12, 'ZUY', '20:38:00', NULL),

        -- 0102 北上直達快車（停 5 站：左營→台中→板橋→台北→南港）
        ('0102',  1, 'ZUY', NULL,       '09:00:00'),
        ('0102',  2, 'TXG', '09:42:00', '09:45:00'),
        ('0102',  3, 'BAQ', '10:24:00', '10:26:00'),
        ('0102',  4, 'TPE', '10:34:00', '10:37:00'),
        ('0102',  5, 'NAG', '10:45:00', NULL),

        -- 0616 北上跳站車（停 8 站）
        ('0616',  1, 'ZUY', NULL,       '14:00:00'),
        ('0616',  2, 'TNN', '14:13:00', '14:15:00'),
        ('0616',  3, 'TXG', '14:55:00', '14:58:00'),
        ('0616',  4, 'HSC', '15:24:00', '15:26:00'),
        ('0616',  5, 'TAY', '15:37:00', '15:39:00'),
        ('0616',  6, 'BAQ', '15:51:00', '15:53:00'),
        ('0616',  7, 'TPE', '16:01:00', '16:04:00'),
        ('0616',  8, 'NAG', '16:12:00', NULL),

        -- 0802 北上站站停慢車（停全部 12 站）
        ('0802',  1, 'ZUY', NULL,       '19:00:00'),
        ('0802',  2, 'TNN', '19:14:00', '19:16:00'),
        ('0802',  3, 'CYI', '19:33:00', '19:35:00'),
        ('0802',  4, 'YUL', '19:48:00', '19:50:00'),
        ('0802',  5, 'CHH', '20:01:00', '20:03:00'),
        ('0802',  6, 'TXG', '20:15:00', '20:18:00'),
        ('0802',  7, 'MIL', '20:35:00', '20:37:00'),
        ('0802',  8, 'HSC', '20:48:00', '20:50:00'),
        ('0802',  9, 'TAY', '21:01:00', '21:03:00'),
        ('0802', 10, 'BAQ', '21:15:00', '21:17:00'),
        ('0802', 11, 'TPE', '21:25:00', '21:28:00'),
        ('0802', 12, 'NAG', '21:36:00', NULL);

    INSERT INTO dbo.Train_Stop (Run_ID, Station_ID, Stop_Sequence, Arrival_Time, Departure_Time)
    SELECT
        tr.Run_ID,
        st.Station_ID,
        tpl.Stop_Sequence,
        tpl.Arrival_Time,
        tpl.Departure_Time
    FROM dbo.Train_Run AS tr
    INNER JOIN #StopTemplate AS tpl
        ON tpl.Train_No = tr.Train_No
    INNER JOIN dbo.Station AS st
        ON st.Station_Code = tpl.Station_Code
    ORDER BY tr.Run_ID, tpl.Stop_Sequence;


    /* ======================================================================
       步驟 4：Seat（使用 CROSS JOIN 大量產生：72 班次 × 4 節車廂 × 每節 20 座 = 5,760 席）
       說明：每節車廂為 1~5 排 × A/B/C/D 四席 = 20 座；第 4 車為商務車廂（BUSINESS），
             第 1~3 車為標準車廂（STANDARD）。
       ====================================================================== */
    INSERT INTO dbo.Seat (Run_ID, Car_No, Seat_No, Seat_Class)
    SELECT
        tr.Run_ID,
        c.Car_No,
        CONCAT(r.Row_No, col.Col_Code) AS Seat_No,
        CASE WHEN c.Car_No = 4 THEN 'BUSINESS' ELSE 'STANDARD' END AS Seat_Class
    FROM dbo.Train_Run AS tr
    CROSS JOIN (VALUES (1),(2),(3),(4)) AS c(Car_No)
    CROSS JOIN (VALUES (1),(2),(3),(4),(5)) AS r(Row_No)
    CROSS JOIN (VALUES ('A'),('B'),('C'),('D')) AS col(Col_Code)
    ORDER BY tr.Run_ID, c.Car_No, r.Row_No, col.Col_Code;


    /* ======================================================================
       步驟 5：Users（30 位假會員）與 Passenger（50 位假乘客）
       說明：
         - 所有姓名、Email、電話、明碼測試密碼、身分證字號皆為測試用假資料（.test 網域與流水號）。
         - 本專題為方便課程展示與登入測試，Users.Password 採用明碼儲存（例如 'User01@pw'）。
         - user01 ~ user20 各有 2 位常用乘客（本人 + 親友，方便建立雙人同筆訂位）。
         - user21 ~ user25 各有 1 位常用乘客（本人）。
         - user26 ~ user29 共維護 5 位「完全沒有任何訂位」的乘客（供後續 DELETE 查詢練習）。
         - user29（ACTIVE）與 user30（SUSPENDED）本身也沒有任何訂位紀錄。
       ====================================================================== */
    INSERT INTO dbo.Users (Account, Password, Name, Email, Phone, Created_At, Account_Status)
    VALUES
        (N'user01', 'User01@pw', N'陳冠宇', N'user01@thsr-demo.test', '0900-000-001', DATEADD(DAY, -120, @Now), 'ACTIVE'),
        (N'user02', 'User02@pw', N'林怡君', N'user02@thsr-demo.test', '0900-000-002', DATEADD(DAY, -118, @Now), 'ACTIVE'),
        (N'user03', 'User03@pw', N'黃俊傑', N'user03@thsr-demo.test', '0900-000-003', DATEADD(DAY, -115, @Now), 'ACTIVE'),
        (N'user04', 'User04@pw', N'張雅婷', N'user04@thsr-demo.test', '0900-000-004', DATEADD(DAY, -112, @Now), 'ACTIVE'),
        (N'user05', 'User05@pw', N'李宗翰', N'user05@thsr-demo.test', '0900-000-005', DATEADD(DAY, -110, @Now), 'ACTIVE'),
        (N'user06', 'User06@pw', N'王詩涵', N'user06@thsr-demo.test', '0900-000-006', DATEADD(DAY, -108, @Now), 'ACTIVE'),
        (N'user07', 'User07@pw', N'吳承恩', N'user07@thsr-demo.test', '0900-000-007', DATEADD(DAY, -105, @Now), 'ACTIVE'),
        (N'user08', 'User08@pw', N'劉佳穎', N'user08@thsr-demo.test', '0900-000-008', DATEADD(DAY, -102, @Now), 'ACTIVE'),
        (N'user09', 'User09@pw', N'蔡明哲', N'user09@thsr-demo.test', '0900-000-009', DATEADD(DAY, -100, @Now), 'ACTIVE'),
        (N'user10', 'User10@pw', N'楊佩珊', N'user10@thsr-demo.test', '0900-000-010', DATEADD(DAY,  -98, @Now), 'ACTIVE'),
        (N'user11', 'User11@pw', N'許家豪', N'user11@thsr-demo.test', '0900-000-011', DATEADD(DAY,  -95, @Now), 'ACTIVE'),
        (N'user12', 'User12@pw', N'鄭心怡', N'user12@thsr-demo.test', '0900-000-012', DATEADD(DAY,  -92, @Now), 'ACTIVE'),
        (N'user13', 'User13@pw', N'謝柏翰', N'user13@thsr-demo.test', '0900-000-013', DATEADD(DAY,  -90, @Now), 'ACTIVE'),
        (N'user14', 'User14@pw', N'郭思妤', N'user14@thsr-demo.test', '0900-000-014', DATEADD(DAY,  -88, @Now), 'ACTIVE'),
        (N'user15', 'User15@pw', N'洪偉倫', N'user15@thsr-demo.test', '0900-000-015', DATEADD(DAY,  -85, @Now), 'ACTIVE'),
        (N'user16', 'User16@pw', N'邱筱筑', N'user16@thsr-demo.test', '0900-000-016', DATEADD(DAY,  -82, @Now), 'ACTIVE'),
        (N'user17', 'User17@pw', N'曾宇軒', N'user17@thsr-demo.test', '0900-000-017', DATEADD(DAY,  -80, @Now), 'ACTIVE'),
        (N'user18', 'User18@pw', N'廖婉婷', N'user18@thsr-demo.test', '0900-000-018', DATEADD(DAY,  -78, @Now), 'ACTIVE'),
        (N'user19', 'User19@pw', N'賴建宏', N'user19@thsr-demo.test', '0900-000-019', DATEADD(DAY,  -75, @Now), 'ACTIVE'),
        (N'user20', 'User20@pw', N'徐千惠', N'user20@thsr-demo.test', '0900-000-020', DATEADD(DAY,  -72, @Now), 'ACTIVE'),
        (N'user21', 'User21@pw', N'周哲瑋', N'user21@thsr-demo.test', '0900-000-021', DATEADD(DAY,  -70, @Now), 'ACTIVE'),
        (N'user22', 'User22@pw', N'葉育慈', N'user22@thsr-demo.test', '0900-000-022', DATEADD(DAY,  -68, @Now), 'ACTIVE'),
        (N'user23', 'User23@pw', N'蘇品睿', N'user23@thsr-demo.test', '0900-000-023', DATEADD(DAY,  -65, @Now), 'ACTIVE'),
        (N'user24', 'User24@pw', N'莊雅筑', N'user24@thsr-demo.test', '0900-000-024', DATEADD(DAY,  -62, @Now), 'ACTIVE'),
        (N'user25', 'User25@pw', N'呂冠廷', N'user25@thsr-demo.test', '0900-000-025', DATEADD(DAY,  -60, @Now), 'ACTIVE'),
        (N'user26', 'User26@pw', N'江宜庭', N'user26@thsr-demo.test', '0900-000-026', DATEADD(DAY,  -30, @Now), 'ACTIVE'),
        (N'user27', 'User27@pw', N'何政勳', N'user27@thsr-demo.test', '0900-000-027', DATEADD(DAY,  -20, @Now), 'ACTIVE'),
        (N'user28', 'User28@pw', N'蕭郁雯', N'user28@thsr-demo.test', '0900-000-028', DATEADD(DAY,  -10, @Now), 'ACTIVE'),
        (N'user29', 'User29@pw', N'羅宥翔', N'user29@thsr-demo.test', NULL,           DATEADD(DAY,   -3, @Now), 'ACTIVE'),
        (N'user30', 'User30@pw', N'潘靜怡', N'user30@thsr-demo.test', '0900-000-030', DATEADD(DAY,  -90, @Now), 'SUSPENDED');

    -- 建立 50 位假乘客（透過 Account JOIN Users 取得正確的 Users_ID）
    INSERT INTO dbo.Passenger (Users_ID, Name, ID_Number, Phone, Passenger_Type)
    SELECT
        u.Users_ID,
        p.PaxName,
        p.ID_Number,
        p.Phone,
        p.Passenger_Type
    FROM (
        VALUES
            -- user01 ~ user20 的本人（第 1 位乘客）
            (N'user01', N'陳冠宇', 'A100000001', '0900-000-001', 'ADULT'),
            (N'user02', N'林怡君', 'B200000002', '0900-000-002', 'ADULT'),
            (N'user03', N'黃俊傑', 'C100000003', '0900-000-003', 'ADULT'),
            (N'user04', N'張雅婷', 'D200000004', '0900-000-004', 'ADULT'),
            (N'user05', N'李宗翰', 'E100000005', '0900-000-005', 'ADULT'),
            (N'user06', N'王詩涵', 'F200000006', '0900-000-006', 'ADULT'),
            (N'user07', N'吳承恩', 'G100000007', '0900-000-007', 'ADULT'),
            (N'user08', N'劉佳穎', 'H200000008', '0900-000-008', 'ADULT'),
            (N'user09', N'蔡明哲', 'I100000009', '0900-000-009', 'ADULT'),
            (N'user10', N'楊佩珊', 'J200000010', '0900-000-010', 'ADULT'),
            (N'user11', N'許家豪', 'K100000011', '0900-000-011', 'ADULT'),
            (N'user12', N'鄭心怡', 'L200000012', '0900-000-012', 'ADULT'),
            (N'user13', N'謝柏翰', 'M100000013', '0900-000-013', 'ADULT'),
            (N'user14', N'郭思妤', 'N200000014', '0900-000-014', 'ADULT'),
            (N'user15', N'洪偉倫', 'O100000015', '0900-000-015', 'ADULT'),
            (N'user16', N'邱筱筑', 'P200000016', '0900-000-016', 'ADULT'),
            (N'user17', N'曾宇軒', 'Q100000017', '0900-000-017', 'ADULT'),
            (N'user18', N'廖婉婷', 'R200000018', '0900-000-018', 'ADULT'),
            (N'user19', N'賴建宏', 'S100000019', '0900-000-019', 'ADULT'),
            (N'user20', N'徐千惠', 'T200000020', '0900-000-020', 'ADULT'),

            -- user01 ~ user20 的同行家人／親友（第 2 位乘客，涵蓋 CHILD / SENIOR / DISABLED / ADULT）
            (N'user01', N'陳小安', 'A100000021', NULL,           'CHILD'),
            (N'user02', N'林添財', 'B100000022', '0900-100-022', 'SENIOR'),
            (N'user03', N'黃淑芬', 'C200000023', '0900-100-023', 'SENIOR'),
            (N'user04', N'張小樂', 'D100000024', NULL,           'CHILD'),
            (N'user05', N'李文雄', 'E100000025', '0900-100-025', 'DISABLED'),
            (N'user06', N'王宥廷', 'F100000026', '0900-100-026', 'ADULT'),
            (N'user07', N'吳小羽', 'G200000027', NULL,           'CHILD'),
            (N'user08', N'劉秀英', 'H200000028', '0900-100-028', 'SENIOR'),
            (N'user09', N'蔡榮發', 'I100000029', '0900-100-029', 'DISABLED'),
            (N'user10', N'楊子軒', 'J100000030', '0900-100-030', 'ADULT'),
            (N'user11', N'許小晴', 'K200000031', NULL,           'CHILD'),
            (N'user12', N'鄭萬福', 'L100000032', '0900-100-032', 'SENIOR'),
            (N'user13', N'謝美玉', 'M200000033', '0900-100-033', 'DISABLED'),
            (N'user14', N'郭品言', 'N200000034', '0900-100-034', 'ADULT'),
            (N'user15', N'洪小愷', 'O100000035', NULL,           'CHILD'),
            (N'user16', N'邱阿春', 'P200000036', '0900-100-036', 'SENIOR'),
            (N'user17', N'曾國棟', 'Q100000037', '0900-100-037', 'DISABLED'),
            (N'user18', N'廖柏宇', 'R100000038', '0900-100-038', 'ADULT'),
            (N'user19', N'賴小希', 'S200000039', NULL,           'CHILD'),
            (N'user20', N'徐金龍', 'T100000040', '0900-100-040', 'SENIOR'),

            -- user21 ~ user25 的本人（偶爾搭車的會員）
            (N'user21', N'周哲瑋', 'U100000041', '0900-000-021', 'ADULT'),
            (N'user22', N'葉育慈', 'V200000042', '0900-000-022', 'ADULT'),
            (N'user23', N'蘇品睿', 'W100000043', '0900-000-023', 'SENIOR'),
            (N'user24', N'莊雅筑', 'X200000044', '0900-000-024', 'DISABLED'),
            (N'user25', N'呂冠廷', 'Y100000045', '0900-000-025', 'ADULT'),

            -- user26 ~ user29 維護的 5 位乘客（故意不建立任何訂位，供 DELETE 測試「刪除沒有任何訂位的旅客」）
            (N'user26', N'江宜庭', 'Z200000046', '0900-000-026', 'ADULT'),
            (N'user27', N'何政勳', 'A100000047', '0900-000-027', 'ADULT'),
            (N'user28', N'蕭郁雯', 'B200000048', '0900-000-028', 'ADULT'),
            (N'user28', N'蕭小寶', 'B100000049', NULL,           'CHILD'),
            (N'user29', N'羅宥翔', 'C100000050', NULL,           'ADULT')
    ) AS p(Account, PaxName, ID_Number, Phone, Passenger_Type)
    INNER JOIN dbo.Users AS u
        ON u.Account = p.Account;


    /* ======================================================================
       步驟 6：整理班次區間與座位編號對照暫存表（供無重疊配位規劃使用）
       說明：
         每一班有效車次（共 71 班，排除已取消的班次）皆找出：
         - StartSeq：南下為台北（站序 2）、北上為左營（站序 1）
         - MidSeq  ：台中站（TXG）在該班次的實際 Stop_Sequence
         - EndSeq  ：南下為左營（MaxSeq）、北上為台北（MaxSeq - 1）
         - MaxSeq  ：該班次的終點站序（5、8 或 12）
         如此一來，前半段 [StartSeq, MidSeq] 與後半段 [MidSeq, EndSeq] 剛好在台中交接、
         完全不重疊（MidSeq < MidSeq 為假），可安全共用同一張實體座位！
       ====================================================================== */
    SELECT
        tr.Run_ID,
        ROW_NUMBER() OVER (ORDER BY tr.Travel_Date, tr.Train_No) AS RunIdx,
        tr.Train_No,
        tr.Travel_Date,
        tr.Run_Status,
        CASE WHEN tr.Train_No IN ('0101', '0615', '0801') THEN 2 ELSE 1 END AS StartSeq,
        txg.Stop_Sequence AS MidSeq,
        CASE WHEN tr.Train_No IN ('0101', '0615', '0801') THEN mx.MaxSeq ELSE mx.MaxSeq - 1 END AS EndSeq,
        mx.MaxSeq
    INTO #RunMeta
    FROM dbo.Train_Run AS tr
    INNER JOIN (
        SELECT Run_ID, MAX(Stop_Sequence) AS MaxSeq
        FROM dbo.Train_Stop
        GROUP BY Run_ID
    ) AS mx
        ON mx.Run_ID = tr.Run_ID
    INNER JOIN dbo.Train_Stop AS txg
        ON txg.Run_ID = tr.Run_ID
    INNER JOIN dbo.Station AS st
        ON st.Station_ID = txg.Station_ID
       AND st.Station_Code = 'TXG'
    WHERE tr.Run_Status <> 'CANCELLED';

    -- 為每班車的 80 個座位編上 1..80 的序號（1..60 為標準車廂，61..80 為第 4 車商務車廂）
    SELECT
        s.Run_ID,
        s.Seat_ID,
        s.Car_No,
        s.Seat_No,
        s.Seat_Class,
        ROW_NUMBER() OVER (PARTITION BY s.Run_ID ORDER BY s.Car_No, s.Seat_No) AS SeatIdx
    INTO #RunSeats
    FROM dbo.Seat AS s
    INNER JOIN #RunMeta AS rm
        ON rm.Run_ID = s.Run_ID;

    -- 建立 user01 ~ user25 的會員順序（1..25）與其名下乘客槽位（PaxSlot 1 = 本人, PaxSlot 2 = 同行親友）
    SELECT
        CAST(SUBSTRING(u.Account, 5, 2) AS INT) AS UserOrd,
        u.Users_ID,
        p.Passenger_ID,
        p.Passenger_Type,
        ROW_NUMBER() OVER (PARTITION BY u.Users_ID ORDER BY p.Passenger_ID) AS PaxSlot
    INTO #UserPassengers
    FROM dbo.Users AS u
    INNER JOIN dbo.Passenger AS p
        ON p.Users_ID = u.Users_ID
    WHERE u.Account BETWEEN N'user01' AND N'user25';


    /* ======================================================================
       步驟 7：在 #ReservationPlan 規劃所有訂位情境（每張座位嚴格分派不重疊區間）
       每班車 80 席的分配藍圖：
         - SeatIdx 1, 2       ：Group A1 標準車廂雙人同筆訂位（PAID / CONFIRMED）
         - SeatIdx 61, 62     ：Group A2 商務車廂雙人同筆訂位（PAID / CONFIRMED，集中給 VIP user01~05）
         - SeatIdx 3..14,63..65：Group B  單人已付款訂位（每班 15 席，PAID / CONFIRMED）
         - SeatIdx 15..24,66..67：Group C 「一段一段賣」展示！每張椅子同時賣給兩位不同乘客：
                                  前半段 [StartSeq→台中] + 後半段 [台中→EndSeq]（每班 12 席 × 2 段 = 24 筆）
         - SeatIdx 25, 26     ：Group D1 PENDING 未逾期（5~10 分鐘前下單，HELD 保留中）
         - SeatIdx 27, 28     ：Group D2 PENDING 已逾 15 分鐘尚未改狀態（供 UPDATE 逾期測試）
         - SeatIdx 29..31     ：Group E1 EXPIRED 已逾期釋放（RELEASED），且 SeatIdx 29 由另一人重新訂走（Group E2）
         - SeatIdx 32         ：Group F1 CANCELLED 整筆退票釋放（RELEASED），偶數班次再由另一人重新訂走（Group F2）
         - SeatIdx 33, 34     ：Group G  部分退票（雙人訂位退掉 SeatIdx 34、保留 SeatIdx 33，主檔維持 PAID）
         - SeatIdx 35..60,68..80：每班保留 39 張完全空位（供「剩餘座位查詢」與後續新增訂位測試）
       ====================================================================== */
    CREATE TABLE #ReservationPlan (
        PlanResID          INT          IDENTITY(1,1) PRIMARY KEY,
        Scenario           VARCHAR(30)  NOT NULL,
        Run_ID             INT          NOT NULL,
        RunIdx             INT          NOT NULL,
        UserOrd            INT          NOT NULL,
        PrimarySeatIdx     INT          NOT NULL,
        BaseBookDate       DATE         NULL,
        Reservation_Status VARCHAR(20)  NOT NULL,
        Users_ID           INT          NULL,
        Reservation_Time   DATETIME2(0) NULL,
        Expire_Time        DATETIME2(0) NULL
    );

    -- A1：標準車廂雙人訂位（SeatIdx 1 & 2）
    INSERT INTO #ReservationPlan (Scenario, Run_ID, RunIdx, UserOrd, PrimarySeatIdx, BaseBookDate, Reservation_Status)
    SELECT 'A_PAIR_STD', rm.Run_ID, rm.RunIdx, ((rm.RunIdx - 1) % 20) + 1, 1,
           CASE rm.RunIdx % 3
               WHEN 0 THEN CAST(DATEADD(MONTH, -2, @Today) AS DATE)
               WHEN 1 THEN CAST(DATEADD(MONTH, -1, @Today) AS DATE)
               ELSE        DATEADD(DAY, -1, @Today)
           END,
           'PAID'
    FROM #RunMeta AS rm;

    -- A2：商務車廂雙人訂位（SeatIdx 61 & 62，集中給 user01~user05 形成高消費 VIP 族群）
    INSERT INTO #ReservationPlan (Scenario, Run_ID, RunIdx, UserOrd, PrimarySeatIdx, BaseBookDate, Reservation_Status)
    SELECT 'A_PAIR_BIZ', rm.Run_ID, rm.RunIdx, ((rm.RunIdx - 1) % 5) + 1, 61,
           CASE rm.RunIdx % 3
               WHEN 0 THEN CAST(DATEADD(MONTH, -2, @Today) AS DATE)
               WHEN 1 THEN CAST(DATEADD(MONTH, -1, @Today) AS DATE)
               ELSE        DATEADD(DAY, -1, @Today)
           END,
           'PAID'
    FROM #RunMeta AS rm;

    -- B：單人已付款訂位（SeatIdx 3..14 及商務車廂 63..65，每班 15 筆）
    INSERT INTO #ReservationPlan (Scenario, Run_ID, RunIdx, UserOrd, PrimarySeatIdx, BaseBookDate, Reservation_Status)
    SELECT 'B_SINGLE', rm.Run_ID, rm.RunIdx, ((rm.RunIdx + s.SeatIdx - 1) % 25) + 1, s.SeatIdx,
           CASE (rm.RunIdx + s.SeatIdx) % 3
               WHEN 0 THEN CAST(DATEADD(MONTH, -2, @Today) AS DATE)
               WHEN 1 THEN CAST(DATEADD(MONTH, -1, @Today) AS DATE)
               ELSE        DATEADD(DAY, -1, @Today)
           END,
           'PAID'
    FROM #RunMeta AS rm
    CROSS JOIN (VALUES (3),(4),(5),(6),(7),(8),(9),(10),(11),(12),(13),(14),(63),(64),(65)) AS s(SeatIdx);

    -- C1：「一段一段賣」前半段（台北→台中 或 左營→台中，SeatIdx 15..24 及 66..67）
    INSERT INTO #ReservationPlan (Scenario, Run_ID, RunIdx, UserOrd, PrimarySeatIdx, BaseBookDate, Reservation_Status)
    SELECT 'C1_FIRST_HALF', rm.Run_ID, rm.RunIdx, ((rm.RunIdx + s.SeatIdx) % 20) + 1, s.SeatIdx,
           CASE (rm.RunIdx + s.SeatIdx) % 3
               WHEN 0 THEN CAST(DATEADD(MONTH, -2, @Today) AS DATE)
               WHEN 1 THEN CAST(DATEADD(MONTH, -1, @Today) AS DATE)
               ELSE        DATEADD(DAY, -1, @Today)
           END,
           'PAID'
    FROM #RunMeta AS rm
    CROSS JOIN (VALUES (15),(16),(17),(18),(19),(20),(21),(22),(23),(24),(66),(67)) AS s(SeatIdx);

    -- C2：「一段一段賣」後半段（台中→左營 或 台中→台北，與 C1 共用同一個 SeatIdx，但分配給不同會員！）
    INSERT INTO #ReservationPlan (Scenario, Run_ID, RunIdx, UserOrd, PrimarySeatIdx, BaseBookDate, Reservation_Status)
    SELECT 'C2_SECOND_HALF', rm.Run_ID, rm.RunIdx, ((rm.RunIdx + s.SeatIdx + 7) % 20) + 1, s.SeatIdx,
           CASE (rm.RunIdx + s.SeatIdx + 1) % 3
               WHEN 0 THEN CAST(DATEADD(MONTH, -2, @Today) AS DATE)
               WHEN 1 THEN CAST(DATEADD(MONTH, -1, @Today) AS DATE)
               ELSE        DATEADD(DAY, -1, @Today)
           END,
           'PAID'
    FROM #RunMeta AS rm
    CROSS JOIN (VALUES (15),(16),(17),(18),(19),(20),(21),(22),(23),(24),(66),(67)) AS s(SeatIdx);

    -- D1：PENDING 保留中且尚未過期（僅限 SCHEDULED 未來班次，SeatIdx 25, 26）
    INSERT INTO #ReservationPlan (Scenario, Run_ID, RunIdx, UserOrd, PrimarySeatIdx, BaseBookDate, Reservation_Status)
    SELECT 'D1_PENDING_ACTIVE', rm.Run_ID, rm.RunIdx, ((rm.RunIdx + s.SeatIdx) % 25) + 1, s.SeatIdx, NULL, 'PENDING'
    FROM #RunMeta AS rm
    CROSS JOIN (VALUES (25),(26)) AS s(SeatIdx)
    WHERE rm.Run_Status = 'SCHEDULED';

    -- D2：PENDING 但已超過 15 分鐘未付款（供 03_queries.sql 的 UPDATE 逾期清理練習，SeatIdx 27, 28）
    INSERT INTO #ReservationPlan (Scenario, Run_ID, RunIdx, UserOrd, PrimarySeatIdx, BaseBookDate, Reservation_Status)
    SELECT 'D2_PENDING_OVERDUE', rm.Run_ID, rm.RunIdx, ((rm.RunIdx + s.SeatIdx) % 25) + 1, s.SeatIdx, NULL, 'PENDING'
    FROM #RunMeta AS rm
    CROSS JOIN (VALUES (27),(28)) AS s(SeatIdx)
    WHERE rm.Run_Status = 'SCHEDULED';

    -- E1：EXPIRED 逾期失效並已釋放座位（SeatIdx 29, 30, 31）
    INSERT INTO #ReservationPlan (Scenario, Run_ID, RunIdx, UserOrd, PrimarySeatIdx, BaseBookDate, Reservation_Status)
    SELECT 'E1_EXPIRED', rm.Run_ID, rm.RunIdx, ((rm.RunIdx + s.SeatIdx) % 25) + 1, s.SeatIdx,
           DATEADD(DAY, -1, @Today),
           'EXPIRED'
    FROM #RunMeta AS rm
    CROSS JOIN (VALUES (29),(30),(31)) AS s(SeatIdx);

    -- E2：SeatIdx 29 在 E1 逾期釋放後，由另一位會員成功重新訂走（證明 RELEASED 座位可再次販售）
    INSERT INTO #ReservationPlan (Scenario, Run_ID, RunIdx, UserOrd, PrimarySeatIdx, BaseBookDate, Reservation_Status)
    SELECT 'E2_RESOLD_AFTER_EXP', rm.Run_ID, rm.RunIdx, ((rm.RunIdx + 11) % 20) + 1, 29,
           DATEADD(DAY, -1, @Today),
           'PAID'
    FROM #RunMeta AS rm;

    -- F1：整筆退票 CANCELLED（SeatIdx 32，曾付款開票、後申請全額退票並釋放座位）
    INSERT INTO #ReservationPlan (Scenario, Run_ID, RunIdx, UserOrd, PrimarySeatIdx, BaseBookDate, Reservation_Status)
    SELECT 'F1_FULL_CANCEL', rm.Run_ID, rm.RunIdx, ((rm.RunIdx + 3) % 20) + 1, 32,
           CASE rm.RunIdx % 2
               WHEN 0 THEN CAST(DATEADD(MONTH, -1, @Today) AS DATE)
               ELSE        DATEADD(DAY, -1, @Today)
           END,
           'CANCELLED'
    FROM #RunMeta AS rm;

    -- F2：偶數班次的 SeatIdx 32 在 F1 退票釋放後，由另一位會員重新訂走
    INSERT INTO #ReservationPlan (Scenario, Run_ID, RunIdx, UserOrd, PrimarySeatIdx, BaseBookDate, Reservation_Status)
    SELECT 'F2_RESOLD_AFTER_CAN', rm.Run_ID, rm.RunIdx, ((rm.RunIdx + 14) % 20) + 1, 32,
           CASE rm.RunIdx % 2
               WHEN 0 THEN CAST(DATEADD(MONTH, -1, @Today) AS DATE)
               ELSE        DATEADD(DAY, -1, @Today)
           END,
           'PAID'
    FROM #RunMeta AS rm
    WHERE rm.RunIdx % 2 = 0;

    -- G：部分退票（每 3 班車 1 筆：雙人訂 SeatIdx 33 & 34，退掉 34、保留 33，主檔維持 PAID）
    INSERT INTO #ReservationPlan (Scenario, Run_ID, RunIdx, UserOrd, PrimarySeatIdx, BaseBookDate, Reservation_Status)
    SELECT 'G_PARTIAL_CANCEL', rm.Run_ID, rm.RunIdx, ((rm.RunIdx + 5) % 20) + 1, 33,
           CAST(DATEADD(MONTH, -1, @Today) AS DATE),
           'PAID'
    FROM #RunMeta AS rm
    WHERE rm.RunIdx % 3 = 1;

    -- 填入 Users_ID 與不重複的 Reservation_Time、Expire_Time（保留時間一律 +15 分鐘）
    ;WITH NumberedPlan AS (
        SELECT
            rp.PlanResID,
            rp.Scenario,
            rp.BaseBookDate,
            up.Users_ID,
            ROW_NUMBER() OVER (PARTITION BY rp.Scenario ORDER BY rp.PlanResID) AS ScenRowNo
        FROM #ReservationPlan AS rp
        INNER JOIN #UserPassengers AS up
            ON up.UserOrd = rp.UserOrd
           AND up.PaxSlot = 1
    )
    UPDATE rp
    SET
        rp.Users_ID = np.Users_ID,
        rp.Reservation_Time = CASE
            -- D1：過去 10 分鐘內建立，尚未到期
            WHEN rp.Scenario = 'D1_PENDING_ACTIVE'
                THEN DATEADD(SECOND, -600 + np.ScenRowNo * 4, @Now)
            -- D2：約 50~60 分鐘前建立，Expire_Time 已過期但狀態仍為 PENDING
            WHEN rp.Scenario = 'D2_PENDING_OVERDUE'
                THEN DATEADD(SECOND, -3600 + np.ScenRowNo * 4, @Now)
            -- E2、F2：釋放後重售，安排在同一天下午 14:00 之後（晚於上午原單的逾期／退票釋放時間）
            WHEN rp.Scenario IN ('E2_RESOLD_AFTER_EXP', 'F2_RESOLD_AFTER_CAN')
                THEN DATEADD(SECOND, 50400 + rp.PlanResID * 4, CAST(rp.BaseBookDate AS DATETIME2(0)))
            -- 其餘歷史訂單：安排在該日 08:00 ~ 11:30 之間，每筆相差 4 秒確保時間戳唯一
            ELSE DATEADD(SECOND, 28800 + rp.PlanResID * 4, CAST(rp.BaseBookDate AS DATETIME2(0)))
        END,
        rp.Expire_Time = DATEADD(
            MINUTE,
            15,
            CASE
                WHEN rp.Scenario = 'D1_PENDING_ACTIVE'
                    THEN DATEADD(SECOND, -600 + np.ScenRowNo * 4, @Now)
                WHEN rp.Scenario = 'D2_PENDING_OVERDUE'
                    THEN DATEADD(SECOND, -3600 + np.ScenRowNo * 4, @Now)
                WHEN rp.Scenario IN ('E2_RESOLD_AFTER_EXP', 'F2_RESOLD_AFTER_CAN')
                    THEN DATEADD(SECOND, 50400 + rp.PlanResID * 4, CAST(rp.BaseBookDate AS DATETIME2(0)))
                ELSE DATEADD(SECOND, 28800 + rp.PlanResID * 4, CAST(rp.BaseBookDate AS DATETIME2(0)))
            END
        )
    FROM #ReservationPlan AS rp
    INNER JOIN NumberedPlan AS np
        ON np.PlanResID = rp.PlanResID;


    /* ======================================================================
       步驟 8：寫入 Reservation，並展開 #DetailPlan 寫入 Reservation_Detail 與 Seat_Assignment
       ====================================================================== */
    INSERT INTO dbo.Reservation (Users_ID, Reservation_Time, Reservation_Status, Expire_Time, Total_Amount)
    SELECT
        rp.Users_ID,
        rp.Reservation_Time,
        rp.Reservation_Status,
        rp.Expire_Time,
        0 -- 先填 0，待明細寫入後立即依「ACTIVE 明細 Fare 加總」規則回填精確總額
    FROM #ReservationPlan AS rp
    ORDER BY rp.PlanResID;

    -- 展開每筆訂位對應的乘客、座位、上下車站序、明細狀態與配位狀態
    CREATE TABLE #DetailPlan (
        PlanDetailID       INT          IDENTITY(1,1) PRIMARY KEY,
        PlanResID          INT          NOT NULL,
        Scenario           VARCHAR(30)  NOT NULL,
        Reservation_ID     INT          NOT NULL,
        Run_ID             INT          NOT NULL,
        Passenger_ID       INT          NOT NULL,
        Passenger_Type     VARCHAR(20)  NOT NULL,
        Seat_ID            INT          NOT NULL,
        SeatIdx            INT          NOT NULL,
        Boarding_Sequence  INT          NOT NULL,
        Alighting_Sequence INT          NOT NULL,
        Detail_Status      VARCHAR(20)  NOT NULL,
        Assignment_Mode    VARCHAR(20)  NOT NULL,
        Assignment_Status  VARCHAR(20)  NOT NULL,
        Reservation_Time   DATETIME2(0) NOT NULL,
        Expire_Time        DATETIME2(0) NOT NULL
    );

    INSERT INTO #DetailPlan (
        PlanResID, Scenario, Reservation_ID, Run_ID,
        Passenger_ID, Passenger_Type, Seat_ID, SeatIdx,
        Boarding_Sequence, Alighting_Sequence,
        Detail_Status, Assignment_Mode, Assignment_Status,
        Reservation_Time, Expire_Time
    )
    SELECT
        rp.PlanResID,
        rp.Scenario,
        r.Reservation_ID,
        rp.Run_ID,
        up.Passenger_ID,
        up.Passenger_Type,
        rs.Seat_ID,
        rs.SeatIdx,
        -- 依情境決定上車站序
        CASE
            WHEN rp.Scenario = 'A_PAIR_BIZ'     THEN 1
            WHEN rp.Scenario = 'C2_SECOND_HALF' THEN rm.MidSeq
            ELSE                                     rm.StartSeq
        END AS Boarding_Sequence,
        -- 依情境決定下車站序
        CASE
            WHEN rp.Scenario = 'A_PAIR_BIZ'     THEN rm.MaxSeq
            WHEN rp.Scenario = 'C1_FIRST_HALF'  THEN rm.MidSeq
            ELSE                                     rm.EndSeq
        END AS Alighting_Sequence,
        -- 明細狀態：整筆退票 F1、或部分退票 G 的第 2 位乘客為 CANCELLED，其餘皆為 ACTIVE
        CASE
            WHEN rp.Scenario = 'F1_FULL_CANCEL'                     THEN 'CANCELLED'
            WHEN rp.Scenario = 'G_PARTIAL_CANCEL' AND slot.PaxSlot = 2 THEN 'CANCELLED'
            ELSE 'ACTIVE'
        END AS Detail_Status,
        CASE WHEN rs.Car_No = 4 OR rs.SeatIdx % 3 = 0 THEN 'MANUAL' ELSE 'AUTO' END AS Assignment_Mode,
        -- 座位分配狀態：PENDING 為 HELD；逾期／已退票明細為 RELEASED；已付款有效明細為 CONFIRMED
        CASE
            WHEN rp.Scenario IN ('D1_PENDING_ACTIVE', 'D2_PENDING_OVERDUE') THEN 'HELD'
            WHEN rp.Scenario IN ('E1_EXPIRED', 'F1_FULL_CANCEL')            THEN 'RELEASED'
            WHEN rp.Scenario = 'G_PARTIAL_CANCEL' AND slot.PaxSlot = 2      THEN 'RELEASED'
            ELSE 'CONFIRMED'
        END AS Assignment_Status,
        rp.Reservation_Time,
        rp.Expire_Time
    FROM #ReservationPlan AS rp
    INNER JOIN dbo.Reservation AS r
        ON r.Users_ID = rp.Users_ID
       AND r.Reservation_Time = rp.Reservation_Time
    INNER JOIN #RunMeta AS rm
        ON rm.Run_ID = rp.Run_ID
    CROSS APPLY (
        -- 雙人訂位（A_PAIR_STD、A_PAIR_BIZ、G_PARTIAL_CANCEL）展開 2 位乘客，其餘展開 1 位乘客
        SELECT 1 AS PaxSlot, rp.PrimarySeatIdx AS TargetSeatIdx
        UNION ALL
        SELECT 2 AS PaxSlot, rp.PrimarySeatIdx + 1 AS TargetSeatIdx
        WHERE rp.Scenario IN ('A_PAIR_STD', 'A_PAIR_BIZ', 'G_PARTIAL_CANCEL')
    ) AS slot
    INNER JOIN #UserPassengers AS up
        ON up.UserOrd = rp.UserOrd
       AND up.PaxSlot = slot.PaxSlot
    INNER JOIN #RunSeats AS rs
        ON rs.Run_ID = rp.Run_ID
       AND rs.SeatIdx = slot.TargetSeatIdx
    ORDER BY rp.PlanResID, slot.PaxSlot;

    -- 寫入 Reservation_Detail（票價公式：(下車站序 - 上車站序) * 100 * 身分係數，四捨五入到整數）
    INSERT INTO dbo.Reservation_Detail (
        Reservation_ID, Passenger_ID, Run_ID,
        Boarding_Stop_ID, Alighting_Stop_ID,
        Boarding_Sequence, Alighting_Sequence,
        Fare, Detail_Status
    )
    SELECT
        dp.Reservation_ID,
        dp.Passenger_ID,
        dp.Run_ID,
        ts_board.Stop_ID AS Boarding_Stop_ID,
        ts_alight.Stop_ID AS Alighting_Stop_ID,
        dp.Boarding_Sequence,
        dp.Alighting_Sequence,
        CAST(
            ROUND(
                (dp.Alighting_Sequence - dp.Boarding_Sequence) * 100.0 *
                CASE WHEN dp.Passenger_Type = 'ADULT' THEN 1.0 ELSE 0.5 END,
                0
            ) AS INT
        ) AS Fare,
        dp.Detail_Status
    FROM #DetailPlan AS dp
    INNER JOIN dbo.Train_Stop AS ts_board
        ON ts_board.Run_ID = dp.Run_ID
       AND ts_board.Stop_Sequence = dp.Boarding_Sequence
    INNER JOIN dbo.Train_Stop AS ts_alight
        ON ts_alight.Run_ID = dp.Run_ID
       AND ts_alight.Stop_Sequence = dp.Alighting_Sequence
    ORDER BY dp.PlanDetailID;

    -- 依業務規則 3.4 第 3 點：Reservation.Total_Amount = 該訂位所有 Detail_Status = 'ACTIVE' 的 Fare 加總
    UPDATE r
    SET r.Total_Amount = ISNULL(calc.ActiveTotal, 0)
    FROM dbo.Reservation AS r
    LEFT JOIN (
        SELECT
            Reservation_ID,
            SUM(CASE WHEN Detail_Status = 'ACTIVE' THEN Fare ELSE 0 END) AS ActiveTotal
        FROM dbo.Reservation_Detail
        GROUP BY Reservation_ID
    ) AS calc
        ON calc.Reservation_ID = r.Reservation_ID;

    -- 寫入 Seat_Assignment
    INSERT INTO dbo.Seat_Assignment (
        Detail_ID, Seat_ID, Assignment_Mode, Assignment_Status,
        Assigned_At, Released_At, Hold_Expire_Time
    )
    SELECT
        rd.Detail_ID,
        dp.Seat_ID,
        dp.Assignment_Mode,
        dp.Assignment_Status,
        dp.Reservation_Time AS Assigned_At,
        CASE
            WHEN dp.Scenario = 'E1_EXPIRED'
                THEN dp.Expire_Time
            WHEN dp.Scenario = 'F1_FULL_CANCEL' OR (dp.Scenario = 'G_PARTIAL_CANCEL' AND dp.Assignment_Status = 'RELEASED')
                THEN DATEADD(HOUR, 2, dp.Reservation_Time)
            ELSE NULL
        END AS Released_At,
        dp.Expire_Time AS Hold_Expire_Time
    FROM #DetailPlan AS dp
    INNER JOIN dbo.Reservation_Detail AS rd
        ON rd.Reservation_ID = dp.Reservation_ID
       AND rd.Passenger_ID = dp.Passenger_ID
    ORDER BY dp.PlanDetailID;


    /* ======================================================================
       步驟 9：Payment 與 Payment_Log（含刷卡重試失敗紀錄、ATM 待付款、成功付款、全額退票退款）
       說明：
         - FAILED 與 PENDING 的 Transaction_No 為 NULL（展示 Filtered Unique Index 允許多筆 NULL）。
         - SUCCESS 與 REFUNDED 皆有唯一 Transaction_No；Payment_Amount 為當初下單時的全部明細總額。
       ====================================================================== */

    -- 9a. 部分已付款訂單（每 10 筆抽 1 筆）先模擬一次刷卡失敗（FAILED），2 分鐘後才重試成功
    INSERT INTO dbo.Payment (
        Reservation_ID, Payment_Method, Payment_Amount,
        Payment_Status, Transaction_No, Payment_Time
    )
    SELECT
        r.Reservation_ID,
        'CREDIT_CARD',
        orig.OriginalTotal,
        'FAILED',
        NULL,
        NULL
    FROM #ReservationPlan AS rp
    INNER JOIN dbo.Reservation AS r
        ON r.Users_ID = rp.Users_ID
       AND r.Reservation_Time = rp.Reservation_Time
    INNER JOIN (
        SELECT Reservation_ID, SUM(Fare) AS OriginalTotal
        FROM dbo.Reservation_Detail
        GROUP BY Reservation_ID
    ) AS orig
        ON orig.Reservation_ID = r.Reservation_ID
    WHERE rp.Reservation_Status IN ('PAID', 'CANCELLED')
      AND r.Reservation_ID % 10 = 0;

    -- 9b. 已完成付款（PAID 與後來整筆退票的 CANCELLED 訂單）
    INSERT INTO dbo.Payment (
        Reservation_ID, Payment_Method, Payment_Amount,
        Payment_Status, Transaction_No, Payment_Time
    )
    SELECT
        r.Reservation_ID,
        CASE r.Reservation_ID % 3
            WHEN 0 THEN 'CREDIT_CARD'
            WHEN 1 THEN 'LINE_PAY'
            ELSE        'ATM'
        END AS Payment_Method,
        orig.OriginalTotal AS Payment_Amount,
        -- 依先前確認規則：整筆明細皆取消時 Payment_Status 改為 REFUNDED；部分退票仍維持 SUCCESS
        CASE WHEN rp.Scenario = 'F1_FULL_CANCEL' THEN 'REFUNDED' ELSE 'SUCCESS' END AS Payment_Status,
        CONCAT(
            'TXN-',
            FORMAT(DATEADD(MINUTE, 5, r.Reservation_Time), 'yyyyMMdd'),
            '-',
            RIGHT(CONCAT('000000', r.Reservation_ID), 6)
        ) AS Transaction_No,
        DATEADD(MINUTE, 5, r.Reservation_Time) AS Payment_Time
    FROM #ReservationPlan AS rp
    INNER JOIN dbo.Reservation AS r
        ON r.Users_ID = rp.Users_ID
       AND r.Reservation_Time = rp.Reservation_Time
    INNER JOIN (
        SELECT Reservation_ID, SUM(Fare) AS OriginalTotal
        FROM dbo.Reservation_Detail
        GROUP BY Reservation_ID
    ) AS orig
        ON orig.Reservation_ID = r.Reservation_ID
    WHERE rp.Reservation_Status IN ('PAID', 'CANCELLED');

    -- 9c. 部分 PENDING 訂單已取得 ATM 虛擬帳號等待轉帳（Payment_Status = 'PENDING', Transaction_No = NULL）
    INSERT INTO dbo.Payment (
        Reservation_ID, Payment_Method, Payment_Amount,
        Payment_Status, Transaction_No, Payment_Time
    )
    SELECT
        r.Reservation_ID,
        'ATM',
        r.Total_Amount,
        'PENDING',
        NULL,
        NULL
    FROM #ReservationPlan AS rp
    INNER JOIN dbo.Reservation AS r
        ON r.Users_ID = rp.Users_ID
       AND r.Reservation_Time = rp.Reservation_Time
    WHERE rp.Scenario = 'D1_PENDING_ACTIVE'
      AND r.Reservation_ID % 2 = 0;

    -- 9d. 為每一筆 Payment 寫入對應的金流回應日誌 Payment_Log
    INSERT INTO dbo.Payment_Log (Payment_ID, Response_Code, Response_Message, Logged_At, Retry_Count)
    SELECT
        p.Payment_ID,
        CASE
            WHEN p.Payment_Status = 'FAILED'  THEN '51'
            WHEN p.Payment_Status = 'PENDING' THEN 'ATM01'
            ELSE                                   '00'
        END AS Response_Code,
        CASE
            WHEN p.Payment_Status = 'FAILED'  THEN N'信用卡授權失敗：連線逾時，請重新嘗試'
            WHEN p.Payment_Status = 'PENDING' THEN N'ATM 虛擬帳號已產生，等待會員轉帳入帳'
            ELSE                                   N'金流授權與扣款成功'
        END AS Response_Message,
        CASE
            WHEN p.Payment_Status = 'FAILED'  THEN DATEADD(MINUTE, 3, r.Reservation_Time)
            WHEN p.Payment_Status = 'PENDING' THEN DATEADD(MINUTE, 1, r.Reservation_Time)
            ELSE                                   p.Payment_Time
        END AS Logged_At,
        CASE
            WHEN p.Payment_Status IN ('SUCCESS', 'REFUNDED') AND r.Reservation_ID % 10 = 0 THEN 1
            ELSE 0
        END AS Retry_Count
    FROM dbo.Payment AS p
    INNER JOIN dbo.Reservation AS r
        ON r.Reservation_ID = p.Reservation_ID;


    /* ======================================================================
       步驟 10：Ticket（所有曾付款成功的訂位明細皆開立一張車票，Detail_ID 唯一）
       說明：
         - 已退票明細：Ticket_Status = 'REFUNDED'
         - 已到站班次（Run_Status = 'ARRIVED'）的有效明細：Ticket_Status = 'USED'
         - 其餘有效明細：Ticket_Status = 'VALID'
       ====================================================================== */
    INSERT INTO dbo.Ticket (Detail_ID, QR_Code, Issue_Time, Ticket_Status)
    SELECT
        rd.Detail_ID,
        CONCAT(
            'THSR-QR-',
            RIGHT(CONCAT('0000000', rd.Detail_ID), 7),
            '-',
             UPPER(LEFT(REPLACE(CAST(NEWID() AS VARCHAR(36)), '-', ''), 12))
        ) AS QR_Code,
        DATEADD(MINUTE, 5, r.Reservation_Time) AS Issue_Time,
        CASE
            WHEN rd.Detail_Status = 'CANCELLED' THEN 'REFUNDED'
            WHEN tr.Run_Status = 'ARRIVED'      THEN 'USED'
            ELSE                                     'VALID'
        END AS Ticket_Status
    FROM #ReservationPlan AS rp
    INNER JOIN dbo.Reservation AS r
        ON r.Users_ID = rp.Users_ID
       AND r.Reservation_Time = rp.Reservation_Time
    INNER JOIN dbo.Reservation_Detail AS rd
        ON rd.Reservation_ID = r.Reservation_ID
    INNER JOIN dbo.Train_Run AS tr
        ON tr.Run_ID = rd.Run_ID
    WHERE rp.Reservation_Status IN ('PAID', 'CANCELLED');


    /* ======================================================================
       步驟 11：Cancellation、Cancellation_Item 與 Refund（整筆退票 F1 + 部分退票 G）
       說明：
         - 手續費 Cancellation_Fee = ROUND(Fare * 0.1, 0)
         - 退款金額 Refund_Amount  = Fare - Cancellation_Fee
       ====================================================================== */
    INSERT INTO dbo.Cancellation (Reservation_ID, Cancellation_Time, Cancellation_Reason, Cancellation_Status)
    SELECT
        r.Reservation_ID,
        DATEADD(HOUR, 2, r.Reservation_Time) AS Cancellation_Time,
        CASE
            WHEN rp.Scenario = 'F1_FULL_CANCEL' THEN N'行程異動，申請整筆退票'
            ELSE                                     N'同行親友臨時無法前往，申請部分退票（退 1 張）'
        END AS Cancellation_Reason,
        'COMPLETED' AS Cancellation_Status
    FROM #ReservationPlan AS rp
    INNER JOIN dbo.Reservation AS r
        ON r.Users_ID = rp.Users_ID
       AND r.Reservation_Time = rp.Reservation_Time
    WHERE rp.Scenario IN ('F1_FULL_CANCEL', 'G_PARTIAL_CANCEL');

    INSERT INTO dbo.Cancellation_Item (Cancellation_ID, Detail_ID, Cancellation_Fee, Item_Status)
    SELECT
        c.Cancellation_ID,
        rd.Detail_ID,
        CAST(ROUND(rd.Fare * 0.1, 0) AS INT) AS Cancellation_Fee,
        'COMPLETED' AS Item_Status
    FROM dbo.Cancellation AS c
    INNER JOIN dbo.Reservation_Detail AS rd
        ON rd.Reservation_ID = c.Reservation_ID
       AND rd.Detail_Status = 'CANCELLED';

    INSERT INTO dbo.Refund (
        Payment_ID, Cancellation_Item_ID, Refund_Amount,
        Refund_Status, Refund_Time, Refund_Transaction_No, Refund_Reason
    )
    SELECT
        pay.Payment_ID,
        ci.Cancellation_Item_ID,
        rd.Fare - ci.Cancellation_Fee AS Refund_Amount,
        -- 留少數幾筆為 PROCESSING（Refund_Transaction_No 為 NULL），其餘為 COMPLETED
        CASE WHEN ci.Cancellation_Item_ID % 15 = 0 THEN 'PROCESSING' ELSE 'COMPLETED' END AS Refund_Status,
        CASE WHEN ci.Cancellation_Item_ID % 15 = 0 THEN NULL ELSE DATEADD(MINUTE, 10, c.Cancellation_Time) END AS Refund_Time,
        CASE
            WHEN ci.Cancellation_Item_ID % 15 = 0 THEN NULL
            ELSE CONCAT('RFD-', RIGHT(CONCAT('000000', ci.Cancellation_Item_ID), 6))
        END AS Refund_Transaction_No,
        c.Cancellation_Reason AS Refund_Reason
    FROM dbo.Cancellation_Item AS ci
    INNER JOIN dbo.Cancellation AS c
        ON c.Cancellation_ID = ci.Cancellation_ID
    INNER JOIN dbo.Reservation_Detail AS rd
        ON rd.Detail_ID = ci.Detail_ID
    INNER JOIN dbo.Payment AS pay
        ON pay.Reservation_ID = c.Reservation_ID
       AND pay.Payment_Status IN ('SUCCESS', 'REFUNDED');


    /* ======================================================================
       步驟 12：Reservation_Log（完整記錄每筆訂位從建立到目前狀態的歷史軌跡）
       ====================================================================== */
    -- 12a. 所有訂位建立時的第一筆紀錄：NULL -> PENDING
    INSERT INTO dbo.Reservation_Log (Reservation_ID, Old_Status, New_Status, Changed_At, Change_Reason)
    SELECT
        r.Reservation_ID,
        NULL,
        'PENDING',
        r.Reservation_Time,
        N'會員建立訂位，保留座位 15 分鐘'
    FROM dbo.Reservation AS r;

    -- 12b. 已付款與曾付款後退票的訂位：PENDING -> PAID
    INSERT INTO dbo.Reservation_Log (Reservation_ID, Old_Status, New_Status, Changed_At, Change_Reason)
    SELECT
        r.Reservation_ID,
        'PENDING',
        'PAID',
        DATEADD(MINUTE, 5, r.Reservation_Time),
        N'金流付款成功，確認座位並開立電子車票'
    FROM dbo.Reservation AS r
    WHERE r.Reservation_Status IN ('PAID', 'CANCELLED');

    -- 12c. 逾期未付款的訂位：PENDING -> EXPIRED
    INSERT INTO dbo.Reservation_Log (Reservation_ID, Old_Status, New_Status, Changed_At, Change_Reason)
    SELECT
        r.Reservation_ID,
        'PENDING',
        'EXPIRED',
        r.Expire_Time,
        N'超過 15 分鐘付款期限未完成付款，系統自動逾期並釋放座位'
    FROM dbo.Reservation AS r
    WHERE r.Reservation_Status = 'EXPIRED';

    -- 12d. 整筆退票完成的訂位：PAID -> CANCELLED
    INSERT INTO dbo.Reservation_Log (Reservation_ID, Old_Status, New_Status, Changed_At, Change_Reason)
    SELECT
        r.Reservation_ID,
        'PAID',
        'CANCELLED',
        DATEADD(HOUR, 2, r.Reservation_Time),
        N'會員申請整筆退票完成，車票作廢並釋放座位'
    FROM dbo.Reservation AS r
    WHERE r.Reservation_Status = 'CANCELLED';

    COMMIT TRANSACTION;
    PRINT N'02_seed_data.sql 匯入完成：所有 16 張資料表種子資料已成功寫入！';
END TRY
BEGIN CATCH
    IF @@TRANCOUNT > 0
        ROLLBACK TRANSACTION;

    PRINT N'02_seed_data.sql 執行失敗，已自動復原（ROLLBACK）所有變更。';
    THROW;
END CATCH;
GO

-- 清理暫存表
DROP TABLE IF EXISTS #StopTemplate;
DROP TABLE IF EXISTS #RunMeta;
DROP TABLE IF EXISTS #RunSeats;
DROP TABLE IF EXISTS #UserPassengers;
DROP TABLE IF EXISTS #ReservationPlan;
DROP TABLE IF EXISTS #DetailPlan;
GO


/* ==========================================================================
   驗證查詢 1：檢查全部 16 張資料表的資料筆數（SELECT COUNT(*)）
   ========================================================================== */
SELECT TableOrder, TableName, Row_Count
FROM (
    SELECT  1 AS TableOrder, N'Users'              AS TableName, COUNT(*) AS Row_Count FROM dbo.Users
    UNION ALL
    SELECT  2,               N'Passenger',                       COUNT(*)              FROM dbo.Passenger
    UNION ALL
    SELECT  3,               N'Station',                         COUNT(*)              FROM dbo.Station
    UNION ALL
    SELECT  4,               N'Train_Run',                       COUNT(*)              FROM dbo.Train_Run
    UNION ALL
    SELECT  5,               N'Train_Stop',                      COUNT(*)              FROM dbo.Train_Stop
    UNION ALL
    SELECT  6,               N'Seat',                            COUNT(*)              FROM dbo.Seat
    UNION ALL
    SELECT  7,               N'Reservation',                     COUNT(*)              FROM dbo.Reservation
    UNION ALL
    SELECT  8,               N'Reservation_Detail',              COUNT(*)              FROM dbo.Reservation_Detail
    UNION ALL
    SELECT  9,               N'Seat_Assignment',                 COUNT(*)              FROM dbo.Seat_Assignment
    UNION ALL
    SELECT 10,               N'Ticket',                          COUNT(*)              FROM dbo.Ticket
    UNION ALL
    SELECT 11,               N'Payment',                         COUNT(*)              FROM dbo.Payment
    UNION ALL
    SELECT 12,               N'Payment_Log',                     COUNT(*)              FROM dbo.Payment_Log
    UNION ALL
    SELECT 13,               N'Cancellation',                    COUNT(*)              FROM dbo.Cancellation
    UNION ALL
    SELECT 14,               N'Cancellation_Item',               COUNT(*)              FROM dbo.Cancellation_Item
    UNION ALL
    SELECT 15,               N'Refund',                          COUNT(*)              FROM dbo.Refund
    UNION ALL
    SELECT 16,               N'Reservation_Log',                 COUNT(*)              FROM dbo.Reservation_Log
) AS Summary
ORDER BY TableOrder;
GO


/* ==========================================================================
   驗證查詢 2：證明「沒有任何座位在重疊的行程上被重複分配」
   原理：
     找出同一個 Seat_ID 上同時處於有效佔用狀態（HELD 或 CONFIRMED）的兩筆不同分配 sa1、sa2，
     檢查是否滿足區間重疊條件：
       rd1.Boarding_Sequence < rd2.Alighting_Sequence
       AND rd2.Boarding_Sequence < rd1.Alighting_Sequence
     同時也檢查是否有「配錯車次（Seat.Run_ID <> Reservation_Detail.Run_ID）」的異常。
     預期結果：回傳 0 筆（Overlapping_Violation_Count = 0）。
   ========================================================================== */
SELECT
    sa1.Seat_ID,
    s.Run_ID               AS Seat_Run_ID,
    s.Car_No,
    s.Seat_No,
    sa1.Assignment_ID      AS Assignment_1,
    sa1.Assignment_Status  AS Status_1,
    rd1.Boarding_Sequence  AS Board_Seq_1,
    rd1.Alighting_Sequence AS Alight_Seq_1,
    sa2.Assignment_ID      AS Assignment_2,
    sa2.Assignment_Status  AS Status_2,
    rd2.Boarding_Sequence  AS Board_Seq_2,
    rd2.Alighting_Sequence AS Alight_Seq_2
FROM dbo.Seat_Assignment AS sa1
INNER JOIN dbo.Reservation_Detail AS rd1
    ON rd1.Detail_ID = sa1.Detail_ID
INNER JOIN dbo.Seat AS s
    ON s.Seat_ID = sa1.Seat_ID
INNER JOIN dbo.Seat_Assignment AS sa2
    ON sa2.Seat_ID = sa1.Seat_ID
   AND sa2.Assignment_ID > sa1.Assignment_ID
INNER JOIN dbo.Reservation_Detail AS rd2
    ON rd2.Detail_ID = sa2.Detail_ID
WHERE sa1.Assignment_Status IN ('HELD', 'CONFIRMED')
  AND sa2.Assignment_Status IN ('HELD', 'CONFIRMED')
  AND (
        -- 區間重疊條件
        (rd1.Boarding_Sequence < rd2.Alighting_Sequence
         AND rd2.Boarding_Sequence < rd1.Alighting_Sequence)
        -- 或座位車次與明細車次不一致
        OR s.Run_ID <> rd1.Run_ID
        OR s.Run_ID <> rd2.Run_ID
      );
GO
