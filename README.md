# 高鐵訂票系統（THSR Booking System）

輔仁大學資訊工程學系 — 資料庫系統概論（Introduction to Database Systems）期末專題。

* **線上系統網址**：https://fjudb10-hmgegah0e8emdrfu.eastasia-01.azurewebsites.net/
* **架構**：Client-Server（Node.js / Express + Azure App Service + Azure SQL Database）
* **自動部署**：GitHub Actions（推送至 `main` 分支即自動建置並部署至 Azure）

---

## 專案目錄結構

```text
fju_booking_system/
├── frontend/                  # 前端網頁（HTML / CSS / JS）
│   ├── index.html
│   ├── css/style.css
│   └── js/main.js
├── backend/                   # 後端伺服器（Node.js + Express）
│   ├── server.js              # 主程式進入點
│   ├── config/db.js           # Azure SQL Database 連線池
│   └── routes/health.js       # API 路由
├── database/                  # SQL Server 腳本（建表、資料、View、Index、SP、Trigger、查詢）
├── docs/                      # 專題文件（ER 圖、書面報告、簡報、海報、AI 報告、測試計畫）
├── .github/workflows/         # Azure App Service CI/CD 自動部署設定
├── .env.example               # 環境變數範本
├── package.json
└── README.md
```

---

## 本機開發啟動

1. 複製 `.env.example` 為 `.env`，填入 Azure SQL 連線資訊：
   - `DB_SERVER`（`fjusql.database.windows.net`）
   - `DB_NAME`（`DB`）
   - `DB_USER`
   - `DB_PASSWORD`
2. 安裝套件並啟動：
   ```bash
   npm install
   npm start
   ```
3. 瀏覽器開啟 `http://localhost:3000` 即可測試。

---

## 部署至 Azure App Service

本專案已透過 `.github/workflows/main_fjudb10.yml` 啟用持續部署：
```bash
git pull origin main
git add .
git commit -m "更新說明"
git push
```
推送後約 1～2 分鐘，正式網站將自動更新。
