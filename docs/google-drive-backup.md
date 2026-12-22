# 設定 Google Drive 備份的授權

這份文件說明如何用自己的 Google Cloud 與 Supabase 專案架設備份授權。一般使用者不需要這些步驟，使用方式見[使用說明](../extension/README.md#google-drive-備份)。

授權有兩種。`extension/src/lib/drive-oauth-config.js` 的 `driveOAuthEndpoint` 有值時，擴充使用跨瀏覽器授權，Dia 等 Chromium 瀏覽器也能連結。值是空字串時，擴充使用 Chrome 原生授權。目前的版本使用跨瀏覽器授權。

## 跨瀏覽器授權

1. 在 Google Cloud 啟用 Google Drive API，並在 OAuth 同意畫面加入 `https://www.googleapis.com/auth/drive.file` 權限範圍。測試模式下，把測試帳號加到名單。測試模式的 Drive 授權七天後到期。
2. 在同一個 Google Cloud 專案建立 **Web application** 類型的 OAuth 用戶端。若已有 Chrome Extension 類型的用戶端，兩者要在同一個專案。授權重新導向 URI 填 `https://<project-ref>.supabase.co/functions/v1/drive-oauth/callback`。
3. 在 Supabase 的 Edge Function Secrets 設定：

   | 名稱 | 值 |
   |---|---|
   | `GOOGLE_DRIVE_CLIENT_ID` | 上一步的用戶端 ID |
   | `GOOGLE_DRIVE_CLIENT_SECRET` | 上一步的用戶端密鑰，只放在這裡 |
   | `GOOGLE_DRIVE_REDIRECT_URI` | 上一步的完整 URI |
   | `GOOGLE_DRIVE_EXTENSION_IDS` | 允許的擴充 ID，以逗號分隔 |

4. 在儲存庫根目錄部署函式：

   ```sh
   supabase functions deploy drive-oauth --project-ref <project-ref> --no-verify-jwt
   ```

   Google 的回呼沒有 Supabase JWT，所以要加 `--no-verify-jwt`。函式會自己驗證授權狀態與 PKCE，並且只回傳到允許的擴充 ID。
5. 把 `driveOAuthEndpoint` 設為 `https://<project-ref>.supabase.co/functions/v1/drive-oauth`。
6. 把 `https://<project-ref>.supabase.co/*` 加到 `extension/manifest.json` 的 `host_permissions`。只加這個專案的網域。
7. 重新載入擴充，再[確認結果](#確認結果)。

已經用 Chrome 原生授權連結的使用者可以繼續備份，重新連結後才會改用跨瀏覽器授權。

## Chrome 原生授權

1. 在 Google Cloud 啟用 Google Drive API，並在 OAuth 同意畫面加入 `https://www.googleapis.com/auth/drive.file` 權限範圍。測試模式下，把測試帳號加到名單。
2. 建立 **Chrome Extension** 類型的 OAuth 用戶端，Item ID 填 `chrome://extensions` 顯示的 TodoTracker ID。
3. 把用戶端 ID 填到 `extension/manifest.json` 的 `oauth2.client_id`。
4. 把 `driveOAuthEndpoint` 設為空字串。
5. 重新載入擴充，再[確認結果](#確認結果)。

Google 的說明見 [Chrome 擴充的 OAuth 設定](https://developer.chrome.com/docs/extensions/how-to/integrate/oauth)。

## 確認結果

1. 在設定頁連結 Google Drive，按「立即備份」。
2. 確認 Google Drive 出現 `TodoTracker-*.json`。
3. 按「載入備份版本」，確認可以找到並匯入這個檔案。
4. 重新啟動瀏覽器，確認仍然可以載入備份版本。

使用跨瀏覽器授權時，請在 Dia 與 Chrome 各做一次。
