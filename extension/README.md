# TodoTracker 使用說明

安裝方式見[儲存庫首頁](../README.md#安裝)。前半部依畫面順序說明各分頁的用法，後半部是[開發](#開發)與[測試](#測試)。

## Popup 與側邊欄

點工具列圖示開啟 popup。按 popup 的「側邊欄」，可以把同樣的畫面固定在瀏覽器側邊。按「管理與報表」會開啟完整的管理頁。

| 預設按鍵 | 動作 |
|---|---|
| `Alt+Shift+K` | 開始或停止計時 |
| `Alt+Shift+J` | 開啟 popup |
| `Alt+Shift+L` | 開啟側邊欄 |

按鍵可以從管理頁的「設定」→「變更快捷鍵」修改。

### 追蹤

- 按「開始計時」就開始，描述、專案、Todo 與標籤可以先填，也可以之後再補。焦點不在輸入框或按鈕上時，空白鍵也能開始與停止。
- 計時中按「編輯細節」，可以改描述、專案、Todo、標籤與開始時間，不必重開計時。
- 計時中可以直接寫工作紀錄，停止輸入後會自動儲存，打完字立刻關掉 popup 也不會遺失。「插入現在時間」會加上目前的時刻。
- 停止後可以補寫工作紀錄，並勾選是否一起完成 Todo。
- 有逾期、今天到期或一小時內到期的 Todo 時，分頁最上面會顯示提醒。
- 下方顯示今天與本週的時數、今日目標與最近 6 筆紀錄。最近紀錄可以用同樣的設定再開始。
- 「複製摘要」會把今天的工作整理成 Markdown，放進剪貼簿。

### Todo

輸入標題後按 Enter 新增。「進階設定」可以選專案、父任務、優先級、截止日期與截止時間。「今日」「逾期」「本週」是到期數量，點了就篩選。

## 管理頁

管理頁有七個分頁，會記住上次停留的分頁。網址加上 `#todos` 這類 hash 可以直接開啟指定的分頁，分頁列可以用方向鍵、Home 與 End 切換。

### 報表

- 選擇今天、本週、本月、全部或自訂區間，並可切換到前後一期。
- 專案篩選包含子專案。專案與標籤的篩選會套用到整份報表與匯出。
- 上方顯示總時數、筆數、平均每筆與有紀錄的天數，總時數會和上一期比較。
- 截止提醒最多列出 3 個逾期、今天或 3 天內到期的 Todo。
- 只看一天且沒有篩選時，會列出第一筆到最後一筆之間 30 分鐘以上的空檔，點了就能補登。
- 每日工時依專案堆疊，並標出每日目標。點專案時間分配裡的專案，可以看它的明細。
- 標籤時間分配、Todo Tracker 與工作區狀態預設收合。工作區狀態包含完成率、未分類工時，以及預估與實際的比較。
- 匯出選單可以複製今日或區間總結，或下載 CSV。

數字的算法見[工時計算規則](../docs/ARCHITECTURE.md#工時計算規則)。

### 計時

管理目前的計時，欄位和 popup 相同，工作紀錄有完整的[編輯器](#工作紀錄編輯器)。停止時可以選擇把 Todo 標記為完成。從日曆安排開始的計時會顯示來源，也可以解除連結。

### 日曆

日曆有月、週、日與清單四種檢視，預設是週。週與日檢視把「計畫」與「實際」分成兩欄。計畫用外框，實際紀錄用實色。

- 點空白時段會新增 30 分鐘的安排，也可以拖曳選取一段時間。
- 拖曳安排可以改時間，拖上下邊緣可以改長度，每次 15 分鐘。表單可以輸入到分鐘。
- 在月檢視拖曳安排可以改日期。
- 安排可以是全天或跨日，全天安排不計入計畫時數。跨日的定時安排用表單修改。
- 安排可以連結 Todo，同一個 Todo 可以有多個安排。Todo 的截止日另外標示，不算計畫時數。
- 點安排裡的「開始計時」後，紀錄會保留安排來源。安排詳情會加總這些紀錄的時間。
- 刪除安排時會保留實際紀錄。

日曆沒有重複安排、安排通知或外部行事曆同步。要定期建立 Todo，請用[排程](#排程)。

### 專案

- 專案可以有多層子專案，時數會累加到上層。清單可以搜尋與收合。
- 點專案會開啟工作區，裡面有筆記、Todo 與工時過程。
- 筆記以卡片顯示，第一行是標題。筆記可以置頂，點開後可以看全文與編輯。
- 未完成的 Todo 一筆一行，點開可以寫備註與看工作紀錄。已完成的 Todo 依月份分組，可以搜尋。
- 封存專案會保留所有資料。

刪除專案會一起刪除直接屬於它的 Todo。工作紀錄會保留，並改為未分類。子專案會移到上一層。

### Todo

- 填標題就能新增，「更多欄位」可以設定父任務、優先級、截止時間、預估工時與備註。
- 需要注意的 Todo 排在最前面，其他依專案分組。
- 可以搜尋標題與備註，並依專案、狀態與優先級篩選。
- 有預估工時的 Todo 會顯示進度，超出時標成紅色。
- 對待辦的 Todo 計時後，狀態會自動改成進行中。
- 開單時間與結案時間會自動記錄。重新打開 Todo 會清除結案時間，並累計重開次數。

同時設定截止日期與截止時間的 Todo，到期時會發 Chrome 通知。通知上可以開始計時或延後 10 分鐘，點通知會開啟該 Todo。

#### 排程

「排程」是 Todo 分頁裡的收合區塊，用來定期建立 Todo。每條排程可以設定重複的星期、建立時間、當天的截止時間，以及提前幾分鐘提醒。

例如每個平日 09:00 建立「填寫工作日誌」，17:30 截止，提前 10 分鐘提醒。

排程可以停用。「立刻檢查一次」會馬上建立已到時間的 Todo。刪除排程時會保留已建立的 Todo。

### 紀錄

- 搜尋描述與工作紀錄，並依專案、標籤與日期區間篩選。
- 「手動補登」可以新增過去的紀錄。
- 編輯可以改時間、專案、Todo、標籤與工作紀錄。
- 刪除後可以立即復原。
- 匯出選單和報表相同，CSV 只包含篩選後的紀錄。

### 設定

修改後會立即儲存。

| 區塊 | 內容 |
|---|---|
| 一般 | 語言、主題、筆記編輯方式、快捷鍵 |
| 計時 | 每日目標、閒置提醒、計時過長提醒、每筆進位 |
| 通知與提醒 | 每日摘要、Chrome 通知狀態與測試通知 |
| 標籤 | 新增、編輯與刪除標籤 |
| 資料與備份 | JSON 匯出與匯入、Google Drive 備份、已用空間、清空資料 |

- 語言選「依瀏覽器語言」時，繁體中文與日文使用對應的語言，其他語言使用 English。
- 閒置提醒不會停止計時。你回來後，可以選擇保留或扣除離開的時間。電腦睡眠或 Chrome 關閉的時間也算離開。離開好幾次時會一起詢問，扣除時只扣掉離開的時間，回來後做的部分會保留。
- 每日摘要列出逾期與今天到期的 Todo。Chrome 晚開時會補發。
- 沒看到通知時，請按「發送測試通知」，並檢查系統是否允許 Chrome 顯示通知。

## 工作紀錄編輯器

- 工作紀錄以 Markdown 儲存，保留你輸入的換行與空白。
- `Ctrl/⌘+B`、`Ctrl/⌘+I` 與 `Ctrl/⌘+K` 分別加上粗體、斜體與連結。
- `Ctrl/⌘+E` 切換編輯與預覽。點編輯器外面會切到預覽，點預覽的文字會回到編輯。
- 在預覽勾選待辦，只會改變那一項的勾選標記。
- 關閉「自動換行」可以橫向捲動寬表格。

## 備份與還原

資料只存在這台瀏覽器。移除擴充、重裝 Chrome 或換電腦之前，請先備份。

### JSON 備份

在「設定」→「資料與備份」按「匯出備份 JSON」。檔案包含專案、標籤、Todo、工作紀錄、排程、日曆安排與設定，不包含正在執行的計時。

匯入會覆蓋目前的資料，清空會刪除全部資料。兩者都會先下載一份目前的備份。14 天沒有備份時，管理頁會提醒你。

### Google Drive 備份

1. 在「設定」→「資料與備份」按「連結 Google Drive」，選擇 Google 帳號。
2. 按「立即備份」確認可以上傳。

之後瀏覽器啟動時與每小時會檢查一次，資料有變更才上傳。備份是「我的雲端硬碟」裡的 `TodoTracker-*.json`。擴充保留最近 7 份，更舊的會移到 Drive 垃圾桶。

換電腦時，用同一個 Google 帳號連結，按「載入備份版本」，選擇版本後按「匯入備份」。你也可以從 Drive 下載檔案，再用一般的「匯入備份」還原。

## 回報問題

請在 [GitHub Issues](https://github.com/Chrouos/TodoTracker/issues) 說明：

- 你當時做了什麼
- 預期的結果與實際的結果
- 擴充版本、Chrome 版本與作業系統

截圖也有幫助。貼上前請遮住內部網址、客戶名稱與專案名稱。

## 開發

擴充沒有 build step。修改檔案後，在 `chrome://extensions` 重新載入 TodoTracker。

```text
manifest.json
_locales/               名稱、說明與快捷鍵的翻譯
src/
├── background.js       service worker：badge、排程、通知、閒置偵測、網頁橋接
├── popup/              popup 與側邊欄
├── options/            管理頁，依功能拆成模組
├── lib/                資料存取、時間、報表、Markdown、備份與翻譯
└── styles/             共用樣式與 KaTeX
test/                   單元測試與瀏覽器測試
scripts/                商店圖片、介紹影片與上架包
```

資料儲存與計時器的設計見 [docs/ARCHITECTURE.md](../docs/ARCHITECTURE.md)，介面規則見 [DESIGN.md](../DESIGN.md)。

## 測試

以下指令都在儲存庫根目錄執行，需要 Node.js 22。

### 單元測試

```bash
node --test shared/markdown/*.test.mjs extension/src/lib/*.test.js extension/test/*.test.mjs
```

`options-names.test.mjs` 需要先在 `web/` 執行 `npm install`，沒有安裝時會略過。

### 瀏覽器測試

瀏覽器測試需要 Playwright、Google Chrome 與 Playwright 的 Chromium。Playwright 安裝在其他位置時，用 `PLAYWRIGHT_MODULE` 指定模組路徑。

```bash
node --test extension/test/popup-options-ux.browser.mjs
node --test extension/test/report-charts.browser.mjs
node --test extension/test/markdown-preview.browser.mjs
node --test extension/test/autogrow-scroll.browser.mjs
node --test extension/test/calendar.browser.mjs
node --test extension/test/calendar-mv3.browser.mjs
node --test extension/test/extension-real.browser.mjs
node --test extension/test/audit.browser.mjs
```

- `autogrow-scroll` 需要先在 `web/` 執行 `npm install`。
- `calendar-mv3`、`extension-real` 與 `audit` 在 Playwright 的 Chromium 載入真正的擴充，使用暫存的 profile。
- `audit` 設定 `AXE_PATH` 為 `axe.min.js` 的路徑後，會一起檢查無障礙問題。
- `calendar` 設定 `CALENDAR_SCREENSHOTS=1` 後，會更新 `docs/images/calendar/` 的截圖。

### 需要網頁版的測試

這三個測試要先在 3000 埠啟動網頁版。測試載入的是未封裝的擴充，所以要用它的 ID 建置：

```bash
cd web
NEXT_PUBLIC_EXTENSION_ID=lpjffffopipgkkodjjljkhnfdpppbgml npm run build
npm run start
```

在另一個終端機執行：

```bash
node --test extension/test/web-audit.browser.mjs
node --test extension/test/calendar-web.browser.mjs
node --test extension/test/markdown-preview-web.browser.mjs
```

## 商店素材

圖片與影片都用示範資料操作真正的擴充產生，需要 Google Chrome。影片另外需要 `ffmpeg`。

```bash
node extension/scripts/store-screenshots.mjs   # 中英文截圖與兩張宣傳圖塊
node extension/scripts/video.mjs zh            # 介紹影片，英文版用 en
node extension/scripts/pack.mjs                # 上架包，存到 dist/
```

圖片與影片存到 `extension/store-assets/`。上架包不含 `manifest.json` 的 `key`、測試、文件與這些腳本。商店說明見 [STORE_LISTING.md](STORE_LISTING.md)，權限理由見 [STORE_PERMISSIONS.md](STORE_PERMISSIONS.md)。
