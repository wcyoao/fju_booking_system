/* ==========================================================================
   檔案名稱：03_queries.sql
   專案名稱：高鐵（THSR）訂票系統
   目標環境：Microsoft SQL Server / Azure SQL Database (T-SQL)
   功能說明：
     涵蓋老師專題規格書要求的全部 SQL 操作，並完全貼合高鐵分段售票情境：
       A. CRUD 基本操作（INSERT、SELECT、UPDATE × 2、DELETE）
       B. 多表 JOIN 查詢（共 5 個，每個皆連接 3～5 張資料表，含核心「剩餘座位查詢」）
       C. 聚合函數查詢（涵蓋 COUNT、SUM、AVG、MAX、MIN 共 5 種）
       D. GROUP BY 分組統計與 HAVING 篩選（共 3 個，其中 2 個含 HAVING）
     所有寫入／修改／刪除語法皆設計為「可重複執行」，第二次執行不會報錯。
   ========================================================================== */

SET NOCOUNT ON;
GO


/* ==========================================================================
   A. CRUD 基本操作（INSERT、SELECT、UPDATE、DELETE）
   ========================================================================== */

/* --------------------------------------------------------------------------
   【查詢 A1 - INSERT】要回答／執行的問題：
   會員 user01（陳冠宇）想在自己的常用乘客名單中，新增一位同行敬老乘客「陳阿公」（身分證字號 Z199999999）。
   （加上 IF NOT EXISTS 檢查，避免重複執行此腳本時違反 UNIQUE(Users_ID, ID_Number) 限制而報錯。）
   -------------------------------------------------------------------------- */
DECLARE @User01_ID INT;
SELECT @User01_ID = Users_ID FROM dbo.Users WHERE Account = N'user01';

IF NOT EXISTS (
    SELECT 1
    FROM dbo.Passenger
    WHERE Users_ID = @User01_ID
      AND ID_Number = 'Z199999999'
)
BEGIN
    INSERT INTO dbo.Passenger (Users_ID, Name, ID_Number, Phone, Passenger_Type)
    VALUES (@User01_ID, N'陳阿公', 'Z199999999', '0911-888-999', 'SENIOR');
END;
GO
/* 【白話文運作原理 - A1】
   1. 先去 Users 會員表找出帳號為 N'user01' 的會員編號（Users_ID），存進變數 @User01_ID。
   2. 用 IF NOT EXISTS 先檢查這位會員名下是不是已經有身分證 'Z199999999' 的乘客；如果還沒有，
      才用 INSERT INTO 把「陳阿公」寫進 Passenger 表，票種設為 'SENIOR'（敬老票）。 */


/* --------------------------------------------------------------------------
   【查詢 A2 - SELECT】要回答的問題：
   查詢會員 user01 名下目前維護的所有常用乘客名單（顯示乘客編號、姓名、身分證字號、電話與票種）。
   -------------------------------------------------------------------------- */
SELECT
    p.Passenger_ID,
    p.Name           AS Passenger_Name,
    p.ID_Number,
    p.Phone,
    p.Passenger_Type
FROM dbo.Passenger AS p
INNER JOIN dbo.Users AS u
    ON u.Users_ID = p.Users_ID
WHERE u.Account = N'user01'
ORDER BY p.Passenger_ID;
GO
/* 【白話文運作原理 - A2】
   從 Passenger 乘客表出發，透過 Users_ID 對照 Users 會員表，只挑出帳號是 N'user01' 的那幾列，
   並照乘客編號由小到大排好。剛才 A1 新增的「陳阿公」就會出現在結果最後一筆。 */


/* --------------------------------------------------------------------------
   【查詢 A3a - UPDATE（修改資料）】要回答／執行的問題：
   「陳阿公」換了新手機號碼，請把會員 user01 名下身分證為 Z199999999 的乘客電話更新為 '0922-777-666'。
   -------------------------------------------------------------------------- */
UPDATE p
SET p.Phone = '0922-777-666'
FROM dbo.Passenger AS p
INNER JOIN dbo.Users AS u
    ON u.Users_ID = p.Users_ID
WHERE u.Account = N'user01'
  AND p.ID_Number = 'Z199999999';

-- 查詢確認電話已更新
SELECT Passenger_ID, Name, ID_Number, Phone, Passenger_Type
FROM dbo.Passenger
WHERE ID_Number = 'Z199999999';
GO
/* 【白話文運作原理 - A3a】
   UPDATE ... SET 就是「改欄位的值」。這裡一定要加 WHERE 指定「是 user01 名下、而且身分證是 Z199999999 的那個人」，
   否則沒寫 WHERE 的話，全系統所有乘客的電話都會被改成同一支號碼！ */


/* --------------------------------------------------------------------------
   【查詢 A3b - UPDATE（高鐵業務情境：清理逾期未付款訂位）】要回答／執行的問題：
   高鐵規定訂位後 15 分鐘內未付款即失效。請找出目前狀態仍是 'PENDING'、但付款截止時間（Expire_Time）
   已經小於現在時間的所有逾期訂位，將訂位狀態改為 'EXPIRED'，並同步把暫留（HELD）的座位改為 'RELEASED' 釋放出來。
   -------------------------------------------------------------------------- */
BEGIN TRANSACTION;

-- 用資料表變數記下這次被判定逾期的訂位編號，方便同步釋放座位與寫入日誌
DECLARE @ExpiredReservations TABLE (
    Reservation_ID INT PRIMARY KEY
);

UPDATE dbo.Reservation
SET Reservation_Status = 'EXPIRED'
OUTPUT inserted.Reservation_ID INTO @ExpiredReservations (Reservation_ID)
WHERE Reservation_Status = 'PENDING'
  AND Expire_Time < SYSDATETIME();

-- 同步將這些逾期訂位底下的暫留座位（HELD）釋放（RELEASED），讓其他乘客可以訂
UPDATE sa
SET sa.Assignment_Status = 'RELEASED',
    sa.Released_At       = SYSDATETIME()
FROM dbo.Seat_Assignment AS sa
INNER JOIN dbo.Reservation_Detail AS rd
    ON rd.Detail_ID = sa.Detail_ID
INNER JOIN @ExpiredReservations AS er
    ON er.Reservation_ID = rd.Reservation_ID
WHERE sa.Assignment_Status = 'HELD';

-- 若尚未建立自動寫入日誌的 Trigger，則補寫 Reservation_Log 狀態異動紀錄
IF OBJECT_ID(N'dbo.trg_Reservation_StatusLog', N'TR') IS NULL
BEGIN
    INSERT INTO dbo.Reservation_Log (Reservation_ID, Old_Status, New_Status, Changed_At, Change_Reason)
    SELECT
        er.Reservation_ID,
        'PENDING',
        'EXPIRED',
        SYSDATETIME(),
        N'批次巡檢：超過 15 分鐘未付款，自動改為 EXPIRED 並釋放座位'
    FROM @ExpiredReservations AS er;
END;

SELECT COUNT(*) AS Newly_Expired_Reservation_Count FROM @ExpiredReservations;

COMMIT TRANSACTION;
GO
/* 【白話文運作原理 - A3b】
   1. 系統去翻 Reservation 訂位表，找出「狀態還掛著 PENDING（待付款），可是截止時間 Expire_Time 已經過了現在時間」的訂單。
   2. 用 OUTPUT 把這批被改成 'EXPIRED' 的訂單編號抄到一張臨時小紙條（@ExpiredReservations）。
   3. 照著這張小紙條去 Seat_Assignment 把原本鎖住的椅子（'HELD'）改成已釋放（'RELEASED'），並記下紀錄。
      整個過程包在 TRANSACTION 裡，確保「改訂單狀態」跟「放掉椅子」一定同時成功。 */


/* --------------------------------------------------------------------------
   【查詢 A4 - DELETE】要回答／執行的問題：
   刪除剛才新增的測試乘客「陳阿公」（Z199999999），但前提是「他沒有任何訂位明細紀錄」，
   同時順便列出目前系統中還有哪些「從未訂過任何車票」的乘客。
   -------------------------------------------------------------------------- */
-- 先查看目前系統中「完全沒有任何訂位明細」的乘客有哪些（包含種子資料預留的 5 位與剛新增的陳阿公）
SELECT
    p.Passenger_ID,
    p.Name,
    p.ID_Number,
    p.Passenger_Type
FROM dbo.Passenger AS p
WHERE NOT EXISTS (
    SELECT 1
    FROM dbo.Reservation_Detail AS rd
    WHERE rd.Passenger_ID = p.Passenger_ID
);

-- 刪除沒有任何訂位紀錄的測試乘客（以 Z199999999 為例，確保重跑此腳本時種子資料筆數維持穩定）
DELETE p
FROM dbo.Passenger AS p
WHERE p.ID_Number = 'Z199999999'
  AND NOT EXISTS (
      SELECT 1
      FROM dbo.Reservation_Detail AS rd
      WHERE rd.Passenger_ID = p.Passenger_ID
  );
GO
/* 【白話文運作原理 - A4】
   如果某位乘客已經買過票（在 Reservation_Detail 有資料指著他），外鍵警衛絕對不會准你刪掉他。
   所以我們用 NOT EXISTS 先去 Reservation_Detail 檢查：「確定這個人名下連一張票都沒有」，才安全執行 DELETE。 */


/* ==========================================================================
   B. JOIN 多表查詢（共 5 個，每個皆連接 3 張表以上）
   ========================================================================== */

/* --------------------------------------------------------------------------
   【查詢 B1 - 5 表連接查詢】要回答的問題：
   查詢「明天」從「台北」搭到「左營」的所有可搭乘車次（SCHEDULED），
   列出車次號碼、發車日期、台北發車時間、左營到站時間、行車分鐘數、停靠站距與成人標準票價。
   （連接：Train_Run + Train_Stop 兩次 + Station 兩次，並限制上車站序 < 下車站序。）
   -------------------------------------------------------------------------- */
DECLARE @SearchDate DATE = DATEADD(DAY, 1, CAST(SYSDATETIME() AS DATE));

SELECT
    tr.Run_ID,
    tr.Train_No,
    tr.Travel_Date,
    st_board.Station_Name                                           AS Boarding_Station,
    ts_board.Stop_Sequence                                          AS Boarding_Seq,
    ts_board.Departure_Time                                         AS Departure_Time,
    st_alight.Station_Name                                          AS Alighting_Station,
    ts_alight.Stop_Sequence                                         AS Alighting_Seq,
    ts_alight.Arrival_Time                                          AS Arrival_Time,
    DATEDIFF(MINUTE, ts_board.Departure_Time, ts_alight.Arrival_Time) AS Travel_Minutes,
    (ts_alight.Stop_Sequence - ts_board.Stop_Sequence) * 100        AS Adult_Demo_Fare
FROM dbo.Train_Run AS tr
-- 第一次 JOIN Train_Stop 與 Station：找出「上車站（台北）」的停靠資訊
INNER JOIN dbo.Train_Stop AS ts_board
    ON ts_board.Run_ID = tr.Run_ID
INNER JOIN dbo.Station AS st_board
    ON st_board.Station_ID = ts_board.Station_ID
-- 第二次 JOIN Train_Stop 與 Station：找出同一班車「下車站（左營）」的停靠資訊
INNER JOIN dbo.Train_Stop AS ts_alight
    ON ts_alight.Run_ID = tr.Run_ID
INNER JOIN dbo.Station AS st_alight
    ON st_alight.Station_ID = ts_alight.Station_ID
WHERE tr.Travel_Date = @SearchDate
  AND tr.Run_Status = 'SCHEDULED'
  AND st_board.Station_Name = N'台北'
  AND st_alight.Station_Name = N'左營'
  AND ts_board.Stop_Sequence < ts_alight.Stop_Sequence
ORDER BY ts_board.Departure_Time;
GO
/* 【白話文運作原理 - B1】
   1. 一班車會停很多站，北上車也會同時經過「台北」跟「左營」，但方向相反！
   2. 所以我們對同一班車（Train_Run）去翻兩次停靠站表（Train_Stop）：
      第一次翻出「台北站是第幾站（ts_board）」、第二次翻出「左營站是第幾站（ts_alight）」。
   3. 最關鍵的一行是 ts_board.Stop_Sequence < ts_alight.Stop_Sequence：要求「台北的站序必須小於左營的站序」，
      這樣就會精準留下「南下車（先到台北、再到左營）」，把反方向的北上車自動過濾掉！ */


/* --------------------------------------------------------------------------
   【查詢 B2 - 7 表連接查詢】要回答的問題：
   查詢會員 user01（陳冠宇）最近 15 筆訂位與所有同行乘客明細，顯示訂位編號、訂位時間、訂位狀態、
   車次、乘車日期、起站、迄站、乘客姓名、乘客票種與單張票價。
   （核心表：Users, Reservation, Reservation_Detail, Passenger，並串接班次與起訖站名。）
   -------------------------------------------------------------------------- */
SELECT TOP (15)
    r.Reservation_ID,
    u.Account,
    u.Name                  AS Member_Name,
    r.Reservation_Time,
    r.Reservation_Status,
    r.Total_Amount,
    tr.Train_No,
    tr.Travel_Date,
    st_b.Station_Name       AS From_Station,
    st_a.Station_Name       AS To_Station,
    p.Name                  AS Passenger_Name,
    p.Passenger_Type,
    rd.Fare,
    rd.Detail_Status
FROM dbo.Users AS u
INNER JOIN dbo.Reservation AS r
    ON r.Users_ID = u.Users_ID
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
WHERE u.Account = N'user01'
ORDER BY r.Reservation_Time DESC, rd.Detail_ID ASC;
GO
/* 【白話文運作原理 - B2】
   這就像高鐵 App 裡的「我的訂單明細」畫面：
   從會員（Users）一路順著外鍵串到訂單主檔（Reservation）→ 每張票的明細（Reservation_Detail）→ 搭車乘客（Passenger），
   再把車次號碼與上下車站的中文站名接上來，最後用 TOP (15) 搭配 ORDER BY Reservation_Time DESC 取出最新的 15 筆明細。 */


/* --------------------------------------------------------------------------
   【查詢 B3 - LEFT JOIN 座位使用狀況查詢】要回答的問題：
   查詢「明天南下 0101 車次」全部 80 個座位目前的使用狀況：
   哪些座位目前是空位？哪些座位有人坐？各是從哪一站坐到哪一站？（可清楚看到同一座位分段賣給兩位乘客！）
   （連接：Seat LEFT JOIN Seat_Assignment LEFT JOIN Reservation_Detail 及起訖站。）
   -------------------------------------------------------------------------- */
DECLARE @TargetRunID_B3 INT;
SELECT @TargetRunID_B3 = Run_ID
FROM dbo.Train_Run
WHERE Train_No = '0101'
  AND Travel_Date = DATEADD(DAY, 1, CAST(SYSDATETIME() AS DATE));

SELECT
    s.Seat_ID,
    s.Car_No,
    s.Seat_No,
    s.Seat_Class,
    ISNULL(sa.Assignment_Status, 'AVAILABLE') AS Current_Seat_Status,
    rd.Detail_ID,
    rd.Boarding_Sequence,
    st_b.Station_Name                         AS Boarding_Station,
    rd.Alighting_Sequence,
    st_a.Station_Name                         AS Alighting_Station
FROM dbo.Seat AS s
-- 注意：過濾有效佔用（HELD / CONFIRMED）必須寫在 LEFT JOIN 的 ON 條件裡，不能寫在 WHERE！
LEFT JOIN dbo.Seat_Assignment AS sa
    ON sa.Seat_ID = s.Seat_ID
   AND sa.Assignment_Status IN ('HELD', 'CONFIRMED')
LEFT JOIN dbo.Reservation_Detail AS rd
    ON rd.Detail_ID = sa.Detail_ID
LEFT JOIN dbo.Train_Stop AS ts_b
    ON ts_b.Stop_ID = rd.Boarding_Stop_ID
LEFT JOIN dbo.Station AS st_b
    ON st_b.Station_ID = ts_b.Station_ID
LEFT JOIN dbo.Train_Stop AS ts_a
    ON ts_a.Stop_ID = rd.Alighting_Stop_ID
LEFT JOIN dbo.Station AS st_a
    ON st_a.Station_ID = ts_a.Station_ID
WHERE s.Run_ID = @TargetRunID_B3
ORDER BY s.Car_No, s.Seat_No, rd.Boarding_Sequence;
GO
/* 【白話文運作原理 - B3（口試重點！）】
   1. 為什麼要用 LEFT JOIN 而不是 INNER JOIN？
      因為我們想列出「全部 80 張椅子，包含沒人訂的空位」。如果用 INNER JOIN，沒人訂的空位在 Seat_Assignment 找不到配對，
      就會整筆消失！用 LEFT JOIN 則會保留左邊（Seat）全部椅子，沒人坐的欄位顯示 NULL（我們用 ISNULL 轉成 'AVAILABLE'）。
   2. 為什麼 sa.Assignment_Status IN ('HELD', 'CONFIRMED') 一定要寫在 ON 後面，不能寫在最下面的 WHERE？
      如果寫在 WHERE，空位因為 Assignment_Status 是 NULL，在 WHERE 檢查時會被踢掉，LEFT JOIN 就破功變回 INNER JOIN 了！
   3. 觀察查詢結果（例如第 1 車 4C 等座位）：你會看到同一個 Seat_ID 出現兩列，一列是「台北→台中」，下一列是「台中→左營」，
      這就是高鐵「同一座位分段賣給兩位乘客」的實際畫面！ */


/* --------------------------------------------------------------------------
   【查詢 B4 - 6 表連接退款明細查詢】要回答的問題：
   查詢系統中最近 20 筆退票與退款明細，列出退款編號、會員姓名、訂位編號、原票價、退票手續費、
   實際退還金額、原付款方式、退款狀態與退款交易編號。
   （連接：Refund, Cancellation_Item, Cancellation, Reservation, Users, Reservation_Detail, Payment。）
   -------------------------------------------------------------------------- */
SELECT TOP (20)
    rf.Refund_ID,
    r.Reservation_ID,
    u.Account,
    u.Name                   AS Member_Name,
    c.Cancellation_Time,
    c.Cancellation_Reason,
    rd.Fare                  AS Original_Fare,
    ci.Cancellation_Fee,
    rf.Refund_Amount,
    pay.Payment_Method,
    rf.Refund_Status,
    rf.Refund_Transaction_No,
    rf.Refund_Time
FROM dbo.Refund AS rf
INNER JOIN dbo.Cancellation_Item AS ci
    ON ci.Cancellation_Item_ID = rf.Cancellation_Item_ID
INNER JOIN dbo.Cancellation AS c
    ON c.Cancellation_ID = ci.Cancellation_ID
INNER JOIN dbo.Reservation AS r
    ON r.Reservation_ID = c.Reservation_ID
INNER JOIN dbo.Users AS u
    ON u.Users_ID = r.Users_ID
INNER JOIN dbo.Reservation_Detail AS rd
    ON rd.Detail_ID = ci.Detail_ID
INNER JOIN dbo.Payment AS pay
    ON pay.Payment_ID = rf.Payment_ID
ORDER BY c.Cancellation_Time DESC, rf.Refund_ID DESC;
GO
/* 【白話文運作原理 - B4】
   退款紀錄（Refund）本身只記了「退多少錢」，但財務對帳時需要知道「是退哪一張票、扣多少手續費、退給哪位會員、退回哪種付款管道」。
   因此從 Refund 出發，往左串接退票明細（Cancellation_Item）→ 退票申請單（Cancellation）→ 訂位主檔（Reservation）→ 會員（Users），
   同時對照原車票明細（Reservation_Detail）與原付款紀錄（Payment），就能拼出完整的財務退款報表。 */


/* --------------------------------------------------------------------------
   【查詢 B5 - 系統最核心查詢：剩餘座位查詢（區間不重疊）】要回答的問題：
   給定班次（明天南下 0101 車次）、上車站序（@WantBoardSeq = 2 台北）、下車站序（@WantAlightSeq = 4 台中），
   找出這段區間內「沒有任何重疊有效分配（HELD 或 CONFIRMED）」的所有可售剩餘座位！
   （提示：你也可以把 @WantBoardSeq 改成 1 南港、@WantAlightSeq 改成 2 台北再跑一次，觀察剩餘座位數大增！）
   -------------------------------------------------------------------------- */
DECLARE @TargetRunID_B5 INT;
DECLARE @WantBoardSeq   INT = 2; -- 上車站序：2（台北）
DECLARE @WantAlightSeq  INT = 4; -- 下車站序：4（台中）

SELECT @TargetRunID_B5 = Run_ID
FROM dbo.Train_Run
WHERE Train_No = '0101'
  AND Travel_Date = DATEADD(DAY, 1, CAST(SYSDATETIME() AS DATE));

SELECT
    tr.Train_No,
    tr.Travel_Date,
    st_b.Station_Name AS Want_Boarding_Station,
    st_a.Station_Name AS Want_Alighting_Station,
    s.Seat_ID,
    s.Car_No,
    s.Seat_No,
    s.Seat_Class
FROM dbo.Seat AS s
INNER JOIN dbo.Train_Run AS tr
    ON tr.Run_ID = s.Run_ID
INNER JOIN dbo.Train_Stop AS ts_b
    ON ts_b.Run_ID = tr.Run_ID
   AND ts_b.Stop_Sequence = @WantBoardSeq
INNER JOIN dbo.Station AS st_b
    ON st_b.Station_ID = ts_b.Station_ID
INNER JOIN dbo.Train_Stop AS ts_a
    ON ts_a.Run_ID = tr.Run_ID
   AND ts_a.Stop_Sequence = @WantAlightSeq
INNER JOIN dbo.Station AS st_a
    ON st_a.Station_ID = ts_a.Station_ID
WHERE s.Run_ID = @TargetRunID_B5
  AND @WantBoardSeq < @WantAlightSeq
  AND NOT EXISTS (
      -- 檢查這張椅子（s.Seat_ID）是否存在任何一筆「正在佔用（HELD / CONFIRMED）且區間重疊」的紀錄
      SELECT 1
      FROM dbo.Seat_Assignment AS sa
      INNER JOIN dbo.Reservation_Detail AS rd
          ON rd.Detail_ID = sa.Detail_ID
      WHERE sa.Seat_ID = s.Seat_ID
        AND sa.Assignment_Status IN ('HELD', 'CONFIRMED')
        AND @WantBoardSeq < rd.Alighting_Sequence
        AND rd.Boarding_Sequence < @WantAlightSeq
  )
ORDER BY s.Car_No, s.Seat_No;
GO
/* 【白話文運作原理 - B5（全系統最核心、口試必問！）】
   1. 我們先把這班車全部 80 張椅子（Seat）拿出來，一併接上車次與你想搭的起訖站名（確保上車站序 < 下車站序）。
   2. 接著對每一張椅子做 NOT EXISTS（「不存在衝突」）檢查：
      去翻這張椅子的配位表（Seat_Assignment）與行程明細（Reservation_Detail），看有沒有符合以下 3 個條件的紀錄：
        (a) 狀態是 'HELD'（15 分鐘保留中）或 'CONFIRMED'（已付款確認）——如果是 'RELEASED'（已退票或已逾期）就忽略不算！
        (b) 我想上車的站序 (@WantBoardSeq) < 對方下車的站序 (rd.Alighting_Sequence)
        (c) 對方上車的站序 (rd.Boarding_Sequence) < 我想下車的站序 (@WantAlightSeq)
   3. 只要同時滿足 (b) 和 (c)，就代表我們兩個在車上會有一段路撞在一起（重疊）。
      舉例：我想買「台北(2) → 台中(4)」，
      - 如果對方買「台中(4) → 左營(5)」：檢查 (c)「對方上車 4 < 我下車 4」不成立 → 沒重疊！這張椅子可以賣給我！
      - 如果對方買「板橋(3) → 左營(5)」：檢查 (b)「2 < 5」成立、且 (c)「3 < 4」也成立 → 重疊！NOT EXISTS 會把這張椅子排除！
   4. 為什麼用 NOT EXISTS 最好？因為一張椅子可能同時有好幾筆歷史退票或前後段配位，用 NOT EXISTS 只要一發現有衝突就立刻淘汰，
      不會像一般 JOIN 那樣害同一張空位重複出現好幾次，之後加上 Index 後速度也最快！ */


/* ==========================================================================
   C. 聚合函數查詢（涵蓋 COUNT、SUM、AVG、MAX、MIN 共 5 種）
   ========================================================================== */

/* --------------------------------------------------------------------------
   【查詢 C1 - COUNT】要回答的問題：
   統計「未來 3 天內」每一個班次目前共有幾筆有效訂位單（Reservation 數）與幾位有效搭車乘客（明細數）？
   （使用 LEFT JOIN 確保即使某班次 0 人訂位也能顯示為 0。）
   -------------------------------------------------------------------------- */
SELECT
    tr.Run_ID,
    tr.Travel_Date,
    tr.Train_No,
    tr.Run_Status,
    COUNT(DISTINCT r.Reservation_ID) AS Active_Reservation_Count,
    COUNT(r.Reservation_ID)          AS Active_Passenger_Count
FROM dbo.Train_Run AS tr
LEFT JOIN dbo.Reservation_Detail AS rd
    ON rd.Run_ID = tr.Run_ID
   AND rd.Detail_Status = 'ACTIVE'
LEFT JOIN dbo.Reservation AS r
    ON r.Reservation_ID = rd.Reservation_ID
   AND r.Reservation_Status IN ('PENDING', 'PAID')
WHERE tr.Travel_Date BETWEEN CAST(SYSDATETIME() AS DATE)
                         AND DATEADD(DAY, 2, CAST(SYSDATETIME() AS DATE))
GROUP BY tr.Run_ID, tr.Travel_Date, tr.Train_No, tr.Run_Status
ORDER BY tr.Travel_Date, tr.Train_No;
GO
/* 【白話文運作原理 - C1】
   1. 用兩層 LEFT JOIN 從班次（Train_Run）連到有效明細（Detail_Status = 'ACTIVE'），再連到有效訂單（PENDING 或 PAID）。
      如果不符合條件，r.Reservation_ID 就會是 NULL，而 COUNT() 天生會自動跳過 NULL 不算（0 人訂位的班次就會漂亮顯示 0）。
   2. 每一筆有效乘客明細都會對到一筆訂單，所以 COUNT(r.Reservation_ID) 就是「有效搭車人次」；
      加上 DISTINCT 的 COUNT(DISTINCT r.Reservation_ID) 則把同一筆雙人訂單只算 1 次，算出「有效訂單筆數」。 */


/* --------------------------------------------------------------------------
   【查詢 C2 - SUM】要回答的問題：
   統計各月份的實際金流總營收與成功交易筆數（只計算 Payment_Status = 'SUCCESS' 的付款紀錄）。
   -------------------------------------------------------------------------- */
SELECT
    YEAR(p.Payment_Time)  AS Revenue_Year,
    MONTH(p.Payment_Time) AS Revenue_Month,
    COUNT(p.Payment_ID)   AS Success_Payment_Count,
    SUM(p.Payment_Amount) AS Monthly_Total_Revenue
FROM dbo.Payment AS p
WHERE p.Payment_Status = 'SUCCESS'
  AND p.Payment_Time IS NOT NULL
GROUP BY YEAR(p.Payment_Time), MONTH(p.Payment_Time)
ORDER BY Revenue_Year, Revenue_Month;
GO
/* 【白話文運作原理 - C2】
   先用 WHERE 只留下真正扣款成功（Payment_Status = 'SUCCESS'）的付款紀錄（排除失敗、待轉帳與已全額退款），
   再依照付款時間的「年份 + 月份」分組，用 SUM(p.Payment_Amount) 把每個月收到的錢加總起來，做出財務月營收報表。 */


/* --------------------------------------------------------------------------
   【查詢 C3 - AVG】要回答的問題：
   計算各種乘客票種（成人 ADULT、孩童 CHILD、敬老 SENIOR、愛心 DISABLED）的有效車票平均票價與張數。
   -------------------------------------------------------------------------- */
SELECT
    p.Passenger_Type,
    COUNT(rd.Detail_ID)                                    AS Ticket_Count,
    CAST(AVG(CAST(rd.Fare AS DECIMAL(10, 2))) AS DECIMAL(10, 2)) AS Average_Fare
FROM dbo.Reservation_Detail AS rd
INNER JOIN dbo.Passenger AS p
    ON p.Passenger_ID = rd.Passenger_ID
WHERE rd.Detail_Status = 'ACTIVE'
GROUP BY p.Passenger_Type
ORDER BY Average_Fare DESC;
GO
/* 【白話文運作原理 - C3】
   AVG() 用來算平均值。在 SQL Server（T-SQL）有一個很重要的細節：因為 Fare 是整數（INT），如果直接寫 AVG(rd.Fare)，
   SQL Server 會把小數點後面無條件捨去！所以我們先用 CAST(rd.Fare AS DECIMAL(10, 2)) 轉成有兩位小數的數字再算平均，
   就能清楚看到成人票（係數 1.0）的平均票價大約是優待票（係數 0.5）的兩倍。 */


/* --------------------------------------------------------------------------
   【查詢 C4 - MAX / MIN】要回答的問題：
   查詢全系統所有有效訂位明細中，各車廂等級（標準車廂 STANDARD vs 商務車廂 BUSINESS）
   售出的最高票價（MAX）、最低票價（MIN）與平均票價（AVG）。
   -------------------------------------------------------------------------- */
SELECT
    s.Seat_Class,
    COUNT(rd.Detail_ID)                                    AS Sold_Detail_Count,
    MAX(rd.Fare)                                           AS Max_Fare,
    MIN(rd.Fare)                                           AS Min_Fare,
    CAST(AVG(CAST(rd.Fare AS DECIMAL(10, 2))) AS DECIMAL(10, 2)) AS Avg_Fare
FROM dbo.Reservation_Detail AS rd
INNER JOIN dbo.Seat_Assignment AS sa
    ON sa.Detail_ID = rd.Detail_ID
   AND sa.Assignment_Status IN ('HELD', 'CONFIRMED')
INNER JOIN dbo.Seat AS s
    ON s.Seat_ID = sa.Seat_ID
WHERE rd.Detail_Status = 'ACTIVE'
GROUP BY s.Seat_Class
ORDER BY s.Seat_Class;
GO
/* 【白話文運作原理 - C4】
   透過明細串接目前有效配位與座位表，依車廂等級（STANDARD / BUSINESS）分兩組，
   用 MAX(rd.Fare) 找出該車廂賣出最貴的一張票（例如站站停從頭搭到尾 11 站 × 100 = 1,100 元），
   用 MIN(rd.Fare) 找出最便宜的一張票（例如只搭 1 站的優待票 = 50 元）。 */


/* ==========================================================================
   D. GROUP BY 分組與 HAVING 篩選查詢（共 3 個，其中 2 個含 HAVING）
   ========================================================================== */

/* --------------------------------------------------------------------------
   【查詢 D1 - GROUP BY + HAVING】要回答的問題：
   找出目前有效已訂位人數「達到 47 人（含）以上」的熱門高載客率班次，列出班次編號、日期、車次與已訂位人數。
   -------------------------------------------------------------------------- */
SELECT
    tr.Run_ID,
    tr.Travel_Date,
    tr.Train_No,
    COUNT(rd.Detail_ID) AS Booked_Passenger_Count
FROM dbo.Train_Run AS tr
INNER JOIN dbo.Reservation_Detail AS rd
    ON rd.Run_ID = tr.Run_ID
INNER JOIN dbo.Reservation AS r
    ON r.Reservation_ID = rd.Reservation_ID
WHERE r.Reservation_Status IN ('PENDING', 'PAID')
  AND rd.Detail_Status = 'ACTIVE'
GROUP BY tr.Run_ID, tr.Travel_Date, tr.Train_No
HAVING COUNT(rd.Detail_ID) >= 47
ORDER BY Booked_Passenger_Count DESC, tr.Travel_Date, tr.Train_No;
GO
/* 【白話文運作原理 - D1（口試常考：WHERE 跟 HAVING 差在哪？）】
   1. WHERE 是在「分組之前」先過濾每一筆明細（只留有效訂單、有效明細）。
   2. GROUP BY 把同一個班次的明細疊成一組，並用 COUNT() 算出這一組有幾個人。
   3. HAVING 則是在「分組算完人數之後」才做過濾：只把總人數 >= 47 人的熱門班次留住，未滿 47 人的班次整組淘汰！
      （口試口訣：單筆資料條件寫 WHERE，聚合函數像 COUNT/SUM 的條件一定要寫 HAVING！） */


/* --------------------------------------------------------------------------
   【查詢 D2 - GROUP BY + HAVING】要回答的問題：
   統計每位會員累計成功付款的消費總金額，篩選出累計消費「超過 60,000 元」的 VIP 會員名單，
   顯示會員編號、帳號、姓名、成功付款筆數與累計消費總額。
   -------------------------------------------------------------------------- */
SELECT
    u.Users_ID,
    u.Account,
    u.Name                AS Member_Name,
    COUNT(p.Payment_ID)   AS Paid_Order_Count,
    SUM(p.Payment_Amount) AS Total_Spent_Amount
FROM dbo.Users AS u
INNER JOIN dbo.Reservation AS r
    ON r.Users_ID = u.Users_ID
INNER JOIN dbo.Payment AS p
    ON p.Reservation_ID = r.Reservation_ID
WHERE p.Payment_Status = 'SUCCESS'
GROUP BY u.Users_ID, u.Account, u.Name
HAVING SUM(p.Payment_Amount) > 60000
ORDER BY Total_Spent_Amount DESC;
GO
/* 【白話文運作原理 - D2】
   把每位會員所有狀態為 'SUCCESS' 的付款金額用 SUM(p.Payment_Amount) 加總起來；
   因為「累計總額 > 60,000」是加總後才知道的數字，所以用 HAVING SUM(p.Payment_Amount) > 60000 篩出高消費常客（user01~user05）。 */


/* --------------------------------------------------------------------------
   【查詢 D3 - GROUP BY（起訖站熱門區間統計）】要回答的問題：
   統計全系統每一個「起站 → 迄站」區間組合的總搭乘人次、平均票價、最低票價與最高票價，
   並依搭乘人次由高到低排序，找出最熱門的高鐵乘車區間。
   -------------------------------------------------------------------------- */
SELECT
    st_b.Station_Name                                           AS Origin_Station,
    st_a.Station_Name                                           AS Destination_Station,
    COUNT(rd.Detail_ID)                                         AS Trip_Passenger_Count,
    CAST(AVG(CAST(rd.Fare AS DECIMAL(10, 2))) AS DECIMAL(10, 2)) AS Avg_Fare,
    MIN(rd.Fare)                                                AS Min_Fare,
    MAX(rd.Fare)                                                AS Max_Fare
FROM dbo.Reservation_Detail AS rd
INNER JOIN dbo.Train_Stop AS ts_b
    ON ts_b.Stop_ID = rd.Boarding_Stop_ID
INNER JOIN dbo.Station AS st_b
    ON st_b.Station_ID = ts_b.Station_ID
INNER JOIN dbo.Train_Stop AS ts_a
    ON ts_a.Stop_ID = rd.Alighting_Stop_ID
INNER JOIN dbo.Station AS st_a
    ON st_a.Station_ID = ts_a.Station_ID
WHERE rd.Detail_Status = 'ACTIVE'
GROUP BY st_b.Station_Name, st_a.Station_Name
ORDER BY Trip_Passenger_Count DESC, Origin_Station, Destination_Station;
GO
/* 【白話文運作原理 - D3】
   先幫每筆有效車票明細查出它的「上車站中文名」與「下車站中文名」，再用 GROUP BY 把「起站相同、迄站也相同」的票歸成同一組
   （例如所有「台北 → 左營」歸一組、「台北 → 台中」歸一組、「台中 → 左營」歸一組），
   一次算出每個區間有多少人搭以及平均票價（直達快車經過站數少所以票價較低、站站停經過站數多所以票價較高，因此同一組起訖站會有平均與高低差）。 */
