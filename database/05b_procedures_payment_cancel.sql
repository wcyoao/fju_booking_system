/* ==========================================================================
   檔案名稱：05b_procedures_payment_cancel.sql
   專案名稱：高鐵（THSR）訂票系統
   目標環境：Microsoft SQL Server / Azure SQL Database (T-SQL)
   功能說明：
     建立兩個進階交易預存程序（皆使用 TRANSACTION + TRY...CATCH + CREATE OR ALTER）：
       1. dbo.sp_PayReservation    ：模擬付款流程（支援成功與失敗重試，成功時確認座位並開立車票）。
       2. dbo.sp_CancelReservation ：退票與退款流程（支援整筆退票與部分退票，依規則扣 10% 手續費、
                                     退還餘額、作廢車票並釋放座位供其他人再訂）。
     重複執行本檔案不會報錯。
   ========================================================================== */

SET ANSI_NULLS ON;
SET QUOTED_IDENTIFIER ON;
SET NOCOUNT ON;
GO


/* ==========================================================================
   Stored Procedure 1：dbo.sp_PayReservation（模擬付款流程）
   參數說明：
     @Reservation_ID  ：要付款的訂位編號（狀態須為 PENDING 且未逾 15 分鐘期限）
     @Payment_Method  ：付款方式（'CREDIT_CARD'、'LINE_PAY'、'ATM'，預設 'CREDIT_CARD'）
     @SimulateSuccess ：模擬結果（1 = 付款成功；0 = 模擬刷卡失敗並累加 Retry_Count）
     @FailureMessage  ：當 @SimulateSuccess = 0 時記錄於 Payment_Log 的失敗訊息
   ========================================================================== */
CREATE OR ALTER PROCEDURE dbo.sp_PayReservation
    @Reservation_ID  INT,
    @Payment_Method  VARCHAR(20)   = 'CREDIT_CARD',
    @SimulateSuccess BIT           = 1,
    @FailureMessage  NVARCHAR(200) = N'模擬金流授權失敗：餘額不足或連線逾時'
AS
BEGIN
    SET NOCOUNT ON;
    SET XACT_ABORT ON;

    DECLARE @Now               DATETIME2(0) = CAST(SYSDATETIME() AS DATETIME2(0));
    DECLARE @ReservationStatus VARCHAR(20);
    DECLARE @ExpireTime        DATETIME2(0);
    DECLARE @TotalAmount       INT;
    DECLARE @PriorFailCount    INT;
    DECLARE @NewPaymentID      INT;
    DECLARE @TransactionNo     VARCHAR(50);

    BEGIN TRY
        BEGIN TRANSACTION;

        /* ------------------------------------------------------------------
           步驟 1：驗證付款方式與訂位狀態（以 UPDLOCK, HOLDLOCK 鎖定該筆訂位防止重複扣款）
           ------------------------------------------------------------------ */
        IF @Payment_Method NOT IN ('CREDIT_CARD', 'LINE_PAY', 'ATM')
            THROW 50101, N'付款失敗：不支援的付款方式（僅支援 CREDIT_CARD、LINE_PAY、ATM）。', 1;

        SELECT
            @ReservationStatus = Reservation_Status,
            @ExpireTime        = Expire_Time,
            @TotalAmount       = Total_Amount
        FROM dbo.Reservation WITH (UPDLOCK, HOLDLOCK)
        WHERE Reservation_ID = @Reservation_ID;

        IF @ReservationStatus IS NULL
            THROW 50102, N'付款失敗：找不到指定的訂位編號（Reservation_ID）。', 1;

        IF @ReservationStatus <> 'PENDING'
            THROW 50103, N'付款失敗：此訂位目前狀態非 PENDING（可能已付款、已取消或已逾期）。', 1;

        IF @ExpireTime < @Now
            THROW 50104, N'付款失敗：已超過 15 分鐘付款期限（Expire_Time），請重新訂位。', 1;

        IF @TotalAmount <= 0
            THROW 50105, N'付款失敗：此訂位應付總金額為 0，無有效車票明細可付款。', 1;

        IF EXISTS (
            SELECT 1
            FROM dbo.Payment
            WHERE Reservation_ID = @Reservation_ID
              AND Payment_Status = 'SUCCESS'
        )
            THROW 50106, N'付款失敗：此訂位已有成功付款紀錄，禁止重複扣款。', 1;

        -- 查詢此訂位先前已經失敗過幾次，用來計算 Retry_Count
        SELECT @PriorFailCount = COUNT(*)
        FROM dbo.Payment
        WHERE Reservation_ID = @Reservation_ID
          AND Payment_Status = 'FAILED';


        /* ------------------------------------------------------------------
           步驟 2A：若模擬付款失敗（@SimulateSuccess = 0）
           建立一筆 FAILED 的 Payment（Transaction_No 為 NULL）與 Payment_Log（記錄 Retry_Count），
           並 COMMIT 保存失敗稽核紀錄，訂位仍維持 PENDING 讓會員在期限內重試。
           ------------------------------------------------------------------ */
        IF @SimulateSuccess = 0
        BEGIN
            INSERT INTO dbo.Payment (
                Reservation_ID, Payment_Method, Payment_Amount,
                Payment_Status, Transaction_No, Payment_Time
            )
            VALUES (
                @Reservation_ID, @Payment_Method, @TotalAmount,
                'FAILED', NULL, NULL
            );
            SET @NewPaymentID = SCOPE_IDENTITY();

            INSERT INTO dbo.Payment_Log (
                Payment_ID, Response_Code, Response_Message, Logged_At, Retry_Count
            )
            VALUES (
                @NewPaymentID, '51', @FailureMessage, @Now, @PriorFailCount + 1
            );

            COMMIT TRANSACTION;

            SELECT
                @NewPaymentID       AS Payment_ID,
                @Reservation_ID     AS Reservation_ID,
                'FAILED'            AS Payment_Status,
                @PriorFailCount + 1 AS Retry_Count,
                @FailureMessage     AS Response_Message;
            RETURN;
        END;


        /* ------------------------------------------------------------------
           步驟 2B：模擬付款成功（@SimulateSuccess = 1）
             (1) 建立 SUCCESS 的 Payment（產生唯一 Transaction_No）與 Payment_Log；
             (2) 將 Reservation.Reservation_Status 改為 PAID（trg_Reservation_StatusLog 會自動寫 Log）；
             (3) 將該訂位所有 HELD 座位分配改為 CONFIRMED；
             (4) 為每筆有效明細（Detail_Status = 'ACTIVE'）開立 Ticket（QR_Code 用 NEWID() 產生）。
           ------------------------------------------------------------------ */
        SET @TransactionNo = CONCAT(
            'TXN-',
            FORMAT(@Now, 'yyyyMMddHHmmss'),
            '-',
            UPPER(LEFT(REPLACE(CAST(NEWID() AS VARCHAR(36)), '-', ''), 8))
        );

        INSERT INTO dbo.Payment (
            Reservation_ID, Payment_Method, Payment_Amount,
            Payment_Status, Transaction_No, Payment_Time
        )
        VALUES (
            @Reservation_ID, @Payment_Method, @TotalAmount,
            'SUCCESS', @TransactionNo, @Now
        );
        SET @NewPaymentID = SCOPE_IDENTITY();

        INSERT INTO dbo.Payment_Log (
            Payment_ID, Response_Code, Response_Message, Logged_At, Retry_Count
        )
        VALUES (
            @NewPaymentID, '00', N'模擬金流授權與扣款成功', @Now, @PriorFailCount
        );

        -- 更新訂位狀態為 PAID（此時 trg_Reservation_StatusLog 會自動寫入 PENDING → PAID）
        UPDATE dbo.Reservation
        SET Reservation_Status = 'PAID'
        WHERE Reservation_ID = @Reservation_ID;

        -- 將暫留中的座位（HELD）正式確認（CONFIRMED）
        UPDATE sa
        SET sa.Assignment_Status = 'CONFIRMED'
        FROM dbo.Seat_Assignment AS sa
        INNER JOIN dbo.Reservation_Detail AS rd
            ON rd.Detail_ID = sa.Detail_ID
        WHERE rd.Reservation_ID = @Reservation_ID
          AND rd.Detail_Status = 'ACTIVE'
          AND sa.Assignment_Status = 'HELD';

        -- 為每一筆有效明細開立電子車票（QR_Code 使用 NEWID() 確保全域唯一）
        INSERT INTO dbo.Ticket (Detail_ID, QR_Code, Issue_Time, Ticket_Status)
        SELECT
            rd.Detail_ID,
            CONCAT('THSR-QR-', CAST(NEWID() AS VARCHAR(36))),
            @Now,
            'VALID'
        FROM dbo.Reservation_Detail AS rd
        WHERE rd.Reservation_ID = @Reservation_ID
          AND rd.Detail_Status = 'ACTIVE'
          AND NOT EXISTS (
              SELECT 1
              FROM dbo.Ticket AS t
              WHERE t.Detail_ID = rd.Detail_ID
          );

        COMMIT TRANSACTION;

        -- 回傳付款成功結果與剛開立的電子車票資訊
        SELECT
            pay.Payment_ID,
            r.Reservation_ID,
            r.Reservation_Status,
            pay.Payment_Method,
            pay.Payment_Amount,
            pay.Payment_Status,
            pay.Transaction_No,
            pay.Payment_Time,
            t.Ticket_ID,
            t.Detail_ID,
            t.QR_Code,
            t.Ticket_Status
        FROM dbo.Payment AS pay
        INNER JOIN dbo.Reservation AS r
            ON r.Reservation_ID = pay.Reservation_ID
        INNER JOIN dbo.Reservation_Detail AS rd
            ON rd.Reservation_ID = r.Reservation_ID
           AND rd.Detail_Status = 'ACTIVE'
        INNER JOIN dbo.Ticket AS t
            ON t.Detail_ID = rd.Detail_ID
        WHERE pay.Payment_ID = @NewPaymentID;
    END TRY
    BEGIN CATCH
        IF @@TRANCOUNT > 0
            ROLLBACK TRANSACTION;

        THROW;
    END CATCH;
END;
GO


/* ==========================================================================
   Stored Procedure 2：dbo.sp_CancelReservation（退票與退款流程）
   參數說明：
     @Reservation_ID      ：要退票的訂位編號（狀態須為 PAID）
     @Detail_ID           ：選填；NULL 表示退掉該訂位「全部剩餘有效明細」（整筆退票），
                            填入特定 Detail_ID 則表示只退該張票（部分退票）。
     @Cancellation_Reason ：退票原因（預設 N'會員申請退票'）
   業務規則：
     - 每張明細手續費 Cancellation_Fee = ROUND(Fare * 0.1, 0)；
       Refund_Amount = Fare - Cancellation_Fee。
     - 禁止同一筆 Detail_ID 重複退票。
     - 退票後 Ticket 改為 REFUNDED、Seat_Assignment 改為 RELEASED（立刻釋放座位）、
       Reservation_Detail 改為 CANCELLED（由 Trigger 自動重算 Total_Amount）。
     - 若該訂位已無任何 ACTIVE 明細（全部退光），才將 Reservation 改為 CANCELLED、
       Payment 改為 REFUNDED；若屬部分退票，Reservation 維持 PAID、Payment 維持 SUCCESS。
   ========================================================================== */
CREATE OR ALTER PROCEDURE dbo.sp_CancelReservation
    @Reservation_ID      INT,
    @Detail_ID           INT           = NULL,
    @Cancellation_Reason NVARCHAR(200) = N'會員申請退票'
AS
BEGIN
    SET NOCOUNT ON;
    SET XACT_ABORT ON;

    DECLARE @Now                  DATETIME2(0) = CAST(SYSDATETIME() AS DATETIME2(0));
    DECLARE @ReservationStatus    VARCHAR(20);
    DECLARE @PaymentID            INT;
    DECLARE @NewCancellationID    INT;
    DECLARE @RemainingActiveCount INT;

    DECLARE @TargetDetails TABLE (
        Detail_ID        INT PRIMARY KEY,
        Fare             INT NOT NULL,
        Cancellation_Fee INT NOT NULL,
        Refund_Amount    INT NOT NULL
    );

    BEGIN TRY
        BEGIN TRANSACTION;

        /* ------------------------------------------------------------------
           步驟 1：鎖定訂位並檢查狀態與原成功付款紀錄
           ------------------------------------------------------------------ */
        SELECT @ReservationStatus = Reservation_Status
        FROM dbo.Reservation WITH (UPDLOCK, HOLDLOCK)
        WHERE Reservation_ID = @Reservation_ID;

        IF @ReservationStatus IS NULL
            THROW 50201, N'退票失敗：找不到指定的訂位編號（Reservation_ID）。', 1;

        IF @ReservationStatus <> 'PAID'
            THROW 50202, N'退票失敗：僅限狀態為 PAID 的已付款訂位才可辦理退票退款。', 1;

        SELECT TOP (1) @PaymentID = Payment_ID
        FROM dbo.Payment
        WHERE Reservation_ID = @Reservation_ID
          AND Payment_Status = 'SUCCESS'
        ORDER BY Payment_ID DESC;

        IF @PaymentID IS NULL
            THROW 50203, N'退票失敗：找不到該筆訂位成功的付款紀錄（Payment），無法退款。', 1;


        /* ------------------------------------------------------------------
           步驟 2：篩選本次要退的車票明細（支援整筆退票或指定單筆部分退票），並防呆重複退票與已使用票
           ------------------------------------------------------------------ */
        IF @Detail_ID IS NOT NULL
        BEGIN
            IF NOT EXISTS (
                SELECT 1
                FROM dbo.Reservation_Detail
                WHERE Detail_ID = @Detail_ID
                  AND Reservation_ID = @Reservation_ID
            )
                THROW 50204, N'退票失敗：指定的 Detail_ID 不存在或不屬於此筆訂位。', 1;

            IF EXISTS (
                SELECT 1
                FROM dbo.Cancellation_Item
                WHERE Detail_ID = @Detail_ID
            )
            OR EXISTS (
                SELECT 1
                FROM dbo.Reservation_Detail
                WHERE Detail_ID = @Detail_ID
                  AND Detail_Status <> 'ACTIVE'
            )
                THROW 50205, N'退票失敗：該筆車票明細已完成退票或狀態非 ACTIVE，禁止重複退票！', 1;

            INSERT INTO @TargetDetails (Detail_ID, Fare, Cancellation_Fee, Refund_Amount)
            SELECT
                rd.Detail_ID,
                rd.Fare,
                CAST(ROUND(rd.Fare * 0.1, 0) AS INT) AS Cancellation_Fee,
                rd.Fare - CAST(ROUND(rd.Fare * 0.1, 0) AS INT) AS Refund_Amount
            FROM dbo.Reservation_Detail AS rd
            WHERE rd.Detail_ID = @Detail_ID
              AND rd.Reservation_ID = @Reservation_ID
              AND rd.Detail_Status = 'ACTIVE';
        END
        ELSE
        BEGIN
            INSERT INTO @TargetDetails (Detail_ID, Fare, Cancellation_Fee, Refund_Amount)
            SELECT
                rd.Detail_ID,
                rd.Fare,
                CAST(ROUND(rd.Fare * 0.1, 0) AS INT) AS Cancellation_Fee,
                rd.Fare - CAST(ROUND(rd.Fare * 0.1, 0) AS INT) AS Refund_Amount
            FROM dbo.Reservation_Detail AS rd
            WHERE rd.Reservation_ID = @Reservation_ID
              AND rd.Detail_Status = 'ACTIVE'
              AND NOT EXISTS (
                  SELECT 1
                  FROM dbo.Cancellation_Item AS ci
                  WHERE ci.Detail_ID = rd.Detail_ID
              );

            IF NOT EXISTS (SELECT 1 FROM @TargetDetails)
                THROW 50206, N'退票失敗：此訂位已無任何可退的有效車票明細。', 1;
        END;

        -- 檢查欲退車票是否已搭車使用過（Ticket_Status = 'USED'）
        IF EXISTS (
            SELECT 1
            FROM dbo.Ticket AS t
            INNER JOIN @TargetDetails AS td
                ON td.Detail_ID = t.Detail_ID
            WHERE t.Ticket_Status = 'USED'
        )
            THROW 50207, N'退票失敗：包含已使用（USED）的車票，無法辦理退票。', 1;


        /* ------------------------------------------------------------------
           步驟 3：建立退票申請主檔（Cancellation）、退票明細（Cancellation_Item）與退款（Refund）
           ------------------------------------------------------------------ */
        INSERT INTO dbo.Cancellation (
            Reservation_ID, Cancellation_Time, Cancellation_Reason, Cancellation_Status
        )
        VALUES (
            @Reservation_ID, @Now, @Cancellation_Reason, 'COMPLETED'
        );
        SET @NewCancellationID = SCOPE_IDENTITY();

        INSERT INTO dbo.Cancellation_Item (
            Cancellation_ID, Detail_ID, Cancellation_Fee, Item_Status
        )
        SELECT
            @NewCancellationID,
            td.Detail_ID,
            td.Cancellation_Fee,
            'COMPLETED'
        FROM @TargetDetails AS td;

        INSERT INTO dbo.Refund (
            Payment_ID, Cancellation_Item_ID, Refund_Amount,
            Refund_Status, Refund_Time, Refund_Transaction_No, Refund_Reason
        )
        SELECT
            @PaymentID,
            ci.Cancellation_Item_ID,
            td.Refund_Amount,
            'COMPLETED',
            @Now,
            CONCAT(
                'RFD-',
                FORMAT(@Now, 'yyyyMMddHHmmss'),
                '-',
                RIGHT(CONCAT('000000', ci.Cancellation_Item_ID), 6)
            ),
            @Cancellation_Reason
        FROM dbo.Cancellation_Item AS ci
        INNER JOIN @TargetDetails AS td
            ON td.Detail_ID = ci.Detail_ID
        WHERE ci.Cancellation_ID = @NewCancellationID;


        /* ------------------------------------------------------------------
           步驟 4：作廢車票（REFUNDED）、釋放座位（RELEASED）、取消明細（CANCELLED）
           說明：Reservation_Detail 改為 CANCELLED 後，trg_ReservationDetail_UpdateTotal
                 會自動重算 Reservation.Total_Amount。
           ------------------------------------------------------------------ */
        UPDATE t
        SET t.Ticket_Status = 'REFUNDED'
        FROM dbo.Ticket AS t
        INNER JOIN @TargetDetails AS td
            ON td.Detail_ID = t.Detail_ID
        WHERE t.Ticket_Status = 'VALID';

        UPDATE sa
        SET sa.Assignment_Status = 'RELEASED',
            sa.Released_At       = @Now
        FROM dbo.Seat_Assignment AS sa
        INNER JOIN @TargetDetails AS td
            ON td.Detail_ID = sa.Detail_ID
        WHERE sa.Assignment_Status IN ('HELD', 'CONFIRMED');

        UPDATE rd
        SET rd.Detail_Status = 'CANCELLED'
        FROM dbo.Reservation_Detail AS rd
        INNER JOIN @TargetDetails AS td
            ON td.Detail_ID = rd.Detail_ID;


        /* ------------------------------------------------------------------
           步驟 5：依「全部退票 vs 部分退票」規則更新主檔狀態
           - 若已無任何 ACTIVE 明細：Reservation 改為 CANCELLED（Trigger 自動寫 Log），Payment 改為 REFUNDED。
           - 若仍有 ACTIVE 明細（部分退票）：Reservation 維持 PAID，Payment 維持 SUCCESS。
           ------------------------------------------------------------------ */
        SELECT @RemainingActiveCount = COUNT(*)
        FROM dbo.Reservation_Detail
        WHERE Reservation_ID = @Reservation_ID
          AND Detail_Status = 'ACTIVE';

        IF @RemainingActiveCount = 0
        BEGIN
            UPDATE dbo.Reservation
            SET Reservation_Status = 'CANCELLED'
            WHERE Reservation_ID = @Reservation_ID;

            UPDATE dbo.Payment
            SET Payment_Status = 'REFUNDED'
            WHERE Payment_ID = @PaymentID;
        END;

        COMMIT TRANSACTION;

        -- 回傳本次退票與退款明細結果
        SELECT
            c.Cancellation_ID,
            r.Reservation_ID,
            r.Reservation_Status,
            r.Total_Amount            AS Remaining_Total_Amount,
            ci.Cancellation_Item_ID,
            ci.Detail_ID,
            td.Fare                   AS Original_Fare,
            ci.Cancellation_Fee,
            rf.Refund_ID,
            rf.Refund_Amount,
            rf.Refund_Status,
            rf.Refund_Transaction_No,
            rf.Refund_Time
        FROM dbo.Cancellation AS c
        INNER JOIN dbo.Reservation AS r
            ON r.Reservation_ID = c.Reservation_ID
        INNER JOIN dbo.Cancellation_Item AS ci
            ON ci.Cancellation_ID = c.Cancellation_ID
        INNER JOIN @TargetDetails AS td
            ON td.Detail_ID = ci.Detail_ID
        INNER JOIN dbo.Refund AS rf
            ON rf.Cancellation_Item_ID = ci.Cancellation_Item_ID
        WHERE c.Cancellation_ID = @NewCancellationID;
    END TRY
    BEGIN CATCH
        IF @@TRANCOUNT > 0
            ROLLBACK TRANSACTION;

        THROW;
    END CATCH;
END;
GO

PRINT N'05b_procedures_payment_cancel.sql 執行完成：sp_PayReservation 與 sp_CancelReservation 已建立。';
GO
