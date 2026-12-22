# Chrome Web Store 權限說明

以下文字可直接貼到 Chrome Web Store 的權限理由欄位。

## 中文

### storage

用來儲存使用者在 TodoTracker 中建立的 Todo、工作紀錄、計時器狀態、提醒設定與偏好設定。資料儲存在使用者自己的 Chrome 本機儲存空間，extension 不會讀取其他網站資料。

### alarms

用來每分鐘更新工作計時器狀態，並檢查 Todo 的排程、提醒時間與每日摘要。使用者連結 Google Drive 後，也用來每小時檢查是否需要備份。這些工作需要在 Chrome 背景執行時準時觸發。

### idle

用來偵測使用者是否暫時離開電腦或鎖定螢幕，避免把閒置時間錯誤計入工作時間。

### notifications

用來顯示 Chrome 桌面通知，包含 Todo 到期提醒、排程建立的 Todo、每日摘要、計時過長、閒置後返回，以及用快捷鍵開始或停止計時。

### sidePanel

用來在 Chrome 側邊欄顯示與 popup 相同的計時與 Todo 畫面。使用者主動開啟時才會顯示。側邊欄不會讀取使用者瀏覽的網頁。

### unlimitedStorage

用來在本機保存使用者多年累積的工作紀錄與筆記。資料量可能超過 Chrome 預設的本機儲存上限，超過後新的紀錄會無法儲存。

### identity 和 Google Drive API 網域

使用者主動連結 Google Drive 時，用來開啟 Google 登入視窗取得授權，並呼叫 Drive API 儲存和還原使用者自己的 TodoTracker 備份。使用 `drive.file` 權限範圍，只能存取 TodoTracker 建立的檔案。

### Supabase 網域

用來向 TodoTracker 的 Supabase Edge Function 交換及更新 Google OAuth 權杖。只有使用者連結 Google Drive 後才會連線。備份內容由擴充套件直接傳給 Google Drive，不會經過 Supabase。

### Remote code

請選擇：**否，我沒有使用遠端程式碼**。

所有 JavaScript、HTML、CSS 與 extension 功能都直接包在 extension 內，沒有從遠端下載或執行程式碼。

---

## English

### storage

Used to store Todos, work logs, timer state, reminder settings, and user preferences created in TodoTracker. The data stays in the user's local Chrome storage. The extension does not read data from other websites.

### alarms

Used to update the work timer every minute and to check Todo schedules, reminders, and the daily digest. After the user connects Google Drive, it also checks every hour whether a backup is needed. These tasks must run on time while Chrome is in the background.

### idle

Used to detect when the user is away from the computer or the screen is locked, so idle time is not incorrectly counted as work time.

### notifications

Used to show Chrome desktop notifications for due Todos, Todos created by a schedule, the daily digest, a timer that has run too long, a return from idle, and a timer started or stopped by keyboard shortcut.

### sidePanel

Used to show the same timer and Todo view as the popup in Chrome's side panel. It opens only when the user asks for it. The side panel does not read the pages the user visits.

### unlimitedStorage

Used to keep years of the user's work logs and notes on the device. This data can grow past Chrome's default local storage limit, after which new entries could not be saved.

### identity and Google Drive API host

Used to open the Google sign-in window when the user connects Google Drive, then call the Drive API to save and restore the user's TodoTracker backups. The `drive.file` scope limits access to files that TodoTracker created.

### Supabase host

Used to exchange and refresh Google OAuth tokens through TodoTracker's Supabase Edge Function. The extension connects to it only after the user connects Google Drive. The extension sends backup contents directly to Google Drive, never through Supabase.

### Remote code

Select: **No, I am not using remote code**.

All JavaScript, HTML, CSS, and extension functionality are packaged with the extension. The extension does not download or execute code from a remote server.
