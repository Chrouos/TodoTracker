# TodoTracker 網頁版

在本機執行的 Next.js 16 網頁，用較大的畫面管理 TodoTracker 擴充裡的資料。資料都在擴充的 `chrome.storage.local`，網頁沒有自己的資料庫，也不需要登入。關閉網頁不影響計時。

## 啟動

先在 Chrome [安裝擴充](../README.md#安裝)，再執行：

```bash
cd web
npm install
npm run dev
```

用同一個 Chrome 開啟 <http://localhost:3000>。右上角顯示「已連線擴充」就完成了。

網址必須是 `localhost` 或 `127.0.0.1` 的 3000 埠，擴充會拒絕其他來源。

## 連線到擴充

網頁用擴充 ID 找到擴充。預設是 Chrome Web Store 版本的 ID，定義在 `lib/bridge.ts`。

載入未封裝的 `extension/` 時，ID 是 `lpjffffopipgkkodjjljkhnfdpppbgml`。請在 `web/.env.local` 設定，再重新啟動網頁：

```
NEXT_PUBLIC_EXTENSION_ID=lpjffffopipgkkodjjljkhnfdpppbgml
```

這是一般使用唯一需要的環境變數。連線的運作方式見[網頁橋接](../docs/ARCHITECTURE.md#網頁橋接)。

## 頁面

| 路徑 | 內容 |
|---|---|
| `/` | 計時、今日焦點、進行中的專案、完成節奏、即將到期與最近紀錄 |
| `/log` | 依日期列出工作紀錄，可以直接補寫 |
| `/projects` | 專案樹與標籤 |
| `/projects/[id]` | 單一專案的時數、筆記、趨勢、Todo 與紀錄 |
| `/project-workspace/[projectId]` | 單一專案的 Todo、工作日誌與每日工時，目前沒有頁面連到這裡 |
| `/todos` | 新增、編輯 Todo 與開始計時 |
| `/schedules` | 定期建立 Todo 的排程 |
| `/reports` | 依區間與篩選條件查看工時，可以複製 Markdown 或匯出 CSV |
| `/settings` | 閒置提醒、每筆進位、每日目標、JSON 備份與連線狀態 |

`/share/[token]` 與 `app/api/` 屬於[已關閉的附件與分享功能](../docs/ARCHITECTURE.md#未實作雲端同步與團隊)。

網頁沒有日曆頁面。網頁會保留紀錄與日曆安排的連結，計時面板會顯示來源安排，也可以解除連結。

## 結構

```text
app/                頁面與 API 路由，globals.css 是共用樣式
components/         共用元件
lib/
├── bridge.ts       和擴充溝通
├── store.tsx       定期讀取資料，寫入後重新整理
├── types.ts        資料型別，對應 extension/src/lib/db.js
└── 其他檔案        時間、專案樹、Todo、報表與 Markdown
```

`lib/` 的計算邏輯要和擴充保持一致，見[共用邏輯](../docs/ARCHITECTURE.md#共用邏輯)。工作紀錄編輯器的操作和[擴充相同](../extension/README.md#工作紀錄編輯器)。

## 檢查

在 `web/` 執行：

```bash
npm run typecheck
npm test
npm run build
```
