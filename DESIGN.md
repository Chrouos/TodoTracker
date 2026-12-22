# DESIGN.md — TodoTracker

改編自 getdesign.md 的 OpenCode 分析（terminal-native、全等寬字、暖白底）。
核心：**全等寬字體、暖奶油白底、近黑墨色、4px 圓角只給互動元件、ASCII 括號標記當項目符號、零陰影**。

---

## Color

```css
/* Brand */
--ink:            #201d1d;  /* 標題、內文、主要 CTA 填色 */
--ink-deep:       #0f0000;  /* CTA pressed */
--canvas:         #fdfcfc;  /* 頁面底、卡片面、on-primary 文字 */

/* Surface */
--surface-soft:   #f8f7f7;  /* input 底、次要列 */
--surface-card:   #f1eeee;  /* code snippet、disabled 按鈕 */
--surface-dark:   #201d1d;  /* 唯一的深色區塊（計時器面板） */
--surface-dark-2: #302c2c;  /* 深色區塊內的內嵌列 */
--hairline:       rgba(15,0,0,0.12);
--hairline-strong:#646262;

/* Text */
--text-ink:       #201d1d;
--text-charcoal:  #302c2c;
--text-body:      #424245;
--text-mute:      #646262;
--text-stone:     #6e6e73;
--text-ash:       #6e6c6b;  /* 原 #9a9898 只有 2.8:1；調到在 canvas／soft／card 都過 WCAG AA 4.5:1 的最淺值 */

/* Semantic (Apple HIG ramp) */
--accent:  #007aff;  --accent-hover:  #0056b3;  --accent-active:  #004085;
--danger:  #ff3b30;  --danger-hover:  #d70015;  --danger-active:  #a50011;
--warning: #ff9f0a;  --warning-hover: #cc7f08;  --warning-active: #995f06;
--success: #30d158;
/* 小字用：--accent／--danger 在淺底只有 3–4:1，文字改用這兩個（深色模式各自換成淺色版） */
--accent-text: #0056b3;  --danger-text: #d70015;
```

## Typography

**100% 等寬字。沒有 sans-serif、沒有斜體。**

> Extension 例外（2026-11）：等寬字下中文字距過鬆，`extension/src/styles/tokens.css` 的內文改用 Noto Sans TC（缺字型時退回 PingFang、微軟正黑體；日文介面用日文字型），`--font-mono` 只留給計時器、KPI 數字與 `[+]` 標記。Web 仍是全等寬。

```css
--font: "Berkeley Mono", ui-monospace, SFMono-Regular, "SF Mono",
        Menlo, Consolas, "Liberation Mono", monospace;
```

| Token | Size / Weight / LH | 用在 |
|---|---|---|
| display-xl | 38 / 700 / 1.5 | 頁面主標 |
| heading-md | 16 / 700 / 1.5 | 區塊標題 |
| body-md | 16 / 400 / 1.5 | 內文（預設） |
| body-strong | 16 / 500 / 1.5 | 行內強調、主導覽 |
| button-md | 16 / 500 / 2 | 按鈕 |
| caption-md | 14 / 400 / 2 | 註腳、badge、metadata |

## Spacing

8px 基準，細部有 1 / 2 / 4px。區塊節奏 96px（響應式降到 64 → 48）。

```
xxs 1 · xs 4 · sm 8 · md 12 · lg 16 · xl 24 · xxl 32 · section 96
```

## Radius

只有兩個值在做事：

- `0` — 區塊、面板、導覽、footer（**預設**）
- `4px` — 每一個互動元件（按鈕、input、tab、badge、snippet）
- `9999` — 只有 avatar 圓點

## Elevation

**零 drop shadow。** 深度只靠三種東西：

- Level 1：`1px solid var(--hairline)`
- Level 2：`1px solid var(--hairline-strong)`
- Level 3：`background: var(--surface-dark)` — 全系統唯一的「浮起」表面

## Components

| 元件 | 規格 |
|---|---|
| button-primary | bg ink · text canvas · radius 4 · height 36 · padding-x 20 |
| button-primary:active | bg ink-deep |
| button-secondary | bg canvas · text ink · 1px hairline-strong · radius 4 |
| button-disabled | bg surface-card · text ash |
| tab | 預設 text mute；active 為 text ink + 2px ink 底線 |
| badge | bg surface-dark · text canvas · padding 2/8 · radius 4 |
| input | bg surface-soft · 1px hairline · radius 4 · height 40 · padding 12 |
| input:focus | bg canvas · 1px ink border |
| textarea | 同 input · min-height 96 |
| switch（Extension） | 原生 checkbox + `role="switch"` · 開＝ink 填色、關＝hairline-strong 外框；關閉時隱藏旁邊的數值欄位 |

### 需要注意的 Todo（Extension）

等級只由 `lib/tasks.js` 的 `attentionLevel()` 決定，標籤樣式只寫在 `tokens.css`。

| 等級 | 條件 | 列 | 標籤 |
|---|---|---|---|
| overdue | 逾期 | 左側紅條 + 約 6% 紅底 | 實心紅底、粗體 |
| danger | 緊急（還沒逾期） | 左側紅條，不加底色 | 實心紅底、粗體 |
| warning | 今天到期、高 | 左側琥珀條，不加底色 | 淺琥珀底、無框 |
| 一般、已完成 | 其他 | 不加任何標示 | 無 |

紅底與色條只蓋標題和 meta，備註放在一般底色上，不會跟著備註變長。

Todo 清單第一組是「需要注意」加數量，收所有有等級的 Todo：逾期（最早到期在前）、今天到期（依時間）、緊急、高；每張只列一次，其餘照專案分組，沒有就不顯示這一組。
這一組的 meta 以專案路徑開頭；和上層分開的子 Todo 一律寫出父任務。今天到期且有時間時標籤寫「今天 11:00」，meta 不再重複日期。
一小時內截止（`isDueSoon()`：今天、有時間、剩 60 分鐘以內或已過）排在逾期之前，標籤改實心紅底、左側紅條、不加底色；報表截止提醒與 Popup 提醒列相同，開著的頁面每分鐘檢查一次。
Popup 的 Todo 分頁用同一套順序；計時分頁最上面用一列按鈕提醒逾期與今天到期的數量，只用這兩種標籤，都沒有就不顯示。

### 清單裡的備註預覽（Extension）

Todo 與紀錄清單共用 `.row-item .markdown-preview`，不要各寫一份。

- 收合：約 5 行高（110px），底部淡出；標題與內文同大、粗體；表格只留細線，程式碼自動換行。
- 展開：完整表格、可橫向捲動的程式碼；標題最大 15px，不超過那一列的標題。
- `[+]`／`[-]` 放在內容後面；放得下的短備註直接全部顯示，不淡出也沒有按鈕。

## ASCII 標記

括號標記取代所有圖示式圖示。**`[+]` / `[-]` 一定要是可點的**，
不能拿來當純裝飾的項目符號 —— 使用者看到 `[+]` 就會預期它能展開。

| 標記 | 意思 | 狀態 |
|---|---|---|
| `[+]` | 已收合，點了會展開 | 互動 |
| `[-]` | 已展開，點了會收合 | 互動 |
| `[x]` | 已完成 / 關閉 | 互動或狀態 |
| `[ ]` | 未完成 | 互動 |
| `[>]` | 執行 / 開始 | 互動 |
| `[!]` | 需要注意 | 純狀態 |

靜態的區塊標題不加標記，直接寫文字就好。

> Extension 例外（2026-12）：設定列、主題切換與報表工具列的圖示按鈕改用線條圖示。圖示是 `options.html` 內的 SVG `<symbol>`，16–18px、線寬 1.5、`currentColor`、`aria-hidden`；只有圖示的按鈕必須有可讀名稱與 tooltip。不用圖示庫，也不用 emoji。

## 套用到 TodoTracker 的決定

- 計時器面板是**唯一**的 `surface-dark` 區塊 —— 對應 OpenCode 的 hero TUI mockup。
- Extension 的深色模式跟隨系統 `prefers-color-scheme`，只覆寫 `tokens.css` 的 token；面板上的文字一律用 `--on-dark`。
- 時間數字用等寬字 + `font-variant-numeric: tabular-nums`，跳秒時不會抖動。
- 專案顏色只以 8px 方塊（radius 0）呈現，不做彩色底、不做漸層；彩色底只留給上面的 overdue 列與標籤。Todo 列不重複專案顏色，標題列已經有了。
- 同一件事只說一次：完整日期、開單時間、次要比較放進 tooltip。
- 報表預設只放總覽數字、截止提醒、每日工時和專案時間分配；其餘明細是同層的收合區塊，預設收合，不做巢狀收合（例外：工作區狀態裡已全部完成的專案收成一行）。
- 工作區狀態：完成率是主角，下面一條進度條和一行不為 0 的數量；專案只列還有未完成 Todo 的，逾期的在前。區塊之間用分隔線，框裡不再放框。
- 圖上每個顏色都要有看得見的名稱：專案時間分配就是圖例，清單裡沒有的專案才另外列圖例。
- 設定改了就存，沒有儲存按鈕。
- Todo 勾選框用 `[ ]` / `[x]` 純文字，不用 checkbox 元件。
- 分隔線一律 1px hairline，不用留白或陰影分區。
- 沒有動畫過場；狀態切換即時。Extension 的開關例外：顏色與滑動可有過場（150ms 以內，且只在 `prefers-reduced-motion: no-preference`）。
