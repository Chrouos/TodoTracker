# TodoTracker

[繁體中文](README.md)

TodoTracker is a Chrome extension that tracks your work time, manages Todos, and reminds you before they are due. Your data stays in your own browser, and you do not need an account.

The current version is 0.3.8 beta. The interface is available in Traditional Chinese, English and Japanese.

<img src="extension/store-assets/screenshots/1-popup-en.png" width="640" alt="The popup with a running timer, estimate progress, due reminders and today's totals">

<img src="extension/store-assets/screenshots/4-todos-en.png" width="640" alt="The Todos tab, with overdue and due-today Todos at the top">

The screenshots use demo data. There are [more screenshots](extension/store-assets/screenshots/) of the reports and the calendar, and an [intro video](extension/store-assets/video/).

## Install

Install it from the [Chrome Web Store](https://chromewebstore.google.com/detail/todotracker-time-tracker/ifgemlmkljpnmeiniemnpmchpibicgon), or load the version in this repository:

1. Download or clone this repository.
2. Open `chrome://extensions` and turn on Developer mode in the top right corner.
3. Click "Load unpacked" and choose the `extension/` folder.
4. Pin TodoTracker to the toolbar.

The store version and the unpacked version have different IDs and do not share data. To switch, export a JSON backup from one and import it into the other.

The extension works on its own. You do not need to run the web app.

## Features

- Timer: start and stop from the popup, the side panel or a shortcut. While it runs, you can change the project, the Todo and the start time, and write work notes.
- Todos: set due times, priorities, estimates and subtasks. Chrome notifies you when a Todo is due, and can send a daily summary.
- Schedules: create Todos automatically on chosen weekdays and times.
- Calendar: plan blocks of time and compare them with the time you tracked.
- Projects: nest projects, with hours added up to the parent. Each project has its own notes and work log.
- Reports: view hours by date range, project and tag. Copy them as Markdown or export CSV.
- Idle detection: after you step away, the computer sleeps or Chrome is closed, you choose whether to deduct that time.

## Data and privacy

- Projects, Todos and work entries are stored in `chrome.storage.local` in this browser. Removing the extension deletes them, so export a JSON backup from Settings first.
- There are no analytics and no ads.
- The extension connects to the network only after you link Google Drive for backups. Backups go straight to your Google Drive. Sign-in tokens are exchanged and refreshed through this project's Supabase Edge Function, but backup contents never pass through it.
- A web page served from port 3000 on this computer can read and write the extension's data. This is how the web app works, so do not run programs you do not trust on port 3000.

See [why each permission is needed](extension/STORE_PERMISSIONS.md) and the [privacy policy](extension/PRIVACY_POLICY.md).

## Web app

`web/` is a Next.js app that you run on your own computer to manage the same data on a larger page. It has no database and reads and writes everything through the extension. Its interface is in Traditional Chinese only. See [web/README.md](web/README.md) (in Chinese) to start it.

## Development

The extension has no build step. After changing `extension/`, reload it in `chrome://extensions`.

Run the unit tests from the repository root with Node.js 22:

```bash
node --test shared/markdown/*.test.mjs extension/src/lib/*.test.js extension/test/*.test.mjs
```

More documentation, in Chinese unless noted:

- [User guide, development and browser tests](extension/README.md)
- [Architecture: storage, timer, web bridge and time rules](docs/ARCHITECTURE.md)
- [Interface rules](DESIGN.md)
- [Contribution guidelines](AGENTS.md) (English)
