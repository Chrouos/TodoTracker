# TodoTracker

TodoTracker 是一個 Chrome 擴充，用來記錄工作時間、管理 Todo，並在 Todo 到期前提醒你。資料存在你自己的瀏覽器，不需要註冊帳號。

目前版本是 0.3.7 beta，介面有繁體中文、English 與日本語。

<img src="extension/store-assets/screenshots/1-popup-zh-tw.png" width="640" alt="popup：計時中的 Todo、預估進度、到期提醒與今日目標">

<img src="extension/store-assets/screenshots/4-todos-zh-tw.png" width="640" alt="管理頁的 Todo 分頁：逾期與今天到期的 Todo 排在最前面">

<img src="extension/store-assets/screenshots/5-calendar-zh-tw.png" width="640" alt="日曆的週檢視：每天分成計畫與實際兩欄，截止日顯示在日期下方">

<img src="extension/store-assets/screenshots/2-report-zh-tw.png" width="640" alt="本週報表：工時總計與每日趨勢">

截圖使用示範資料，英文版在[截圖資料夾](extension/store-assets/screenshots/)。

## 安裝

從 [Chrome Web Store](https://chromewebstore.google.com/detail/todotracker-time-tracker/ifgemlmkljpnmeiniemnpmchpibicgon) 安裝，或載入這個儲存庫裡的版本：

1. 下載或 clone 這個儲存庫。
2. 開啟 `chrome://extensions`，打開右上角的「開發人員模式」。
3. 點「載入未封裝項目」，選擇 `extension/` 資料夾。
4. 把 TodoTracker 固定到工具列。

商店版與未封裝版本的 ID 不同，資料不會共用。要換版本時，請先匯出 JSON 備份，再到另一個版本匯入。

擴充可以單獨使用，不需要啟動網頁版。

## 主要功能

- 計時：從 popup、側邊欄或快捷鍵開始與停止。計時中可以改專案、Todo 與開始時間，也可以邊做邊寫工作紀錄。
- Todo：設定截止時間、優先級、預估工時與子任務。到期時發 Chrome 通知，每天可以再發一則摘要。
- 排程：在指定的星期與時間自動建立 Todo。
- 日曆：安排計畫時段，和實際計時並排比較。
- 專案：可以有多層子專案，時數會累加到上層。每個專案有自己的筆記與工作紀錄。
- 報表：依日期區間、專案與標籤查看工時，可以複製成 Markdown 或匯出 CSV。
- 閒置偵測：離開電腦後回來，會問你要不要扣掉那段時間。

各分頁的用法見[使用說明](extension/README.md)。

## 資料與隱私

- 專案、Todo 與工作紀錄存在這台瀏覽器的 `chrome.storage.local`。移除擴充會一起刪除資料，請先到「設定」匯出 JSON 備份。
- 沒有使用分析，也沒有廣告。
- 只有連結 Google Drive 備份後，擴充才會連線到網路。備份內容直接傳到你的 Google Drive。登入權杖的交換與更新會經過這個專案的 Supabase Edge Function，備份內容不會經過它。
- 在這台電腦的 3000 埠執行的網頁可以讀寫擴充的資料，網頁版就是用這個方式運作。請不要在 3000 埠執行你不信任的程式。

每個權限的用途見[權限說明](extension/STORE_PERMISSIONS.md)，完整內容見[隱私權政策](extension/PRIVACY_POLICY.md)。

## 網頁版

`web/` 是在本機執行的 Next.js 網頁，用較大的畫面管理同一份資料。它沒有自己的資料庫，讀寫都透過擴充，介面只有繁體中文。

啟動方式與頁面說明見 [web/README.md](web/README.md)。

## 文件

| 文件 | 內容 |
|---|---|
| [extension/README.md](extension/README.md) | 使用說明、擴充的開發與測試 |
| [web/README.md](web/README.md) | 網頁版的啟動、設定與頁面 |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | 資料儲存、計時器、網頁橋接、工時計算規則 |
| [docs/google-drive-backup.md](docs/google-drive-backup.md) | 自行架設 Google Drive 備份的授權 |
| [DESIGN.md](DESIGN.md) | 介面設計規則 |
| [AGENTS.md](AGENTS.md) | 貢獻規範：程式風格、測試、commit |
| [extension/STORE_LISTING.md](extension/STORE_LISTING.md) | Chrome Web Store 的說明文字 |
| [extension/STORE_PERMISSIONS.md](extension/STORE_PERMISSIONS.md) | 每個權限的理由 |
| [extension/PRIVACY_POLICY.md](extension/PRIVACY_POLICY.md) | 隱私權政策 |

`docs/superpowers/` 與 [docs/extension-visual-review.md](docs/extension-visual-review.md) 是過去的規劃與檢視紀錄，不代表目前的行為。

## 開發

擴充沒有 build step。修改 `extension/` 後，在 `chrome://extensions` 重新載入即可。

在儲存庫根目錄執行單元測試，需要 Node.js 22：

```bash
node --test shared/markdown/*.test.mjs extension/src/lib/*.test.js extension/test/*.test.mjs
```

瀏覽器測試見[擴充的測試](extension/README.md#測試)，網頁版的檢查見 [web/README.md](web/README.md#檢查)。
