/* ==========================================================================
   檔案名稱：01_create_tables.sql
   專案名稱：高鐵（THSR）訂票系統
   目標環境：Microsoft SQL Server / Azure SQL Database (T-SQL)
   功能說明：
     (a) 第一階段：以 CREATE TABLE 建立全部 16 張資料表（含 PK、型別、NOT NULL、
         DEFAULT、CHECK、UNIQUE），此階段先不加外鍵。
     (b) 第二階段：建立篩選唯一索引（Filtered Unique Index），確保交易編號在「有值時」不重複。
     (c) 第三階段：以 ALTER TABLE ... ADD CONSTRAINT 集中建立全部 21 條外鍵。
     所有建立語法皆有「先檢查是否存在（IF OBJECT_ID / IF NOT EXISTS）」保護，可重複執行不報錯。
   ========================================================================== */

-- 建立 Filtered Index 在 T-SQL 必須開啟 ANSI_NULLS 與 QUOTED_IDENTIFIER
SET ANSI_NULLS ON;
SET QUOTED_IDENTIFIER ON;
SET NOCOUNT ON;
GO

/* ==========================================================================
   第一階段：建立 16 張資料表（不含外鍵）
   ========================================================================== */

/* --------------------------------------------------------------------------
   1. Users（會員資料表）
   用途：儲存訂票系統的註冊會員帳號、明碼密碼（本專題為方便課程展示與測試採用明碼儲存）、
         聯絡資訊與帳號狀態（啟用／停權）。
   -------------------------------------------------------------------------- */
IF OBJECT_ID(N'dbo.Users', N'U') IS NULL
BEGIN
    CREATE TABLE dbo.Users (
        Users_ID       INT           IDENTITY(1,1) NOT NULL,
        Account        NVARCHAR(50)  NOT NULL,
        Password       VARCHAR(50)   NOT NULL, -- 本專題為方便課程展示與測試，採用明碼儲存
        Name           NVARCHAR(50)  NOT NULL,
        Email          NVARCHAR(100) NOT NULL,
        Phone          VARCHAR(20)   NULL,
        Created_At     DATETIME2(0)  NOT NULL
            CONSTRAINT DF_Users_Created_At DEFAULT (SYSDATETIME()),
        Account_Status VARCHAR(20)   NOT NULL
            CONSTRAINT DF_Users_Account_Status DEFAULT ('ACTIVE'),

        CONSTRAINT PK_Users PRIMARY KEY (Users_ID),
        CONSTRAINT UQ_Users_Account UNIQUE (Account),
        CONSTRAINT UQ_Users_Email UNIQUE (Email),
        CONSTRAINT CK_Users_Password CHECK (LEN(LTRIM(RTRIM(Password))) >= 4),
        CONSTRAINT CK_Users_Account_Status CHECK (Account_Status IN ('ACTIVE', 'SUSPENDED'))
    );
END;
GO

/* --------------------------------------------------------------------------
   2. Passenger（乘客資料表）
   用途：儲存每位會員底下維護的常用搭車乘客名單（可包含本人或親友），
         記錄身分證字號與票種身分（成人、孩童、敬老、愛心），作為計價依據。
   -------------------------------------------------------------------------- */
IF OBJECT_ID(N'dbo.Passenger', N'U') IS NULL
BEGIN
    CREATE TABLE dbo.Passenger (
        Passenger_ID   INT          IDENTITY(1,1) NOT NULL,
        Users_ID       INT          NOT NULL, -- 外鍵指向 Users.Users_ID（第三階段加上）
        Name           NVARCHAR(50) NOT NULL,
        ID_Number      VARCHAR(10)  NOT NULL,
        Phone          VARCHAR(20)  NULL,
        Passenger_Type VARCHAR(20)  NOT NULL
            CONSTRAINT DF_Passenger_Passenger_Type DEFAULT ('ADULT'),

        CONSTRAINT PK_Passenger PRIMARY KEY (Passenger_ID),
        -- 同一位會員底下不可重複建立相同身分證字號的乘客（不同會員則可各自建立同一位家人）
        CONSTRAINT UQ_Passenger_Users_ID_Number UNIQUE (Users_ID, ID_Number),
        CONSTRAINT CK_Passenger_Passenger_Type CHECK (
            Passenger_Type IN ('ADULT', 'CHILD', 'SENIOR', 'DISABLED')
        )
    );
END;
GO

/* --------------------------------------------------------------------------
   3. Station（車站資料表）
   用途：儲存高鐵沿線各車站的基本資料（例如南港、台北、台中、左營），包含站名、車站代碼與所在縣市。
   -------------------------------------------------------------------------- */
IF OBJECT_ID(N'dbo.Station', N'U') IS NULL
BEGIN
    CREATE TABLE dbo.Station (
        Station_ID   INT          IDENTITY(1,1) NOT NULL,
        Station_Name NVARCHAR(30) NOT NULL,
        Station_Code VARCHAR(10)  NOT NULL,
        City         NVARCHAR(20) NOT NULL,

        CONSTRAINT PK_Station PRIMARY KEY (Station_ID),
        CONSTRAINT UQ_Station_Station_Name UNIQUE (Station_Name),
        CONSTRAINT UQ_Station_Station_Code UNIQUE (Station_Code)
    );
END;
GO

/* --------------------------------------------------------------------------
   4. Train_Run（列車班次資料表）
   用途：代表「某一天開行的某一個車次」（例如 2026-12-15 的 0801 車次），
         記錄發車日期、目前行駛狀態與編組車廂數量。同一天同一車次號碼不可重複。
   -------------------------------------------------------------------------- */
IF OBJECT_ID(N'dbo.Train_Run', N'U') IS NULL
BEGIN
    CREATE TABLE dbo.Train_Run (
        Run_ID      INT         IDENTITY(1,1) NOT NULL,
        Train_No    VARCHAR(10) NOT NULL,
        Travel_Date DATE        NOT NULL,
        Run_Status  VARCHAR(20) NOT NULL
            CONSTRAINT DF_Train_Run_Run_Status DEFAULT ('SCHEDULED'),
        Car_Count   INT         NOT NULL,

        CONSTRAINT PK_Train_Run PRIMARY KEY (Run_ID),
        CONSTRAINT UQ_Train_Run_Train_No_Travel_Date UNIQUE (Train_No, Travel_Date),
        CONSTRAINT CK_Train_Run_Run_Status CHECK (
            Run_Status IN ('SCHEDULED', 'DEPARTED', 'ARRIVED', 'CANCELLED')
        ),
        CONSTRAINT CK_Train_Run_Car_Count CHECK (Car_Count > 0)
    );
END;
GO

/* --------------------------------------------------------------------------
   5. Train_Stop（班次停靠站資料表）
   用途：記錄某一個班次沿途停靠哪些車站、停靠順序（Stop_Sequence 從 1 開始遞增）、
         到站時間（起點站為 NULL）與發車時間（終點站為 NULL）。這是「座位分段銷售」的基準。
   -------------------------------------------------------------------------- */
IF OBJECT_ID(N'dbo.Train_Stop', N'U') IS NULL
BEGIN
    CREATE TABLE dbo.Train_Stop (
        Stop_ID        INT     IDENTITY(1,1) NOT NULL,
        Run_ID         INT     NOT NULL, -- 外鍵指向 Train_Run.Run_ID
        Station_ID     INT     NOT NULL, -- 外鍵指向 Station.Station_ID
        Stop_Sequence  INT     NOT NULL,
        Arrival_Time   TIME(0) NULL,     -- 起點站無到站時間，允許 NULL
        Departure_Time TIME(0) NULL,     -- 終點站無發車時間，允許 NULL

        CONSTRAINT PK_Train_Stop PRIMARY KEY (Stop_ID),
        CONSTRAINT UQ_Train_Stop_Run_Stop_Sequence UNIQUE (Run_ID, Stop_Sequence),
        CONSTRAINT UQ_Train_Stop_Run_Station UNIQUE (Run_ID, Station_ID),
        CONSTRAINT CK_Train_Stop_Stop_Sequence CHECK (Stop_Sequence > 0)
    );
END;
GO

/* --------------------------------------------------------------------------
   6. Seat（班次座位資料表）
   用途：定義某一個班次上實際可販售的每一張實體座位（第幾車廂、座位號碼如 1A、標準或商務車廂）。
         座位本身不存「已售出」，而是交由 Seat_Assignment 依站序區間分段分配。
   -------------------------------------------------------------------------- */
IF OBJECT_ID(N'dbo.Seat', N'U') IS NULL
BEGIN
    CREATE TABLE dbo.Seat (
        Seat_ID    INT         IDENTITY(1,1) NOT NULL,
        Run_ID     INT         NOT NULL, -- 外鍵指向 Train_Run.Run_ID
        Car_No     INT         NOT NULL,
        Seat_No    VARCHAR(5)  NOT NULL,
        Seat_Class VARCHAR(20) NOT NULL
            CONSTRAINT DF_Seat_Seat_Class DEFAULT ('STANDARD'),

        CONSTRAINT PK_Seat PRIMARY KEY (Seat_ID),
        CONSTRAINT UQ_Seat_Run_Car_Seat_No UNIQUE (Run_ID, Car_No, Seat_No),
        CONSTRAINT CK_Seat_Car_No CHECK (Car_No > 0),
        CONSTRAINT CK_Seat_Seat_Class CHECK (Seat_Class IN ('STANDARD', 'BUSINESS'))
    );
END;
GO

/* --------------------------------------------------------------------------
   7. Reservation（訂位主檔資料表）
   用途：代表會員送出的一筆訂位訂單（一筆訂單可包含多位乘客的車票明細），
         記錄下單時間、付款截止時間（預設保留 15 分鐘）、訂位狀態與有效明細總金額。
   -------------------------------------------------------------------------- */
IF OBJECT_ID(N'dbo.Reservation', N'U') IS NULL
BEGIN
    CREATE TABLE dbo.Reservation (
        Reservation_ID     INT          IDENTITY(1,1) NOT NULL,
        Users_ID           INT          NOT NULL, -- 外鍵指向 Users.Users_ID
        Reservation_Time   DATETIME2(0) NOT NULL
            CONSTRAINT DF_Reservation_Reservation_Time DEFAULT (SYSDATETIME()),
        Reservation_Status VARCHAR(20)  NOT NULL
            CONSTRAINT DF_Reservation_Reservation_Status DEFAULT ('PENDING'),
        Expire_Time        DATETIME2(0) NOT NULL,
        Total_Amount       INT          NOT NULL
            CONSTRAINT DF_Reservation_Total_Amount DEFAULT (0),

        CONSTRAINT PK_Reservation PRIMARY KEY (Reservation_ID),
        CONSTRAINT CK_Reservation_Reservation_Status CHECK (
            Reservation_Status IN ('PENDING', 'PAID', 'CANCELLED', 'EXPIRED')
        ),
        CONSTRAINT CK_Reservation_Total_Amount CHECK (Total_Amount >= 0)
    );
END;
GO

/* --------------------------------------------------------------------------
   8. Reservation_Detail（訂位明細資料表）
   用途：記錄一筆訂位中「每一位乘客搭哪一班車、從哪一站上車、哪一站下車、票價多少」。
         同時保存 Boarding_Sequence 與 Alighting_Sequence 以加速座位重疊檢查，
         並要求上車站序必須嚴格小於下車站序。
   -------------------------------------------------------------------------- */
IF OBJECT_ID(N'dbo.Reservation_Detail', N'U') IS NULL
BEGIN
    CREATE TABLE dbo.Reservation_Detail (
        Detail_ID          INT         IDENTITY(1,1) NOT NULL,
        Reservation_ID     INT         NOT NULL, -- 外鍵指向 Reservation.Reservation_ID
        Passenger_ID       INT         NOT NULL, -- 外鍵指向 Passenger.Passenger_ID
        Run_ID             INT         NOT NULL, -- 外鍵指向 Train_Run.Run_ID
        Boarding_Stop_ID   INT         NOT NULL, -- 外鍵指向 Train_Stop.Stop_ID（上車站）
        Alighting_Stop_ID  INT         NOT NULL, -- 外鍵指向 Train_Stop.Stop_ID（下車站）
        Boarding_Sequence  INT         NOT NULL,
        Alighting_Sequence INT         NOT NULL,
        Fare               INT         NOT NULL,
        Detail_Status      VARCHAR(20) NOT NULL
            CONSTRAINT DF_Reservation_Detail_Detail_Status DEFAULT ('ACTIVE'),

        CONSTRAINT PK_Reservation_Detail PRIMARY KEY (Detail_ID),
        CONSTRAINT CK_Reservation_Detail_Fare CHECK (Fare >= 0),
        CONSTRAINT CK_Reservation_Detail_Detail_Status CHECK (
            Detail_Status IN ('ACTIVE', 'CANCELLED')
        ),
        CONSTRAINT CK_Reservation_Detail_Sequence CHECK (
            Boarding_Sequence < Alighting_Sequence
        )
    );
END;
GO

/* --------------------------------------------------------------------------
   9. Seat_Assignment（座位分配資料表）
   用途：連接「訂位明細」與「實體座位」，記錄該乘客在該區間佔用了哪一張椅子，
         包含選位模式（自動／手動）與狀態（HELD 暫留、CONFIRMED 已確認、RELEASED 已釋放）。
   -------------------------------------------------------------------------- */
IF OBJECT_ID(N'dbo.Seat_Assignment', N'U') IS NULL
BEGIN
    CREATE TABLE dbo.Seat_Assignment (
        Assignment_ID     INT          IDENTITY(1,1) NOT NULL,
        Detail_ID         INT          NOT NULL, -- 外鍵指向 Reservation_Detail.Detail_ID
        Seat_ID           INT          NOT NULL, -- 外鍵指向 Seat.Seat_ID
        Assignment_Mode   VARCHAR(20)  NOT NULL
            CONSTRAINT DF_Seat_Assignment_Assignment_Mode DEFAULT ('AUTO'),
        Assignment_Status VARCHAR(20)  NOT NULL
            CONSTRAINT DF_Seat_Assignment_Assignment_Status DEFAULT ('HELD'),
        Assigned_At       DATETIME2(0) NOT NULL
            CONSTRAINT DF_Seat_Assignment_Assigned_At DEFAULT (SYSDATETIME()),
        Released_At       DATETIME2(0) NULL,
        Hold_Expire_Time  DATETIME2(0) NULL,

        CONSTRAINT PK_Seat_Assignment PRIMARY KEY (Assignment_ID),
        CONSTRAINT CK_Seat_Assignment_Assignment_Mode CHECK (
            Assignment_Mode IN ('AUTO', 'MANUAL')
        ),
        CONSTRAINT CK_Seat_Assignment_Assignment_Status CHECK (
            Assignment_Status IN ('HELD', 'CONFIRMED', 'RELEASED')
        )
    );
END;
GO

/* --------------------------------------------------------------------------
   10. Ticket（車票資料表）
   用途：訂位付款成功後正式開立的電子車票，每筆訂位明細最多對應一張車票（Detail_ID 設為 UNIQUE），
         儲存驗票用 QR_Code、開票時間與車票狀態（有效、已使用、已退票）。
   -------------------------------------------------------------------------- */
IF OBJECT_ID(N'dbo.Ticket', N'U') IS NULL
BEGIN
    CREATE TABLE dbo.Ticket (
        Ticket_ID     INT          IDENTITY(1,1) NOT NULL,
        Detail_ID     INT          NOT NULL, -- 外鍵指向 Reservation_Detail.Detail_ID（一對一）
        QR_Code       VARCHAR(200) NOT NULL,
        Issue_Time    DATETIME2(0) NOT NULL
            CONSTRAINT DF_Ticket_Issue_Time DEFAULT (SYSDATETIME()),
        Ticket_Status VARCHAR(20)  NOT NULL
            CONSTRAINT DF_Ticket_Ticket_Status DEFAULT ('VALID'),

        CONSTRAINT PK_Ticket PRIMARY KEY (Ticket_ID),
        CONSTRAINT UQ_Ticket_Detail_ID UNIQUE (Detail_ID),
        CONSTRAINT UQ_Ticket_QR_Code UNIQUE (QR_Code),
        CONSTRAINT CK_Ticket_Ticket_Status CHECK (
            Ticket_Status IN ('VALID', 'USED', 'REFUNDED')
        )
    );
END;
GO

/* --------------------------------------------------------------------------
   11. Payment（付款資料表）
   用途：記錄針對某筆訂位發起的付款交易（信用卡、LINE Pay、ATM），包含付款金額、狀態、
         第三方金流交易編號（Transaction_No）與實際付款完成時間。
   -------------------------------------------------------------------------- */
IF OBJECT_ID(N'dbo.Payment', N'U') IS NULL
BEGIN
    CREATE TABLE dbo.Payment (
        Payment_ID     INT          IDENTITY(1,1) NOT NULL,
        Reservation_ID INT          NOT NULL, -- 外鍵指向 Reservation.Reservation_ID
        Payment_Method VARCHAR(20)  NOT NULL,
        Payment_Amount INT          NOT NULL,
        Payment_Status VARCHAR(20)  NOT NULL
            CONSTRAINT DF_Payment_Payment_Status DEFAULT ('PENDING'),
        Transaction_No VARCHAR(50)  NULL,     -- 尚未完成或失敗時可為 NULL；有值時由下方 Filtered Index 保證唯一
        Payment_Time   DATETIME2(0) NULL,

        CONSTRAINT PK_Payment PRIMARY KEY (Payment_ID),
        CONSTRAINT CK_Payment_Payment_Method CHECK (
            Payment_Method IN ('CREDIT_CARD', 'LINE_PAY', 'ATM')
        ),
        CONSTRAINT CK_Payment_Payment_Amount CHECK (Payment_Amount > 0),
        CONSTRAINT CK_Payment_Payment_Status CHECK (
            Payment_Status IN ('PENDING', 'SUCCESS', 'FAILED', 'REFUNDED')
        )
    );
END;
GO

/* --------------------------------------------------------------------------
   12. Payment_Log（付款紀錄／金流日誌資料表）
   用途：記錄每次與金流系統溝通的回應代碼、回應訊息、記錄時間與重試次數，方便除錯與對帳稽核。
   -------------------------------------------------------------------------- */
IF OBJECT_ID(N'dbo.Payment_Log', N'U') IS NULL
BEGIN
    CREATE TABLE dbo.Payment_Log (
        Payment_Log_ID   INT           IDENTITY(1,1) NOT NULL,
        Payment_ID       INT           NOT NULL, -- 外鍵指向 Payment.Payment_ID
        Response_Code    VARCHAR(10)   NULL,
        Response_Message NVARCHAR(200) NULL,
        Logged_At        DATETIME2(0)  NOT NULL
            CONSTRAINT DF_Payment_Log_Logged_At DEFAULT (SYSDATETIME()),
        Retry_Count      INT           NOT NULL
            CONSTRAINT DF_Payment_Log_Retry_Count DEFAULT (0),

        CONSTRAINT PK_Payment_Log PRIMARY KEY (Payment_Log_ID),
        CONSTRAINT CK_Payment_Log_Retry_Count CHECK (Retry_Count >= 0)
    );
END;
GO

/* --------------------------------------------------------------------------
   13. Cancellation（退票申請主檔資料表）
   用途：記錄會員針對某筆訂位提出的取消／退票申請單（申請時間、退票原因與處理狀態）。
   -------------------------------------------------------------------------- */
IF OBJECT_ID(N'dbo.Cancellation', N'U') IS NULL
BEGIN
    CREATE TABLE dbo.Cancellation (
        Cancellation_ID     INT           IDENTITY(1,1) NOT NULL,
        Reservation_ID      INT           NOT NULL, -- 外鍵指向 Reservation.Reservation_ID
        Cancellation_Time   DATETIME2(0)  NOT NULL
            CONSTRAINT DF_Cancellation_Cancellation_Time DEFAULT (SYSDATETIME()),
        Cancellation_Reason NVARCHAR(200) NULL,
        Cancellation_Status VARCHAR(20)   NOT NULL
            CONSTRAINT DF_Cancellation_Cancellation_Status DEFAULT ('REQUESTED'),

        CONSTRAINT PK_Cancellation PRIMARY KEY (Cancellation_ID),
        CONSTRAINT CK_Cancellation_Cancellation_Status CHECK (
            Cancellation_Status IN ('REQUESTED', 'COMPLETED')
        )
    );
END;
GO

/* --------------------------------------------------------------------------
   14. Cancellation_Item（退票申請明細資料表）
   用途：記錄一次退票申請中實際要退掉哪幾張訂位明細（支援整筆退票或部分退票），
         並記錄每張車票扣除的退票手續費（Cancellation_Fee）與明細退票狀態。
   -------------------------------------------------------------------------- */
IF OBJECT_ID(N'dbo.Cancellation_Item', N'U') IS NULL
BEGIN
    CREATE TABLE dbo.Cancellation_Item (
        Cancellation_Item_ID INT         IDENTITY(1,1) NOT NULL,
        Cancellation_ID      INT         NOT NULL, -- 外鍵指向 Cancellation.Cancellation_ID
        Detail_ID            INT         NOT NULL, -- 外鍵指向 Reservation_Detail.Detail_ID
        Cancellation_Fee     INT         NOT NULL
            CONSTRAINT DF_Cancellation_Item_Cancellation_Fee DEFAULT (0),
        Item_Status          VARCHAR(20) NOT NULL
            CONSTRAINT DF_Cancellation_Item_Item_Status DEFAULT ('PENDING'),

        CONSTRAINT PK_Cancellation_Item PRIMARY KEY (Cancellation_Item_ID),
        CONSTRAINT UQ_Cancellation_Item_Cancellation_Detail UNIQUE (Cancellation_ID, Detail_ID),
        CONSTRAINT CK_Cancellation_Item_Cancellation_Fee CHECK (Cancellation_Fee >= 0),
        CONSTRAINT CK_Cancellation_Item_Item_Status CHECK (
            Item_Status IN ('PENDING', 'COMPLETED')
        )
    );
END;
GO

/* --------------------------------------------------------------------------
   15. Refund（退款資料表）
   用途：記錄退票後退回給會員的款項資訊，對應原付款紀錄（Payment）與退票明細（Cancellation_Item），
         包含實際退還金額（票價減手續費）、退款狀態、退款時間與退款交易編號。
   -------------------------------------------------------------------------- */
IF OBJECT_ID(N'dbo.Refund', N'U') IS NULL
BEGIN
    CREATE TABLE dbo.Refund (
        Refund_ID             INT           IDENTITY(1,1) NOT NULL,
        Payment_ID            INT           NOT NULL, -- 外鍵指向 Payment.Payment_ID
        Cancellation_Item_ID  INT           NOT NULL, -- 外鍵指向 Cancellation_Item.Cancellation_Item_ID
        Refund_Amount         INT           NOT NULL,
        Refund_Status         VARCHAR(20)   NOT NULL
            CONSTRAINT DF_Refund_Refund_Status DEFAULT ('PROCESSING'),
        Refund_Time           DATETIME2(0)  NULL,
        Refund_Transaction_No VARCHAR(50)   NULL,     -- 有值時由下方 Filtered Index 保證唯一
        Refund_Reason         NVARCHAR(200) NULL,

        CONSTRAINT PK_Refund PRIMARY KEY (Refund_ID),
        CONSTRAINT CK_Refund_Refund_Amount CHECK (Refund_Amount >= 0),
        CONSTRAINT CK_Refund_Refund_Status CHECK (
            Refund_Status IN ('PROCESSING', 'COMPLETED', 'FAILED')
        )
    );
END;
GO

/* --------------------------------------------------------------------------
   16. Reservation_Log（訂位狀態異動紀錄表）
   用途：完整記錄每一筆訂位從建立（NULL -> PENDING）到付款、取消或逾期（例如 PENDING -> PAID）
         的每一次狀態變化時間與原因，供客服查詢與系統稽核。
   -------------------------------------------------------------------------- */
IF OBJECT_ID(N'dbo.Reservation_Log', N'U') IS NULL
BEGIN
    CREATE TABLE dbo.Reservation_Log (
        Reservation_Log_ID INT           IDENTITY(1,1) NOT NULL,
        Reservation_ID     INT           NOT NULL, -- 外鍵指向 Reservation.Reservation_ID
        Old_Status         VARCHAR(20)   NULL,     -- 新建立訂位時尚無舊狀態，允許 NULL
        New_Status         VARCHAR(20)   NOT NULL,
        Changed_At         DATETIME2(0)  NOT NULL
            CONSTRAINT DF_Reservation_Log_Changed_At DEFAULT (SYSDATETIME()),
        Change_Reason      NVARCHAR(200) NULL,

        CONSTRAINT PK_Reservation_Log PRIMARY KEY (Reservation_Log_ID),
        CONSTRAINT CK_Reservation_Log_Old_Status CHECK (
            Old_Status IS NULL OR Old_Status IN ('PENDING', 'PAID', 'CANCELLED', 'EXPIRED')
        ),
        CONSTRAINT CK_Reservation_Log_New_Status CHECK (
            New_Status IN ('PENDING', 'PAID', 'CANCELLED', 'EXPIRED')
        )
    );
END;
GO


/* ==========================================================================
   第二階段：建立篩選唯一索引（Filtered Unique Index）
   說明：SQL Server 的一般 UNIQUE 限制會把兩筆 NULL 視為重複（只允許一筆 NULL）。
         但未付款前 Transaction_No 都是 NULL，付款後則不可重複，因此使用
         WHERE ... IS NOT NULL 的 Filtered Unique Index。
   ========================================================================== */

-- Payment.Transaction_No：有值時不可重複，允許有多筆 NULL
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = N'UX_Payment_Transaction_No'
      AND object_id = OBJECT_ID(N'dbo.Payment')
)
BEGIN
    CREATE UNIQUE NONCLUSTERED INDEX UX_Payment_Transaction_No
        ON dbo.Payment (Transaction_No)
        WHERE Transaction_No IS NOT NULL;
END;
GO

-- Refund.Refund_Transaction_No：有值時不可重複，允許有多筆 NULL
IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = N'UX_Refund_Refund_Transaction_No'
      AND object_id = OBJECT_ID(N'dbo.Refund')
)
BEGIN
    CREATE UNIQUE NONCLUSTERED INDEX UX_Refund_Refund_Transaction_No
        ON dbo.Refund (Refund_Transaction_No)
        WHERE Refund_Transaction_No IS NOT NULL;
END;
GO


/* ==========================================================================
   第三階段：以 ALTER TABLE 加上全部 21 條外鍵（Foreign Keys）
   順序對照「Schema 規格文件 3.2 外鍵（共 21 條）」
   ========================================================================== */

-- 1. Passenger.Users_ID → Users.Users_ID
IF NOT EXISTS (SELECT 1 FROM sys.foreign_keys WHERE name = N'FK_Passenger_Users')
BEGIN
    ALTER TABLE dbo.Passenger
        ADD CONSTRAINT FK_Passenger_Users
        FOREIGN KEY (Users_ID) REFERENCES dbo.Users (Users_ID);
END;

-- 2. Reservation.Users_ID → Users.Users_ID
IF NOT EXISTS (SELECT 1 FROM sys.foreign_keys WHERE name = N'FK_Reservation_Users')
BEGIN
    ALTER TABLE dbo.Reservation
        ADD CONSTRAINT FK_Reservation_Users
        FOREIGN KEY (Users_ID) REFERENCES dbo.Users (Users_ID);
END;

-- 3. Reservation_Log.Reservation_ID → Reservation.Reservation_ID
IF NOT EXISTS (SELECT 1 FROM sys.foreign_keys WHERE name = N'FK_Reservation_Log_Reservation')
BEGIN
    ALTER TABLE dbo.Reservation_Log
        ADD CONSTRAINT FK_Reservation_Log_Reservation
        FOREIGN KEY (Reservation_ID) REFERENCES dbo.Reservation (Reservation_ID);
END;

-- 4. Reservation_Detail.Reservation_ID → Reservation.Reservation_ID
IF NOT EXISTS (SELECT 1 FROM sys.foreign_keys WHERE name = N'FK_Reservation_Detail_Reservation')
BEGIN
    ALTER TABLE dbo.Reservation_Detail
        ADD CONSTRAINT FK_Reservation_Detail_Reservation
        FOREIGN KEY (Reservation_ID) REFERENCES dbo.Reservation (Reservation_ID);
END;

-- 5. Reservation_Detail.Passenger_ID → Passenger.Passenger_ID
IF NOT EXISTS (SELECT 1 FROM sys.foreign_keys WHERE name = N'FK_Reservation_Detail_Passenger')
BEGIN
    ALTER TABLE dbo.Reservation_Detail
        ADD CONSTRAINT FK_Reservation_Detail_Passenger
        FOREIGN KEY (Passenger_ID) REFERENCES dbo.Passenger (Passenger_ID);
END;

-- 6. Reservation_Detail.Run_ID → Train_Run.Run_ID
IF NOT EXISTS (SELECT 1 FROM sys.foreign_keys WHERE name = N'FK_Reservation_Detail_Train_Run')
BEGIN
    ALTER TABLE dbo.Reservation_Detail
        ADD CONSTRAINT FK_Reservation_Detail_Train_Run
        FOREIGN KEY (Run_ID) REFERENCES dbo.Train_Run (Run_ID);
END;

-- 7. Reservation_Detail.Boarding_Stop_ID → Train_Stop.Stop_ID
IF NOT EXISTS (SELECT 1 FROM sys.foreign_keys WHERE name = N'FK_Reservation_Detail_Boarding_Stop')
BEGIN
    ALTER TABLE dbo.Reservation_Detail
        ADD CONSTRAINT FK_Reservation_Detail_Boarding_Stop
        FOREIGN KEY (Boarding_Stop_ID) REFERENCES dbo.Train_Stop (Stop_ID);
END;

-- 8. Reservation_Detail.Alighting_Stop_ID → Train_Stop.Stop_ID
IF NOT EXISTS (SELECT 1 FROM sys.foreign_keys WHERE name = N'FK_Reservation_Detail_Alighting_Stop')
BEGIN
    ALTER TABLE dbo.Reservation_Detail
        ADD CONSTRAINT FK_Reservation_Detail_Alighting_Stop
        FOREIGN KEY (Alighting_Stop_ID) REFERENCES dbo.Train_Stop (Stop_ID);
END;

-- 9. Ticket.Detail_ID → Reservation_Detail.Detail_ID
IF NOT EXISTS (SELECT 1 FROM sys.foreign_keys WHERE name = N'FK_Ticket_Reservation_Detail')
BEGIN
    ALTER TABLE dbo.Ticket
        ADD CONSTRAINT FK_Ticket_Reservation_Detail
        FOREIGN KEY (Detail_ID) REFERENCES dbo.Reservation_Detail (Detail_ID);
END;

-- 10. Payment.Reservation_ID → Reservation.Reservation_ID
IF NOT EXISTS (SELECT 1 FROM sys.foreign_keys WHERE name = N'FK_Payment_Reservation')
BEGIN
    ALTER TABLE dbo.Payment
        ADD CONSTRAINT FK_Payment_Reservation
        FOREIGN KEY (Reservation_ID) REFERENCES dbo.Reservation (Reservation_ID);
END;

-- 11. Payment_Log.Payment_ID → Payment.Payment_ID
IF NOT EXISTS (SELECT 1 FROM sys.foreign_keys WHERE name = N'FK_Payment_Log_Payment')
BEGIN
    ALTER TABLE dbo.Payment_Log
        ADD CONSTRAINT FK_Payment_Log_Payment
        FOREIGN KEY (Payment_ID) REFERENCES dbo.Payment (Payment_ID);
END;

-- 12. Refund.Payment_ID → Payment.Payment_ID
IF NOT EXISTS (SELECT 1 FROM sys.foreign_keys WHERE name = N'FK_Refund_Payment')
BEGIN
    ALTER TABLE dbo.Refund
        ADD CONSTRAINT FK_Refund_Payment
        FOREIGN KEY (Payment_ID) REFERENCES dbo.Payment (Payment_ID);
END;

-- 13. Refund.Cancellation_Item_ID → Cancellation_Item.Cancellation_Item_ID
IF NOT EXISTS (SELECT 1 FROM sys.foreign_keys WHERE name = N'FK_Refund_Cancellation_Item')
BEGIN
    ALTER TABLE dbo.Refund
        ADD CONSTRAINT FK_Refund_Cancellation_Item
        FOREIGN KEY (Cancellation_Item_ID) REFERENCES dbo.Cancellation_Item (Cancellation_Item_ID);
END;

-- 14. Cancellation.Reservation_ID → Reservation.Reservation_ID
IF NOT EXISTS (SELECT 1 FROM sys.foreign_keys WHERE name = N'FK_Cancellation_Reservation')
BEGIN
    ALTER TABLE dbo.Cancellation
        ADD CONSTRAINT FK_Cancellation_Reservation
        FOREIGN KEY (Reservation_ID) REFERENCES dbo.Reservation (Reservation_ID);
END;

-- 15. Cancellation_Item.Cancellation_ID → Cancellation.Cancellation_ID
IF NOT EXISTS (SELECT 1 FROM sys.foreign_keys WHERE name = N'FK_Cancellation_Item_Cancellation')
BEGIN
    ALTER TABLE dbo.Cancellation_Item
        ADD CONSTRAINT FK_Cancellation_Item_Cancellation
        FOREIGN KEY (Cancellation_ID) REFERENCES dbo.Cancellation (Cancellation_ID);
END;

-- 16. Cancellation_Item.Detail_ID → Reservation_Detail.Detail_ID
IF NOT EXISTS (SELECT 1 FROM sys.foreign_keys WHERE name = N'FK_Cancellation_Item_Reservation_Detail')
BEGIN
    ALTER TABLE dbo.Cancellation_Item
        ADD CONSTRAINT FK_Cancellation_Item_Reservation_Detail
        FOREIGN KEY (Detail_ID) REFERENCES dbo.Reservation_Detail (Detail_ID);
END;

-- 17. Train_Stop.Run_ID → Train_Run.Run_ID
IF NOT EXISTS (SELECT 1 FROM sys.foreign_keys WHERE name = N'FK_Train_Stop_Train_Run')
BEGIN
    ALTER TABLE dbo.Train_Stop
        ADD CONSTRAINT FK_Train_Stop_Train_Run
        FOREIGN KEY (Run_ID) REFERENCES dbo.Train_Run (Run_ID);
END;

-- 18. Train_Stop.Station_ID → Station.Station_ID
IF NOT EXISTS (SELECT 1 FROM sys.foreign_keys WHERE name = N'FK_Train_Stop_Station')
BEGIN
    ALTER TABLE dbo.Train_Stop
        ADD CONSTRAINT FK_Train_Stop_Station
        FOREIGN KEY (Station_ID) REFERENCES dbo.Station (Station_ID);
END;

-- 19. Seat.Run_ID → Train_Run.Run_ID
IF NOT EXISTS (SELECT 1 FROM sys.foreign_keys WHERE name = N'FK_Seat_Train_Run')
BEGIN
    ALTER TABLE dbo.Seat
        ADD CONSTRAINT FK_Seat_Train_Run
        FOREIGN KEY (Run_ID) REFERENCES dbo.Train_Run (Run_ID);
END;

-- 20. Seat_Assignment.Detail_ID → Reservation_Detail.Detail_ID
IF NOT EXISTS (SELECT 1 FROM sys.foreign_keys WHERE name = N'FK_Seat_Assignment_Reservation_Detail')
BEGIN
    ALTER TABLE dbo.Seat_Assignment
        ADD CONSTRAINT FK_Seat_Assignment_Reservation_Detail
        FOREIGN KEY (Detail_ID) REFERENCES dbo.Reservation_Detail (Detail_ID);
END;

-- 21. Seat_Assignment.Seat_ID → Seat.Seat_ID
IF NOT EXISTS (SELECT 1 FROM sys.foreign_keys WHERE name = N'FK_Seat_Assignment_Seat')
BEGIN
    ALTER TABLE dbo.Seat_Assignment
        ADD CONSTRAINT FK_Seat_Assignment_Seat
        FOREIGN KEY (Seat_ID) REFERENCES dbo.Seat (Seat_ID);
END;
GO

PRINT N'01_create_tables.sql 執行完成：全部 16 張資料表、2 個篩選唯一索引與 21 條外鍵皆已就緒。';
GO
