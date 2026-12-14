/* ==========================================================================
   檔案名稱：00_drop_all.sql
   專案名稱：高鐵（THSR）訂票系統
   目標環境：Microsoft SQL Server / Azure SQL Database (T-SQL)
   功能說明：
     依照外鍵（Foreign Key）相依順序，由「最底層子表」往「最上層父表」依序安全刪除全部 16 張資料表。
     使用 DROP TABLE IF EXISTS，因此無論資料表是否存在、執行幾次都不會報錯。
   注意：請先在 SSMS 或 VS Code 連線至你的「開發／測試用」資料庫後再執行。
   ========================================================================== */

SET NOCOUNT ON;
GO

/* --------------------------------------------------------------------------
   第 1 層：最底層的子表（沒有任何其他資料表的外鍵指向它們，可最先刪除）
   - Refund          參照 Payment、Cancellation_Item
   - Payment_Log     參照 Payment
   - Ticket          參照 Reservation_Detail
   - Seat_Assignment 參照 Reservation_Detail、Seat
   - Reservation_Log 參照 Reservation
   -------------------------------------------------------------------------- */
DROP TABLE IF EXISTS dbo.Refund;
DROP TABLE IF EXISTS dbo.Payment_Log;
DROP TABLE IF EXISTS dbo.Ticket;
DROP TABLE IF EXISTS dbo.Seat_Assignment;
DROP TABLE IF EXISTS dbo.Reservation_Log;
GO

/* --------------------------------------------------------------------------
   第 2 層：只被第 1 層參照的資料表（第 1 層刪完後，它們就不再被任何表參照）
   - Cancellation_Item 原本被 Refund 參照；本身參照 Cancellation、Reservation_Detail
   - Payment           原本被 Refund、Payment_Log 參照；本身參照 Reservation
   -------------------------------------------------------------------------- */
DROP TABLE IF EXISTS dbo.Cancellation_Item;
DROP TABLE IF EXISTS dbo.Payment;
GO

/* --------------------------------------------------------------------------
   第 3 層：退票主檔與訂位明細表
   - Cancellation       原本被 Cancellation_Item 參照；本身參照 Reservation
   - Reservation_Detail 原本被 Ticket、Seat_Assignment、Cancellation_Item 參照；
                        本身參照 Reservation、Passenger、Train_Run、Train_Stop
   -------------------------------------------------------------------------- */
DROP TABLE IF EXISTS dbo.Cancellation;
DROP TABLE IF EXISTS dbo.Reservation_Detail;
GO

/* --------------------------------------------------------------------------
   第 4 層：訂位主檔、乘客、座位、班次停靠站
   - Reservation 原本被 Reservation_Log、Payment、Cancellation、Reservation_Detail 參照；本身參照 Users
   - Passenger   原本被 Reservation_Detail 參照；本身參照 Users
   - Seat        原本被 Seat_Assignment 參照；本身參照 Train_Run
   - Train_Stop  原本被 Reservation_Detail（上車站、下車站）參照；本身參照 Train_Run、Station
   -------------------------------------------------------------------------- */
DROP TABLE IF EXISTS dbo.Reservation;
DROP TABLE IF EXISTS dbo.Passenger;
DROP TABLE IF EXISTS dbo.Seat;
DROP TABLE IF EXISTS dbo.Train_Stop;
GO

/* --------------------------------------------------------------------------
   第 5 層：最上層的獨立父表（本身沒有任何外鍵指向其他表，最後刪除）
   - Train_Run 原本被 Reservation_Detail、Seat、Train_Stop 參照
   - Station   原本被 Train_Stop 參照
   - Users     原本被 Reservation、Passenger 參照
   -------------------------------------------------------------------------- */
DROP TABLE IF EXISTS dbo.Train_Run;
DROP TABLE IF EXISTS dbo.Station;
DROP TABLE IF EXISTS dbo.Users;
GO

PRINT N'00_drop_all.sql 執行完成：全部 16 張資料表已依外鍵安全順序刪除。';
GO
