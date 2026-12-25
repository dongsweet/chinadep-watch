# Multi-account, variant monitoring, and order-rule design

Status: implementation baseline, November 2026.

## Goals

The system must support:

- a separate console password-change flow;
- multiple target-platform connections with `query` and `order` roles;
- an asset catalog shared by all connections;
- monitoring a whole asset or one concrete goods variant;
- using `<任意>` as a first-class variant scope;
- total-price and unit-price thresholds;
- lower and upper bounds for order rules;
- a safe preview of order-rule matches before any financial action.

Real order creation and payment remain limited by the target platform's CAPTCHA
and cashier flow. A dry-run match is not an order.

## Data hierarchy

The target catalog uses two levels:

```text
target asset (for example, 国航相伴云途・骏连星河・丙午, target asset ID 71)
  -> goods variant (for example, 骏曜星藏)
    -> concrete listing (for example, listing ID 63037, token 2021)
```

A variant is identified by exact `goodsName` within an asset. Concrete listings
are ephemeral and must be fetched again before any order preparation.

The catalog field `goodsNames` populates `asset_variants`. Variant names are not
used as global IDs; every variant belongs to one target asset.

## The `<任意>` scope

`target_goods_name IS NULL` means every concrete variant under an asset.

The API accepts `null`, an omitted value, `""`, `"*"`, or `"<任意>"` and
normalizes all of them to `NULL`. The canonical database representation is
`NULL`; no literal wildcard row is stored in `asset_variants`.

A matching record always resolves `<任意>` to the actual variant and concrete
listing. The wildcard itself is never submitted to the target platform.

Partial unique indexes may be used to enforce one wildcard rule and one rule per
concrete variant:

```sql
CREATE UNIQUE INDEX monitor_concrete_unique
ON asset_monitors(asset_id, target_goods_name)
WHERE target_goods_name IS NOT NULL;

CREATE UNIQUE INDEX monitor_any_unique
ON asset_monitors(asset_id)
WHERE target_goods_name IS NULL;
```

Rules with overlapping wildcard and concrete scopes must not both be enabled for
real ordering, because they could create duplicate orders for one listing.

## Connections and roles

`target_connections` owns credentials and health only. The catalog does not
belong to a connection.

A connection can have either or both roles:

- `query`: synchronizes the asset catalog, listing pages, and prices;
- `order`: owns the session used for order preparation.

The system prefers a connection explicitly assigned to the required role. It
never silently falls back from the order role to an arbitrary connection.

Deleting a connection does not delete the shared asset catalog or its caches. It
disables or removes order rules that depend on that connection.

## Password and credential storage

The console password is salted with `scrypt`; its database representation is
`salt:hash`. Password verification uses `timingSafeEqual`.

Password changes require the current password and a different new password.
`platform_users.session_version` is incremented on change. Every existing console
session becomes invalid, including the session that requested the change.

Target-platform login passwords and SMS codes are not stored. Session and device
tokens are encrypted with AES-256-GCM using a key derived from `APP_KEYS`.
Changing `APP_KEYS` makes saved target tokens unreadable.

## Price semantics

`price_mode` is one of:

- `total`: compare a listing's listed total price;
- `unit`: divide listed total price by that listing's remaining asset count.

Every concrete listing is evaluated separately. Remaining quantities from
different variants or listings are never combined.

Monitoring rules retain a one-sided threshold: alert below `thresholdPrice`.
Order rules use both bounds:

```text
min_price <= evaluated_price <= max_price
```

A real order rule must have a finite `max_price`. The system should compare
normalized integer cents at the boundary to avoid floating-point edge errors.

## Shared market snapshots

Price monitoring is the sole owner of target-market refresh requests. A full
asset snapshot is persisted in `market_snapshots` with all concrete listings,
the source fetch time, page count, and total listing count.

When any enabled monitor for an asset becomes due, the worker fetches that asset
once. Other concrete or wildcard monitor scopes under the same asset reuse the
snapshot. Order rules read the same persisted snapshot and never request target
listings themselves.

An order rule must have an enabled covering monitor: an exact monitor, a
whole-asset wildcard monitor, or any monitor when the order rule itself is
`<任意>`. It inherits the shortest applicable monitor interval. Missing or stale
snapshots fail closed with `waiting_market_data` or `market_snapshot_stale`.

## Order-rule flow

1. The price-monitor scheduler refreshes each due asset once and persists the
   complete listing snapshot.
2. Evaluate enabled order rules every scheduler cycle against the persisted
   snapshot.
3. Resolve the order connection by role.
4. Filter by the concrete variant, or use every variant for `<任意>`.
5. Calculate total and unit prices per listing.
6. Find the cheapest listing inside the inclusive lower/upper bounds.
7. Record a dry-run event and send a Feishu preview.
8. For a future live order, refresh that exact listing immediately before
   preparation and confirm variant, listing ID, token, price, status, and
   remaining quantity.

The first implementation is dry-run only. Live order creation must not be enabled
until the platform's supported CAPTCHA/payment flow is explicitly integrated and
tested. The execution path must also enforce market hours, account health,
identity/wallet/platform binding, pending-order checks, daily limits, cooldown,
and audit logs.

## Order-rule persistence

The rule record contains:

- `asset_id`;
- `target_goods_name` (nullable for `<任意>`);
- `price_mode`;
- `min_price` and `max_price`;
- `order_connection_id` (nullable means the active `order` role);
- `enabled`;
- `dry_run`;
- `daily_limit`;
- `cooldown_seconds`;
- last evaluation, match, fingerprint, and status fields;
- audit records with the resolved listing and rejection reason.

Polling cadence is inherited from price monitors and is not stored on order rules.

## Invite-code finding

The target platform currently exposes a first-trade invite-code flow:

1. `GET /customer/tradeCodeStatus?assetsId=...` checks whether an invite code is
   already bound.
2. `GET /customer/sendTradeCode` sends an SMS code and itself requires a CAPTCHA.
3. `PUT /customer/tradeCode` binds `{ assetsId, tradeCode }`.
4. `POST /trade/order` creates an order using
   `{ goodsChainId, captchaId, validate }` and requires a CAPTCHA every time.
5. Payment is completed in a separate cashier page.

The invite code should be bound interactively after the user completes the
CAPTCHA. It should not be posted into a chat message because it is a transaction
credential. Later order matches still require CAPTCHA and payment handling.

## Rollout

1. Add password change and session-version enforcement.
2. Migrate the catalog to global ownership and add connection roles.
3. Synchronize variants and support whole-asset or concrete-variant monitoring.
4. Add independent order rules, inclusive lower/upper bounds, and dry-run events.
5. Add interactive invite-code binding and order preparation.
6. Add real execution only after a supported CAPTCHA/payment contract exists.
