// ── Health thresholds (cell delta, temperature, SOH) ─────────────────────────
// These drive computeHealth(), computeAlerts(), and webhook events.

export const HEALTH_CELL_DELTA_WARN = 120; // mV — imbalance warning threshold
export const HEALTH_CELL_DELTA_CRIT = 200; // mV — imbalance critical threshold
export const HEALTH_TEMP_WARN       =  40; // °C — temperature warning threshold
export const HEALTH_TEMP_CRIT       =  50; // °C — temperature critical threshold
export const HEALTH_OUTLIER_MV      =  35; // mV — cell deviation below pack average → outlier
export const HEALTH_SOH_WARN        =  90; // %  — SOH below this is a warning

// ── computeHealth tuning ──────────────────────────────────────────────────────

export const OUTLIER_SNAP_WINDOW       = 3;  // consecutive discharge snapshots required for outlier flag
export const CRATE_SNAP_WINDOW         = 6;  // snapshots used for average C-rate calculation
export const NOMINAL_VOLTAGE_V         = 48; // V  — fallback pack voltage when not reported
export const MIN_POWER_FOR_CRATE_W     = 50; // W  — below this, C-rate contribution is ignored
export const DISCHARGE_DELTA_MAX_MV    = 30; // mV — cell delta cap during discharge (above = balancing noise)
export const DISCHARGE_DELTA_MIN_SNAPS = 3;  // minimum discharge samples for median discharge delta

// ── computeAutonomy tuning ────────────────────────────────────────────────────

export const MIN_ACTIVE_DISCHARGE_W  = 100; // W   — minimum total pack power to be considered discharging
export const MIN_ACTIVE_CHARGE_W     =  50; // W   — minimum total pack power to be considered charging
export const MIN_ACTIVE_BAT_W        =  50; // W   — per-battery minimum for individual autonomy estimates
export const MIN_DISCHARGE_RATE_KW   =   0.2; // kW — clamp floor for discharge rate
export const MAX_DISCHARGE_RATE_KW   =  24;   // kW — clamp ceiling for discharge rate
export const DISCHARGE_RATE_SNAP_WINDOW = 6;  // snapshots — trailing window averaged for the live discharge rate, so a brief spike (kettle, oven) isn't extrapolated across the full remaining night

// ── Webhook delivery ──────────────────────────────────────────────────────────

export const HOOK_DELIVERY_TIMEOUT_MS = 8_000;           // ms  — per-attempt HTTP timeout
export const DEFAULT_HOOK_COOLDOWN_H  = 4;               // h   — cooldown when event has no specific entry
export const DELIVERY_MAX_ATTEMPTS    = 3;               // retries (exponential backoff: 1s, 2s)
export const DELIVERY_LOG_SIZE        = 50;              // per-hook delivery history entries kept in memory
export const MAX_RETRY_QUEUE          = 200;             // dead-letter entries before oldest is evicted
export const RETRY_TTL_MS             = 24 * 3_600_000; // ms — entries older than this are dropped from retry queue
export const COOLDOWN_PRUNE_MS        = 48 * 3_600_000; // ms — cooldown keys older than this are pruned

// ── Alert thresholds ──────────────────────────────────────────────────────────

export const ALERT_STALE_MIN = 30; // minutes — last BMS report older than this triggers stale_data alert

// ── Reading checks ────────────────────────────────────────────────────────────
// What a reading must not exceed to be believed; far outside any real fault level,
// so that a real fault is always shown.

export const READING_CELL_MIN_MV = 1_000; // mV — no LiFePO4 cell still in service is below this
export const READING_CELL_MAX_MV = 5_000; // mV — nor above this
export const SOC_JUMP_PCT        = 10;    // %  — SOC change between two readings that is never questioned
export const SOC_MAX_PCT_PER_MIN = 2;     // %/min — added per minute between them; 1C is 1.67 %/min
export const SOC_JUMP_CONFIRM_MS = 2 * 60_000; // ms — a larger change is believed once it lasts this long (BMS recalibration)

// ── Battery lifecycle ─────────────────────────────────────────────────────────

export const LFP_NOMINAL_CYCLES = 4000; // rated full-cycle count for LFP chemistry

// ── Poller backoff ────────────────────────────────────────────────────────────

export const POLL_BACKOFF_MAX_MS = 10 * 60_000; // ms — ceiling for exponential backoff on upstream failures

// ── Snapshot store tuning ─────────────────────────────────────────────────────

export const TREND_STABLE_MV        = 3;             // mV — cell-delta change smaller than this is "stable"
export const SNAPSHOT_MS_DEFAULT    = 10 * 60_000;   // ms — default intraday snapshot interval
export const SNAPSHOT_MS_MIN        = 60_000;         // ms — minimum allowed interval
export const SNAPSHOT_MS_MAX        = 60 * 60_000;   // ms — maximum allowed interval
export const SNAPSHOT_DAYS_DEFAULT  = 15;            // days of intraday snapshots to keep before monthly rollup
export const SNAPSHOT_DAYS_MIN      = 1;
export const SNAPSHOT_DAYS_MAX      = 30;
export const DAILY_DAYS_DEFAULT     = 90;            // days of daily energy records to keep
export const DAILY_DAYS_MIN         = 7;
export const DAILY_DAYS_MAX         = 365;

// ── Analysis tuning ───────────────────────────────────────────────────────────

export const MAX_SNAPSHOT_GAP_H    = 2;    // h    — gaps larger than this are skipped in energy history
export const CELL_TREND_STABLE_MV  = 2;    // mV   — per-cell deviation change below this is "stable"
export const POWER_IDLE_KW         = 0.05; // kW   — power below this threshold is treated as idle

// ── SOC estimates (src/soc.ts) ────────────────────────────────────────────────

export const SOC_REST_CURRENT_A  = 3;    // A  — |current| at or below this counts as "at rest" (~0.01C on 314 Ah)
export const SOC_PEER_MAX_MV     = 3;    // mV — packs whose mean cell voltage differs by ≤ this are compared as peers
export const LFP_PLATEAU_MV_MIN  = 3270; // mV — LFP OCV curve is nearly flat between these two voltages,
export const LFP_PLATEAU_MV_MAX  = 3330; // mV   so voltage-derived SOC there is low-confidence
