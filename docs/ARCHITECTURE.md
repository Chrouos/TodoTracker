# TodoTracker 架構

這份文件說明目前的運作方式。使用方式見[使用說明](../extension/README.md)。

```mermaid
flowchart LR
    UI["popup、側邊欄、管理頁"] --> DB["db.js"]
    WEB["網頁版"] -->|sendMessage| BG["background.js"]
    BG --> DB
    DB --> STORE[("chrome.storage.local")]
    BG -->|選用| DRIVE["Google Drive"]
```

擴充擁有所有資料。網頁版沒有自己的資料庫，也沒有登入。

## 資料儲存

專案、Todo 與工作紀錄都經過 `extension/src/lib/db.js` 讀寫。每種資料在 `chrome.storage.local` 有一個 key：

| Key | 內容 |
|---|---|
| `projects`、`tags`、`tasks`、`schedules`、`calendarPlans` | 專案（含筆記）、標籤、Todo、排程、日曆安排 |
| `entries:YYYY-MM`、`entries:none`、`entryMonths` | 工作紀錄與月份索引 |
| `timer` | 正在執行的計時 |
| `settings` | 設定 |
| `backupState`、`notificationState` | 上次備份與通知的狀態 |

介面狀態與草稿（例如 `draft`、`popupUi`、`uiCollapsed`）由各自的模組讀寫。Drive 的連線狀態由 `drive-backup-worker.js` 讀寫。

### 工作紀錄按月儲存

- 紀錄依 `startedAt` 的 UTC 月份存在 `entries:YYYY-MM`。沒有有效開始時間的紀錄放在 `entries:none`。
- `entryMonths` 是排序好的月份索引。
- 修改一筆紀錄只重寫那個月。`listEntries({ from })` 只讀需要的月份。
- 舊版把所有紀錄存在 `entries`。安裝或更新時，`migrateEntryStorage` 會把它搬到按月的 key。沒有搬過時，第一次寫入也會搬。讀取不會寫入。
- 兩種格式同時存在時，以按月的紀錄為準，並補上舊 key 裡沒見過的紀錄。這樣降版後再升版不會遺失紀錄。
- 監聽 `storage.onChanged` 的頁面用 `db.isEntryStorageKey()` 判斷紀錄有沒有改變。

### 同時寫入

popup、管理頁與 `background.js` 可能同時寫入。`db.js` 的每次修改都在同一把 Web Lock（`todotracker-db`）裡讀取、修改再寫回。

### 資料規則

- 專案用 `parentId` 組成樹。子專案的時數累加到上層。
- 刪除專案時，直接屬於它的 Todo 會刪除，工作紀錄改為未分類，子專案移到上一層。
- Todo 的 `openedAt` 建立後不變。`completedAt` 在完成時寫入，重新打開時清除，`reopenCount` 加一。
- 有工作紀錄的待辦 Todo 會自動變成進行中。
- 刪除工作紀錄只寫入 `deletedAt`，所以可以復原。
- 紀錄的 `planId` 指向日曆安排。刪除安排只會清除這個連結。

### JSON 備份格式

`exportAll` 輸出 `version: 1` 的 JSON，包含 `projects`、`tags`、`tasks`、`entries`、`schedules`、`settings` 與 `calendarPlans`。`entries` 是一個陣列，和儲存時的月份無關。計時器與備份狀態不在檔案裡。

匯入只接受 version 1。它會修正指向不存在資料的連結，並保留正在執行的計時。沒有 `calendarPlans` 的舊備份也能匯入。

## 計時器

瀏覽器會在閒置時停止 MV3 的 service worker，所以計時器不在記憶體裡累加秒數。`timer` 只存 `startedAt`，經過的時間用目前時間減去它。同一時間只有一個計時。

`background.js` 用 `chrome.alarms` 執行定期工作：

| Alarm | 週期 | 工作 |
|---|---|---|
| `tt-tick` | 計時中每分鐘 | 更新工具列的 badge |
| `tt-sched` | 每分鐘 | 建立排程的 Todo、檢查到期提醒與每日摘要 |
| `tt-drive-backup` | 每小時 | 檢查 Drive 備份 |

`chrome.idle` 偵測到閒置或鎖定時，計時會繼續。`timer.idleSince` 是這次離開的起點，回來後清成 `null`，並把這段離開加進 `timer.idlePeriods`（`{ since, until }` 的陣列）。電腦睡眠或 Chrome 關閉時不會有閒置事件，所以 `background.js` 另外記下最後一次執行的時間，發現中斷就補上一段。

介面會詢問要保留還是扣除這些時間。扣除時把 `startedAt` 往後移離開的總長度，回來後做的時間不受影響。這些計算在 `lib/idle.js`。

popup 可能在打完字後立刻關閉，所以輸入中的描述與筆記會先送到 `background.js`，由它延後寫入（`lib/stash.js`）。介面只會寫回使用者在這個畫面改過的文字，不會用舊內容蓋掉其他頁面剛寫的內容。

## 網頁橋接

網頁用 `chrome.runtime.sendMessage` 呼叫擴充，`background.js` 再呼叫 `db.js` 的對應函式。

- `manifest.json` 的 `externally_connectable` 允許 `localhost` 與 `127.0.0.1`。Chrome 的這個設定不限制埠。
- `background.js` 會再檢查來源，只接受這兩個主機的 3000 埠。
- 通過檢查的網頁可以讀寫全部資料，包含匯出與匯入。
- 網頁在分頁可見時每 5 秒呼叫 `getAll`，切回分頁時也會更新。

網頁端的進入點是 `web/lib/bridge.ts`。擴充 ID 的設定見 [web/README.md](../web/README.md#連線到擴充)。

## 共用邏輯

擴充以未封裝的資料夾載入，不能讀取 `extension/` 外面的檔案，所以部分邏輯有兩份：

- 時間、專案樹、Todo、總結與報表的函式在 `extension/src/lib/` 與 `web/lib/` 各有一份。`web/lib/parity.test.mjs` 用相同的隨機輸入比對兩邊的結果。
- Markdown 解析在 `shared/markdown/`，由網頁直接匯入。擴充在 `extension/src/lib/` 有自己的版本，由測試確認行為一致。

修改其中一份時，要一起修改另一份並擴充測試。

## 工時計算規則

擴充與網頁的報表使用這些規則：

- 日期使用電腦的本機時區。
- 跨午夜的紀錄依實際時間分到每一天。例如 23:30 到 01:30 會分成前一天 30 分鐘與隔天 90 分鐘。
- 紀錄超出選取的區間時，只計算區間內的部分。
- 已刪除的紀錄不計入。筆數與平均每筆只計算已結束的紀錄。
- 擴充的總時數包含正在執行的計時，網頁不包含。
- 今天、本週與本月和上一期的相同進度比較。例如週三中午的本週，和上週一到週三中午比較。
- 本月和上一個日曆月比較。上個月沒有對應的日期時，算到上個月底。
- 自訂區間和前一段相同天數的期間比較。「全部」不比較。上一期沒有工時時，不顯示百分比。
- 未分類工時是沒有專案的紀錄。沒有連結 Todo 或沒有寫工作紀錄不算問題。
- 一筆紀錄有多個標籤時，每個標籤都算整段時間，所以比例加總可能超過 100%。
- 預估與實際只計算有預估工時的 Todo，並分成區間內完成的 Todo 與已超出預估的未完成 Todo。
- 每筆進位在停止計時時套用，往上進位並改變紀錄的結束時間。

CSV 是含 BOM 的 UTF-8，Excel 可以直接開啟。欄位是 `date`、`start`、`end`、`seconds`、`hours`、`project`、`task`、`description`、`notes` 與 `tags`。

## Google Drive 備份

- 備份內容和 JSON 匯出相同，由擴充直接上傳到使用者的 Drive。
- 擴充使用 `drive.file` 權限範圍，只能存取自己建立的檔案。
- 自動備份會比較內容的雜湊值，沒有變更就不上傳。手動備份一定會上傳。
- 上傳後保留最近 7 份，更舊的移到 Drive 垃圾桶。
- Supabase Edge Function `drive-oauth` 用密鑰交換與更新 Google 權杖。它不接收備份內容。
- 連線狀態與更新權杖存在 `chrome.storage.local`，中斷連結時清除。

授權設定見 [google-drive-backup.md](google-drive-backup.md)。

## 未實作：雲端同步與團隊

`supabase/schema.sql` 與 `supabase/migrations/` 是早期規劃的資料表，擴充與網頁的一般功能沒有使用它們。規劃內容有登入、團隊與邀請、以 RLS 限制的權限，以及離線時先寫本機再補送的佇列。目前沒有實作時程。

網頁程式裡的附件與公開分享也需要 Supabase，由 `web/lib/features.ts` 的 `workNoteImagesAndSharing` 關閉。
