# Chrome Web Store 商店資訊

商店頁：https://chromewebstore.google.com/detail/todotracker-time-tracker/ifgemlmkljpnmeiniemnpmchpibicgon

權限理由見 `STORE_PERMISSIONS.md`。截圖在 `store-assets/screenshots/`，依檔名順序上傳（商店最多 5 張，每個語言各一套）。

## 截圖

| 順序 | 檔案 | 說明 |
|---|---|---|
| 1 | `1-popup-*.png` | Popup 計時中：目前工作、今日／本週時數、每日目標 |
| 2 | `2-report-*.png` | 本週報表：KPI 與上一期比較、專案與標籤篩選、截止提醒、每日工時 |
| 3 | `3-share-*.png` | 專案與標籤時間分配、Todo Tracker |
| 4 | `4-todos-*.png` | Todo：優先級、逾期與今天到期、子任務、累積工時 |
| 5 | `5-calendar-*.png` | 週日曆：左邊計畫、右邊實際紀錄、截止日 |

## 繁體中文

### 簡短說明

從 Chrome 工具列一鍵計時，把待辦、工作日誌與每日報表串在一起。

### 詳細說明

忙完再回想今天做了什麼、每件事花多久，其實很難記準。TodoTracker 讓你從 Chrome 工具列按一下就開始計時，做事時順手記下進度。

一鍵計時
・計時中可以改工作描述、切換專案、掛上 Todo 或加標籤，不用重開計時
・忘了按開始，可以事後修正開始時間
・離開電腦或鎖定螢幕時會詢問是否扣除閒置時間
・快捷鍵：Alt+Shift+K 開始／停止計時，Alt+Shift+L 開啟側邊欄

邊做邊記
・工作紀錄自動儲存，支援 Markdown 編輯與預覽
・停止計時後補寫紀錄，並可順手把 Todo 標為完成

Todo 與專案
・多層專案，時數自動累加到上層
・父子任務、優先級、截止日期與 Chrome 通知提醒
・設定預估工時，隨時看到已用多少、是否超出
・固定週期的工作可以自動開單
・搜尋標題與備註；點通知直接開到那張 Todo

日曆
・計畫、實際工時與截止日放在同一個週曆上，拖曳即可調整計畫

報表
・今日、本週、本月、全部或自訂區間，並與上一期比較
・依專案或標籤篩選，查看專案與標籤時間分配
・比較預估與實際工時
・列出今天沒有紀錄的空檔，點一下就能補登
・複製 Markdown 日報、匯出 CSV

資料與備份
・資料存在這台瀏覽器的 Chrome 本機儲存空間，不需要帳號
・可匯出 JSON 備份，也可以自動備份到自己的 Google Drive

### 0.3.7 更新內容

・Todo 可設定預估工時，列表、計時 popup 與報表都會比較預估與實際
・報表可依專案與標籤篩選，新增標籤時間分配
・單日報表會列出沒有紀錄的空檔，點擊即可補登
・管理頁 Todo 可以搜尋標題與備註
・Popup 停止計時後可一併完成 Todo
・點 Todo 通知會直接開到該 Todo；管理頁記住上次的分頁
・分頁列支援鍵盤方向鍵切換
・每日摘要通知：列出已逾期與今天到期的 Todo
・通知上可直接開始計時或延後 10 分鐘；計時太久會提醒是否忘了停
・設定頁可發送測試通知
・補登／編輯紀錄可以改標籤；Todo 累積工時含計時中的時間
・修正：改了截止時間或重新打開的 Todo 會再次提醒；閒置時間計算更準確；日文介面翻譯補齊

## English

### Short description

Start a timer from the Chrome toolbar and connect your todos, work notes and daily reports.

### Detailed description

It is hard to remember at the end of the day what you worked on and how long each thing took. TodoTracker starts a timer from the Chrome toolbar with one click and lets you note your progress as you work.

One-click timer
• Change the description, project, Todo or tags while the timer runs
• Forgot to start? Correct the start time afterwards
• When you step away or lock the screen, choose whether to drop the idle time
• Shortcuts: Alt+Shift+K starts or stops the timer, Alt+Shift+L opens the side panel

Notes as you go
• Work notes save automatically, with Markdown editing and preview
• Add notes after stopping, and complete the linked Todo in the same step

Todos and projects
• Nested projects whose hours roll up to their parents
• Subtasks, priorities, due dates and Chrome reminders
• Set an estimate and see how much of it you have used
• Recurring work can create Todos on a schedule
• Search titles and notes; a reminder opens straight to its Todo

Calendar
• Plans, tracked time and due dates on one weekly calendar; drag to adjust plans

Reports
• Today, this week, this month, all time or a custom range, compared with the previous period
• Filter by project or tag and see time by project and by tag
• Compare estimated and actual time
• See untracked gaps in a day and fill them in with one click
• Copy a Markdown daily summary or export CSV

Data and backups
• Data stays in this browser's local Chrome storage; no account needed
• Export a JSON backup, or back up automatically to your own Google Drive

### What's new in 0.3.7

• Set time estimates on Todos and compare them with actual time in the list, the popup timer and reports
• Filter reports by project and tag, and see time by tag
• Single-day reports list untracked gaps you can fill in with one click
• Search Todos by title and notes
• Complete the linked Todo when you stop the timer in the popup
• Todo reminders open straight to the Todo; the management page remembers your last tab
• Switch tabs with the arrow keys
• Daily summary notification of overdue Todos and Todos due today
• Start a timer or snooze 10 minutes right from a notification; get asked if a timer runs too long
• Send a test notification from Settings
• Change tags when adding or editing an entry; a Todo's worked time includes the running timer
• Fixes: reminders fire again after the due time changes or a Todo is reopened; more accurate idle time; complete Japanese translation
