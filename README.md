# TodoTracker

繁體中文 | [English](README.en.md)

Chrome 工具列上的計時器。按一下開始計時，邊做邊記，收工時把一天的紀錄複製成日報。

不用註冊，沒有伺服器。所有資料都存在你自己的瀏覽器裡。

![計時中的 popup：選好專案與 Todo，邊做邊寫工作紀錄](docs/images/zh/timer.png)

介紹影片：[`docs/video/todotracker-zh.mp4`](docs/video/todotracker-zh.mp4)

## 安裝

1. 下載這個專案，在 Chrome 打開 `chrome://extensions`。
2. 開啟右上角的「開發人員模式」。
3. 選「載入未封裝項目」，指定 `extension/` 資料夾。
4. 把 TodoTracker 釘選到工具列。

沒有建置步驟。更新程式後，在擴充功能頁按重新載入即可。介面目前只有繁體中文。

想先看看有資料的樣子，可以到 `[管理]` → 設定 →「載入展示資料」。它會**先清除目前的資料**，已經有自己的紀錄時，請先匯出備份。

## 每天怎麼用

1. 點工具列圖示，寫下在做什麼，需要的話選專案與 Todo，按「開始計時」。
2. 做事時把發生的事寫進「工作紀錄」。按 `[時間]` 會插入現在的時刻，停止打字半秒就自動存檔。
3. 做完按「停止」，這筆紀錄就存好了。
4. 收工時按 `[複製今日]`，把整天的總結貼進日報。

複製出來的內容是 Markdown：

```markdown
## 2026-07-30 工作總結

總時數 **2h 00m** · 2 筆

### 內部工具 — 2h 00m

- **09:00–10:30** 處理匯入錯誤 · 1h 30m
  - 09:12 發現 API 回傳格式不一致
  - 09:40 改用批次查詢
- **15:30–16:00** 補文件 · 30m
```

## 功能

### 計時

- 計時中可以直接換專案、Todo、標籤或描述，不用重開。
- 離開電腦超過 15 分鐘（可以調整），回來時會問這段要保留還是扣掉。扣掉的話，離開前的工作存成一筆，計時從你回來的時候接著跑。
- 關掉瀏覽器也不會掉時間。忘記停止就關機的話，下次打開也會問那段要不要扣掉。
- 忘記計時的話，可以在「紀錄」分頁手動補登。

### 報表

![報表：各專案的每日趨勢與熱圖](docs/images/zh/report.png)

選今日、本週、本月或自訂區間，看總時數、每天的趨勢、專案 × 日期熱圖，以及每個 Todo 在哪幾天有進展。

![日曆檢視：每筆紀錄畫在實際發生的時段](docs/images/zh/calendar.png)

「每日工作回顧」可以切換成日曆，每筆紀錄都畫在實際發生的時段。

### Todo 與排程

![Todo 清單：優先級、截止日、歷時與累積工時](docs/images/zh/todos.png)

- 設定優先級、截止日與提醒時間，時間到會跳出 Chrome 通知。
- 自動記下開單與結案時間，看得到一件事掛了多久、實際花了多久。
- 每天或每週固定要做的事可以設成排程，到點自動開一張 Todo。

### 專案與紀錄

![紀錄分頁：搜尋、篩選與一鍵複製總結](docs/images/zh/entries.png)

- 專案下面可以再掛子專案，層數不限，時數會累加到上層。
- 搜尋與篩選過去的紀錄，再複製成總結或匯出 CSV。

## 資料與隱私

- 資料只存在 `chrome.storage.local`，擴充不會發出任何網路請求。
- 移除擴充會一併刪除資料。換電腦或移除之前，請到 `[管理]` → 設定匯出 JSON 備份。
- 使用的權限：

| 權限 | 用途 |
|---|---|
| `storage` | 儲存紀錄、Todo 與設定 |
| `alarms` | 每分鐘更新圖示上的時間，並檢查排程與提醒 |
| `idle` | 偵測你是否離開電腦 |
| `notifications` | 顯示提醒通知 |

完整說明見[隱私權政策](extension/PRIVACY_POLICY.md)。

## 網頁版（選用）

`web/` 是同一份資料的大畫面介面，在自己的電腦上執行。它沒有自己的資料庫，直接讀寫擴充裡的資料。

```bash
cd web
npm install
npm run dev
```

打開 <http://localhost:3000>，左上角顯示「已連線擴充」就可以用了。

網頁只能連到從 `extension/` 載入的版本，而且網址必須是 `localhost` 或 `127.0.0.1`。上架用的 zip 移除了這個連線功能。其他說明見 [`web/README.md`](web/README.md)。

## 開發

```bash
(cd extension && node --test)   # 擴充的單元測試
(cd web && npm test)            # 網頁的單元測試
node scripts/e2e.mjs            # 用真的 Chrome 走一遍主要流程
node scripts/screenshots.mjs    # 重拍 docs/images/zh 與 en
node scripts/video.mjs zh       # 重做介紹影片，需要 ffmpeg；英文版用 en
node scripts/pack.mjs           # 產生上架用的 dist/TodoTracker-<版本>.zip
```

需要 Node.js 24 與 Google Chrome。`scripts/` 會開一個獨立的 Chrome，不會動到你平常用的資料。

```
extension/   Chrome 擴充（Manifest V3），沒有相依套件
web/         Next.js 網頁
scripts/     端到端測試、截圖、影片與打包
docs/        上架資料、截圖、影片與規劃文件
supabase/    雲端同步的資料表草稿，尚未接上
```

### 幾個設計決定

- **計時器只存開始時間。** Manifest V3 的背景程式閒置約 30 秒就會被關掉，所以不在記憶體累加秒數，經過時間一律用現在減去開始時間。
- **紀錄、Todo 與設定的寫入都經過 `extension/src/lib/db.js`，而且會排隊。** popup、管理頁與背景程式可能同時寫入，排隊才不會互相蓋掉。
- **圖表是手寫的 SVG。** 這樣擴充不需要打包流程，改完重新載入就生效。

## 文件

| 文件 | 內容 |
|---|---|
| [`docs/store-listing.md`](docs/store-listing.md) | Chrome 線上應用程式商店的上架資料 |
| [`extension/README.md`](extension/README.md) | 擴充的操作與檔案結構 |
| [`web/README.md`](web/README.md) | 網頁的頁面與環境變數 |
| [`DESIGN.md`](DESIGN.md) | 設計規範 |
| [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) | 雲端同步與多人版的規劃，尚未實作 |

從 `extension/` 載入時，擴充 ID 由 `manifest.json` 的 `key` 固定，網頁靠這個 ID 連線。`extension-key.pem` 是對應的私鑰，只有要自己簽 `.crx` 時才用得到，已列入 `.gitignore`。

## 授權

[MIT](LICENSE)
