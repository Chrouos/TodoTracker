# Repository Guidelines

## Project Structure & Module Organization

- `extension/` contains the Chrome Manifest V3 extension and has no build step. `src/background.js` handles the service worker; `src/popup/` and `src/options/` contain UI; shared logic lives in `src/lib/`.
- `web/` is the Next.js 16 App Router application. Routes are under `web/app/`, reusable UI is in `web/components/`, and bridge/state/domain helpers are in `web/lib/`.
- `extension/src/lib/` and `web/lib/` contain parallel domain logic; keep their data shapes and behavior aligned. `shared/markdown/` holds the Markdown code that `web/` imports.
- `docs/` holds the architecture document, the Google Drive setup guide, calendar screenshots, and past Superpowers planning documents. `DESIGN.md` holds the interface rules.
- `supabase/functions/drive-oauth/` serves the Google Drive sign-in. `supabase/schema.sql` and `supabase/migrations/` belong to a cloud plan that is not built.

## Build, Test, and Development Commands

Run web commands from `web/`:

```bash
npm install             # install dependencies
npm run dev             # start Next.js at localhost:3000
npm run typecheck       # run TypeScript checks
npm test                # run web/lib tests with Node's test runner
npm run build           # create a production build
npm run start           # serve the production build
```

Run the extension tests from the repository root with Node’s built-in runner:

```bash
node --test shared/markdown/*.test.mjs extension/src/lib/*.test.js extension/test/*.test.mjs
```

Browser tests (`extension/test/*.browser.mjs`) need Playwright; [extension/README.md](extension/README.md#瀏覽器測試) lists the commands and requirements. GitHub Actions (`.github/workflows/ci.yml`) runs the unit tests in four time zones, the web checks and build, and the browser tests. Time logic must not assume `Asia/Taipei`: build test times with local constructors (`new Date(y, m, d, h)`), not `+08:00` strings. `web/lib/parity.test.mjs` feeds the same random inputs to `extension/src/lib` and `web/lib`; extend it when you change shared logic. `extension/test/audit.browser.mjs` (with `AXE_PATH`) checks every view for console errors and serious axe problems.

Load `extension/` through `chrome://extensions` to manually verify popup and options changes.

## Coding Style & Naming Conventions

Use two-space indentation, semicolons, and the existing single-quote JavaScript/TypeScript style. Use `camelCase` for variables and functions, `PascalCase` for React components, and kebab-case for route or asset names. There is no configured formatter or linter, so keep changes consistent with nearby code and preserve the shared `db.js`/`bridge.ts` I/O boundaries.

## Testing Guidelines

Add focused tests beside the implementation (`*.test.js`, `*.test.mjs`, or `*.test.ts`). Cover pure domain logic and edge cases, especially time boundaries, tree aggregation, and cross-interface data compatibility. Run the full Node test command and `npm run typecheck` for relevant changes.

## Commit & Pull Request Guidelines

Use concise Conventional Commit-style subjects such as `feat: ...`, `fix: ...`, and `docs: ...`. PRs should explain behavior changes, list validation commands, link related issues when applicable, and include screenshots or a short recording for UI changes. Update relevant README or architecture documentation when workflows or data contracts change.

## Security & Configuration Tips

Keep `extension-key.pem` private and backed up; it determines the ID of the unpacked extension. Store local web overrides in uncommitted `web/.env.local`. The web app must run on `localhost` or `127.0.0.1` at port 3000 because `extension/src/background.js` rejects messages from any other origin.
