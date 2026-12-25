# Chrome Web Store 權限說明

以下文字可直接貼到 Chrome Web Store 的權限理由欄位。其他上架資料在 [`docs/store-listing.md`](../docs/store-listing.md)。

## 中文

### storage

用來儲存使用者在 TodoTracker 中建立的 Todo、工作紀錄、計時器狀態、提醒設定與偏好設定。資料儲存在使用者自己的 Chrome 本機儲存空間，extension 不會讀取其他網站資料。

### alarms

用來每分鐘更新圖示上的計時時間，並檢查 Todo 的排程與提醒時間。

### idle

用來偵測使用者是否暫時離開電腦或鎖定螢幕，讓使用者回來後決定是否把閒置時間從工作時間扣掉。

### notifications

用來在 Todo 到達設定的提醒時間，或排程自動開出 Todo 時顯示 Chrome 桌面通知，讓使用者知道該處理哪一項工作。

### Remote code

請選擇：**否，我沒有使用遠端程式碼**。

所有 JavaScript、HTML、CSS 與 extension 功能都直接包在 extension 內，沒有從遠端下載或執行程式碼。

---

## English

### storage

Used to store Todos, work logs, timer state, reminder settings, and user preferences created in TodoTracker. The data stays in the user's local Chrome storage. The extension does not read data from other websites.

### alarms

Used to update the work timer in the background and check scheduled Todo reminders. This allows reminders to trigger at the expected time while Chrome is running.

### idle

Used to detect when the user is away from the computer or the screen is locked, so the user can decide whether to deduct the idle time from their work time.

### notifications

Used to show a Chrome desktop notification when a Todo reaches its reminder time or a schedule creates a Todo, so the user knows which task needs attention.

### Remote code

Select: **No, I am not using remote code**.

All JavaScript, HTML, CSS, and extension functionality are packaged with the extension. The extension does not download or execute code from a remote server.
