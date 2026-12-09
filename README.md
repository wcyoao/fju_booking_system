# 高鐵訂票系統 (THSR Booking System)

使用 **Node.js (Express)** + **Azure SQL Database** 建置的資料庫期末專題網站骨架。

## 本機開發啟動

1. 複製 `.env.example` 為 `.env`，並填入你的 Azure SQL 連線資訊：
   - `DB_SERVER`（例如 `fjusql.database.windows.net`）
   - `DB_NAME`（例如 `DB`）
   - `DB_USER`
   - `DB_PASSWORD`
2. 安裝套件並啟動：
   ```bash
   npm install
   npm start
   ```
3. 瀏覽器開啟 `http://localhost:3000` 點擊「測試 Azure SQL 連線」。

## 部署至 Azure App Service（自動部署）

1. 將此專案推送至 GitHub Repository（`.env` 已在 `.gitignore` 中，不會外洩密碼）。
2. 在 Azure Portal 建立 **Web App**（執行階段選 **Node 22 LTS** / Linux）。
3. 在建立時的 **部署 (Deployment)** 分頁（或建立後的 **部署中心**）連結你的 GitHub Repository 與 `main` 分支。
4. 到 Web App 的 **設定 → 環境變數 (Environment variables)** 新增：
   - `DB_SERVER`
   - `DB_NAME`
   - `DB_USER`
   - `DB_PASSWORD`
5. 儲存並重新啟動後，開啟 `https://<你的網站名稱>.azurewebsites.net` 測試連線即可。
