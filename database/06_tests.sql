/* ==========================================================================
   檔案名稱：06_tests.sql
   專案名稱：高鐵（THSR）訂票系統
   目標環境：Microsoft SQL Server / Azure SQL Database (T-SQL)
   執行前提：請先依序執行 01_create_tables.sql → 02_seed_data.sql →
             04_views_indexes.sql → 05_procedures_triggers.sql → 05b_procedures_payment_cancel.sql。
   功能說明：
     自動化驗證全部 7 項核心測試情境，每一題皆標明「預期結果」並印出 PASS / FAIL：
       測試 1：正常訂位成功（並驗證 Total_Amount 自動計算）。
       測試 2：同一座位、重疊行程 → 應被拒絕（錯誤）。
       測試 3：同一座位、不重疊行程（台北→台中 與 台中→左營）→ 應成功共用座位。
       測試 4：座位屬於別的車次 → 應被拒絕。
       測試 5：上車站序 ≥ 下車站序（反向與同站）→ 應被拒絕。
       測試 6：完整付款與退票流程（失敗重試→付款變 PAID、產生 Ticket→退票釋放座位→他人可再訂）。
       測試 7：Reservation_Log 正確記錄每次狀態變更（NULL→PENDING→PAID→CANCELLED）。
     清理機制：
       所有會寫入資料的測試皆包在 TRANSACTION 內並以 ROLLBACK 完整還原，
       最後會比對測試前後的資料表筆數，證明完全沒有弄髒正式種子資料（可重複執行）。
   ========================================================================== */

SET ANSI_NULLS ON;
SET QUOTED_IDENTIFIER ON;
SET NOCOUNT ON;

-- 記錄測試前的種子資料筆數，供最後驗證「完全還原、零髒資料」
DECLARE @BeforeResCount  INT = (SELECT COUNT(*) FROM dbo.Reservation);
DECLARE @BeforeSeatAssgn INT = (SELECT COUNT(*) FROM dbo.Seat_Assignment);

-- 表變數不受 ROLLBACK TRANSACTION 影響，用來保存所有測試的 PASS / FAIL 成績單
DECLARE @TestResults TABLE (
    Test_No  INT           NOT NULL,
    Title    NVARCHAR(80)  NOT NULL,
    Expected NVARCHAR(100) NOT NULL,
    Result   VARCHAR(10)   NOT NULL,
    Detail   NVARCHAR(400) NOT NULL
);

/* ==========================================================================
   前置準備：自動從現有種子資料取得合法測試用 ID（不寫死數字）
   ========================================================================== */
DECLARE @UserA_ID       INT, @PaxA_ID INT;
DECLARE @UserB_ID       INT, @PaxB_ID INT;
DECLARE @UserC_ID       INT, @PaxC_ID INT;
DECLARE @Run_ID         INT;
DECLARE @Stop_TPE       INT; -- 台北（站序 2）
DECLARE @Stop_TXG       INT; -- 台中（站序 4）
DECLARE @Stop_ZUY       INT; -- 左營（站序 5）
DECLARE @FreeSeatID     INT; -- 該車次一張目前完全空著的座位
DECLARE @OccupiedSeatID INT; -- 該車次一張在「台北→台中」已被有效佔用的座位
DECLARE @OtherRunSeatID INT; -- 屬於「另一個車次」的座位

SELECT @UserA_ID = Users_ID FROM dbo.Users WHERE Account = N'user01' AND Account_Status = 'ACTIVE';
SELECT TOP (1) @PaxA_ID = Passenger_ID FROM dbo.Passenger WHERE Users_ID = @UserA_ID ORDER BY Passenger_ID;

SELECT @UserB_ID = Users_ID FROM dbo.Users WHERE Account = N'user02' AND Account_Status = 'ACTIVE';
SELECT TOP (1) @PaxB_ID = Passenger_ID FROM dbo.Passenger WHERE Users_ID = @UserB_ID ORDER BY Passenger_ID;

SELECT @UserC_ID = Users_ID FROM dbo.Users WHERE Account = N'user03' AND Account_Status = 'ACTIVE';
SELECT TOP (1) @PaxC_ID = Passenger_ID FROM dbo.Passenger WHERE Users_ID = @UserC_ID ORDER BY Passenger_ID;

-- 取明天起第一班 SCHEDULED 的 0101 南下直達快車（停靠：南港1、台北2、板橋3、台中4、左營5）
SELECT TOP (1) @Run_ID = Run_ID
FROM dbo.Train_Run
WHERE Train_No = '0101'
  AND Run_Status = 'SCHEDULED'
ORDER BY Travel_Date ASC;

SELECT @Stop_TPE = ts.Stop_ID
FROM dbo.Train_Stop AS ts INNER JOIN dbo.Station AS st ON st.Station_ID = ts.Station_ID
WHERE ts.Run_ID = @Run_ID AND st.Station_Code = 'TPE';

SELECT @Stop_TXG = ts.Stop_ID
FROM dbo.Train_Stop AS ts INNER JOIN dbo.Station AS st ON st.Station_ID = ts.Station_ID
WHERE ts.Run_ID = @Run_ID AND st.Station_Code = 'TXG';

SELECT @Stop_ZUY = ts.Stop_ID
FROM dbo.Train_Stop AS ts INNER JOIN dbo.Station AS st ON st.Station_ID = ts.Station_ID
WHERE ts.Run_ID = @Run_ID AND st.Station_Code = 'ZUY';

-- 找一張該班次完全無有效佔用的空座位
SELECT TOP (1) @FreeSeatID = s.Seat_ID
FROM dbo.Seat AS s
WHERE s.Run_ID = @Run_ID
  AND NOT EXISTS (
      SELECT 1 FROM dbo.Seat_Assignment AS sa
      WHERE sa.Seat_ID = s.Seat_ID
        AND sa.Assignment_Status IN ('HELD', 'CONFIRMED')
  )
ORDER BY s.Car_No, s.Seat_No;

-- 找一張該班次在「台北(2)→台中(4)」區間已被佔用的座位
SELECT TOP (1) @OccupiedSeatID = sa.Seat_ID
FROM dbo.Seat_Assignment AS sa
INNER JOIN dbo.Reservation_Detail AS rd ON rd.Detail_ID = sa.Detail_ID
WHERE rd.Run_ID = @Run_ID
  AND sa.Assignment_Status IN ('HELD', 'CONFIRMED')
  AND 2 < rd.Alighting_Sequence
  AND rd.Boarding_Sequence < 4;

-- 找一張屬於別的班次的座位
SELECT TOP (1) @OtherRunSeatID = Seat_ID
FROM dbo.Seat
WHERE Run_ID <> @Run_ID;

PRINT N'==================== 開始執行高鐵訂票系統自動化測試 ====================';


/* ==========================================================================
   正向流程測試群組（包在同一個 TRANSACTION 內，結束後 ROLLBACK 完整還原）：
     包含 測試 1、測試 3、測試 6、測試 7
   ========================================================================== */
BEGIN TRANSACTION;
BEGIN TRY
    DECLARE @Res1_ID       INT;
    DECLARE @Res3_ID       INT;
    DECLARE @ResRebook_ID  INT;
    DECLARE @Res1_Total    INT;
    DECLARE @Res1_Status   VARCHAR(20);
    DECLARE @Res1_AssignSt VARCHAR(20);
    DECLARE @Res1_TicketSt VARCHAR(20);
    DECLARE @Res1_DetailSt VARCHAR(20);
    DECLARE @RetryLogCnt   INT;
    DECLARE @RefundAmt     INT;
    DECLARE @ExpectedRef   INT;
    DECLARE @LogStep1      INT, @LogStep2 INT, @LogStep3 INT;

    /* ----------------------------------------------------------------------
       【測試 1】正常訂位成功
       預期結果：會員 A 訂 @FreeSeatID（台北→台中）成功，狀態為 PENDING、
                 座位為 HELD、Total_Amount 由 Trigger 自動算為 > 0。
       ---------------------------------------------------------------------- */
    EXEC dbo.sp_CreateReservation
        @Users_ID          = @UserA_ID,
        @Passenger_ID      = @PaxA_ID,
        @Run_ID            = @Run_ID,
        @Boarding_Stop_ID  = @Stop_TPE,
        @Alighting_Stop_ID = @Stop_TXG,
        @Seat_ID           = @FreeSeatID;

    SELECT TOP (1)
        @Res1_ID     = r.Reservation_ID,
        @Res1_Status = r.Reservation_Status,
        @Res1_Total  = r.Total_Amount
    FROM dbo.Reservation AS r
    WHERE r.Users_ID = @UserA_ID
    ORDER BY r.Reservation_ID DESC;

    SELECT @Res1_AssignSt = sa.Assignment_Status
    FROM dbo.Seat_Assignment AS sa
    INNER JOIN dbo.Reservation_Detail AS rd ON rd.Detail_ID = sa.Detail_ID
    WHERE rd.Reservation_ID = @Res1_ID;

    IF @Res1_ID IS NOT NULL AND @Res1_Status = 'PENDING' AND @Res1_Total > 0 AND @Res1_AssignSt = 'HELD'
    BEGIN
        INSERT INTO @TestResults VALUES (1, N'正常訂位成功', N'建立 PENDING 訂位、HELD 座位且自動計算總金額', 'PASS',
            CONCAT(N'Reservation_ID=', @Res1_ID, N', Status=', @Res1_Status, N', Total=', @Res1_Total, N', Seat=', @Res1_AssignSt));
        PRINT N'[PASS] 測試 1：正常訂位成功';
    END
    ELSE
    BEGIN
        INSERT INTO @TestResults VALUES (1, N'正常訂位成功', N'建立 PENDING 訂位、HELD 座位且自動計算總金額', 'FAIL',
            N'訂位狀態、總金額或座位狀態不符合預期');
        PRINT N'[FAIL] 測試 1：正常訂位失敗';
    END;

    /* ----------------------------------------------------------------------
       【測試 3】同一座位、不重疊行程（台北→台中 與 台中→左營）→ 應成功
       預期結果：會員 B 訂「同一張 @FreeSeatID」的「台中→左營」，因不重疊應成功！
       ---------------------------------------------------------------------- */
    EXEC dbo.sp_CreateReservation
        @Users_ID          = @UserB_ID,
        @Passenger_ID      = @PaxB_ID,
        @Run_ID            = @Run_ID,
        @Boarding_Stop_ID  = @Stop_TXG,
        @Alighting_Stop_ID = @Stop_ZUY,
        @Seat_ID           = @FreeSeatID;

    SELECT TOP (1) @Res3_ID = Reservation_ID
    FROM dbo.Reservation
    WHERE Users_ID = @UserB_ID
    ORDER BY Reservation_ID DESC;

    IF @Res3_ID IS NOT NULL AND @Res3_ID <> @Res1_ID
    BEGIN
        INSERT INTO @TestResults VALUES (3, N'同一座位不重疊行程（台北→台中 & 台中→左營）', N'應成功共用同一張座位', 'PASS',
            CONCAT(N'同 Seat_ID=', @FreeSeatID, N' 成功同時配給訂位 ', @Res1_ID, N'（台北→台中）與訂位 ', @Res3_ID, N'（台中→左營）'));
        PRINT N'[PASS] 測試 3：同一座位不重疊行程共用成功';
    END
    ELSE
    BEGIN
        INSERT INTO @TestResults VALUES (3, N'同一座位不重疊行程（台北→台中 & 台中→左營）', N'應成功共用同一張座位', 'FAIL',
            N'不重疊行程未能成功訂位');
        PRINT N'[FAIL] 測試 3：同一座位不重疊行程失敗';
    END;

    /* ----------------------------------------------------------------------
       【測試 6】付款後訂位變 PAID、Ticket 已產生；退票後座位被釋放，其他人可以再訂
       預期結果：
         (a) 模擬一次刷卡失敗 → Payment_Log 記錄 Retry_Count = 1，訂單維持 PENDING；
         (b) 正式付款成功 → Reservation 變 PAID、Seat_Assignment 變 CONFIRMED、Ticket 變 VALID；
         (c) 辦理退票 → Reservation 變 CANCELLED、Ticket 變 REFUNDED、Seat_Assignment 變 RELEASED、
             明細變 CANCELLED、Refund 金額 = 票價減 10% 手續費；
         (d) 會員 C 立刻再訂同一張 @FreeSeatID 的「台北→台中」→ 應成功！
       ---------------------------------------------------------------------- */
    -- (a) 模擬刷卡失敗一次
    EXEC dbo.sp_PayReservation
        @Reservation_ID  = @Res1_ID,
        @Payment_Method  = 'CREDIT_CARD',
        @SimulateSuccess = 0;

    SELECT @RetryLogCnt = MAX(pl.Retry_Count)
    FROM dbo.Payment_Log AS pl
    INNER JOIN dbo.Payment AS p ON p.Payment_ID = pl.Payment_ID
    WHERE p.Reservation_ID = @Res1_ID;

    -- (b) 模擬付款成功
    EXEC dbo.sp_PayReservation
        @Reservation_ID  = @Res1_ID,
        @Payment_Method  = 'CREDIT_CARD',
        @SimulateSuccess = 1;

    SELECT @Res1_Status = Reservation_Status FROM dbo.Reservation WHERE Reservation_ID = @Res1_ID;
    SELECT @Res1_AssignSt = sa.Assignment_Status, @Res1_TicketSt = t.Ticket_Status
    FROM dbo.Reservation_Detail AS rd
    INNER JOIN dbo.Seat_Assignment AS sa ON sa.Detail_ID = rd.Detail_ID
    INNER JOIN dbo.Ticket AS t ON t.Detail_ID = rd.Detail_ID
    WHERE rd.Reservation_ID = @Res1_ID;

    DECLARE @PaidOK BIT = CASE
        WHEN @RetryLogCnt = 1 AND @Res1_Status = 'PAID' AND @Res1_AssignSt = 'CONFIRMED' AND @Res1_TicketSt = 'VALID'
        THEN 1 ELSE 0
    END;

    -- (c) 辦理全額退票
    SET @ExpectedRef = @Res1_Total - CAST(ROUND(@Res1_Total * 0.1, 0) AS INT);

    EXEC dbo.sp_CancelReservation
        @Reservation_ID      = @Res1_ID,
        @Detail_ID           = NULL,
        @Cancellation_Reason = N'自動化測試退票釋放座位';

    SELECT @Res1_Status = Reservation_Status FROM dbo.Reservation WHERE Reservation_ID = @Res1_ID;
    SELECT
        @Res1_DetailSt = rd.Detail_Status,
        @Res1_AssignSt = sa.Assignment_Status,
        @Res1_TicketSt = t.Ticket_Status
    FROM dbo.Reservation_Detail AS rd
    INNER JOIN dbo.Seat_Assignment AS sa ON sa.Detail_ID = rd.Detail_ID
    INNER JOIN dbo.Ticket AS t ON t.Detail_ID = rd.Detail_ID
    WHERE rd.Reservation_ID = @Res1_ID;

    SELECT @RefundAmt = rf.Refund_Amount
    FROM dbo.Refund AS rf
    INNER JOIN dbo.Cancellation_Item AS ci ON ci.Cancellation_Item_ID = rf.Cancellation_Item_ID
    INNER JOIN dbo.Cancellation AS c ON c.Cancellation_ID = ci.Cancellation_ID
    WHERE c.Reservation_ID = @Res1_ID;

    DECLARE @CancelOK BIT = CASE
        WHEN @Res1_Status = 'CANCELLED'
         AND @Res1_DetailSt = 'CANCELLED'
         AND @Res1_AssignSt = 'RELEASED'
         AND @Res1_TicketSt = 'REFUNDED'
         AND @RefundAmt = @ExpectedRef
        THEN 1 ELSE 0
    END;

    -- (d) 會員 C 立刻重新訂走剛剛釋放的 @FreeSeatID（台北→台中）
    EXEC dbo.sp_CreateReservation
        @Users_ID          = @UserC_ID,
        @Passenger_ID      = @PaxC_ID,
        @Run_ID            = @Run_ID,
        @Boarding_Stop_ID  = @Stop_TPE,
        @Alighting_Stop_ID = @Stop_TXG,
        @Seat_ID           = @FreeSeatID;

    SELECT TOP (1) @ResRebook_ID = Reservation_ID
    FROM dbo.Reservation
    WHERE Users_ID = @UserC_ID
    ORDER BY Reservation_ID DESC;

    IF @PaidOK = 1 AND @CancelOK = 1 AND @ResRebook_ID IS NOT NULL
    BEGIN
        INSERT INTO @TestResults VALUES (6, N'付款開票 → 退票釋放 → 他人再訂', N'PAID+Ticket→REFUNDED+RELEASED→他人成功再訂', 'PASS',
            CONCAT(N'失敗重試 Retry=1 → 付款開票成功 → 退票退款=', @RefundAmt, N' → 會員 C 成功重訂 Reservation_ID=', @ResRebook_ID));
        PRINT N'[PASS] 測試 6：付款、退票釋放與他人再訂全流程成功';
    END
    ELSE
    BEGIN
        INSERT INTO @TestResults VALUES (6, N'付款開票 → 退票釋放 → 他人再訂', N'PAID+Ticket→REFUNDED+RELEASED→他人成功再訂', 'FAIL',
            CONCAT(N'PaidOK=', @PaidOK, N', CancelOK=', @CancelOK, N', RebookID=', ISNULL(CAST(@ResRebook_ID AS NVARCHAR(20)), N'NULL')));
        PRINT N'[FAIL] 測試 6：付款或退票流程不符合預期';
    END;

    /* ----------------------------------------------------------------------
       【測試 7】Reservation_Log 有正確記錄每次狀態變更
       預期結果：測試 1/6 的訂位 @Res1_ID 應完整記錄 3 次狀態變更：
                 NULL → PENDING、PENDING → PAID、PAID → CANCELLED。
       ---------------------------------------------------------------------- */
    SELECT @LogStep1 = COUNT(*) FROM dbo.Reservation_Log
    WHERE Reservation_ID = @Res1_ID AND Old_Status IS NULL AND New_Status = 'PENDING';

    SELECT @LogStep2 = COUNT(*) FROM dbo.Reservation_Log
    WHERE Reservation_ID = @Res1_ID AND Old_Status = 'PENDING' AND New_Status = 'PAID';

    SELECT @LogStep3 = COUNT(*) FROM dbo.Reservation_Log
    WHERE Reservation_ID = @Res1_ID AND Old_Status = 'PAID' AND New_Status = 'CANCELLED';

    IF @LogStep1 = 1 AND @LogStep2 = 1 AND @LogStep3 = 1
    BEGIN
        INSERT INTO @TestResults VALUES (7, N'Reservation_Log 記錄每次狀態變更', N'完整記錄 NULL→PENDING→PAID→CANCELLED 共 3 筆', 'PASS',
            N'三段狀態變更軌跡（NULL→PENDING、PENDING→PAID、PAID→CANCELLED）皆精確記錄各 1 筆');
        PRINT N'[PASS] 測試 7：Reservation_Log 狀態變更記錄正確';
    END
    ELSE
    BEGIN
        INSERT INTO @TestResults VALUES (7, N'Reservation_Log 記錄每次狀態變更', N'完整記錄 NULL→PENDING→PAID→CANCELLED 共 3 筆', 'FAIL',
            CONCAT(N'Log 筆數異常：Init=', @LogStep1, N', Paid=', @LogStep2, N', Cancelled=', @LogStep3));
        PRINT N'[FAIL] 測試 7：Reservation_Log 紀錄不完整';
    END;
END TRY
BEGIN CATCH
    INSERT INTO @TestResults VALUES (99, N'正向流程群組發生非預期錯誤', N'不應出錯', 'FAIL', ERROR_MESSAGE());
    PRINT CONCAT(N'[FAIL] 正向流程發生非預期錯誤：', ERROR_MESSAGE());
END CATCH;

-- 完整還原正向流程測試產生的所有資料
IF @@TRANCOUNT > 0
    ROLLBACK TRANSACTION;


/* ==========================================================================
   負向防呆測試（各自獨立執行於 TRY...CATCH，預期被拒絕並回滾）：
     包含 測試 2、測試 4、測試 5
   ========================================================================== */

/* --------------------------------------------------------------------------
   【測試 2】同一座位、重疊行程 → 應被拒絕（錯誤）
   預期結果：對已有 CONFIRMED 行程的 @OccupiedSeatID 再訂重疊的「台北→台中」，應拋出錯誤拒絕！
   -------------------------------------------------------------------------- */
BEGIN TRY
    EXEC dbo.sp_CreateReservation
        @Users_ID          = @UserA_ID,
        @Passenger_ID      = @PaxA_ID,
        @Run_ID            = @Run_ID,
        @Boarding_Stop_ID  = @Stop_TPE,
        @Alighting_Stop_ID = @Stop_TXG,
        @Seat_ID           = @OccupiedSeatID;

    -- 若沒報錯代表失敗，先還原再記 FAIL
    IF @@TRANCOUNT > 0 ROLLBACK TRANSACTION;
    INSERT INTO @TestResults VALUES (2, N'同一座位重疊行程', N'應被拒絕（拋出錯誤）', 'FAIL', N'未攔截重疊座位，竟然訂位成功！');
    PRINT N'[FAIL] 測試 2：重疊座位未被拒絕';
END TRY
BEGIN CATCH
    IF @@TRANCOUNT > 0 ROLLBACK TRANSACTION;
    INSERT INTO @TestResults VALUES (2, N'同一座位重疊行程', N'應被拒絕（拋出錯誤）', 'PASS',
        CONCAT(N'成功拒絕：', ERROR_MESSAGE()));
    PRINT N'[PASS] 測試 2：同一座位重疊行程已成功被拒絕';
END CATCH;


/* --------------------------------------------------------------------------
   【測試 4】座位屬於別的車次 → 應被拒絕
   預期結果：訂 @Run_ID 車次，卻指定別班車的 @OtherRunSeatID，應拋出錯誤拒絕！
   -------------------------------------------------------------------------- */
BEGIN TRY
    EXEC dbo.sp_CreateReservation
        @Users_ID          = @UserA_ID,
        @Passenger_ID      = @PaxA_ID,
        @Run_ID            = @Run_ID,
        @Boarding_Stop_ID  = @Stop_TPE,
        @Alighting_Stop_ID = @Stop_TXG,
        @Seat_ID           = @OtherRunSeatID;

    IF @@TRANCOUNT > 0 ROLLBACK TRANSACTION;
    INSERT INTO @TestResults VALUES (4, N'座位屬於別的車次', N'應被拒絕（拋出錯誤）', 'FAIL', N'未攔截跨車次座位！');
    PRINT N'[FAIL] 測試 4：跨車次座位未被拒絕';
END TRY
BEGIN CATCH
    IF @@TRANCOUNT > 0 ROLLBACK TRANSACTION;
    INSERT INTO @TestResults VALUES (4, N'座位屬於別的車次', N'應被拒絕（拋出錯誤）', 'PASS',
        CONCAT(N'成功拒絕：', ERROR_MESSAGE()));
    PRINT N'[PASS] 測試 4：跨車次座位已成功被拒絕';
END CATCH;


/* --------------------------------------------------------------------------
   【測試 5】上車站序 ≥ 下車站序 → 應被拒絕（同時測試「反向：左營5→台北2」與「同站：台北2→台北2」）
   預期結果：兩種違規站序皆應拋出錯誤拒絕！
   -------------------------------------------------------------------------- */
DECLARE @Test5ReverseBlocked BIT = 0;
DECLARE @Test5SameBlocked    BIT = 0;
DECLARE @Err5Msg             NVARCHAR(200) = N'';

-- 5a. 反向（左營 5 → 台北 2）
BEGIN TRY
    EXEC dbo.sp_CreateReservation
        @Users_ID          = @UserA_ID,
        @Passenger_ID      = @PaxA_ID,
        @Run_ID            = @Run_ID,
        @Boarding_Stop_ID  = @Stop_ZUY,
        @Alighting_Stop_ID = @Stop_TPE,
        @Seat_ID           = NULL;
    IF @@TRANCOUNT > 0 ROLLBACK TRANSACTION;
END TRY
BEGIN CATCH
    IF @@TRANCOUNT > 0 ROLLBACK TRANSACTION;
    SET @Test5ReverseBlocked = 1;
    SET @Err5Msg = ERROR_MESSAGE();
END CATCH;

-- 5b. 同站（台北 2 → 台北 2）
BEGIN TRY
    EXEC dbo.sp_CreateReservation
        @Users_ID          = @UserA_ID,
        @Passenger_ID      = @PaxA_ID,
        @Run_ID            = @Run_ID,
        @Boarding_Stop_ID  = @Stop_TPE,
        @Alighting_Stop_ID = @Stop_TPE,
        @Seat_ID           = NULL;
    IF @@TRANCOUNT > 0 ROLLBACK TRANSACTION;
END TRY
BEGIN CATCH
    IF @@TRANCOUNT > 0 ROLLBACK TRANSACTION;
    SET @Test5SameBlocked = 1;
END CATCH;

IF @Test5ReverseBlocked = 1 AND @Test5SameBlocked = 1
BEGIN
    INSERT INTO @TestResults VALUES (5, N'上車站序 >= 下車站序（反向與同站）', N'應被拒絕（拋出錯誤）', 'PASS',
        CONCAT(N'反向與同站皆成功攔截：', @Err5Msg));
    PRINT N'[PASS] 測試 5：上車站序 >= 下車站序已成功被拒絕';
END
ELSE
BEGIN
    INSERT INTO @TestResults VALUES (5, N'上車站序 >= 下車站序（反向與同站）', N'應被拒絕（拋出錯誤）', 'FAIL',
        CONCAT(N'ReverseBlocked=', @Test5ReverseBlocked, N', SameBlocked=', @Test5SameBlocked));
    PRINT N'[FAIL] 測試 5：站序防呆未完整攔截';
END;


/* ==========================================================================
   最終結果總表與「種子資料零汙染」驗證
   ========================================================================== */
PRINT N'==================== 自動化測試完成 ====================';

SELECT
    Test_No,
    Title,
    Expected,
    Result,
    Detail
FROM @TestResults
ORDER BY Test_No;

-- 確認測試前後 Reservation 與 Seat_Assignment 筆數完全一致，且無殘留未關閉 Transaction
SELECT
    @BeforeResCount                              AS Reservation_Before,
    (SELECT COUNT(*) FROM dbo.Reservation)       AS Reservation_After,
    @BeforeSeatAssgn                             AS SeatAssignment_Before,
    (SELECT COUNT(*) FROM dbo.Seat_Assignment)   AS SeatAssignment_After,
    @@TRANCOUNT                                  AS Open_Transaction_Count,
    CASE
        WHEN @BeforeResCount = (SELECT COUNT(*) FROM dbo.Reservation)
         AND @BeforeSeatAssgn = (SELECT COUNT(*) FROM dbo.Seat_Assignment)
         AND @@TRANCOUNT = 0
        THEN N'PASS（已完全還原，零髒資料）'
        ELSE N'FAIL（仍有殘留測試資料或未關閉交易）'
    END AS Cleanup_Check;
GO
