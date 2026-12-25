# Chrome 線上應用程式商店上架資料

適用版本：0.4.0。上傳檔案：`dist/TodoTracker-0.4.0.zip`，用 `node scripts/pack.mjs` 產生。

請不要直接壓縮 `extension/` 資料夾。打包程式會移除 `key` 與只給本機網頁用的 `externally_connectable`，也不會放進測試與文件。

簡短說明取自 `extension/_locales/zh_TW/messages.json` 與 `extension/_locales/en/messages.json` 的 `description`，後台無法直接修改。上傳後切換「英文」與「中文（台灣）」，分別填寫下面的說明、截圖與影片。其他語言的使用者會看到英文。

建議類別：工作流程與規劃（Workflow & Planning）。

## 詳細說明（繁體中文）

```text
TodoTracker 是 Chrome 工具列上的計時器。按一下開始計時，邊做邊記，收工時把一天的紀錄複製成日報。

【計時】
• 點圖示就能開始，並選擇專案、Todo 與標籤
• 計時中隨手寫工作紀錄，停止打字就自動存檔
• 離開電腦太久，回來時由你決定這段時間要保留還是扣掉
• 忘記計時也可以手動補登

【報表】
• 查看今日、本週、本月或自訂區間的總時數
• 每日趨勢與專案 × 日期熱圖，看出時間花在哪裡
• 日曆檢視把每筆紀錄畫在實際發生的時段

【Todo 與排程】
• 設定優先級、截止日與提醒時間，時間到會跳出通知
• 看得到每件事掛了多久、實際花了多久
• 每天或每週固定要做的事，到點自動開一張 Todo

【專案與紀錄】
• 專案可以再掛子專案，時數自動累加到上層
• 搜尋、篩選過去的紀錄
• 一鍵把當天或整段期間的工作複製成 Markdown 總結

【隱私】
• 不需要註冊帳號
• 所有資料只存在你的瀏覽器，擴充不會發出任何網路請求
• 沒有廣告，也沒有分析或追蹤工具
• 可以匯出 JSON 備份與 CSV

移除擴充會一併刪除資料，移除前請先到「設定」匯出備份。
```

## 詳細說明（英文）

```text
TodoTracker is a timer in your Chrome toolbar. Click to start, take notes as you work, and copy the day's log as a report when you are done.

Please note: the interface is in Traditional Chinese only for now.

TIMER
• Click the icon to start, and choose a project, a to-do and tags
• Write work notes while the timer runs. They save as soon as you stop typing
• Away from the computer for a while? Decide when you return whether to keep or deduct that time
• Forgot to start the timer? Add the entry by hand

REPORTS
• See total hours for today, this week, this month or a custom range
• Daily trends and a project-by-date heatmap show where your time went
• A calendar view draws each entry at the time it happened

TO-DOS AND SCHEDULES
• Set a priority, a due date and a reminder time, and get a notification when it is time
• See how long each task was open and how long it actually took
• Create to-dos automatically for work that repeats every day or week

PROJECTS AND ENTRIES
• Nest projects, with time added up to the parent project
• Search and filter past entries
• Copy a day or a whole date range as a Markdown summary

PRIVACY
• No account needed
• All data stays in your browser. The extension makes no network requests
• No ads, analytics or tracking
• Export a JSON backup or CSV

Removing the extension also deletes its data, so export a backup from the settings page first.
```

## 圖片資產

所有圖片都是 24 位元 PNG，沒有透明通道，尺寸符合後台要求。商店圖示用 `extension/icons/icon128.png`。

| 後台欄位 | 「中文（台灣）」 | 「英文」 |
| --- | --- | --- |
| 在地化宣傳影片 | 中文影片的 YouTube 網址 | 英文影片的 YouTube 網址 |
| 在地化螢幕截圖 | `docs/images/zh/` 5 張 | `docs/images/en/` 5 張 |

下面幾格不分語言，只填一次：

| 後台欄位 | 內容 |
| --- | --- |
| 通用宣傳影片 | 英文影片的 YouTube 網址 |
| 通用螢幕截圖 | `docs/images/en/` 5 張；先刪掉 0.3.2 版的舊圖 |
| 小型宣傳圖塊 | `docs/images/promo/small-440x280.png` |
| 跑馬燈宣傳圖塊 | `docs/images/promo/marquee-1400x560.png` |

截圖依序上傳：`timer.png`、`report.png`、`calendar.png`、`todos.png`、`entries.png`。英文版標題是英文，介面畫面仍是中文。

## 介紹影片

商店只接受 YouTube 網址，所以要先上傳到 YouTube。瀏覽權限選「公開」或「不公開」（有連結就能看），不要選「私人」。配樂與音效由 `scripts/video/soundtrack.mjs` 合成，沒有使用第三方素材。

### 中文：`docs/video/todotracker-zh.mp4`

標題：

```text
TodoTracker：Chrome 工具列上的工時計時器
```

說明：

```text
按一下開始計時，邊做邊記，收工時把一天的紀錄複製成日報。

• 專案、Todo 與標籤
• 每日趨勢、熱圖與日曆檢視
• 不需要帳號，資料只存在你的瀏覽器

原始碼：https://github.com/Chrouos/TodoTracker
```

### 英文：`docs/video/todotracker-en.mp4`

標題：

```text
TodoTracker: a work timer in your Chrome toolbar
```

說明：

```text
Click to start, take notes as you work, and copy the day's log as a report when you are done.

• Projects, to-dos and tags
• Daily trends, a heatmap and a calendar view
• No account needed. All data stays in your browser

The interface is in Traditional Chinese only for now.

Source code: https://github.com/Chrouos/TodoTracker
```

## 隱私權分頁

隱私權政策網址：`https://github.com/Chrouos/TodoTracker/blob/main/extension/PRIVACY_POLICY.md`

審查人員必須打得開這個網址。如果儲存庫是私人的，請先改成公開，或把政策放到其他公開網頁。

### 單一用途

```text
記錄工作時間，並管理與這些時間相關的專案、Todo 與提醒。
```

```text
Track work time and manage the projects, to-dos and reminders that time belongs to.
```

### 權限理由

| 權限 | 理由 |
| --- | --- |
| `storage` | 在本機儲存工作紀錄、計時器狀態、專案、Todo、排程與設定。 |
| `alarms` | 每分鐘更新圖示上的計時時間，並檢查排程與提醒是否到期。 |
| `idle` | 計時期間偵測使用者是否離開電腦，回來後詢問是否扣除閒置時間。 |
| `notifications` | 排程開出 Todo，或 Todo 到達提醒時間時，顯示桌面通知。 |

沒有主機權限，也不會讀取或修改任何網頁。英文版的理由在 [`extension/STORE_PERMISSIONS.md`](../extension/STORE_PERMISSIONS.md)。

### 遠端程式碼

否。所有程式碼都在上傳的套件內。

### 資料使用

以下是依程式行為整理的建議，送審前請由開發者確認：所有資料類型都不勾選。使用者輸入的內容只存在本機，不會傳送給開發者或第三方。

資料不會出售，也不會用於與單一用途無關的目的或信用評估。
