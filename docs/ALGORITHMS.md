# Algorithms & Metrics

Detailed reference for every derived metric, persistence mechanism, and webhook system in this package.

---

## Cell Health (`computeHealth`)

Returns `Record<sn, BatteryHealth>` — one entry per battery serial number.

### Cell delta status

The spread between the strongest and weakest cell in a pack — the primary real-time indicator of imbalance.

```
cellDelta = cellVoltageMax − cellVoltageMin  (mV)
```

| Status | Condition | Meaning |
|---|---|---|
| `ok` | cellDelta < 120 mV | Normal — BMS balancing is keeping up |
| `warn` | 120 mV ≤ cellDelta < 200 mV | Elevated — monitor; balancing may be slow |
| `crit` | cellDelta ≥ 200 mV | High — BMS may be unable to balance; risk of premature cut-off |

### Discharge delta (`dischargeDelta`)

A more reliable health indicator than live `cellDelta`. LiFePO4 cells diverge at the top of charge because the BMS is actively balancing — that spread does not reflect true cell health. During discharge, cells should track each other closely; persistent divergence indicates genuine cell weakness.

**Algorithm:**
1. From the snapshot history, select samples where the battery was discharging (`power < 0`) and the recorded `cellDelta` was below 30 mV (discharge phase, not top-of-charge noise)
2. Compute the **median** of those `cellDelta` values
3. Returns `null` if fewer than 3 qualifying snapshots exist

```
dischargeDelta = median({ snap.cellDelta | snap.power < 0 AND snap.cellDelta < 30 mV })
```

Use `dischargeDelta` (when available) in preference to `cellDelta` for health classification. `cellDelta` remains useful as a real-time alarm threshold.

### Temperature status

Uses the maximum temperature sensor reading across all 4 physical sensors (3276.7 °C sentinel filtered out).

| Status | Condition |
|---|---|
| `ok` | tempMax < 40 °C |
| `warn` | 40 °C ≤ tempMax < 50 °C |
| `crit` | tempMax ≥ 50 °C |

### SOH status

State of Health as reported by the BMS.

| Status | Condition |
|---|---|
| `ok` | soh ≥ 90 % |
| `warn` | soh < 90 % |

### Persistent cell outlier detection

Identifies a cell that is consistently weaker than the rest of the pack across the last 3 discharge snapshots. The gate is applied per snapshot, not on the live state — a poller tick during standby does not clear a previously detected outlier.

**Algorithm:**
1. For each cell in the live reading, compute deviation: `dev = cellVoltage[i] − avg(cellVoltages)`
2. Flag cells where `dev < −35 mV`
3. For each flagged cell, verify across the last 3 snapshots that the same cell was below −35 mV from the snapshot average **and** that the battery was discharging (`power < 0`) in that snapshot
4. Report 1-based cell indices that satisfy all 3 checks

Requires at least 3 snapshots. Returns `[]` otherwise.

### Average C-rate (`avgCRate`)

Ratio of actual power to rated power, averaged over the last 6 snapshots (~1 hour).

```
ratedW   = capacityAh × voltage_V
C-rate   = |power_W| / ratedW
avgCRate = mean(C-rates) over last 6 snapshots where |power| > 50 W
```

Returns `null` if no qualifying samples exist.

---

## Autonomy (`computeAutonomy`)

Returns `AutonomyResult` with fleet totals and a per-battery breakdown.

### Return fields

| Field | Type | Always present | Description |
|---|---|---|---|
| `totalRemainingKwh` | `number` | ✓ | Sum of `bat.remainingKwh` across all batteries |
| `totalCapacityKwh` | `number` | ✓ | Sum of rated (or back-calculated) capacity across all batteries |
| `dischargeRateKw` | `number` | ✓ | Instantaneous "right now" fleet discharge rate — feeds `estimatedHours` and `perBattery` (see below) |
| `sunriseDischargeRateKw` | `number` | ✓ | Rate used for the sunrise projection fields below — smoothed over a trailing window (see below) |
| `estimatedHours` | `number` | ✓ | Hours until fleet SOC hits `minSocPct` at the instantaneous discharge rate |
| `estimatedHoursSmoothed` | `number` | ✓ | Same as `estimatedHours`, but at `sunriseDischargeRateKw` — use this when presenting an absolute wall-clock prediction (e.g. "5% at 03:40"); a single instantaneous reading extrapolated with no horizon cap is even more spike-prone than the sunrise projection |
| `estimatedHoursToFull` | `number \| null` | when charging | Hours until fully charged; `null` if not charging |
| `estimatedSocAtSunrise` | `number \| null` | when `sunriseAt` given | Estimated fleet SOC % at next sunrise, at `sunriseDischargeRateKw` |
| `estimatedSocAtSunriseInstant` | `number \| null` | when `sunriseAt` given | Same projection, at the instantaneous `dischargeRateKw` — "if right-now's draw held for the whole night" |
| `hoursToSunrise` | `number \| null` | when `sunriseAt` given | Hours between now and `sunriseAt` |
| `estimatedDischargeKwh` | `number \| null` | when `sunriseAt` given | Energy discharged between now and sunrise (`sunriseDischargeRateKw × hoursToSunrise`) |
| `estimatedDischargeKwhInstant` | `number \| null` | when `sunriseAt` given | Same, at `dischargeRateKw` |
| `estimatedRemainingKwh` | `number \| null` | when `sunriseAt` given | Estimated total remaining kWh at sunrise (floored at `minSocPct` reserve), at `sunriseDischargeRateKw` |
| `estimatedRemainingKwhInstant` | `number \| null` | when `sunriseAt` given | Same, at `dischargeRateKw` |
| `perBattery` | `AutonomyPerBattery[]` | ✓ | Per-battery breakdown (see below) |

### Discharge rate

**If actively discharging** (`totalPowerW < −100 W`):
```
dischargeRateKw = |totalPowerW| / 1000
```

**Otherwise** (charging or standby — typically daytime), use the historical night average from snapshots:
```
nightSnaps      = snapshots where any battery has power < −100 W
dischargeRateKw = avg(sum of |discharge power| per snapshot) / 1000
```

Falls back to `defaultDischargeKw` (default **1.5 kW**) if no night snapshots exist.
Clamped to `[0.2, 24] kW`.

This is the honest instantaneous rate — never smoothed — because `estimatedHours` and `perBattery` are meant to answer "how long at *this* rate," which should track what's happening right now.

### Sunrise discharge rate

`sunriseDischargeRateKw` feeds the multi-hour sunrise projection instead of `dischargeRateKw`. Projecting a single instantaneous reading across every remaining hour to sunrise means a brief spike (kettle, oven — a few minutes to ~20 minutes) gets treated as if it held for the whole night, which for a many-hour horizon almost always exceeds usable capacity and pins the estimate at the reserve floor (`minSocPct`) even when the real overnight average never gets close to it.

**If actively discharging** (`totalPowerW < −100 W`):
```
recentDischargingW = last (DISCHARGE_RATE_SNAP_WINDOW − 1) snapshots where any battery has power < −100 W,
                      each reduced to sum of |discharge power|
samplesW            = [...recentDischargingW, |totalPowerW|]   // live reading always included
sunriseDischargeRateKw = avg(samplesW) / 1000
```

`DISCHARGE_RATE_SNAP_WINDOW` defaults to **6** samples (the live reading plus up to 5 recent snapshots — roughly the last hour at the default 10-minute snapshot interval). The live reading always counts as one sample, so a genuinely new sustained load (heating running for hours, not a blip) is still reflected immediately rather than waiting for it to age into the snapshot store.

**Otherwise** (charging or standby): `sunriseDischargeRateKw = dischargeRateKw` (the historical-average branch above already isn't a single-point reading).

Clamped to `[0.2, 24] kW`, same as `dischargeRateKw`.

### Fleet — hours until `minSocPct` (discharge)

```
totalCapacityKwh = packCapacityKwh  (opt)
                   ?? sum(bat.ratedEnergyKwh ?? bat.remainingKwh / (bat.soc / 100))
fleetUsableKwh   = max(0, totalRemainingKwh − totalCapacityKwh × minSocPct / 100)
estimatedHours   = round(fleetUsableKwh / dischargeRateKw, 1)
estimatedHoursSmoothed = round(fleetUsableKwh / sunriseDischargeRateKw, 1)
```

Default `minSocPct` = **5 %**.

### Fleet — hours until full (charge)

Only computed when `totalPowerW > 50 W` and `avgSoc < 100 %`.

```
avgSoc               = mean(bat.soc)
remainingToFull      = totalCapacityKwh × (1 − avgSoc / 100)
estimatedHoursToFull = round(remainingToFull / (totalPowerW / 1000), 1)
```

Returns `null` if not charging.

### Per-battery — hours until `minSocPct`

```
batCapacityKwh  = bat.ratedEnergyKwh ?? packCapacityKwh/N ?? bat.remainingKwh/(bat.soc/100)
batUsableKwh    = max(0, bat.remainingKwh − batCapacityKwh × minSocPct / 100)
batDischargeKw  = |bat.power| / 1000        if bat.power < −50 W  (own discharge rate)
                  dischargeRateKw / N        otherwise (proportional share of fleet rate)
estimatedHours  = round(batUsableKwh / batDischargeKw, 1)
```

### Per-battery — hours until full

```
batEstimatedHoursToFull = round((batCapacityKwh × (1 − bat.soc/100)) / (bat.power/1000), 1)
                          if bat.power > 50 W AND bat.soc < 100
                          null otherwise
```

### SOC at sunrise

Only computed when `sunriseAt` is provided and capacity can be determined. Returns `null` otherwise.

Capacity is resolved in order:
1. `packCapacityKwh` option (explicit override)
2. `bat.ratedEnergyKwh` from the Felicity API (`ratedEnergy` field in the snapshot)
3. Derived per battery: `bat.remainingKwh / (bat.soc / 100)` when `soc > 0`

```
totalCapacityKwh      = packCapacityKwh
                        ?? sum(bat.ratedEnergyKwh ?? bat.remainingKwh / (bat.soc / 100))

hoursToSunrise        = max(0, (sunriseAt − now) / 3_600_000)
minKwh                = totalCapacityKwh × (minSocPct / 100)

discharged            = sunriseDischargeRateKw × hoursToSunrise
estimatedKwh          = max(minKwh, totalRemainingKwh − discharged)
estimatedSocAtSunrise = clamp(round(estimatedKwh / totalCapacityKwh × 100), minSocPct, 100)
estimatedDischargeKwh = round(discharged, 1)
estimatedRemainingKwh = round(estimatedKwh, 1)

// Same projection again, at the raw instantaneous rate instead of the smoothed one —
// shown alongside estimatedSocAtSunrise so the divergence is visible rather than hidden
// inside a kW figure the caller has to multiply out by hand.
dischargedInstant             = dischargeRateKw × hoursToSunrise
estimatedKwhInstant           = max(minKwh, totalRemainingKwh − dischargedInstant)
estimatedSocAtSunriseInstant  = clamp(round(estimatedKwhInstant / totalCapacityKwh × 100), minSocPct, 100)
estimatedDischargeKwhInstant  = round(dischargedInstant, 1)
estimatedRemainingKwhInstant  = round(estimatedKwhInstant, 1)
```

All fields above (`hoursToSunrise`, `estimatedSocAtSunrise(Instant)`, `estimatedDischargeKwh(Instant)`, `estimatedRemainingKwh(Instant)`, and `totalCapacityKwh`) are included in the `AutonomyResult` return value so callers never need to re-derive them.

**Assumptions:** Constant discharge rate until sunrise. Does not model temperature effects, BMS cut-off curves, or PV/grid interaction.

---

## SOC estimates (`computeSocEstimates`)

Independent estimates reported **alongside** the BMS SOC (`Battery.soc`), which is never modified. Exposed as `computeSocEstimates()` (library), `get_soc_estimates` (MCP) and `GET /soc` (REST).

The BMS estimates SOC by coulomb counting and only re-anchors it at a full charge. Between full charges the estimate drifts. Packs in parallel on the same bus with equal cell voltages hold essentially the same charge, so a pack whose BMS SOC disagrees with its voltage-matched peers is drifting.

### Per-cell and pack SOC from voltage (`cellSoc`, `ocvSoc`)

Linear interpolation on a typical LiFePO4 rested open-circuit-voltage curve (`LFP_OCV_CURVE`, ~20–25 °C):

| mV/cell | 2500 | 3000 | 3200 | 3250 | 3280 | 3300 | 3320 | 3340 | 3400 | 3450 |
|---|---|---|---|---|---|---|---|---|---|---|
| SOC % | 0 | 5 | 20 | 30 | 40 | 55 | 70 | 85 | 98 | 100 |

```
cellSoc[i]    = OCV(cellVoltages[i])           // null for invalid (≤ 0 / non-finite) readings
avgCellMv     = mean(valid cellVoltages)
ocvSoc        = OCV(avgCellMv)
cellSocSpread = max(cellSoc) − min(cellSoc)
```

Values are clamped to the curve end points and rounded to 0.1 %. A custom curve can be passed via `opts.curve`.

### Confidence

| `confidence` | Condition | Meaning |
|---|---|---|
| `load` | `|current| > SOC_REST_CURRENT_A` (3 A) | Polarisation / IR drop offsets the voltage; indicative only |
| `low` | at rest, `LFP_PLATEAU_MV_MIN ≤ avgCellMv ≤ LFP_PLATEAU_MV_MAX` (3270–3330 mV) | Flat part of the curve — a few mV ≈ 10+ % |
| `high` | at rest, outside the plateau | Voltage is a usable SOC signal |

Per-cell SOC is most useful to compare cells *with each other* (relative spread); its absolute value carries the same confidence as the pack.

### Peer drift (`socPeer`, `socDrift`)

```
peers(i)   = { j ≠ i : |avgCellMv_j − avgCellMv_i| ≤ SOC_PEER_MAX_MV (3 mV) }
socPeer_i  = mean(soc_j for j in peers(i))          // null when no peers
socDrift_i = soc_i − socPeer_i                       // percentage points; < 0 = BMS reads low
```

Independent of the OCV curve and the poll interval. Most meaningful when `atRest`; a persistent |drift| of a few points is cleared by a full charge (BMS re-anchors at 100 %).

---

## Balance Trend (`BatterySnapshotStore.getTrend`)

Computed from the intra-day snapshot history for one battery.

```
deltaChange = cellDelta[newest] − cellDelta[oldest]   (mV)

direction:
  deltaChange < −3 mV → "improving"
  deltaChange >  +3 mV → "degrading"
  otherwise            → "stable"
```

`balancingCount` — number of snapshots where `isBalancing = true`.
`currentBalancingStreak` — consecutive trailing snapshots with `isBalancing = true`.

Requires at least 2 snapshots with non-null `cellDelta`. Returns `null` otherwise.

---

## Snapshot stores

### Intra-day (`battery-snapshots.json`)

One entry every `FELICITY_SNAPSHOT_MS` ms (default 10 min). Used by `computeHealth`, `computeAutonomy`, and balance trend.

```
maxSnapshots = ceil(FELICITY_SNAPSHOT_DAYS × 24 × 60 × 60 × 1000 / FELICITY_SNAPSHOT_MS)
```

Oldest entries are evicted when the limit is reached (sliding window). Writes are atomic: `.tmp` + `renameSync`.

### Daily (`battery-daily.json`)

One entry per calendar day (24 h interval). Retained for `FELICITY_DAILY_DAYS` days. Useful for long-term SOH and delta trend analysis.

### Querying snapshots (`getSnapshots`)

```ts
getSnapshots(query?: SnapshotQuery): BatterySnapshot[]
// SnapshotQuery = { since?: string | number; until?: string | number; limit?: number }
```

Both `snapshotStore.getSnapshots()` and `dailySnapshotStore.getSnapshots()` (the latter inherits from `SnapshotStore`) accept an optional query:

- `since` — ISO timestamp or epoch ms; only snapshots with `ts >= since` are returned. An unparseable value is ignored rather than throwing.
- `until` — ISO timestamp or epoch ms; only snapshots with `ts <= until` are returned. An unparseable value is ignored rather than throwing. Combine with `since` to bound an exact window (`since ≤ ts ≤ until`) instead of only "from a point to the newest entry."
- `limit` — caps the result to the most recent N snapshots (applied after `since`/`until`), preserving chronological (oldest → newest) order. A non-positive value is ignored.

Calling `getSnapshots()` with no arguments is unchanged — it still returns the full sliding window held by the store. The query is a read-time filter only; it does not affect what `maybeAdd` persists or evicts. Useful for dashboards that page through history in fixed time windows (bounding both `since` and `until`) instead of rendering — or transferring over the wire — the entire (already-capped) store on every fetch. That matters most on constrained links: a paged fetch for a 30-day window is a fraction of the payload of the full 365-day daily store.

### Materialized state (`battery-state.json`)

Written by the background poller on every successful tick. Contains pre-computed `health`, `autonomy`, `trends`, and `fleet` summary — consumers call `readState()` for zero-latency reads without recomputing.

```ts
readState(): MaterializedState | null
// → { updatedAt, batteries, trends, health, autonomy, fleet }
```

### Persistence path

All JSON files are written to `SNAPSHOT_DIR` (default `os.tmpdir()`). **Use a persistent Docker volume** to survive container restarts.

---

## Webhook system (`HookStore`)

The background poller evaluates health on every successful tick and fires HTTP POST webhooks when conditions are met. Subscriptions are persisted in `battery-hooks.json` and survive restarts. Cooldown state is stored per `(subscription id, event, battery serial)`.

### REST management API

| Method | Path | Description |
|---|---|---|
| `GET` | `/hooks` | List all active subscriptions (secret field redacted) |
| `POST` | `/hooks` | Register a new subscription |
| `DELETE` | `/hooks/:id` | Remove a subscription — 200 on success, 404 if not found |

**Register a hook:**
```http
POST /hooks
Content-Type: application/json

{
  "url":    "https://example.com/webhook",
  "events": ["cell_delta_crit", "soh_warn"],
  "secret": "optional-hmac-secret"
}
```

`events` — optional array of `HookEvent` values; omit to subscribe to all events. Unknown values are rejected with 400.  
`secret` — optional HMAC-SHA256 signing secret. When set, each delivery includes an `X-Hub-Signature-256: sha256=<hex>` header so the receiver can verify authenticity.

**URL validation:** The `url` field must be a valid URL with `http` or `https` protocol. Private and loopback addresses (`127.x`, `10.x`, `192.168.x`, `172.16–31.x`, `169.254.x`, `::1`, `localhost`) are rejected to prevent SSRF.

### Events & cooldowns

| Event | Trigger | Cooldown | `value` in payload |
|---|---|---|---|
| `cell_delta_crit` | cellDelta ≥ 200 mV | 1 h | cellDelta (mV) |
| `cell_delta_warn` | 120 mV ≤ cellDelta < 200 mV | 4 h | cellDelta (mV) |
| `temp_crit` | tempMax ≥ 50 °C | 1 h | tempMax (°C) |
| `temp_warn` | 40 °C ≤ tempMax < 50 °C | 4 h | tempMax (°C) |
| `soh_warn` | soh < 90 % | 24 h | soh (%) |
| `low_soc` | soc ≤ 25 % _(reserved — not yet fired)_ | 2 h | soc (%) |
| `full` | soc = 100 % _(reserved — not yet fired)_ | 8 h | — |
| `online` | battery comes online _(reserved — not yet fired)_ | 1 h | — |
| `offline` | battery goes offline _(reserved — not yet fired)_ | 1 h | — |
| `snapshot` | time-based — every `FELICITY_TELEMETRY_MS` | none | full snapshot payload |

### Webhook payload

```json
{
  "event":     "cell_delta_crit",
  "battery":   "Bat1",
  "sn":        "FSXXXXXXXX",
  "value":     215,
  "threshold": 200,
  "ts":        "2026-07-01T02:00:00.000Z"
}
```

### Bridging hooks to other notification channels

**Same process as the poller (e.g. embedded in a Next.js app):** subscribe to
`alertEmitter` (`src/hooks.ts`) directly — no webhook registration needed, and it
works where a webhook can't: `HookStore`'s SSRF guard rejects any webhook URL
targeting `localhost`/private addresses, which is exactly where a same-process
consumer's own receiver would live.

```js
import { alertEmitter, HookEvent } from 'fsolar-mcp'

alertEmitter.on(HookEvent.LOW_SOC, (payload) => myNotifier.push(payload))
```

Every cooldown-gated event `fire()` computes is emitted here, with the identical
payload it would send over HTTP — see [Event-driven: webhooks & emitter → alertEmitter](../README.md#alertemitter--cooldown-gated-alert-events-same-process)
in the README.

**Separate process or host:** register an HTTP webhook pointing to a receiver
endpoint in the consuming application:

```
POST /hooks  →  { "url": "https://your-app/api/battery-hook-receiver" }
```

The receiver maps the `event` field to the appropriate notification call. Either
way, no polling-based health-check route is needed in the consuming app — both
delivery mechanisms fire from the same cooldown-gated evaluation, so alerts
never need to be recomputed downstream.

---

## Snapshot telemetry (`snapshotEmitter` / `HookEvent.SNAPSHOT`)

A time-based event that fires every `FELICITY_TELEMETRY_MS` (default 5 min) carrying the last battery data fetched by the poller. It is not condition-based and has no cooldown — it fires on schedule regardless of battery state.

Two delivery mechanisms fire simultaneously after each interval:

**Same-process (EventEmitter):**
```js
import { snapshotEmitter, startPoller } from 'fsolar-mcp'

snapshotEmitter.on('snapshot', ({ batteries, health, ts }) => {
  // batteries[n].batCycleIndex — BMS-native cycle counter
  // batteries[n].soc, batteries[n].power — current state
  // batteries[n].dataTime — when Felicity last reported this data
  // health[sn].cellDeltaStatus, etc.
})
```

**Cross-process (HTTP hook):**
```http
POST /hooks
Content-Type: application/json

{ "url": "https://your-app/api/felicity-receiver", "events": ["snapshot"] }
```

The HTTP payload is the same `SnapshotPayload` structure, JSON-serialised.

### Payload (`SnapshotPayload`)

| Field | Type | Description |
|---|---|---|
| `batteries` | `Battery[]` | Full battery objects from the last poller tick |
| `health` | `Record<sn, BatteryHealth>` | Computed health metrics for each battery |
| `ts` | `string` | ISO timestamp of when the event was emitted |

Check `batteries[n].reportSeenAt` (server clock: when the current report was first seen) to detect stale data — `ts` reflects emission time, not fetch time. `dataTime` is the Felicity API's own timestamp, in the plant's time zone, so do not compare it with the local clock.

### Intended use: telemetry persistence

The `SNAPSHOT` event is designed to feed a lightweight persistence layer that stores periodic readings without polling the Felicity API from the consumer side:

```
snapshotEmitter.on('snapshot', ({ batteries, ts }) => {
  for (const bat of batteries) {
    db.insert('felicity_readings', {
      sn: bat.sn, soc: bat.soc, power: bat.power,
      bat_cycle_index: bat.batCycleIndex, recorded_at: ts
    })
  }
})
```

This lets long-running analytics (e.g. battery lifetime, cycle tracking) read from a local table instead of the live API, and use `batCycleIndex` — the BMS's own cumulative cycle counter — instead of approximating cycles from integrated kWh.

---

## Local dongle mapping (`buildLocalBattery`)

`src/local.ts` reads `wifilocalMonitor:get dev real infor` (live), `get dev basice infor` (firmware, refreshed every 10 min) and `get Date` (RSSI) on one TCP connection, and maps the reply to the same `Battery` shape as the cloud. Verified against the cloud on a FLB48314TG1.

| `Battery` field | Dongle field | Conversion |
|---|---|---|
| `voltage` | `BattList[0][0]` | ÷ 1000 (V) |
| `current` | `BattList[1][0]` | ÷ 10 (A) |
| `power` | — | `voltage × current` |
| `soc` / `soh` | `BatsocList[0][0]` / `[0][1]` | ÷ 100 / ÷ 10 |
| `cellVoltages` | `BatcelList[0]` | mV, sentinels dropped |
| `cellTemps`, `tempMax`, `tempMin` | `BtemList[0]` (first 4) | ÷ 10; `32767` / `65535` dropped |
| `maxCellNum` / `minCellNum` | `BMaxMin[1]` | 0-based → +1 |
| `chargeVoltLimit`, `dischargeVoltLimit`, `chargeCurrLimit`, `dischargeCurrLimit` | `BLVolCu` | ÷ 10 |
| `bmsState`, `isBalancing`, `isHeating`, `chargingState` | `Bstate` | same register as the cloud's `bmsState` (bit 12 discharging, 13 charging, 14 heating; balancing bit `64` unconfirmed) |
| `batCycleIndex` | `BmsCnt` | as-is |
| `status` | `Bfault` / `Bwarn` | `FL` if any fault bit, `AL` if any warning bit, else `NM` |
| `warningCount` | `Bwarn` | number of set bits |
| `remainingKwh` | — | `ratedEnergyKwh × soc / 100` |
| `dataTime` | `date` | `YYYYMMDDHHMMSS` → `YYYY-MM-DD HH:MM:SS` |
| `wifiSignal` | `get Date` → `rssi` | dBm |
| `bmsFirmware` / `wifiFirmware` | basic → `M1SwVer` / `version` | as-is |
| `model`, `capacityAh`, `ratedEnergyKwh` | `Type` / `SubType` | looked up in `LOCAL_KNOWN_MODELS` (`112/7353` → FLB48314TG1, 314 Ah, 16 kWh); unknown → `Felicity T/S` with the BMS capacity class |

Not available locally: `batFullCount`, `batUnderVoltageCount` (`null`; `hybrid` takes them from the cloud) and `reportFreqSec` (`null`).

### Reading checks

`src/reading-check.ts` decides whether a dongle's reply can be true. One that cannot is logged (`local battery read failed`) and treated as no answer.

| Check | Rejected when |
|---|---|
| Identity | no serial number (a blank reply) |
| Pack | no pack voltage, or no cell voltages |
| `soc` | missing, or outside 0–100 % |
| `soh` | 0 or below |
| Cell voltage | outside 1–5 V (`READING_CELL_MIN_MV` / `READING_CELL_MAX_MV`) while the BMS reports no fault or warning |
| SOC jump | more than `10 % + 2 % × minutes` away from the last reading (`SOC_JUMP_PCT`, `SOC_MAX_PCT_PER_MIN`), until it has lasted 2 minutes (`SOC_JUMP_CONFIRM_MS`) |

The limits are far outside any alert threshold, so a worn, empty or unbalanced battery is always shown.

Without a usable answer the battery keeps its last reading. In `hybrid` mode the cloud's reading replaces it only when its `dataTime` is later: both are written in the plant's time zone. These checks apply to the dongles only; cloud readings are mapped as they come.

---

## Security

This section documents all active security controls in `server.ts` and `src/hooks.ts`. Each control can be audited in isolation; `test/security.test.js` provides a live integration test suite for all of them.

### Authentication (`FELICITY_API_KEY`)

When `FELICITY_API_KEY` is set, every incoming REST request must carry the key in one of two headers:

- `Authorization: Bearer <key>`
- `X-API-Key: <key>`

The comparison uses HMAC-then-`timingSafeEqual` to prevent timing side-channels:

```js
function _hmac(s) {
  return crypto.createHmac("sha256", "felicity-key-cmp").update(s).digest();
}
crypto.timingSafeEqual(_hmac(token), _hmac(API_KEY))
```

HMAC normalisation ensures both operands are always the same byte length (32 bytes) regardless of input length — a requirement for `timingSafeEqual`. Requests without a valid key receive `401 Unauthorized`.

**Exempt endpoints:** `/sse` and `/messages` (MCP SSE transport) — these are exempt so MCP clients that connect over SSE do not need to be configured with the API key.

### CORS (`FELICITY_CORS_ORIGIN`)

The `Access-Control-Allow-Origin` header is set as follows:

- **Default (no env var):** The `Origin` header is reflected only when it matches `localhost` or `127.0.0.1` (any port). All other origins receive no CORS header — cross-origin requests from external hosts are blocked.
- **`FELICITY_CORS_ORIGIN=*`:** Fully open. Any origin is allowed.
- **`FELICITY_CORS_ORIGIN=https://your-app.example.com`:** Locked to exactly that origin.

`Access-Control-Allow-Methods: GET, POST, DELETE, OPTIONS` and `Access-Control-Allow-Headers: Content-Type, Authorization, X-API-Key` are always included.

### Rate limiting (`FELICITY_RATE_LIMIT`)

An in-memory token bucket is maintained per IP address (keyed on `req.socket.remoteAddress`):

- Default limit: **60 requests per minute**.
- Bucket resets after 60 s. Stale buckets are purged every 5 minutes to prevent memory growth.
- Excess requests receive `429 Too Many Requests` with a `Retry-After: 60` header.
- Set `FELICITY_RATE_LIMIT=0` to disable (useful for test suites).

Rate limiting is applied before authentication so that unauthenticated probing is also limited.

### Webhook URL validation (SSRF protection)

`POST /hooks` validates the `url` field before persisting a subscription:

1. Must be a valid URL parseable by the WHATWG `URL` constructor.
2. Protocol must be `http:` or `https:`.
3. Hostname is checked against a blocklist regex that rejects private/loopback ranges:

```
localhost, 127.x.x.x, 10.x.x.x, 192.168.x.x, 172.16–31.x.x, 169.254.x.x, 0.0.0.0, ::1
```

Requests with invalid or blocked URLs receive `400 Bad Request`. This prevents an attacker from registering a webhook that causes the server to make internal HTTP requests (Server-Side Request Forgery).

### Security headers

Every HTTP response includes:

| Header | Value | Purpose |
|---|---|---|
| `X-Content-Type-Options` | `nosniff` | Prevents MIME-type sniffing attacks in browsers |
| `Cache-Control` | `no-store` | Prevents caching of sensitive battery data |

The `Server` header is not set (Node.js default is not present), so the runtime is not leaked to clients.

### File permissions

All JSON persistence files are written atomically (`.tmp` + `renameSync`) and then `chmod 0o600` is applied so only the process owner can read them:

- `battery-snapshots.json`
- `battery-daily.json`
- `battery-state.json`
- `battery-hooks.json`
- `battery-hook-cooldowns.json`

`chmod` is wrapped in a `try/catch` so it silently skips on Windows (where POSIX permissions do not apply).

### Request size limit

All POST request bodies are limited to **64 KiB** (`MAX_BODY_SIZE = 65536`). Requests that exceed this receive `413 Request Entity Too Large`. The body is fully drained before the response is sent so the client receives the error rather than a socket hang-up.

---

## Environment variables

### Data source

| Variable | Description |
|---|---|
| `FELICITY_USER` | Felicity account email (required for `cloud` / `hybrid`) |
| `FELICITY_PASS` | Felicity account password (RSA-encrypted before transmission; required for `cloud` / `hybrid`) |
| `FELICITY_API_HOST` | Cloud API host for your region (default: international node). Accounts moved to the European site are switched to `shine-api-eu.felicitysolar.com` automatically |
| `FELICITY_LOCAL_HOSTS` | Battery Wi-Fi dongles, `[alias@]host[:port],…` (port `53970`) |
| `FELICITY_SOURCE` | `cloud` / `local` / `hybrid`. Unset: `cloud` without hosts, `hybrid` with hosts + credentials, `local` with hosts only |

### Server (`server.ts`)

| Variable | Default | Description |
|---|---|---|
| `FELICITY_PORT` | `3010` | HTTP + MCP SSE listen port |
| `FELICITY_POLL_MS` | `30000` (cloud) / `5000` (local, hybrid) | Live battery poll interval (ms); also sets the in-memory cache TTL |
| `FELICITY_MODE` | _(auto)_ | Force transport: `http` starts the HTTP server regardless of TTY; `stdio` starts stdio MCP transport regardless of TTY. Default: auto-detect via `process.stdin.isTTY` |

### Security (`server.ts`)

| Variable | Default | Description |
|---|---|---|
| `FELICITY_API_KEY` | _(disabled)_ | When set, all REST requests must supply `Authorization: Bearer <key>` or `X-API-Key: <key>`. Comparison is timing-safe (HMAC-then-`timingSafeEqual`). MCP SSE/messages endpoints are exempt. |
| `FELICITY_CORS_ORIGIN` | localhost only | Explicit `Access-Control-Allow-Origin` value. Default: reflect the request `Origin` only when it is a `localhost` or `127.0.0.1` origin (any port). Set to `*` to open fully. |
| `FELICITY_RATE_LIMIT` | `60` | Maximum REST requests per minute per IP address. Uses an in-memory token bucket; buckets are purged every 5 minutes. Set to `0` to disable. Returns `429 Too Many Requests` with a `Retry-After` header. |

### Snapshot poller

| Variable | Default | Range | Description |
|---|---|---|---|
| `FELICITY_SNAPSHOT_ENABLED` | `true` | `true` / `false` | Enable/disable the background snapshot + webhook poller |
| `FELICITY_SNAPSHOT_MS` | `600000` (10 min) | 60 000 – 3 600 000 | Intra-day snapshot interval — how often a snapshot is persisted to `battery-snapshots.json` |
| `FELICITY_SNAPSHOT_DAYS` | `3` | 1 – 30 | Intra-day snapshot retention window (days) |
| `FELICITY_DAILY_DAYS` | `90` | 7 – 365 | Daily snapshot retention (days) |

### Telemetry emitter

| Variable | Default | Description |
|---|---|---|
| `FELICITY_TELEMETRY_MS` | `300000` (5 min) | How often `snapshotEmitter` fires and HTTP hooks subscribed to `SNAPSHOT` are called. Independent from the snapshot store interval. |

### Persistence

| Variable | Default | Description |
|---|---|---|
| `SNAPSHOT_DIR` | `os.tmpdir()` | Directory for all JSON persistence files: `battery-snapshots.json`, `battery-daily.json`, `battery-state.json`, `battery-hooks.json`. Mount a Docker volume here for durability. |

---

## Named constants reference

All non-obvious numeric literals in the package are named constants. This table is the authoritative reference; the source of truth is the constant definition in `src/`.

### Hardware — `src/battery.ts`

| Constant | Value | Unit | Meaning |
|---|---|---|---|
| `BMS_CHARGING_REG` | `1` | register | `bmsChargingState` value → charging |
| `BMS_DISCHARGING_REG` | `2` | register | `bmsChargingState` value → discharging |
| `BMS_BALANCING_BIT` | `64` | bitmask | Bit 6 of `bmsState` — assumed balancing flag. **Unconfirmed:** it is also set mid-charge with cells a few mV apart; use `cellDelta` for imbalance |
| `BMS_HEATING_BIT` | `16384` | bitmask | Bit 14 of `bmsState` — pack heater on (`isHeating`) |
| `CELL_COUNT` | `16` | cells | Documents the common pack size (4 modules × 4 cells); **not enforced** — `buildBattery()` derives `Battery.modules` from the real reported cell count, so other pack sizes still get a correct breakdown |
| `MODULE_COUNT` | `4` | — | Documents the common pack's module count; not enforced, see above |
| `CELLS_PER_MODULE` | `4` | cells | The one real hardware invariant — every BP-series module board is wired for 4 cells regardless of pack size |
| `DEFAULT_CAPACITY_AH` | `314` | Ah | Fallback pack capacity when the API omits `battCapacity` |
| `TEMP_SENTINEL_MAX_C` | `200` | °C | Felicity outputs 3 276.7 for missing temp sensors; readings ≥ 200 °C are discarded |

### `computeHealth` — `src/compute.ts`

| Constant | Value | Unit | Meaning |
|---|---|---|---|
| `HEALTH_CELL_DELTA_WARN` | `120` | mV | Cell delta warn threshold |
| `HEALTH_CELL_DELTA_CRIT` | `200` | mV | Cell delta critical threshold |
| `HEALTH_TEMP_WARN` | `40` | °C | Temperature warn threshold |
| `HEALTH_TEMP_CRIT` | `50` | °C | Temperature critical threshold |
| `HEALTH_OUTLIER_MV` | `35` | mV | A cell this far below pack avg is a candidate outlier |
| `HEALTH_SOH_WARN` | `90` | % | SOH warn threshold |
| `OUTLIER_SNAP_WINDOW` | `3` | snapshots | Number of recent snapshots checked to confirm a persistent outlier |
| `CRATE_SNAP_WINDOW` | `6` | snapshots | Number of recent snapshots averaged for C-rate estimate |
| `NOMINAL_VOLTAGE_V` | `48` | V | LiFePO4 4S nominal voltage — fallback when live voltage is unavailable |
| `MIN_POWER_FOR_CRATE_W` | `50` | W | Minimum \|power\| for a snapshot to contribute to C-rate average |
| `DISCHARGE_DELTA_MAX_MV` | `30` | mV | Max cellDelta for a snapshot to qualify for discharge-delta median |
| `DISCHARGE_DELTA_MIN_SNAPS` | `3` | snapshots | Min qualifying snapshots required to compute discharge-delta median |

### `computeAutonomy` — `src/compute.ts`

| Constant | Value | Unit | Meaning |
|---|---|---|---|
| `MIN_ACTIVE_DISCHARGE_W` | `100` | W | Fleet \|power\| must exceed this to use live rate instead of historical average |
| `MIN_ACTIVE_CHARGE_W` | `50` | W | Fleet power must exceed this to compute `estimatedHoursToFull` |
| `MIN_ACTIVE_BAT_W` | `50` | W | Per-battery \|power\| must exceed this to use live rate instead of fleet-average |
| `MIN_DISCHARGE_RATE_KW` | `0.2` | kW | Clamp floor for discharge rate estimate |
| `MAX_DISCHARGE_RATE_KW` | `24` | kW | Clamp ceiling for discharge rate estimate |
| `DISCHARGE_RATE_SNAP_WINDOW` | `6` | snapshots | Trailing window (live reading + recent snapshots) averaged into `sunriseDischargeRateKw` |

### Balance trend — `src/store.ts`

| Constant | Value | Unit | Meaning |
|---|---|---|---|
| `TREND_STABLE_MV` | `3` | mV | Dead-band: if delta change is within ±3 mV the trend is `"stable"` |

### Webhook delivery — `src/hooks.ts`

| Constant | Value | Unit | Meaning |
|---|---|---|---|
| `HOOK_DELIVERY_TIMEOUT_MS` | `8 000` | ms | Per-request timeout for HTTP webhook delivery |
| `DEFAULT_COOLDOWN_H` | `4` | h | Cooldown applied when an event is not listed in `HOOK_COOLDOWNS_H` |

---

## String enums

All discriminant strings used in public APIs are exported as frozen objects from the package. Use the constants instead of bare strings to get autocomplete and catch typos at compile time.

```js
import { ChargingState, HealthStatus, TrendDirection, HookEvent } from 'fsolar-mcp'
```

### `ChargingState`

Values produced by `Battery.chargingState`. Derived from `bmsChargingState` register (1 = charging, 2 = discharging, anything else = standby).

| Constant | Value | Meaning |
|---|---|---|
| `ChargingState.CHARGING` | `"charging"` | BMS register = 1 — battery is accepting charge current |
| `ChargingState.DISCHARGING` | `"discharging"` | BMS register = 2 — battery is supplying load current |
| `ChargingState.STANDBY` | `"standby"` | Any other BMS state — no significant current flow |

### `HealthStatus`

Severity level produced by `computeHealth()` for cell delta, temperature, and SOH checks. SOH only reaches `WARN`, never `CRIT`.

| Constant | Value | Meaning |
|---|---|---|
| `HealthStatus.OK` | `"ok"` | Below warning threshold |
| `HealthStatus.WARN` | `"warn"` | Above warning threshold, below critical |
| `HealthStatus.CRIT` | `"crit"` | Above critical threshold — immediate attention recommended |

### `TrendDirection`

Direction produced by `BatterySnapshotStore.getTrend()` / `getAllTrends()`. Computed from the change in cell delta (mV) between the oldest and newest snapshot in the window.

| Constant | Value | Condition | Meaning |
|---|---|---|---|
| `TrendDirection.IMPROVING` | `"improving"` | `deltaChange < −3 mV` | Cell spread narrowing — balancing is working |
| `TrendDirection.STABLE` | `"stable"` | `−3 mV ≤ deltaChange ≤ +3 mV` | No significant change |
| `TrendDirection.DEGRADING` | `"degrading"` | `deltaChange > +3 mV` | Cell spread widening — investigate |

### `HookEvent`

Event identifiers used in webhook subscriptions and payloads. Pass one or more in the `events` array when registering a hook; omit the array to receive all events.

| Constant | Value | Trigger condition | Default cooldown |
|---|---|---|---|
| `HookEvent.CELL_DELTA_CRIT` | `"cell_delta_crit"` | `cellDelta ≥ 200 mV` | 1 h |
| `HookEvent.CELL_DELTA_WARN` | `"cell_delta_warn"` | `cellDelta ≥ 120 mV` | 4 h |
| `HookEvent.TEMP_CRIT` | `"temp_crit"` | `tempMax ≥ 50 °C` | 1 h |
| `HookEvent.TEMP_WARN` | `"temp_warn"` | `tempMax ≥ 40 °C` | 4 h |
| `HookEvent.SOH_WARN` | `"soh_warn"` | `soh < 90 %` | 24 h |
| `HookEvent.LOW_SOC` | `"low_soc"` | _(reserved — not yet fired)_ | 2 h |
| `HookEvent.FULL` | `"full"` | _(reserved — not yet fired)_ | 8 h |
| `HookEvent.ONLINE` | `"online"` | _(reserved — not yet fired)_ | 1 h |
| `HookEvent.OFFLINE` | `"offline"` | _(reserved — not yet fired)_ | 1 h |
| `HookEvent.SNAPSHOT` | `"snapshot"` | Time-based — fires every `FELICITY_TELEMETRY_MS` | **no cooldown** |

Cooldowns are per `(hook id, event, battery SN)` triple and persisted in `battery-hook-cooldowns.json`. `SNAPSHOT` is time-based and bypasses the cooldown system entirely.
