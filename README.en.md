# TodoTracker

[繁體中文](README.md) | English

A timer in your Chrome toolbar. Click to start, take notes as you work, and copy the day's log as a report when you are done.

No account and no server. All data stays in your own browser.

![The popup with a timer running, a project and to-do selected, and work notes being written](docs/images/en/timer.png)

Introduction video: [`docs/video/todotracker-en.mp4`](docs/video/todotracker-en.mp4)

> The interface is in Traditional Chinese only for now. This page gives the Chinese label next to each button it mentions.

## Install

1. Download this repository and open `chrome://extensions` in Chrome.
2. Turn on **Developer mode** in the top right corner.
3. Choose **Load unpacked** and select the `extension/` folder.
4. Pin TodoTracker to the toolbar.

There is no build step. After updating the code, press reload on the extensions page.

To see it with data first, open `[管理]` (Manage) → 設定 (Settings) → 載入展示資料 (Load demo data). This **clears your current data first**, so export a backup if you already have entries.

## Daily use

1. Click the toolbar icon, write what you are doing, pick a project and to-do if you like, and press 開始計時 (Start).
2. Write what happens in 工作紀錄 (Work notes). `[時間]` inserts the current time. Notes save themselves half a second after you stop typing.
3. Press 停止 (Stop) when you finish. The entry is saved.
4. At the end of the day, press `[複製今日]` (Copy today) and paste the summary into your report.

The summary is Markdown. Its fixed labels are in Chinese:

```markdown
## 2026-07-30 工作總結

總時數 **2h 00m** · 2 筆

### Internal tools — 2h 00m

- **09:00–10:30** Fix import errors · 1h 30m
  - 09:12 The API returns inconsistent formats
  - 09:40 Switched to batch queries
- **15:30–16:00** Write docs · 30m
```

## Features

### Timer

- Change the project, to-do, tags or description while the timer runs.
- If you leave the computer for more than 15 minutes (adjustable), TodoTracker asks whether to keep or deduct that time when you return. If you deduct it, the work before you left becomes one entry and the timer continues from the moment you came back.
- Closing the browser does not lose time. If you shut down without stopping the timer, you are asked about that gap the next time you open Chrome.
- If you forgot to start the timer, add the entry by hand under 紀錄 (Entries).

### Reports

![Report with daily trends per project and a heatmap](docs/images/en/report.png)

Pick today, this week, this month or a custom range. See total hours, daily trends, a project-by-date heatmap, and the days on which each to-do moved forward.

![Calendar view with each entry drawn at the time it happened](docs/images/en/calendar.png)

The daily review can switch to a calendar that draws each entry at the time it happened.

### To-dos and schedules

![To-do list with priority, due date, age and time spent](docs/images/en/todos.png)

- Set a priority, a due date and a reminder time. Chrome shows a notification when it is time.
- Opened and closed times are recorded automatically, so you can see how long a task was open and how long it actually took.
- Turn recurring work into a schedule, and a to-do is created for you at the set time.

### Projects and entries

![Entries page with search, filters and one-click summary](docs/images/en/entries.png)

- Nest projects to any depth. Time adds up to the parent project.
- Search and filter past entries, then copy a summary or export CSV.

## Data and privacy

- Data is stored only in `chrome.storage.local`. The extension makes no network requests.
- Removing the extension deletes the data. Before removing it or changing computers, export a JSON backup under `[管理]` → 設定.
- Permissions:

| Permission | Purpose |
|---|---|
| `storage` | Store entries, to-dos and settings |
| `alarms` | Update the time on the icon and check schedules and reminders every minute |
| `idle` | Detect when you leave the computer |
| `notifications` | Show reminders |

See the [privacy policy](extension/PRIVACY_POLICY.md) for details.

## Web app (optional)

`web/` is a larger-screen interface to the same data. It runs on your own computer, has no database of its own, and reads and writes the data inside the extension.

```bash
cd web
npm install
npm run dev
```

Open <http://localhost:3000>. When the top left corner shows 已連線擴充 (Connected), it is ready.

The web app connects only to an extension loaded from `extension/`, and only from `localhost` or `127.0.0.1`. The store package has this connection removed. See [`web/README.md`](web/README.md) (in Chinese) for more.

## Development

```bash
(cd extension && node --test)   # extension unit tests
(cd web && npm test)            # web unit tests
node scripts/e2e.mjs            # walk through the main flows in real Chrome
node scripts/screenshots.mjs    # retake docs/images/zh and en
node scripts/video.mjs en       # rebuild the introduction video, needs ffmpeg; use zh for Chinese
node scripts/pack.mjs           # build dist/TodoTracker-<version>.zip for the store
```

You need Node.js 24 and Google Chrome. The scripts open a separate Chrome and never touch your everyday data.

```
extension/   Chrome extension (Manifest V3), no dependencies
web/         Next.js web app
scripts/     end-to-end test, screenshots, video and packaging
docs/        store listing, screenshots, video and planning documents
supabase/    draft tables for cloud sync, not connected yet
```

### Design decisions

- **The timer stores only its start time.** Manifest V3 shuts down the background worker after about 30 seconds of inactivity, so elapsed time is always now minus the start time, never a counter in memory.
- **Every write to entries, to-dos and settings goes through `extension/src/lib/db.js` and waits its turn.** The popup, the management page and the background worker can all write at once, and queueing keeps them from overwriting each other.
- **Charts are hand-written SVG.** The extension needs no bundler, and a reload is enough to see a change.

## Documents

These documents are mostly in Chinese.

| Document | Contents |
|---|---|
| [`docs/store-listing.md`](docs/store-listing.md) | Chrome Web Store listing, in Chinese and English |
| [`extension/README.md`](extension/README.md) | How to use the extension, and its file structure |
| [`web/README.md`](web/README.md) | Web app pages and environment variables |
| [`DESIGN.md`](DESIGN.md) | Design rules |
| [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) | Plan for cloud sync and teams, not implemented |

When loaded from `extension/`, the extension ID is fixed by `key` in `manifest.json`, and the web app connects to that ID. `extension-key.pem` is the matching private key. It is needed only to sign your own `.crx`, and it is listed in `.gitignore`.

## License

[MIT](LICENSE)
