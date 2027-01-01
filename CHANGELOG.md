# Changelog

All notable changes to this project will be documented here.

Format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).
This project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [1.6.0] — 2027-01-01

### Fixed
- Now and then a dongle answers for up to a minute with a blank reply (no serial number, zeros), which became a battery with no serial number at 0 % SOC and 0 % SOH, with false `soh_warn`, `offline` and `online` events. Replies that cannot be true (blank, no SOC, impossible SOC, SOH or cell voltages) now count as no answer.
- `hybrid`: a battery whose dongle does not answer keeps its last reading until the cloud has a later one. Before, the cloud's reading was shown at once, however old (seen in the wild: 36 % from two days earlier for a battery at 85 %).

### Added
- An SOC that changes faster than a battery can charge or discharge is shown only once it has lasted 2 minutes.
- Library exports `readingProblem()`, `localReadingProblem()`, `isSocJump()` and `isLaterReport()`.
- `Battery.isHeating` (optional) and the `BMS_HEATING_BIT` export: bit 14 of the BMS state register, set while the pack's heater is on. Read from both the cloud and the local dongles.

### Changed
- `isBalancing` / `BMS_BALANCING_BIT` are now documented as unconfirmed. Felicity does not document the register, and bit 6 is also set mid-charge with the cells a few mV apart, so it may not mean active balancing. Behaviour is unchanged; use `cellDelta` to judge imbalance.

## [1.5.1] — 2026-12-17

### Fixed
- Cloud login works again after Felicity's December 2026 server upgrade. Requests now use the Fsolar app 4.x API paths (`/app/base/userlogin`, `/app/device/...`) and headers (`source`, `version`, `Node`, `lang`); before, every login failed with "please update your app to the latest version".
- Accounts that Felicity moved to the European site are switched to `shine-api-eu.felicitysolar.com` automatically (region header `Node: EU`) when the international site refuses them.

### Added
- `apiNodeFor()`, `EU_API_HOST` and `APP_VERSION` exports; `felicityRequest()` takes optional extra headers.

## [1.5.0] — 2026-12-16

### Added
- **Local mode:** read each battery's Wi-Fi dongle directly on the LAN (TCP 53970), with fresh data every ~5 s instead of the cloud's 5-minute reports, and without internet or a Felicity account. Configure with `FELICITY_LOCAL_HOSTS=[alias@]host[:port],…`.
- **Data source selection:** `FELICITY_SOURCE` = `cloud` | `local` | `hybrid`. Hybrid takes live values from the dongles and alias, exact model, rated energy and cloud-only counters from the cloud; a battery whose dongle does not answer comes from the cloud, and local data keeps flowing if the cloud fails. Unset keeps today's cloud-only behaviour unless local hosts are configured.
- `FelicityClient` options `localHosts` and `source`, and a `source` getter. `user`/`pass` are now optional when `source` is `"local"`.
- Library exports: `parseLocalHosts()`, `resolveSource()`, `queryDongle()`, `buildLocalBattery()`, `LOCAL_COMMANDS`, `LOCAL_PORT`, `LOCAL_KNOWN_MODELS`, `LOCAL_POLL_MS_DEFAULT`, types `LocalHost`, `DataSource`.
- `startPoller()` option `pollMs` (defaults to `FELICITY_POLL_MS`, as before).
- Add-on: `local_hosts` and `source` options; `felicity_user` / `felicity_pass` become optional for local mode. Add-on version now follows the package version (1.5.0).

### Changed
- `FELICITY_POLL_MS` defaults to 5 s when reading dongles (`local`/`hybrid`); cloud-only stays 30 s.
- Only the dongle's read commands are ever sent; the port has no authentication. See README § "Local mode (LAN)" for the security notes (each battery keeps its own Wi-Fi access point).

## [1.4.2] — 2026-12-16

### Fixed
- `Battery.batCycleIndex` was always `null` on newer BMS firmware (e.g. 204), which reports the BMS cycle counter as `loopCount` instead of `batCycleIndex`. It now falls back to `loopCount`.
- `get_lifetime_stats` (MCP) no longer shows `0` cycles used when the firmware does not report a cycle count; it says so instead. The REST `/lifetime-stats` response is unchanged.

## [1.4.1] — 2026-12-15

### Added
- `Battery.bmsFirmware` and `Battery.wifiFirmware` (optional): BMS firmware (device list `bpVersion`, falling back to snapshot `controlVersion`; e.g. `"203"`, shown as 2.03 in the Fsolar app) and Wi-Fi dongle firmware (`moduleVersion`, e.g. `"2.10"`). `""` and `"65535"` from the cloud become `null`.
- `Battery.reportSeenAt` (optional): ISO time, by this server's clock, at which the battery's current `dataTime` was first seen. `FelicityClient` sets it; it stays put while the battery keeps sending the same report.

### Fixed
- `stale_data` alert and webhook: `dataTime` is in the Felicity plant's time zone, but it was read as the server's local time. With a plant one hour ahead of the server, a battery that had stopped reporting was only flagged after ~90 min instead of 30. Staleness now uses `reportSeenAt` when present, and falls back to `dataTime` otherwise (unchanged for hand-built `Battery` objects).

## [1.4.0] — 2026-12-15

### Added
- `FELICITY_API_HOST` env var / `FelicityClient({ apiHost })` option / `api_host` add-on option — selects the Felicity cloud API host, ahead of Felicity splitting its cloud into regional nodes (international vs. EU). Accepts a bare hostname or an `https://` URL; unset/empty keeps the current international host, so there is no behaviour change by default. Login and every data call go to the same host, since tokens are node-specific. Invalid values (plain `http`, embedded credentials, path/query/fragment) are rejected at startup instead of silently redirecting credentials. The resolved host is logged in the `server started` line. New exported helper: `resolveApiBaseUrl()`.
- SOC estimates alongside the BMS SOC (which is unchanged): `computeSocEstimates()` / `ocvSoc()` / `LFP_OCV_CURVE` (library), `get_soc_estimates` (MCP) and `GET /soc` (REST). Per-cell and per-pack SOC from cell voltage via an LFP open-circuit-voltage curve, with a `confidence` flag (`high` / `low` in the 3.27–3.33 V plateau / `load` when current flows), plus `socPeer`/`socDrift` — the pack's BMS SOC vs the mean of packs whose mean cell voltage is within 3 mV, exposing BMS coulomb-counter drift between full charges. Purely additive: no existing field, route or tool changes. See `docs/ALGORITHMS.md` § "SOC estimates".

### Changed
- Releases are now staged on npm through Trusted Publishing (GitHub OIDC) instead of being published with the long-lived `NPM_TOKEN` secret. Pushing a `v*` tag stages the version, and a maintainer approves it with 2FA (npmjs.com → Staged Packages, or `npm stage approve <id>`).

## [1.3.3] — 2026-10-12

No code changes. Republish of 1.3.2 — the npm publish step for that tag failed on the `NPM_TOKEN` 2FA-bypass restriction (see 1.3.0 notes); this bump retriggers CI with a rotated token.

## [1.3.2] — 2026-10-12

### Fixed
- `addon/mcp-fsolar/run.sh` (the HA Supervisor add-on wrapper used in the Docker image) unconditionally exported every `FELICITY_*` var from `/data/options.json`, even when that file doesn't exist (plain `docker run`/compose, no Supervisor) — the option lookup then silently returns `""`, clobbering any env vars already passed via `-e`. It now only overrides a var when the corresponding option actually resolves to a non-empty value, otherwise leaving whatever is already in the environment untouched.
- Numeric env vars (`FELICITY_POLL_MS`, `FELICITY_TELEMETRY_MS`, `FELICITY_PORT`, `FELICITY_RATE_LIMIT`, `FELICITY_TOKEN_TTL_H`, `FELICITY_LOW_SOC_PCT`, `FELICITY_SNAPSHOT_MS`/`_DAYS`, `FELICITY_DAILY_DAYS`, `FELICITY_TARIFF_KWH`) were parsed with `parseInt(process.env.X ?? "default", 10)`, which only falls back on `undefined`/`null` — not on `""` or a non-numeric value, both of which parse to `NaN`. A clobbered `FELICITY_POLL_MS` (see above) therefore became `NaN`, and `setInterval(tick, NaN)` polls the Felicity API almost continuously instead of every 30s. Added `intEnv()`/`floatEnv()` helpers that treat every "unset" shape — missing, empty, whitespace-only, non-numeric — as unset and fall back to the default, and wired them into every numeric env var above.
- Hardened the missing-credentials guard (`main()` and `FelicityClient._ensureToken()`) to treat whitespace-only `FELICITY_USER`/`FELICITY_PASS` as missing too, so a genuinely empty environment stops the process before any network call.

## [1.3.1] — 2026-09-18

### Fixed
- `buildBattery()` — `Battery.modules` was only ever populated for packs with exactly `CELL_COUNT` (16) cells; any other real Felicity pack size silently got `modules: []` even though `cellVoltages`/`cellVoltageMin`/`cellVoltageMax`/`cellDelta` were already correctly derived from the actual reported cell count. Now uses the existing count-agnostic `groupCellsByModule()` helper (already relied on by `get_module_health` and the per-cell `module` label in `computeCellStats`) instead of a duplicated, 16-cell-only inline implementation. `CELLS_PER_MODULE` (4) is a genuine BP-series hardware constant and still drives the grouping; `CELL_COUNT`/`MODULE_COUNT` remain exported for backward compatibility but no longer gate anything. No behaviour change for 16-cell packs.

## [1.3.0] — 2026-09-18

### Added
- `alertEmitter` (exported from `src/hooks.ts` and the package root) — every cooldown-gated `HookEvent` that `HookStore.fire()` computes is now also emitted on a same-process `EventEmitter`, in addition to (not instead of) delivery to any registered HTTP webhooks. Lets an embedded consumer (e.g. a Next.js app that imports `startPoller` directly) subscribe to `low_soc`, `cell_delta_crit`, the `alert` fleet catch-all, etc. without running a webhook receiver — previously the only way to react to these events in-process was to register a webhook pointing back at your own app, which `HookStore`'s SSRF guard rejects for any `localhost`/private-address target. Covers every `HookEvent` except `snapshot`, which same-process consumers already get from `snapshotEmitter`. Fully backward compatible: `HookStore.fire()` remains a no-op, with zero behaviour change, when neither a webhook nor an `alertEmitter` listener is registered.

## [1.2.4] — 2026-09-08

### Added
- `AutonomyResult.estimatedSocAtSunriseInstant`, `estimatedDischargeKwhInstant`, `estimatedRemainingKwhInstant` — the same sunrise projection as `estimatedSocAtSunrise`/`estimatedDischargeKwh`/`estimatedRemainingKwh`, computed at the instantaneous `dischargeRateKw` instead of the smoothed `sunriseDischargeRateKw`. Lets a caller show both the "current draw held all night" and "smoothed recent average" projections side by side, instead of only the smoothed one with the raw rate buried in a kW figure the caller had to multiply out by hand.

## [1.2.3] — 2026-09-08

### Added
- `AutonomyResult.estimatedHoursSmoothed` — same "hours until `minSocPct`" math as `estimatedHours`, but computed at `sunriseDischargeRateKw` (added in 1.2.2) instead of the raw instantaneous rate. Any caller that turns `estimatedHours` into an absolute wall-clock prediction (e.g. "5% at 03:40") should use this instead — that framing needs the same spike-resistance as the sunrise projection, arguably more so, since there's no horizon cap to limit how far a momentary reading gets extrapolated.

## [1.2.2] — 2026-09-08

### Added
- `AutonomyResult.sunriseDischargeRateKw` — the rate used specifically to extrapolate SOC-at-sunrise (`estimatedSocAtSunrise`, `estimatedDischargeKwh`, `estimatedRemainingKwh`). Averaged over a trailing window of up to `DISCHARGE_RATE_SNAP_WINDOW` (6) samples (the live reading plus recent snapshots) rather than the single instantaneous power reading. `dischargeRateKw` itself is unchanged — still the honest instant "right now" rate, used for `estimatedHours` and `perBattery`.

### Fixed
- The sunrise projection previously multiplied the instantaneous power reading by every remaining hour to sunrise. A brief high-power spike (kettle, oven) got extrapolated across the whole night, which for a many-hour horizon almost always exceeded usable capacity and pinned the estimate at the reserve floor (`minSocPct`) even though the real overnight average was well below the spike and the battery never actually got close to reserve. `sunriseDischargeRateKw` now smooths this while still always including the live reading as one sample, so a genuinely new sustained load is still reflected immediately.

## [1.2.1] — 2026-09-02

### Fixed
- `buildBattery()` — `remainingKwh` now falls back to `soc% × ratedEnergyKwh` when the cloud API reports `remainingBatteryEnergy1` as `0` or omits it (observed in the wild at 96% SOC, which previously produced `remainingKwh: 0` and broke `computeAutonomy()`'s floor-clamp logic downstream — it always reported the reserve floor instead of a real projection). Falls back only when `ratedEnergyKwh` is known; a genuine `0` with no rated capacity to derive from still reports `0`.

## [1.2.0] — 2026-08-31

### Added
- `SnapshotQuery.until` — bounds the other end of the `getSnapshots(query?)` window (`ts <= until`, ISO string or epoch ms, unparseable values ignored). Combined with `since`, callers can request an exact bounded page (`since ≤ ts ≤ until`) instead of only "from a point to the newest entry" — the shape a paged, bandwidth-conscious dashboard client needs. Fully backward compatible.

## [1.1.0] — 2026-08-31

### Added
- `SnapshotStore.getSnapshots(query?)` now accepts an optional `{ since?, limit? }` query so callers can page through history instead of always receiving the full stored window. `since` (ISO string or epoch ms) filters to `ts >= since`; `limit` caps the result to the most recent N entries, applied after `since`. Inherited by both `snapshotStore` and `dailySnapshotStore`. Calling `getSnapshots()` with no arguments is unchanged — fully backward compatible. New `SnapshotQuery` type exported from the package root.

## [1.0.41] — 2026-07-12

### Fixed
- `DailySnapshotStore.maybeAdd` now records the **daily min and max** from the previous calendar day's intraday snapshots instead of a single arbitrary reading. Two real snapshots are stored per day — the one with the lowest total pack voltage and the one with the highest — enabling range bar charts in the dashboard to show meaningful daily spreads.
- Daily aggregate check is now **date-based and idempotent** (`ts.startsWith(yesterday)`) instead of elapsed-time-based, preventing duplicate writes after process restarts.
- `client.getBatteries()` passes `snapshotStore.getSnapshots()` to `dailySnapshotStore.maybeAdd` so the daily store has the intraday data to aggregate.

### Changed
- `SNAPSHOT_DAYS_DEFAULT` raised from **3 → 15 days** so the intraday store always has enough history for the daily aggregation to look back into the previous day.
- `DailySnapshotStore` capacity bumped to `ddays * 2` to hold two entries per day (min + max).
- Synthetic daily entry timestamps are pinned to `T11:59:59Z` (min) and `T12:00:01Z` (max) — noon UTC — so both entries always map to the same local calendar date in any timezone.

### Added
- `test/daily-store.test.ts` — 10 tests covering `DailySnapshotStore.maybeAdd`: idempotence, min/max selection, timestamp format, today-vs-yesterday filtering, fallback behaviour, capacity trimming, and extremes with 3+ snapshots.

## [1.0.30] — 2026-07-02

### Added
- `DailyEnergyStore` — persistent 90-day energy accumulator (`battery-energy.json`) that survives across process restarts; updated on every poller tick with `computeEnergyHistory` output
- `GET /events` SSE stream — real-time dashboard endpoint; sends `event: snapshot` on every poll tick (30 s) plus `event: state` immediately on connect with last persisted state
- `HookStore.retryFailed()` — dead-letter retry for failed webhook deliveries: persists queue to `battery-hook-retries.json`, retries on next tick, expires entries after 24 h, capped at 200 entries
- `startPoller` `onTick` callback — replaces the duplicate `poll()`/`setInterval` in `main()` for error reporting and logging

### Changed
- `GET /energy`, `GET /cost-savings` REST endpoints and `get_energy_history`, `get_cost_savings` MCP tools now merge the persistent `DailyEnergyStore` (90 days) with live intraday data — live takes precedence for overlapping dates
- `HookEvent.ALERT` is now diff-based: fires immediately when new alerts appear (bypassing cooldown) and on the 1 h schedule while the same alerts persist; payload includes `newAlerts[]` and `newCount` fields
- `hookStore.fire()` now prunes cooldown keys older than 48 h on every tick to keep `battery-hook-cooldowns.json` compact
- `_deliver` returns `Promise<boolean>` — delivery loops queue retries on failure instead of silently dropping
- `snapshotEmitter.emit("snapshot")` now fires on every poll tick (30 s) rather than on the 5-minute telemetry interval — the webhook SNAPSHOT event delivery remains at the telemetry cadence
- `main()` dual-poller eliminated — `startPoller` with `onTick` callback replaces the separate `poll()` function and `setInterval`

### Security
- Removed auth bypass for `GET /sse` — MCP SSE transport now requires `Authorization: Bearer` or `X-API-Key` when `FELICITY_API_KEY` is set (same as all other endpoints). **Breaking if using MCP over HTTP with an API key**: add the key header to your MCP client config.

## [1.0.29] — 2026-07-02

### Added
- `HookEvent.OUTLIER` (`"outlier"`) — fires per battery when persistent outlier cells are detected
- `HookEvent.BMS_WARNINGS` (`"bms_warnings"`) — fires per battery when BMS active warning count > 0 (4 h cooldown)
- `HookEvent.UNDERVOLTAGE_EVENTS` (`"undervoltage_events"`) — fires per battery on cumulative under-voltage counter > 0 (24 h cooldown)
- `HookEvent.STALE_DATA` (`"stale_data"`) — fires per battery when last BMS report is > 30 min old (2 h cooldown)
- `HookEvent.ALERT` (`"alert"`) — fleet-wide catch-all: fires with the full `computeAlerts` list whenever any alert is active (1 h cooldown); payload includes `alerts[]` and `count`

### Changed
- `hookStore.fire()` now calls `computeAlerts(batteries, health)` each tick and routes alert codes to the new per-battery events and the fleet `alert` catch-all

## [1.0.28] — 2026-07-02

### Added
- REST API endpoints for all 9 analytics features:
  - `GET /alerts` (`?id=` optional filter) — severity-ranked alert list
  - `GET /energy` — daily charge/discharge kWh history
  - `GET /batteries/:id/cell-stats` — per-cell voltage statistics
  - `GET /batteries/:id/module-health` — per-module voltage aggregates
  - `GET /limit-headroom` (`?id=` optional filter) — headroom to BMS protection limits
  - `GET /lifetime-stats` (`?id=` optional filter) — cycle count and LFP life estimate
  - `GET /capacity` (`?id=` optional filter) — estimated vs rated capacity
  - `GET /power-stats` — peak/average power and C-rate statistics
  - `GET /cost-savings` (`?tariff=` optional override) — energy savings in currency units

## [1.0.27] — 2026-07-02

### Added
- `get_alerts` MCP tool — severity-ranked alert list (CRIT/WARN/INFO): cell imbalance, temperature, SOH, outlier cells, BMS warnings, under-voltage events, stale data
- `get_energy_history` MCP tool — daily charge/discharge kWh totals, peak power, and net energy balance from intraday snapshots
- `get_cell_stats` MCP tool — per-cell voltage statistics (mean, stddev, min/max, pack deviation, trend direction) over the snapshot window
- `get_module_health` MCP tool — per-module voltage aggregates (min/max/mean/delta) with outlier-cell flags
- `get_limit_headroom` MCP tool — voltage and current headroom to BMS protection limits
- `get_lifetime_stats` MCP tool — cycle count, full-charge events, under-voltage events, and remaining LFP cycle life estimate (nominal 4000 cycles)
- `get_capacity_estimate` MCP tool — estimated real capacity vs rated capacity per battery (accurate at 20–80% SOC)
- `get_power_stats` MCP tool — peak/average charge and discharge kW, average C-rate, fraction above 0.5C
- `get_cost_savings` MCP tool — estimated monetary savings from discharged energy × tariff; reads `FELICITY_TARIFF_KWH` env var or `tariffKwh` param
- `src/analyze.ts` — new compute module: `computeAlerts`, `computeEnergyHistory`, `computeCellStats`, `computePowerStats`; exports `AlertSeverity`, `Alert`, `EnergyDay`, `CellStat`, `PowerStats`
- `FELICITY_TARIFF_KWH` env var — electricity tariff (currency/kWh) used by `get_cost_savings` tool
- `test/analyze.test.js` — 30+ unit tests covering all four new compute functions

## [1.0.26] — 2026-07-02

### Changed
- **TypeScript conversion** — entire codebase (`src/*.ts`, `index.ts`, `server.ts`) converted from plain JavaScript to TypeScript with `strict: true`
- `dist/` is now the compiled output directory (`tsc` emits CommonJS + `.d.ts` declaration files); `npm run build` required before running the server
- `bin/fsolar-mcp.js` replaces the old `server.js` bin entry — delegates to `dist/server.js`
- `package.json` `main` / `types` now point into `dist/`; `files` includes `dist/` and `bin/`
- All public interfaces and types (`Battery`, `BatteryHealth`, `AutonomyResult`, `AutonomyPerBattery`, `BatterySnapshot`, `MaterializedState`, `CacheAdapter`, `HookSubscription`, `SnapshotPayload`, `Logger`, etc.) are now TypeScript-native — generated `.d.ts` files replace the hand-maintained `index.d.ts`

### Fixed
- Hand-maintained `index.d.ts` drift — the root cause of the v1.0.21/v1.0.22 build failure — eliminated permanently; declaration files are now generated from source

### Added
- `tsconfig.json` — `target: ES2020`, `module: CommonJS`, `declaration: true`, `strict: true`, `types: ["node"]`
- `tsx` dev dependency — used as test loader (`--require tsx/cjs`) so unit tests run directly against TypeScript source without a build step
- `BATTERY_DEVICE_TYPE = "BP"` named constant in `src/battery.ts` — replaces magic string in client filter and snapshot request
- CI workflow now runs `npm run build` before `npm test` to catch type errors that tests don't cover

### Security
- RSA public key encoded as base64 — no longer stored as plaintext PEM in source, reducing indexability on code search engines
- API endpoint hostname encoded as base64 in source; removed as plain text from README

### Removed
- `probe.ts` — old raw-HTTPS probe superseded by `probe.js` (which uses `FelicityClient`); also contained the plaintext key
- `dist/` removed from git — now built by the publish workflow on every release; `dist/` added to `.gitignore`
- `.npmignore` removed — redundant given the `files` allowlist in `package.json`
- `PLAN.md` removed — internal planning document not part of the project

## [1.0.18] — 2026-07-01

### Added
- `test/security.test.js` — 36-test live security suite covering authentication, CORS, path traversal, SSRF, request size limits, security headers, and webhook lifecycle
- `FELICITY_MODE=http|stdio` env var — explicit transport override (auto-detect via TTY can be bypassed in non-interactive shells)
- `FELICITY_API_KEY` — optional API key authentication on all REST endpoints; accepted via `Authorization: Bearer` or `X-API-Key` header
- `FELICITY_CORS_ORIGIN` — configurable CORS origin; defaults to localhost origins only
- `FELICITY_RATE_LIMIT` — in-memory token-bucket rate limiter (default 60 req/min per IP; set `0` to disable)

### Fixed
- `POST /hooks`: `params` → `secret` destructuring — HMAC webhook signing now works correctly (was silently broken since v1.0.6)
- `DELETE /hooks/:id` now returns 200 on success and 404 when the id is not found (previously always returned 404)
- `readBody`: drain remaining bytes before rejecting oversized request so the 413 response is delivered correctly

### Security
- API key comparison uses `crypto.timingSafeEqual` with HMAC normalisation — eliminates timing side-channel
- Webhook registration blocks private/loopback hostnames (SSRF protection)
- `GET /hooks` no longer returns the `secret` field — redacted in `list()`
- `battery-state.json` now created with `chmod 0o600` after every write (previously missed; snapshots/hooks files fixed in v1.0.17)
- Webhook `events` array validated against `HookEvent` enum on registration
- Security headers: `X-Content-Type-Options: nosniff`, `Cache-Control: no-store` on all responses

## [1.0.17] — 2026-07-01

### Added
- Stdio transport auto-detected via `!process.stdin.isTTY` — `fsolar-mcp` can now be launched directly by Claude Code, Claude Desktop, and Cursor via the `command/args` MCP config without a separate server process

### Changed
- README: MCP section expanded with Claude Desktop, Cursor, and generic SSE client configs
- README: REST API section now includes full endpoint table (12 routes incl. `/snapshots/*`), curl examples, and response shapes

### Fixed
- `SNAPSHOT_DIR` env var documented in configuration table (was in code but not in README)
- CORS `Access-Control-Allow-Methods` now includes `DELETE`

### Security
- `Access-Control-Allow-Origin` restricted to localhost origins by default (`*` removed)
- Webhook URL validated on `POST /hooks`: must be valid URL with `http` or `https` protocol
- `chmod 0o600` applied to all snapshot and hook JSON files after write
- `hookStore.remove()` returns `bool` so caller can distinguish 200 from 404

## [1.0.16] — 2026-07-01

### Added
- CI: GitHub Release created automatically after `npm publish` via workflow
- README: fleet view and cell-inspection screenshots
- README: full Available data reference tables (per-battery, cell, BMS limits, lifecycle counters, modules, balance trend)
- `SECURITY.md` and GitHub issue templates

## [1.0.15] — 2026-07-01

### Fixed
- `docs/` directory now included in published npm package (`files` in `package.json`)

## [1.0.14] — 2026-07-01

### Fixed
- README link to `ALGORITHMS.md` corrected after move to `docs/`

## [1.0.13] — 2026-07-01

### Changed
- `src/enums.js` (new): `ChargingState`, `HealthStatus`, `TrendDirection`, `HookEvent` — all discriminant strings now exported as frozen objects; bare string literals removed from `battery.js`, `compute.js`, `store.js`, `hooks.js`, `server.js`
- `src/battery.js`, `src/compute.js`, `src/hooks.js`, `src/store.js`: all non-obvious numeric literals replaced with named constants (`BMS_BALANCING_BIT`, `CELL_COUNT`, `OUTLIER_SNAP_WINDOW`, `TREND_STABLE_MV`, `HOOK_DELIVERY_TIMEOUT_MS`, etc.)
- `index.d.ts`: interface fields (`chargingState`, `direction`, `cellDeltaStatus`, etc.) now reference enum types instead of inline string unions
- `CONTRIBUTING.md`: no-magic-strings and no-magic-numbers rules added with examples, exceptions, and checklists
- `docs/ALGORITHMS.md`: string enums reference and named constants reference tables added

## [1.0.12] — 2026-07-01

### Changed
- `index.js`: refactored from monolithic ~750-line file into focused modules under `src/` — `helpers.js`, `http.js`, `cache.js`, `battery.js`, `store.js`, `hooks.js`, `compute.js`, `state.js`; root `index.js` is now a thin re-export wrapper with zero logic
- `ALGORITHMS.md`: moved to `docs/ALGORITHMS.md`; `README.md` link updated
- `package.json`: `files` includes `src/` and `docs/`; public API unchanged

## [1.0.11] — 2026-07-01

### Fixed
- `computeAutonomy`: `estimatedSocAtSunrise` no longer requires `packCapacityKwh` to be explicitly passed — uses the same `totalCapacityKwh` already derived from `bat.ratedEnergyKwh` (Felicity API field) or `bat.remainingKwh / (bat.soc / 100)` per battery

## [1.0.10] — 2026-06-30

### Fixed
- `server.js`: `process.on("uncaughtException")` logs ISO timestamp + full stack and exits 1 — crash always leaves a record in Docker logs
- `server.js`: `process.on("unhandledRejection")` logs ISO timestamp without killing the process
- `server.js`: `readBody()` enforces 64 KB body limit on all POST requests; returns HTTP 413 on overflow
- `server.js`: `PORT` and `POLL_MS` `parseInt` given explicit radix 10

## [1.0.9] — 2026-06-30

### Changed
- `computeHealth`: pre-index snapshot entries by SN before battery loop — eliminates O(M) `find()` per snapshot per battery; single pass build of `Map<sn, entries[]>`
- `computeHealth`: outlier detection no longer gated on live `chargingState === "discharging"` — snapshot-level power filter (`power < 0`) is sufficient; standby ticks no longer erase a previously flagged weak cell
- `startPoller`: snapshots loaded once per tick and threaded through `_writeState`, `computeHealth`, and `hookStore.fire()` — was reading disk 3× per tick
- `startPoller`: `computeHealth` computed once per tick and passed to both `_writeState` and `hookStore.fire()` — was computed twice
- `startPoller`: mutex flag prevents overlapping ticks if Felicity API is slow (10s timeout vs. short poll intervals)
- `_writeState`, `SnapshotStore._save`, `HookStore._save`: atomic writes via `.tmp` + `fs.renameSync` — prevents corrupt JSON on process crash mid-write
- `HookStore.add`: webhook IDs now use `crypto.randomBytes(4).toString("hex")` instead of `Math.random()`
- `resolveSnapshotConfig`: uses `clamp()` helper with explicit radix 10 in `parseInt`
- `nullableInt`: added explicit radix 10 to `parseInt`
- `computeAutonomy`: renamed reducer variables to eliminate `b`/`sn` shadowing; `clamp()` used for `dischargeRateKw` and `estimatedSocAtSunrise`
- `TOKEN_TTL_MS` named constant replaces inline `72 * 60 * 60 * 1000`

## [1.0.8] — 2026-06-30

### Added
- `computeHealth` now returns `dischargeDelta: number | null` per battery — median cell delta from discharge-only snapshots (delta < 30 mV), excludes top-of-charge BMS balancing noise
- `computeAutonomy` now returns `estimatedHoursToFull: number | null` at fleet level and per battery — hours until 100% SOC at current charge rate (null when not charging)
- `AutonomyPerBattery.estimatedHoursToFull` TypeScript type

## [1.0.7] — 2026-06-30

### Added
- `computeAutonomy` now returns `perBattery[]` — per-pack estimated hours until `minSocPct` at current discharge rate
- Fleet `estimatedHours` now correctly subtracts the `minSocPct` floor (previously used raw `totalRemainingKwh`)
- `AutonomyPerBattery` TypeScript type

## [1.0.6] — 2026-06-30

### Added
- `HookStore` — webhook notification system persisted to `battery-hooks.json`
  - `add({ url, events, params })`, `remove(id)`, `list()`
  - `fire(batteries, health)` — called by poller after each tick, respects per-event cooldowns
  - Events: `cell_delta_crit`, `cell_delta_warn`, `temp_crit`, `temp_warn`, `outlier`, `soh_warn`, `low_soc`
- `hookStore` singleton exported from library
- REST endpoints in standalone server: `GET /hooks`, `POST /hooks`, `DELETE /hooks/:id`
- `HookStore`, `HookSubscription`, `HookPayload` TypeScript types
- `ALGORITHMS.md` — detailed documentation of all formulas, thresholds, assumptions, and webhook rules

## [1.0.5] — 2026-06-30

### Added
- `computeHealth(batteries, snapshots)` — per-battery health: cell delta status (ok/warn/crit), temp status, SOH status, persistent cell outliers, average C-rate
- `computeAutonomy(batteries, snapshots, opts)` — fleet autonomy: estimated hours, discharge rate, `estimatedSocAtSunrise` (null unless `sunriseAt` + `packCapacityKwh` provided)
- `startPoller` now writes `health` and `autonomy` into `battery-state.json`
- `BatteryHealth`, `AutonomyResult`, `AutonomyOptions` TypeScript types

## [1.0.4] — 2026-06-30

### Added
- `readState()` — reads pre-computed materialized state (`battery-state.json`)
- `startPoller` now writes `battery-state.json` after each successful poll (batteries, trends, fleet summary)
- REST endpoints in standalone server: `GET /snapshots/{intraday|daily|state}` (download), `DELETE /snapshots/{intraday|daily|all}` (reset)
- `FleetSummary` and `MaterializedState` TypeScript types

## [1.0.3] — 2026-06-30

### Added
- `startPoller(client)` — background snapshot poller for library consumers
- `FELICITY_SNAPSHOT_ENABLED` — enable/disable the snapshot mechanism (default `true`)
- `FELICITY_SNAPSHOT_MS` — configurable snapshot interval, clamped 1 min–1 hour (default 10 min)
- `FELICITY_SNAPSHOT_DAYS` — intra-day snapshot retention in days, clamped 1–30 (default 3)
- `FELICITY_DAILY_DAYS` — daily snapshot retention in days, clamped 7–365 (default 90)

### Fixed
- Credentials validated at request time instead of construction (fixes build-time errors in Next.js)

## [1.0.0] — 2026-06-30

### Added
- MCP server with six tools: `get_all_batteries`, `get_battery`, `get_cell_voltages`,
  `get_fleet_summary`, `get_balance_trend`, `get_snapshots`
- REST API: `GET /batteries`, `GET /batteries/:id`, `GET /sse`
- JS client library (`FelicityClient`, `MemoryCacheAdapter`) with TypeScript types
- RSA-encrypted login, automatic token refresh, background polling
- `probe.js` debug utility for raw API inspection
