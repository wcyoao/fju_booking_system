/* ==========================================================================
   檔案名稱：05_procedures_triggers.sql
   專案名稱：高鐵（THSR）訂票系統
   目標環境：Microsoft SQL Server / Azure SQL Database (T-SQL)
   功能說明：
     本檔案建立 4 個資料庫觸發程序（Trigger）與 1 個預存程序（Stored Procedure）：
     【Triggers（皆使用 inserted / deleted 集合處理，支援一次新增／修改／刪除多筆資料）】
       1. dbo.trg_ReservationDetail_Consistency：確保明細的上下車站皆屬於同一車次且站序與 Train_Stop 一致。
       2. dbo.trg_ReservationDetail_UpdateTotal：明細新增、修改、刪除時，自動重算 Reservation.Total_Amount。
       3. dbo.trg_SeatAssignment_NoOverlap     ：確保座位車次等於明細車次，且同一座位不與其他 HELD/CONFIRMED 重疊。
       4. dbo.trg_Reservation_StatusLog        ：Reservation_Status 變更時，自動寫入 Reservation_Log。
     【Stored Procedure】
       5. dbo.sp_CreateReservation             ：完整訂位流程（檢查→鎖定選位→建單→寫日誌→回傳結果），
                                                 全程包在 TRANSACTION + TRY...CATCH 內，失敗自動 ROLLBACK。
     所有物件皆使用 CREATE OR ALTER，重複執行第二次不會報錯。
   ========================================================================== */

SET ANSI_NULLS ON;
SET QUOTED_IDENTIFIER ON;
SET NOCOUNT ON;
GO


/* ==========================================================================
   第一部分：Triggers（觸發程序，共 4 個）
   ========================================================================== */

/* --------------------------------------------------------------------------
   Trigger 1：dbo.trg_ReservationDetail_Consistency
   綁定對象：dbo.Reservation_Detail（AFTER INSERT, UPDATE）
   用途：
     解決先前設計檢查中指出的「冗餘欄位一致性風險」：
     因為 Reservation_Detail 同時存了 Run_ID、Boarding_Stop_ID、Alighting_Stop_ID、
     Boarding_Sequence、Alighting_Sequence，單靠外鍵無法擋掉「上下車站填到別的車次」或
     「站序與 Train_Stop 對不上」的錯誤，因此由此 Trigger 強制把關。
   -------------------------------------------------------------------------- */
CREATE OR ALTER TRIGGER dbo.trg_ReservationDetail_Consistency
ON dbo.Reservation_Detail
AFTER INSERT, UPDATE
AS
BEGIN
    SET NOCOUNT ON;

    -- 若本次語法實際影響 0 筆，直接結束
    IF NOT EXISTS (SELECT 1 FROM inserted)
        RETURN;

    -- 使用集合查詢一次檢查 inserted 裡的所有資料列（可正確處理一次新增／修改多筆）
    IF EXISTS (
        SELECT 1
        FROM inserted AS i
        INNER JOIN dbo.Train_Stop AS ts_board
            ON ts_board.Stop_ID = i.Boarding_Stop_ID
        INNER JOIN dbo.Train_Stop AS ts_alight
            ON ts_alight.Stop_ID = i.Alighting_Stop_ID
        WHERE ts_board.Run_ID <> i.Run_ID
           OR ts_alight.Run_ID <> i.Run_ID
           OR ts_board.Stop_Sequence <> i.Boarding_Sequence
           OR ts_alight.Stop_Sequence <> i.Alighting_Sequence
    )
    BEGIN
        IF @@TRANCOUNT > 0
            ROLLBACK TRANSACTION;

        THROW 51001, N'訂位明細不一致：上下車站必須屬於同一車次（Run_ID），且上下車站序必須等於 Train_Stop.Stop_Sequence！', 1;
    END;
END;
GO


/* --------------------------------------------------------------------------
   Trigger 2：dbo.trg_ReservationDetail_UpdateTotal
   綁定對象：dbo.Reservation_Detail（AFTER INSERT, UPDATE, DELETE）
   用途：
     自動維護業務規則 3.4 第 3 點：
     Reservation.Total_Amount 永遠等於該筆訂位底下所有 Detail_Status = 'ACTIVE' 的 Fare 加總。
     無論是新增車票、修改票價、部分退票（改為 CANCELLED）或刪除明細，都會自動重算。
   -------------------------------------------------------------------------- */
CREATE OR ALTER TRIGGER dbo.trg_ReservationDetail_UpdateTotal
ON dbo.Reservation_Detail
AFTER INSERT, UPDATE, DELETE
AS
BEGIN
    SET NOCOUNT ON;

    IF NOT EXISTS (SELECT 1 FROM inserted) AND NOT EXISTS (SELECT 1 FROM deleted)
        RETURN;

    -- 同時收集 inserted 與 deleted 中受影響的所有 Reservation_ID（支援一次跨多筆訂位的批次異動）
    ;WITH AffectedReservations AS (
        SELECT Reservation_ID FROM inserted
        UNION
        SELECT Reservation_ID FROM deleted
    ),
    RecalculatedTotals AS (
        SELECT
            ar.Reservation_ID,
            ISNULL(
                SUM(CASE WHEN rd.Detail_Status = 'ACTIVE' THEN rd.Fare ELSE 0 END),
                0
            ) AS NewTotalAmount
        FROM AffectedReservations AS ar
        LEFT JOIN dbo.Reservation_Detail AS rd
            ON rd.Reservation_ID = ar.Reservation_ID
        GROUP BY ar.Reservation_ID
    )
    UPDATE r
    SET r.Total_Amount = rt.NewTotalAmount
    FROM dbo.Reservation AS r
    INNER JOIN RecalculatedTotals AS rt
        ON rt.Reservation_ID = r.Reservation_ID;
END;
GO


/* --------------------------------------------------------------------------
   Trigger 3：dbo.trg_SeatAssignment_NoOverlap
   綁定對象：dbo.Seat_Assignment（AFTER INSERT, UPDATE）
   用途：
     全系統最關鍵的資料完整性守衛，強制檢查三件事：
     (a) 座位所屬車次（Seat.Run_ID）必須等於訂位明細的車次（Reservation_Detail.Run_ID）；
     (b) 同一張座位（Seat_ID）不能與其他 HELD 或 CONFIRMED 的分配發生站序區間重疊
         （包含「一次新增多筆」時彼此互相重疊的情況也能一併抓出）；
     (c) 同一筆明細（Detail_ID）不可同時擁有兩筆有效（HELD / CONFIRMED）的座位分配。
   -------------------------------------------------------------------------- */
CREATE OR ALTER TRIGGER dbo.trg_SeatAssignment_NoOverlap
ON dbo.Seat_Assignment
AFTER INSERT, UPDATE
AS
BEGIN
    SET NOCOUNT ON;

    IF NOT EXISTS (SELECT 1 FROM inserted)
        RETURN;

    -- (a) 檢查座位所屬車次是否等於明細車次
    IF EXISTS (
        SELECT 1
        FROM inserted AS i
        INNER JOIN dbo.Seat AS s
            ON s.Seat_ID = i.Seat_ID
        INNER JOIN dbo.Reservation_Detail AS rd
            ON rd.Detail_ID = i.Detail_ID
        WHERE s.Run_ID <> rd.Run_ID
    )
    BEGIN
        IF @@TRANCOUNT > 0
            ROLLBACK TRANSACTION;

        THROW 51002, N'配位錯誤：座位所屬車次（Seat.Run_ID）與訂位明細車次（Reservation_Detail.Run_ID）不符！', 1;
    END;

    -- (b) 檢查是否與同一座位的其他 HELD / CONFIRMED 分配重疊
    -- 說明：AFTER Trigger 執行時，inserted 的資料列已經寫入 dbo.Seat_Assignment，
    --       因此用 sa_other.Assignment_ID <> i.Assignment_ID 比對全表，可同時抓到
    --       「與舊資料重疊」以及「同一批多筆新增彼此重疊」兩種違規！
    IF EXISTS (
        SELECT 1
        FROM inserted AS i
        INNER JOIN dbo.Reservation_Detail AS rd_new
            ON rd_new.Detail_ID = i.Detail_ID
        INNER JOIN dbo.Seat_Assignment AS sa_other
            ON sa_other.Seat_ID = i.Seat_ID
           AND sa_other.Assignment_ID <> i.Assignment_ID
           AND sa_other.Assignment_Status IN ('HELD', 'CONFIRMED')
        INNER JOIN dbo.Reservation_Detail AS rd_other
            ON rd_other.Detail_ID = sa_other.Detail_ID
        WHERE i.Assignment_Status IN ('HELD', 'CONFIRMED')
          AND rd_new.Boarding_Sequence < rd_other.Alighting_Sequence
          AND rd_other.Boarding_Sequence < rd_new.Alighting_Sequence
    )
    BEGIN
        IF @@TRANCOUNT > 0
            ROLLBACK TRANSACTION;

        THROW 51003, N'座位重疊錯誤：同一座位在重疊的起訖區間內已有其他 HELD 或 CONFIRMED 的分配！', 1;
    END;

    -- (c) 額外防呆：同一筆訂位明細（一張票）不可同時佔用兩張有效座位
    IF EXISTS (
        SELECT 1
        FROM inserted AS i
        INNER JOIN dbo.Seat_Assignment AS sa_same_detail
            ON sa_same_detail.Detail_ID = i.Detail_ID
           AND sa_same_detail.Assignment_ID <> i.Assignment_ID
           AND sa_same_detail.Assignment_Status IN ('HELD', 'CONFIRMED')
        WHERE i.Assignment_Status IN ('HELD', 'CONFIRMED')
    )
    BEGIN
        IF @@TRANCOUNT > 0
            ROLLBACK TRANSACTION;

        THROW 51004, N'重複配位錯誤：同一筆訂位明細（Detail_ID）不可同時擁有兩筆有效的座位分配！', 1;
    END;
END;
GO


/* --------------------------------------------------------------------------
   Trigger 4：dbo.trg_Reservation_StatusLog
   綁定對象：dbo.Reservation（AFTER UPDATE）
   用途：
     當 Reservation.Reservation_Status 發生實質變更（例如 PENDING→PAID、PENDING→EXPIRED、
     PAID→CANCELLED）時，自動在 Reservation_Log 寫入一筆歷史異動紀錄。
     若只是修改 Total_Amount 而沒改狀態，則不會重複寫入無意義的日誌。
   -------------------------------------------------------------------------- */
CREATE OR ALTER TRIGGER dbo.trg_Reservation_StatusLog
ON dbo.Reservation
AFTER UPDATE
AS
BEGIN
    SET NOCOUNT ON;

    -- 若本次 UPDATE 根本沒有更動 Reservation_Status 欄位（例如只重算 Total_Amount），直接結束
    IF NOT UPDATE(Reservation_Status)
        RETURN;

    INSERT INTO dbo.Reservation_Log (
        Reservation_ID,
        Old_Status,
        New_Status,
        Changed_At,
        Change_Reason
    )
    SELECT
        i.Reservation_ID,
        d.Reservation_Status AS Old_Status,
        i.Reservation_Status AS New_Status,
        SYSDATETIME()        AS Changed_At,
        CONCAT(N'系統自動記錄狀態變更：', d.Reservation_Status, N' → ', i.Reservation_Status)
    FROM inserted AS i
    INNER JOIN deleted AS d
        ON d.Reservation_ID = i.Reservation_ID
    WHERE i.Reservation_Status <> d.Reservation_Status;
END;
GO


/* ==========================================================================
   第二部分：Stored Procedure（預存程序）
   ========================================================================== */

/* --------------------------------------------------------------------------
   Stored Procedure：dbo.sp_CreateReservation
   用途：
     執行完整且具併發安全保護的高鐵訂位流程（支援手動指定座位或自動選位）。
   參數說明：
     @Users_ID          ：訂位會員編號
     @Passenger_ID      ：搭車乘客編號（必須屬於該會員）
     @Run_ID            ：欲搭乘的班次編號
     @Boarding_Stop_ID  ：上車停靠站編號（Train_Stop.Stop_ID）
     @Alighting_Stop_ID ：下車停靠站編號（Train_Stop.Stop_ID）
     @Seat_ID           ：指定座位編號（可為 NULL；NULL 表示系統自動挑選空位）
   -------------------------------------------------------------------------- */
CREATE OR ALTER PROCEDURE dbo.sp_CreateReservation
    @Users_ID          INT,
    @Passenger_ID      INT,
    @Run_ID            INT,
    @Boarding_Stop_ID  INT,
    @Alighting_Stop_ID INT,
    @Seat_ID           INT = NULL
AS
BEGIN
    SET NOCOUNT ON;
    SET XACT_ABORT ON;

    DECLARE @AccountStatus    VARCHAR(20);
    DECLARE @PassengerType    VARCHAR(20);
    DECLARE @RunStatus        VARCHAR(20);
    DECLARE @BoardingSeq      INT;
    DECLARE @AlightingSeq     INT;
    DECLARE @SelectedSeatID   INT;
    DECLARE @AssignmentMode   VARCHAR(20);
    DECLARE @Fare             INT;
    DECLARE @Now              DATETIME2(0);
    DECLARE @ExpireTime       DATETIME2(0);
    DECLARE @NewReservationID INT;
    DECLARE @NewDetailID      INT;
    DECLARE @NewAssignmentID  INT;

    BEGIN TRY
        BEGIN TRANSACTION;

        /* ------------------------------------------------------------------
           步驟 1：檢查會員、乘客、車次狀態、上下車站是否屬於該車次與站序是否正確
           ------------------------------------------------------------------ */
        SELECT @AccountStatus = Account_Status
        FROM dbo.Users
        WHERE Users_ID = @Users_ID;

        IF @AccountStatus IS NULL
            THROW 50001, N'訂位失敗：找不到指定的會員（Users_ID）。', 1;

        IF @AccountStatus <> 'ACTIVE'
            THROW 50002, N'訂位失敗：該會員帳號目前非啟用狀態（ACTIVE），無法訂票。', 1;

        SELECT @PassengerType = Passenger_Type
        FROM dbo.Passenger
        WHERE Passenger_ID = @Passenger_ID
          AND Users_ID = @Users_ID;

        IF @PassengerType IS NULL
            THROW 50003, N'訂位失敗：找不到指定的乘客，或該乘客不屬於此會員名下。', 1;

        SELECT @RunStatus = Run_Status
        FROM dbo.Train_Run
        WHERE Run_ID = @Run_ID;

        IF @RunStatus IS NULL
            THROW 50004, N'訂位失敗：找不到指定的班次（Run_ID）。', 1;

        IF @RunStatus <> 'SCHEDULED'
            THROW 50005, N'訂位失敗：該班次狀態非 SCHEDULED（可能已發車、已到站或已取消），無法訂位。', 1;

        SELECT @BoardingSeq = Stop_Sequence
        FROM dbo.Train_Stop
        WHERE Stop_ID = @Boarding_Stop_ID
          AND Run_ID = @Run_ID;

        IF @BoardingSeq IS NULL
            THROW 50006, N'訂位失敗：上車站（Boarding_Stop_ID）不存在或不屬於該車次。', 1;

        SELECT @AlightingSeq = Stop_Sequence
        FROM dbo.Train_Stop
        WHERE Stop_ID = @Alighting_Stop_ID
          AND Run_ID = @Run_ID;

        IF @AlightingSeq IS NULL
            THROW 50007, N'訂位失敗：下車站（Alighting_Stop_ID）不存在或不屬於該車次。', 1;

        IF @BoardingSeq >= @AlightingSeq
            THROW 50008, N'訂位失敗：上車站序必須嚴格小於下車站序（方向錯誤或上下車同站）。', 1;


        /* ------------------------------------------------------------------
           步驟 2：找出（或驗證）沒有區間重疊的座位，並以 UPDLOCK、HOLDLOCK 鎖定
           為什麼要用 UPDLOCK 與 HOLDLOCK？
             - UPDLOCK（更新鎖）：在「查詢空位」的瞬間就先取得更新鎖，告訴其他同時搶票的連線
               「我正在準備配這個座位，請先排隊」，避免兩人同時讀到同一個空位而發生死結或超賣。
             - HOLDLOCK（範圍鎖，等同 SERIALIZABLE）：把鎖一路保留到 COMMIT/ROLLBACK 為止，
               防止「幻讀（Phantom Read）」——也就是在我查完沒人坐、還沒 INSERT 的幾毫秒空檔內，
               不讓另一條連線搶先插進一筆重疊的 Seat_Assignment。
           ------------------------------------------------------------------ */
        IF @Seat_ID IS NOT NULL
        BEGIN
            -- 手動選位模式
            SET @AssignmentMode = 'MANUAL';

            -- 先鎖定該座位，確認存在且屬於本車次
            SELECT @SelectedSeatID = s.Seat_ID
            FROM dbo.Seat AS s WITH (UPDLOCK, HOLDLOCK)
            WHERE s.Seat_ID = @Seat_ID
              AND s.Run_ID = @Run_ID;

            IF @SelectedSeatID IS NULL
                THROW 50009, N'訂位失敗：指定的座位不存在，或不屬於該車次（Run_ID）。', 1;

            -- 鎖定該座位在 Seat_Assignment 中的分配範圍，確認沒有重疊的 HELD / CONFIRMED 紀錄
            IF EXISTS (
                SELECT 1
                FROM dbo.Seat_Assignment AS sa WITH (UPDLOCK, HOLDLOCK)
                INNER JOIN dbo.Reservation_Detail AS rd
                    ON rd.Detail_ID = sa.Detail_ID
                WHERE sa.Seat_ID = @SelectedSeatID
                  AND sa.Assignment_Status IN ('HELD', 'CONFIRMED')
                  AND @BoardingSeq < rd.Alighting_Sequence
                  AND rd.Boarding_Sequence < @AlightingSeq
            )
                THROW 50010, N'訂位失敗：指定的座位在此起訖區間已被佔用（區間重疊）。', 1;
        END
        ELSE
        BEGIN
            -- 自動選位模式（優先從第 1 車廂由小到大挑第一個不重疊的空位）
            SET @AssignmentMode = 'AUTO';

            SELECT TOP (1)
                @SelectedSeatID = s.Seat_ID
            FROM dbo.Seat AS s WITH (UPDLOCK, HOLDLOCK)
            WHERE s.Run_ID = @Run_ID
              AND NOT EXISTS (
                  SELECT 1
                  FROM dbo.Seat_Assignment AS sa WITH (UPDLOCK, HOLDLOCK)
                  INNER JOIN dbo.Reservation_Detail AS rd
                      ON rd.Detail_ID = sa.Detail_ID
                  WHERE sa.Seat_ID = s.Seat_ID
                    AND sa.Assignment_Status IN ('HELD', 'CONFIRMED')
                    AND @BoardingSeq < rd.Alighting_Sequence
                    AND rd.Boarding_Sequence < @AlightingSeq
              )
            ORDER BY s.Car_No ASC, s.Seat_No ASC;

            IF @SelectedSeatID IS NULL
                THROW 50011, N'訂位失敗：該車次在指定起訖區間已無任何剩餘座位。', 1;
        END;


        /* ------------------------------------------------------------------
           步驟 3：新增 Reservation（PENDING，15 分鐘後過期）、Reservation_Detail（計算 Fare）、
                   與 Seat_Assignment（HELD）
           說明：使用 SCOPE_IDENTITY() 取得剛產生的主鍵，避免受 Trigger 影響。
                 新增 Reservation_Detail 後，trg_ReservationDetail_UpdateTotal 會自動更新 Total_Amount。
           ------------------------------------------------------------------ */
        SET @Now        = CAST(SYSDATETIME() AS DATETIME2(0));
        SET @ExpireTime = DATEADD(MINUTE, 15, @Now);
        SET @Fare       = CAST(
            ROUND(
                (@AlightingSeq - @BoardingSeq) * 100.0 *
                CASE WHEN @PassengerType = 'ADULT' THEN 1.0 ELSE 0.5 END,
                0
            ) AS INT
        );

        INSERT INTO dbo.Reservation (
            Users_ID, Reservation_Time, Reservation_Status, Expire_Time, Total_Amount
        )
        VALUES (
            @Users_ID, @Now, 'PENDING', @ExpireTime, 0
        );
        SET @NewReservationID = SCOPE_IDENTITY();

        INSERT INTO dbo.Reservation_Detail (
            Reservation_ID, Passenger_ID, Run_ID,
            Boarding_Stop_ID, Alighting_Stop_ID,
            Boarding_Sequence, Alighting_Sequence,
            Fare, Detail_Status
        )
        VALUES (
            @NewReservationID, @Passenger_ID, @Run_ID,
            @Boarding_Stop_ID, @Alighting_Stop_ID,
            @BoardingSeq, @AlightingSeq,
            @Fare, 'ACTIVE'
        );
        SET @NewDetailID = SCOPE_IDENTITY();

        INSERT INTO dbo.Seat_Assignment (
            Detail_ID, Seat_ID, Assignment_Mode, Assignment_Status,
            Assigned_At, Released_At, Hold_Expire_Time
        )
        VALUES (
            @NewDetailID, @SelectedSeatID, @AssignmentMode, 'HELD',
            @Now, NULL, @ExpireTime
        );
        SET @NewAssignmentID = SCOPE_IDENTITY();


        /* ------------------------------------------------------------------
           步驟 4：寫入 Reservation_Log（記錄建立訂位：NULL → PENDING）
           ------------------------------------------------------------------ */
        INSERT INTO dbo.Reservation_Log (
            Reservation_ID, Old_Status, New_Status, Changed_At, Change_Reason
        )
        VALUES (
            @NewReservationID,
            NULL,
            'PENDING',
            @Now,
            N'透過 sp_CreateReservation 建立訂位，座位保留 15 分鐘'
        );

        COMMIT TRANSACTION;

        /* ------------------------------------------------------------------
           步驟 5：回傳新建立的 Reservation_ID、票價與座位資訊
           ------------------------------------------------------------------ */
        SELECT
            r.Reservation_ID,
            r.Reservation_Status,
            r.Reservation_Time,
            r.Expire_Time,
            r.Total_Amount,
            rd.Detail_ID,
            tr.Train_No,
            tr.Travel_Date,
            st_b.Station_Name       AS Boarding_Station,
            rd.Boarding_Sequence,
            st_a.Station_Name       AS Alighting_Station,
            rd.Alighting_Sequence,
            p.Name                  AS Passenger_Name,
            p.Passenger_Type,
            rd.Fare,
            sa.Assignment_ID,
            s.Seat_ID,
            s.Car_No,
            s.Seat_No,
            s.Seat_Class,
            sa.Assignment_Mode,
            sa.Assignment_Status
        FROM dbo.Reservation AS r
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
            ON st_a.Station_ID = ts_a.Station_ID
        INNER JOIN dbo.Seat_Assignment AS sa
            ON sa.Assignment_ID = @NewAssignmentID
        INNER JOIN dbo.Seat AS s
            ON s.Seat_ID = sa.Seat_ID
        WHERE r.Reservation_ID = @NewReservationID;
    END TRY
    BEGIN CATCH
        IF @@TRANCOUNT > 0
            ROLLBACK TRANSACTION;

        -- 將原始錯誤訊息原封不動往上拋回給呼叫端，方便知道失敗原因
        THROW;
    END CATCH;
END;
GO

PRINT N'05_procedures_triggers.sql 執行完成：4 個 Trigger 與 sp_CreateReservation 已建立。';
GO
