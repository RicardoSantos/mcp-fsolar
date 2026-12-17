import { nullableInt, nullableFloat } from "./helpers";
import { ChargingState }              from "./enums";

// ── Hardware constants (Felicity BP series) ───────────────────────────────────
export const BATTERY_DEVICE_TYPE = "BP";
export const BMS_CHARGING_REG    = 1;
export const BMS_DISCHARGING_REG = 2;
/**
 * Assumed balancing bit of `bmsState`. Not confirmed: Felicity does not document the
 * register, and the bit is also set mid-charge with cells a few mV apart.
 */
export const BMS_BALANCING_BIT   = 64;
/** Bit 14 of `bmsState`: the pack's heater is on. */
export const BMS_HEATING_BIT     = 1 << 14;
// CELLS_PER_MODULE is the one true hardware invariant — every BP-series module
// board is wired for 4 cells, regardless of pack size. CELL_COUNT/MODULE_COUNT
// describe the most common pack (16 cells / 4 modules) but are NOT enforced —
// buildBattery() derives the real module count from however many cells the API
// actually reports (cells.length), so a pack with a different cell count still
// gets a correct modules[] breakdown instead of an empty one. Kept exported for
// backward compatibility with existing consumers, not used internally anymore.
export const CELL_COUNT          = 16;
export const MODULE_COUNT        = 4;
export const CELLS_PER_MODULE    = 4;
export const DEFAULT_CAPACITY_AH = 314;
export const TEMP_SENTINEL_MAX_C = 200;

export interface BatteryModule {
  index: number;
  cells: number[];
  temp:  number | null;
  min:   number;
  max:   number;
  delta: number;
}

export interface Battery {
  sn:             string;
  alias:          string;
  model:          string;
  status:         "NM" | "AL" | "FL" | "OF";
  soc:            number;
  soh:            number;
  voltage:        number;
  current:        number;
  power:          number;
  chargingState:  ChargingState;
  tempMax:        number;
  tempMin:        number;
  cellTemps:      number[];
  cellVoltages:   number[];
  cellVoltageMax: number | null;
  cellVoltageMin: number | null;
  cellDelta:      number | null;
  maxCellNum:     number | null;
  minCellNum:     number | null;
  modules:        BatteryModule[];
  chargeVoltLimit:      number | null;
  dischargeVoltLimit:   number | null;
  chargeCurrLimit:      number | null;
  dischargeCurrLimit:   number | null;
  batCycleIndex:        number | null;
  batFullCount:         number | null;
  batUnderVoltageCount: number | null;
  warningCount:         number;
  remainingKwh:         number;
  capacityAh:           number;
  ratedEnergyKwh:       number | null;
  dataTime:             string | null;
  /**
   * ISO time (this server's clock) at which the current `dataTime` was first seen.
   * `dataTime` is in the Felicity plant's time zone, so it cannot be compared with
   * the clock; this can. Set by FelicityClient; absent on hand-built objects.
   */
  reportSeenAt?:        string | null;
  reportFreqSec:        number | null;
  wifiSignal:           number;
  /** BMS firmware as reported by the cloud (e.g. "203", shown as 2.03 in the app); null if absent */
  bmsFirmware?:         string | null;
  /** Wi-Fi dongle firmware (e.g. "2.10"); null if absent */
  wifiFirmware?:        string | null;
  bmsState:             number | null;
  /**
   * Bit 6 of `bmsState`. Unconfirmed: this bit is also set mid-charge with the cells
   * a few mV apart, so it may not mean active balancing. Use `cellDelta` for imbalance.
   */
  isBalancing:          boolean;
  /** Bit 14 of `bmsState`: the pack's heater is on (false when the state is unknown). */
  isHeating?:           boolean;
}

// The cloud uses "" and "65535" (0xFFFF) for "no value".
export function versionOrNull(v: unknown): string | null {
  if (v == null) return null;
  const s = String(v).trim();
  return s === "" || s === "65535" ? null : s;
}

export function groupCellsByModule(cellVoltages: number[]): Map<number, number[]> {
  const moduleMap = new Map<number, number[]>();
  cellVoltages.forEach((v, i) => {
    const mod = Math.ceil((i + 1) / CELLS_PER_MODULE);
    if (!moduleMap.has(mod)) moduleMap.set(mod, []);
    moduleMap.get(mod)!.push(v);
  });
  return moduleMap;
}

/** Per-module breakdown (4 cells each); module N takes the Nth temperature probe. */
export function buildModules(cells: number[], cellTemps: number[]): BatteryModule[] {
  return [...groupCellsByModule(cells).entries()].map(([mod, mc]) => ({
    index: mod,
    cells: mc,
    temp:  cellTemps[mod - 1] ?? null,
    min:   Math.min(...mc),
    max:   Math.max(...mc),
    delta: Math.max(...mc) - Math.min(...mc),
  }));
}

export function buildBattery(device: Record<string, unknown>, snap: Record<string, unknown>): Battery {
  const cells = (Array.isArray(snap.bmsVoltageList) ? snap.bmsVoltageList : []).map(Number);

  const maxCellNum = nullableInt(snap.maxVoltageNum2bms as string | number | null | undefined);
  const minCellNum = nullableInt(snap.minVoltageNum2bms as string | number | null | undefined);

  const cellTemps = (Array.isArray(snap.cellTempList) ? snap.cellTempList : [])
    .map(Number)
    .filter((t) => !isNaN(t) && t < TEMP_SENTINEL_MAX_C);

  const cellDelta = cells.length ? Math.max(...cells) - Math.min(...cells) : null;

  const bmsChargingState = snap.bmsChargingState as number | undefined;
  const chargingState: ChargingState = bmsChargingState === BMS_CHARGING_REG    ? ChargingState.CHARGING
                                     : bmsChargingState === BMS_DISCHARGING_REG ? ChargingState.DISCHARGING
                                     : ChargingState.STANDBY;

  const soc = parseFloat(String(snap.battSoc ?? device.battSoc ?? "0"));
  const ratedEnergyKwh = nullableFloat(snap.ratedEnergy as string | number | null | undefined) || null;
  // remainingBatteryEnergy1 is sometimes missing/0 from the cloud API even at high SOC
  // (seen in the wild while the field was absent from a live payload). Fall back to
  // soc% of rated capacity instead of reporting an obviously-wrong 0 kWh.
  const reportedRemainingKwh = parseFloat(String(snap.remainingBatteryEnergy1 ?? "0"));
  const remainingKwh = reportedRemainingKwh > 0 || !ratedEnergyKwh
    ? reportedRemainingKwh
    : ratedEnergyKwh * (soc / 100);

  return {
    sn:            String(device.deviceSn ?? ""),
    alias:         String(device.alias    ?? ""),
    model:         String(device.deviceModel ?? ""),
    status:        (device.status ?? "NM") as Battery["status"],
    soc,
    soh:           parseFloat(String(snap.battSoh    ?? "100")),
    voltage:       parseFloat(String(snap.battVolt   ?? "0")),
    current:       parseFloat(String(snap.battCurr   ?? "0")),
    power:         parseFloat(String(snap.bmsPower   ?? device.bmsPower ?? "0")),
    chargingState,
    tempMax:       parseFloat(String(snap.tempMax ?? "0")),
    tempMin:       parseFloat(String(snap.tempMin ?? "0")),
    cellTemps,
    cellVoltages:   cells,
    cellVoltageMax: cells.length ? Math.max(...cells) : null,
    cellVoltageMin: cells.length ? Math.min(...cells) : null,
    cellDelta,
    maxCellNum,
    minCellNum,
    modules: buildModules(cells, cellTemps),
    chargeVoltLimit:      parseFloat(String(snap.BMSLCVolt ?? "0"))             || null,
    dischargeVoltLimit:   parseFloat(String(snap.BMSLDVolt ?? "0"))             || null,
    chargeCurrLimit:      parseFloat(String(snap.BMSLCCurr ?? "0"))             || null,
    dischargeCurrLimit:   parseFloat(String(snap.BMSLDCurr ?? snap.bmsldcurr ?? "0")) || null,
    // Newer BMS firmware (e.g. 204) reports the cycle counter as `loopCount`; batCycleIndex stays null.
    batCycleIndex:        nullableInt((snap.batCycleIndex ?? snap.loopCount) as string | number | null | undefined),
    batFullCount:         nullableInt(snap.batFullCount         as string | number | null | undefined),
    batUnderVoltageCount: nullableInt(snap.batUnderVoltageCount as string | number | null | undefined),
    warningCount:         nullableInt(snap.warningCount as string | number | null | undefined) ?? 0,
    remainingKwh,
    capacityAh:           parseFloat(String(snap.battCapacity ?? device.battCapacity ?? String(DEFAULT_CAPACITY_AH))),
    ratedEnergyKwh,
    dataTime:             (snap.dataTimeStr as string | null | undefined) ?? null,
    reportFreqSec:        nullableInt(snap.reportFreq as string | number | null | undefined),
    wifiSignal:           parseInt(String(snap.wifiSignal ?? device.wifiSignal ?? "0"), 10),
    bmsFirmware:          versionOrNull(device.bpVersion ?? snap.controlVersion),
    wifiFirmware:         versionOrNull(snap.moduleVersion ?? device.moduleVersion),
    bmsState:             nullableInt(snap.bmsState as string | number | null | undefined),
    isBalancing:          snap.bmsState != null ? (parseInt(String(snap.bmsState), 10) & BMS_BALANCING_BIT) !== 0 : false,
    isHeating:            snap.bmsState != null ? (parseInt(String(snap.bmsState), 10) & BMS_HEATING_BIT) !== 0 : false,
  };
}
