# chinadep-watch

Egg.js MVP for connecting a user-authorized account to the China Digital Asset Market and later monitoring account-visible market data.

The current web console is available at `/` and uses an SQLite-backed platform account. Set `ADMIN_USERNAME` and `ADMIN_PASSWORD` in `.env` before the first start; the account is created during database initialization. The password is stored as a salted `scrypt` hash. Changing these environment variables later does not overwrite an existing account. Authenticated users can change the console password from `/settings`; the change invalidates every existing console session.

After signing in to the console, use the `平台登录` page to submit the target platform's mobile, complete the embedded CAPTCHA, request an SMS code, and submit that code. Successful target sessions are encrypted with `APP_KEYS` before being stored in SQLite; SMS codes and target passwords are not stored. If the target returns a living-verification challenge, the console opens the challenge URL with a one-time callback state. After verification, the target redirects to `/living-check-callback.html?state=...&token=...`; the server exchanges that token through the target's `verifyLivingCheck` endpoint and saves only the resulting official target session. The 502 page seen before this fix was the target site's failed verification redirect, not a completed account login. `CHINADEP_LIVING_CHECK_RETURN_URL` defaults to `https://cd.sweethome.vip/living-check-callback.html`.

Connections can be assigned the `query` and/or `order` role. Cards display the current roles read-only; changes require opening `编辑角色` and saving the editor, or selecting initial roles while adding a new account. This prevents a single mis-click from transferring a production role. A role is assigned to at most one connection at a time, and saving an overlapping role shows a transfer confirmation. If initial roles are not selected, a new connection automatically takes the open role; when both roles are occupied, the new connection remains unassigned. Existing accounts keep their current roles when logged in again. The shared catalog is not owned by a connection, so deleting a connection preserves synced assets and caches. Order rules that name a deleted order connection are disabled.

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

`PUT /api/connections/:id/roles` accepts `{ "roles": ["query"] }`, `{ "roles": ["order"] }`, or both role names. Assigning a role removes it from every other connection.

`DELETE /api/connections/:id` removes a saved target-platform account. Shared assets and caches are preserved; dependent order rules are disabled. The accounts page provides a confirmation button for this action.

`PUT /api/auth/password` accepts `{ "currentPassword": "...", "newPassword": "..." }`. New passwords must contain 8–128 characters. A successful change increments the user's session version and invalidates all existing console sessions.

## Asset catalog

`POST /api/assets/sync` reads the full public asset catalog, including regular market and专区 assets, from the authenticated connection assigned the `query` role and upserts it into SQLite by the target platform's asset ID. Assets are global; the sync does not require or silently choose a mobile number:

```json
{
  "pageSize": 50
}
```

The target catalog can expose multiple goods variants under one asset. For example, asset `国航相伴云途・骏连星河・丙午` includes `骏逸福藏`, `骏泽云藏`, and `骏曜星藏`. These are stored in `asset_variants` and selected by exact `targetGoodsName`. A concrete listing remains ephemeral and is identified by its listing ID plus token during execution.

`GET /api/assets` lists locally synced assets and their `variants`. Use `q` to search by asset, issuer, type, or variant and `enabled=true|false` to filter asset status. `PATCH /api/assets/:id` accepts `{ "enabled": true }` or `{ "note": "..." }` for local configuration.

The console has dedicated accounts, products, monitoring, order-rule, and settings pages:

- `/accounts` manages target-platform logins. The SMS/CAPTCHA flow is opened in a modal; CAPTCHA, SMS, and any face/living verification remain user actions. `POST /api/connections/check` probes the authenticated `/sm/api/customer/myInfo` endpoint and persists `authenticated`/`expired`, last verification time, and the latest error. The account page checks status on load; a failed/expired status is shown explicitly and can be clicked to reopen the SMS verification flow with the mobile prefilled.
- `/products` displays the synced product catalog. The transaction modal separates the current挂牌 list (`GET /api/assets/:id/listings?pageCount=1&pageSize=100`) from the transaction history (`GET /api/assets/:id/transactions?pageCount=1&pageSize=100`). When a product is opened, the browser alternates through both lists' source pages at 350ms intervals, reusing SQLite page caches unless the user explicitly refreshes. AdminLTE 4's official Tabulator Bootstrap 5 table integration provides local pagination, movable columns, and full-result column sorting. The legacy `/api/assets/:id/sales` route remains an alias for挂牌列表. When an enabled price monitor supplies a latest snapshot, the row exposes `按最低可买价下单` when the listing is neither frozen nor already trading. For market-board listings (`tradeBoard = 0`), a zero rights counter does not make the listing unbuyable. Special-board listings (`tradeBoard = 1`) and unit-price calculations additionally require positive remaining quantity because they rely on redeemable rights. The link locks the selected listing ID, opens the standard confirmation page with that displayed price as the maximum, and repeats live-listing, invite-code, CAPTCHA, and explicit-confirmation checks.
- Listing and transaction rows expose `totalAssetCount`/`totalRightsCount`, `remainingAssetCount`/`remainingRightsCount`, `listedPrice`, `transactionPrice`, and `unitPrice` (price divided by remaining assets when both values are available). `availableCount` is the target platform's remaining-rights field.
- `/monitoring` manages price thresholds and owns all market-data refreshes. `POST /api/monitors` creates a rule with `targetGoodsName`, `priceMode` (`total` or `unit`), and an independent `intervalSeconds` (5–3600); `PATCH /api/monitors/:id` updates it and `DELETE /api/monitors/:id` removes it. Omitting `targetGoodsName` or sending `null`, `""`, `"*"`, or `"<任意>"` selects the whole-asset wildcard scope; it is stored as SQL `NULL`. When any due monitor needs an asset, the background worker fetches that asset's complete listing set once and persists it in `market_snapshots`; monitors for other variants of the same asset reuse that snapshot. The price scheduler runs every second; due checks use the greater-than-or-equal boundary with a 250 ms clock-drift tolerance, so a 5-second rule is not skipped merely because the next worker tick arrives milliseconds early, and is not fired noticeably early either. The independent account-health scheduler remains at ten minutes and sends one Feishu alert when an account first becomes expired. `GET /api/monitors/status` reads the persisted state; append `?force=true` to refresh due rules immediately. An active low-price alert exposes a `快速下单` link that carries the monitor, asset, variant, price mode, and alert threshold directly to the confirmation page; this path does not require a saved order rule. The server verifies that the source monitor is still enabled and active before issuing a ten-minute confirmation attempt.
- `/order-rules` manages independent order rules. Each rule selects an asset, an optional concrete variant (or `<任意>`), `total`/`unit` price mode, inclusive `minPrice`/`maxPrice`, order connection, daily limit, and cooldown. It has no polling interval and never requests the target platform directly; it reads the latest snapshot produced by a covering enabled price monitor and fails closed when that snapshot is missing or stale. `POST /api/order-rules/check` evaluates rules against the current cached monitor snapshot. Overlapping enabled wildcard and concrete rules are rejected. Background evaluation remains preview-only.
- A matched rule exposes `/order-confirm.html?ruleId=...`. Loading this page creates a ten-minute, single-use order attempt from the latest cached monitor snapshot (variant, buyability and price bounds already enforced) without re-reading the target listing feed. The page checks the target platform's trade-invite status for that asset, sends/binds the SMS invite code when required, and requires a separate CAPTCHA before final submission. The exact listing is verified when that short-lived attempt is created. Final submission uses that already-reviewed listing ID and goes directly to the target order endpoint without another market-list request, avoiding an extra delay while competing for a listing. The payment page remains the final amount check. Duplicate or uncertain submissions are never retried automatically. A user can instead schedule that same prepared attempt for a selected second-level time after binding the invite code and manually satisfying the CAPTCHA. Scheduled state, the CAPTCHA token, and its configured 1–10 minute validity live only in process memory, never in SQLite; the order result is persisted normally. A restart or cancellation discards the schedule without submitting, and the page polls only the local attempt status to display the resulting cashier link. A successful target order returns a cashier link; the system does not receive or handle payment credentials.
- The console header also has an opt-in `浏览器提醒` bell. After the browser grants notification permission, any open console tab polls active alerts every 15 seconds and emits a deduplicated system notification plus an in-page toast for new price alerts and expired target accounts. The service worker handles notification clicks on mobile browsers. This browser channel requires at least one console tab to remain open; server-side Feishu delivery continues when no browser is open.
- Notification delivery is server-side and independent of the browser. Set `FEISHU_WEBHOOK_URL` and, when the Feishu custom bot enables signing, `FEISHU_SECRET` in `.env`; `FEISHU_ENABLED=false` disables delivery without removing the URL. `GET /api/notifications/status` reports only whether the channel is configured and signed (never the secret), while authenticated `POST /api/notifications/test` sends a test text message. When a monitor first crosses below its threshold, the background worker sends one Feishu card alert; it does not repeat the alert while the price remains below the threshold. The card contains a `快速下单` button pointing to the public console confirmation page with the monitor scope and threshold. Connection-expiry alerts are also cards and contain a `重新登录` button that opens `/accounts.html?connectionId=...` for the affected target account. `PUBLIC_BASE_URL` must be set to a browser-reachable console origin (the deployed default is `https://cd.sweethome.vip`); an unset public URL falls back to a text-only notification. Closing and reopening the target-login modal destroys and reloads the CAPTCHA so another account receives a fresh challenge.
- The configured Feishu custom-bot Webhook is outbound-only. Receiving commands such as “登录” requires a Feishu self-built app with message event subscription, a public HTTPS callback, and its verification credentials; this is separate from the group robot Webhook. The target platform's CAPTCHA is still a user action and cannot be bypassed by the bot, so a future Feishu login flow must either reuse a fresh user-provided CAPTCHA validation or ask the user to complete that step in the web console before sending the SMS.
- `/settings` is the independent system-settings page. It stores the notification prefix in SQLite (`【CHINADEP】` by default) and offers Feishu and browser test-send buttons; `GET/PUT /api/settings/notification` reads or updates the prefix. Webhook URL and signing secret remain environment-only values. The same page configures a persisted market scan window through `GET/PUT /api/settings/market-schedule`. Defaults are enabled, `08:50–18:10`, and `Asia/Shanghai`; environment defaults are `MARKET_SCAN_ENABLED`, `MARKET_SCAN_TIMEZONE`, `MARKET_SCAN_START_TIME`, and `MARKET_SCAN_END_TIME`. Background price scans and account-health probes do not contact the target platform outside the window. An authenticated forced price check remains available for diagnostics.
- Target-platform sessions are actively verified by a read-only asset request at startup and every minute. Explicit target auth responses mark the connection `expired` and clear stale monitor prices; transient network failures are recorded without falsely expiring the token. This probe may keep a sliding idle session alive, but it cannot extend an absolute server-side expiry. The target login response currently exposes no refresh token or documented refresh endpoint, so SMS login is still required when the session expires.

Catalog synchronization, price scanning, and background order-rule evaluation are read-only against the target platform. A live order is submitted only after the authenticated user opens the confirmation page, reviews the exact listing and price, completes the target-platform CAPTCHA, and explicitly clicks the final order button.

The application does not persist target passwords, SMS invite codes, or CAPTCHA validation results, and it does not receive payment credentials. Payment remains in the target platform's separate cashier. The full design is recorded in [docs/multi-account-ordering-design.md](docs/multi-account-ordering-design.md).
