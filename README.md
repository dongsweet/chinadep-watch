# chinadep-watch

Egg.js MVP for connecting a user-authorized account to the China Digital Asset Market and later monitoring account-visible market data.

The current web console is available at `/` and uses an SQLite-backed platform account. Set `ADMIN_USERNAME` and `ADMIN_PASSWORD` in `.env` before the first start; the account is created during database initialization. Changing those variables later does not overwrite an existing account.

After signing in to the console, use the `监控平台账号连接` card to submit the target platform's mobile, complete the embedded CAPTCHA, request an SMS code, and submit that code. Successful target sessions are encrypted with `APP_KEYS` before being stored in SQLite; SMS codes and passwords are not stored. If the target returns a living-verification challenge, the console displays the challenge URL for the user to complete.

## Run

```bash
npm install
npm run dev
```

The default local login is `admin` / `admin123` when no environment variables are provided. Change it for any shared environment.

## API

`GET /health` checks that the service is running.

`POST /api/connections/login` accepts:

```json
{
  "mobile": "13800138000",
  "password": "your-password",
  "deviceToken": "optional-browser-device-token"
}
```

The login endpoint calls the target site's password-login API directly. It returns:

- `authenticated` with a session token when login succeeds;
- `challenge_required` with a `challengeUrl` when the target requires living verification;
- `authentication_failed` when the target rejects the credentials.

`POST /api/connections/sms/send` sends an SMS code after the console user completes the target CAPTCHA:

```json
{
  "mobile": "13800138000",
  "validate": "captcha-validate-result",
  "deviceToken": "optional-browser-device-token"
}
```

`POST /api/connections/sms/login` accepts the SMS code:

```json
{
  "mobile": "13800138000",
  "code": "123456",
  "deviceToken": "optional-browser-device-token"
}
```

Both SMS endpoints require the console session from `POST /api/auth/login`. CAPTCHA, SMS, and any face/living verification are intentionally completed by the user in the browser.

`DELETE /api/connections/:id` removes a saved target-platform account. Its account-specific assets, transaction caches, and price-monitor rules are removed with it; the accounts page provides a confirmation button for this action.

## Asset catalog

`POST /api/assets/sync` reads the full public asset catalog, including regular market and专区 assets, from the target platform and upserts it into SQLite by the target platform's asset ID. An optional `mobile` selects a specific connected account (the account is still required by the local API and is used for the request context). Existing databases merge duplicate rows at startup, preferring assets attached to an authenticated connection:

```json
{
  "mobile": "13800138000",
  "pageSize": 50
}
```

`GET /api/assets` lists locally synced assets. Use `q` to search by asset name, issuer, or type and `enabled=true|false` to filter monitoring status. `PATCH /api/assets/:id` accepts `{ "enabled": true }` or `{ "note": "..." }` for local monitoring configuration.

The console is split into three pages:

- `/accounts` manages target-platform logins. The SMS/CAPTCHA flow is opened in a modal; CAPTCHA, SMS, and any face/living verification remain user actions. `POST /api/connections/check` probes the authenticated `/sm/api/customer/myInfo` endpoint and persists `authenticated`/`expired`, last verification time, and the latest error. The account page checks status on load; a failed/expired status is shown explicitly and can be clicked to reopen the SMS verification flow with the mobile prefilled.
- `/products` displays the synced product catalog. The transaction modal separates the current挂牌 list (`GET /api/assets/:id/listings?pageCount=1&pageSize=100`) from the transaction history (`GET /api/assets/:id/transactions?pageCount=1&pageSize=100`). When a product is opened, the browser alternates through both lists' source pages at 350ms intervals, reusing SQLite page caches unless the user explicitly refreshes. AdminLTE 4's official Tabulator Bootstrap 5 table integration provides local pagination, movable columns, and full-result column sorting. The legacy `/api/assets/:id/sales` route remains an alias for挂牌列表.
- Listing and transaction rows expose `totalAssetCount`/`totalRightsCount`, `remainingAssetCount`/`remainingRightsCount`, `listedPrice`, `transactionPrice`, and `unitPrice` (price divided by remaining assets when both values are available). `availableCount` is the target platform's remaining-rights field.
- `/monitoring` manages price thresholds. `POST /api/monitors` creates a rule with `priceMode` (`total` or `unit`) and an independent `intervalSeconds` (60–3600); `PATCH /api/monitors/:id` updates it and `DELETE /api/monitors/:id` removes it. The Egg background scheduler wakes every minute and scans only due rules, whether or not any browser page is open. The same one-minute scheduler checks target-platform login sessions and sends one Feishu alert when an account first becomes expired; a successful relogin allows a later expiry alert. `GET /api/monitors/status` reads the persisted state; append `?force=true` to perform an immediate scan.
- Notification delivery is server-side and independent of the browser. Set `FEISHU_WEBHOOK_URL` and, when the Feishu custom bot enables signing, `FEISHU_SECRET` in `.env`; `FEISHU_ENABLED=false` disables delivery without removing the URL. `GET /api/notifications/status` reports only whether the channel is configured and signed (never the secret), while authenticated `POST /api/notifications/test` sends a test text message. When a monitor first crosses below its threshold, the background worker sends one Feishu text alert; it does not repeat the alert while the price remains below the threshold.
- The configured Feishu custom-bot Webhook is outbound-only. Receiving commands such as “登录” requires a Feishu self-built app with message event subscription, a public HTTPS callback, and its verification credentials; this is separate from the group robot Webhook. The target platform's CAPTCHA is still a user action and cannot be bypassed by the bot, so a future Feishu login flow must either reuse a fresh user-provided CAPTCHA validation or ask the user to complete that step in the web console before sending the SMS.
- `/settings` is the independent system-settings page. It stores the notification prefix in SQLite (`【CHINADEP】` by default) and offers a test-send button; `GET/PUT /api/settings/notification` reads or updates the prefix. Webhook URL and signing secret remain environment-only values.
- Target-platform sessions are actively verified by a read-only asset request at startup and every minute. Explicit target auth responses mark the connection `expired` and clear stale monitor prices; transient network failures are recorded without falsely expiring the token. This probe may keep a sliding idle session alive, but it cannot extend an absolute server-side expiry. The target login response currently exposes no refresh token or documented refresh endpoint, so SMS login is still required when the session expires.

Catalog synchronization and price scanning are read-only against the target platform; this MVP never submits a transaction.

The MVP does not persist passwords, automatically bypass CAPTCHA, complete face verification, or perform trading actions. A production version must encrypt session tokens at rest and apply secret redaction, rate limiting, audit logging, and explicit user consent.
