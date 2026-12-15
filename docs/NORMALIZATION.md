# 資料庫正規化分析（Normalization Analysis）

本文件針對「高鐵訂票系統（THSR Booking System）」之 **16 張資料表與 21 條外鍵關聯**，依序說明從未正規化（UNF）演進至 **1NF、2NF、3NF 與 BCNF 檢驗** 的推導過程，並說明本系統為兼顧高鐵區間防超賣查詢效能所保留之 **刻意反正規化（Controlled Denormalization）** 設計。

---

## 1. 未正規化狀態（UNF）與資料異常分析

若將高鐵訂票系統的所有資訊直接合併存放在單一張「訂票總表」中，會出現以下欄位結構：

> **Unnormalized_Booking**(Reservation_ID, Users_ID, User_Account, User_Name, Email, Reservation_Time, Total_Amount, `{Passenger_ID, Passenger_Name, ID_Number, Run_ID, Train_No, Travel_Date, Boarding_Station, Alighting_Station, Car_No, Seat_No, Fare, Ticket_QR_Code}`, `{Payment_ID, Payment_Method, Payment_Amount, Payment_Status}`, `{Cancellation_ID, Cancellation_Fee, Refund_Amount}`)

此設計會引發嚴重的資料庫三大異常：
1. **插入異常（Insertion Anomaly）**：在尚未有乘客訂票前，無法先新增車站（`Station`）、班次（`Train_Run`）、停靠時刻（`Train_Stop`）或座位（`Seat`）資料。
2. **更新異常（Update Anomaly）**：同一位會員的 `Email`、某車站的 `Station_Name` 或某班次的 `Run_Status` 重複出現在多筆訂票紀錄中，修改時極易漏改造成資料不一致。
3. **刪除異常（Deletion Anomaly）**：刪除某筆訂票紀錄時，會連帶遺失該會員、常用乘車人、班次或車站的基本資料。

---

## 2. 第一正規化（1NF — First Normal Form）

**規則**：消除所有重複群（Repeating Groups）與多值屬性，確保每個欄位皆為不可再分割的**原子值（Atomic Values）**，且每張資料表皆具備唯一主鍵（Primary Key）。

**本系統之 1NF 處理方式**：
- 將一筆訂位中「多位乘車人／多張行程明細」拆出為獨立列，形成 `Reservation_Detail`。
- 將一筆訂位可能發生的「多次付款嘗試與日誌」拆分為 `Payment` 與 `Payment_Log`。
- 將一筆訂位「多次狀態異動紀錄」拆分為 `Reservation_Log`。
- 將一筆取消紀錄「部分退票的多張票券明細」拆分為 `Cancellation` 與 `Cancellation_Item`，並將退款獨立為 `Refund`。
- 將每班車沿途「多個停靠站」與「多個座位」拆分為 `Train_Stop` 與 `Seat`。
- 將座位選位與釋放歷程拆分為 `Seat_Assignment`，避免一筆明細中存放多個座位編號。
- 所有 16 張資料表之欄位（如 `Station_Name`、`Car_No`、`Seat_No`、`QR_Code`）皆為單一原子值，**全部符合 1NF**。

---

## 3. 第二正規化（2NF — Second Normal Form）

**規則**：滿足 1NF，且所有非主鍵屬性（Non-key Attributes）必須**完全函數相依（Full Functional Dependency）**於整個主鍵，不得存在**部分函數相依（Partial Dependency）**。

**拆解示範（消除部分相依）**：
假設訂位與明細合併使用複合主鍵 `(Reservation_ID, Detail_ID)`，或班次與停靠站合併使用 `(Run_ID, Station_ID)`：
- `Reservation_ID → Reservation_Time, Reservation_Status, Users_ID`（只相依於主鍵的一部分 `Reservation_ID`）
- `Run_ID → Train_No, Travel_Date, Car_Count`（只相依於 `Run_ID`）
- `Station_ID → Station_Name, Station_Code, City`（只相依於 `Station_ID`）

**本系統之 2NF 結果**：
- 已將上述實體各自獨立為 `Reservation`、`Reservation_Detail`、`Train_Run`、`Station`、`Train_Stop` 等資料表。
- 全系統 **16 張資料表皆採用單一屬性代理主鍵（Single-Attribute Surrogate PK）**（如 `Users_ID`、`Run_ID`、`Stop_ID`、`Detail_ID`、`Assignment_ID` 等）。
- 在單一屬性主鍵下，所有非主鍵屬性必然完全函數相依於整個主鍵，**天然不存在部分函數相依**，故 **16 張資料表全數滿足 2NF**。

---

## 4. 第三正規化（3NF — Third Normal Form）與 BCNF 檢驗

**規則**：
- **3NF**：滿足 2NF，且所有非主鍵屬性之間不得存在**遞移函數相依（Transitive Dependency）**（即不可出現 `PK → A → B`，其中 `A` 非候選鍵）。
- **BCNF**：每一個非平凡函數相依 `X → Y` 的決定因子 `X` 都必須是超鍵（Superkey）。

### 4.1 透過拆表消除的主要遞移相依

| 原先可能存在之遞移相依 | 拆解方式（消除遞移相依後） |
| :--- | :--- |
| `Reservation_ID → Users_ID → (Account, Password, Name, Email, Phone)` | 獨立出 `Users`，`Reservation` 僅保留外鍵 `Users_ID` |
| `Detail_ID → Passenger_ID → (Name, ID_Number, Phone, Passenger_Type)` | 獨立出 `Passenger`，`Reservation_Detail` 僅保留外鍵 `Passenger_ID` |
| `Stop_ID → Station_ID → (Station_Name, Station_Code, City)` | 獨立出 `Station`，`Train_Stop` 僅保留外鍵 `Station_ID` |
| `Stop_ID → Run_ID → (Train_No, Travel_Date, Run_Status, Car_Count)` | 獨立出 `Train_Run`，`Train_Stop` 僅保留外鍵 `Run_ID` |
| `Assignment_ID → Seat_ID → (Car_No, Seat_No, Seat_Class)` | 獨立出 `Seat`，`Seat_Assignment` 僅保留外鍵 `Seat_ID` |
| `Cancellation_Item_ID → Cancellation_ID → (Cancellation_Time, Cancellation_Reason)` | 拆出 `Cancellation` 與 `Cancellation_Item`，僅保留外鍵 `Cancellation_ID` |
| `Payment_Log_ID → Payment_ID → (Payment_Method, Payment_Amount, Transaction_No)` | 獨立出 `Payment_Log`，僅保留外鍵 `Payment_ID` |
| `Refund_ID → Payment_ID / Cancellation_Item_ID → ...` | 獨立出 `Refund`，僅以雙外鍵關聯原付款與取消明細 |

---

## 5. 全系統 16 張資料表函數相依（FD）與正規化檢核總表

| # | 資料表 | 主鍵 (PK) | 候選鍵 / 業務唯一鍵 (Candidate Keys) | 主要函數相依 (Functional Dependencies) | 正規化狀態 |
| :-: | :--- | :--- | :--- | :--- | :--- |
| 1 | `Users` | `Users_ID` | `Account`, `Email` | `Users_ID → Account, Password, Name, Email, Phone, Created_At, Account_Status` | **3NF / BCNF** |
| 2 | `Passenger` | `Passenger_ID` | `(Users_ID, ID_Number)` | `Passenger_ID → Users_ID, Name, ID_Number, Phone, Passenger_Type` | **3NF / BCNF** |
| 3 | `Station` | `Station_ID` | `Station_Code`, `Station_Name` | `Station_ID → Station_Name, Station_Code, City` | **3NF / BCNF** |
| 4 | `Train_Run` | `Run_ID` | `(Train_No, Travel_Date)` | `Run_ID → Train_No, Travel_Date, Run_Status, Car_Count` | **3NF / BCNF*** |
| 5 | `Train_Stop` | `Stop_ID` | `(Run_ID, Stop_Sequence)`, `(Run_ID, Station_ID)` | `Stop_ID → Run_ID, Station_ID, Stop_Sequence, Arrival_Time, Departure_Time` | **3NF / BCNF** |
| 6 | `Seat` | `Seat_ID` | `(Run_ID, Car_No, Seat_No)` | `Seat_ID → Run_ID, Car_No, Seat_No, Seat_Class` | **3NF / BCNF** |
| 7 | `Reservation` | `Reservation_ID` | — | `Reservation_ID → Users_ID, Reservation_Time, Reservation_Status, Expire_Time, Total_Amount` | **3NF (含刻意反正規化)*** |
| 8 | `Reservation_Detail` | `Detail_ID` | — | `Detail_ID → Reservation_ID, Passenger_ID, Run_ID, Boarding_Stop_ID, Alighting_Stop_ID, Boarding_Sequence, Alighting_Sequence, Fare, Detail_Status` | **3NF (含刻意反正規化)*** |
| 9 | `Seat_Assignment` | `Assignment_ID` | — | `Assignment_ID → Detail_ID, Seat_ID, Assignment_Mode, Assignment_Status, Assigned_At, Released_At, Hold_Expire_Time` | **3NF / BCNF** |
| 10 | `Ticket` | `Ticket_ID` | `QR_Code` | `Ticket_ID → Detail_ID, QR_Code, Issue_Time, Ticket_Status` | **3NF / BCNF** |
| 11 | `Payment` | `Payment_ID` | `Transaction_No` | `Payment_ID → Reservation_ID, Payment_Method, Payment_Amount, Payment_Status, Transaction_No, Payment_Time` | **3NF / BCNF** |
| 12 | `Payment_Log` | `Payment_Log_ID` | — | `Payment_Log_ID → Payment_ID, Response_Code, Response_Message, Logged_At, Retry_Count` | **3NF / BCNF** |
| 13 | `Reservation_Log` | `Reservation_Log_ID` | — | `Reservation_Log_ID → Reservation_ID, Old_Status, New_Status, Changed_At, Change_Reason` | **3NF / BCNF** |
| 14 | `Cancellation` | `Cancellation_ID` | — | `Cancellation_ID → Reservation_ID, Cancellation_Time, Cancellation_Reason, Cancellation_Status` | **3NF / BCNF** |
| 15 | `Cancellation_Item` | `Cancellation_Item_ID` | — | `Cancellation_Item_ID → Cancellation_ID, Detail_ID, Cancellation_Fee, Item_Status` | **3NF / BCNF** |
| 16 | `Refund` | `Refund_ID` | `Refund_Transaction_No` | `Refund_ID → Payment_ID, Cancellation_Item_ID, Refund_Amount, Refund_Status, Refund_Time, Refund_Transaction_No, Refund_Reason` | **3NF / BCNF** |

> 註：標有 `*` 者請見第 6 節之設計權衡與刻意反正規化說明。

---

## 6. 實務設計權衡與刻意反正規化說明（Controlled Denormalization）

在滿足整體 3NF 架構的基礎上，本系統針對高鐵訂票高頻查詢與交易防超賣需求，**刻意保留以下 3 項實務設計**，並透過資料庫約束（Constraints）、Stored Procedure 與 Trigger 維護資料一致性：

1. **`Reservation.Total_Amount`（衍生摘要欄位）**
   - **理論分析**：訂單總金額可由 `SUM(Reservation_Detail.Fare)` 推導計算。
   - **保留理由**：在訂單清單查詢、付款金額核對及營收統計時，避免每次都對 `Reservation_Detail` 進行即時聚合（`SUM / GROUP BY`），提升查詢效率；同時可保留交易當下之應付總額快照。
   - **一致性維護**：由訂票與退票的 Stored Procedure / Trigger 在同一交易（Transaction）內同步更新。

2. **`Reservation_Detail` 之 `Boarding_Sequence`、`Alighting_Sequence` 與 `Run_ID`**
   - **理論分析**：因已透過外鍵 `Boarding_Stop_ID`、`Alighting_Stop_ID` 參照 `Train_Stop`，理論上存在遞移路徑 `Boarding_Stop_ID → (Run_ID, Stop_Sequence)` 與 `Alighting_Stop_ID → (Run_ID, Stop_Sequence)`。
   - **保留理由**：高鐵支援「分段區間售票」（如台北→台中與台中→左營可共用同一座位），每次選位與防超賣檢查皆需判斷區間重疊條件：
     ```sql
     existing.Boarding_Sequence < @New_Alighting_Seq
     AND @New_Boarding_Seq < existing.Alighting_Sequence
     ```
     刻意保留此三欄位可讓 SQL Server 直接利用 `(Run_ID, Boarding_Sequence, Alighting_Sequence)` 複合索引進行高速區間比對，**避免每次鎖位都額外 JOIN 兩次 `Train_Stop`**，大幅降低高併發交易鎖定時間。
   - **一致性維護**：寫入 `Reservation_Detail` 時由 Stored Procedure 從 `Train_Stop` 驗證兩站屬於同一 `Run_ID` 且自動帶入對應順序，並加上 `CHECK (Boarding_Sequence < Alighting_Sequence)`。

3. **`Train_Run.Car_Count`（單班次實際編組屬性）**
   - **理論分析**：因將原本靜態的 `Train` 實體精簡合併進 `Train_Run`，若不同日期之同車次（`Train_No`）永遠固定相同節數，表面上類似 `Train_No → Car_Count`。
   - **設計定義**：本系統將 `Car_Count` 明確定義為「**該日該班次（`Run_ID`）實際調度出車之車廂節數**」（例如尖峰加開／調度彈性），因此直接函數相依於 `Run_ID`，**不違反 3NF**；同時於 `(Train_No, Travel_Date)` 建立 `UNIQUE` 約束確保同日不重複發車。

---

## 7. 總結

本系統經由 1NF → 2NF → 3NF 的正規化拆分，將高鐵訂票業務解耦為 **16 張職責單一、結構清晰之資料表**：
- 徹底消除了插入、更新、刪除異常。
- 絕大多數資料表（14 張）嚴格達成 **3NF / BCNF**。
- 僅於核心交易熱點（`Reservation`、`Reservation_Detail`）採行有意識且受交易保護的 **Controlled Denormalization**，在資料一致性與高鐵區間鎖位查詢效能之間取得最佳平衡。
