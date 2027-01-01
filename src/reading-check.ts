import { READING_CELL_MIN_MV, READING_CELL_MAX_MV, SOC_JUMP_PCT, SOC_MAX_PCT_PER_MIN } from "./constants";
import type { Battery } from "./battery";

// ── Can this reading be true? ─────────────────────────────────────────────────
//
// Now and then (on some nights, always at the same time) a dongle answers for up
// to a minute with a blank payload: no serial number and zeros. Mapped as is, that
// is a battery at 0 % with a health of 0 %: a false "offline" and "worn out".
// A reading that cannot be true is treated as no answer at all.

/** Why a reading cannot be true, or null when it can. */
export function readingProblem(b: Battery): string | null {
  if (!b.sn)                     return "no serial number";
  if (!(b.voltage > 0))          return "no pack voltage";
  if (!b.cellVoltages.length)    return "no cell voltages";
  if (!(b.soc >= 0 && b.soc <= 100)) return `impossible SOC (${b.soc} %)`;
  if (!(b.soh > 0))              return `impossible SOH (${b.soh} %)`;
  // A cell this far out is a broken reading, unless the BMS itself reports a fault or a warning: never hide those.
  const cell = b.status === "NM" ? b.cellVoltages.find((v) => !(v >= READING_CELL_MIN_MV && v <= READING_CELL_MAX_MV)) : undefined;
  if (cell !== undefined)        return `impossible cell voltage (${cell} mV)`;
  return null;
}

/** Whether the SOC moved more between two readings of a battery than charging or discharging can. */
export function isSocJump(prev: Battery, next: Battery, elapsedMs: number): boolean {
  if (prev.sn !== next.sn) return false;
  return Math.abs(next.soc - prev.soc) > SOC_JUMP_PCT + SOC_MAX_PCT_PER_MIN * (elapsedMs / 60_000);
}

const REPORT_TIME_RE = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/;

/**
 * Whether `a` was reported after `b`. Both the cloud and the dongles write
 * `dataTime` in the plant's time zone, so the texts compare as they are. A
 * report without a readable time never counts as the later one.
 */
export function isLaterReport(a: Battery, b: Battery): boolean {
  if (!a.dataTime || !REPORT_TIME_RE.test(a.dataTime)) return false;
  if (!b.dataTime || !REPORT_TIME_RE.test(b.dataTime)) return true;
  return a.dataTime > b.dataTime;
}
