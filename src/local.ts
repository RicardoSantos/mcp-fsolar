import net from "net";
import { ChargingState }                     from "./enums";
import { buildModules, versionOrNull, TEMP_SENTINEL_MAX_C } from "./battery";
import { readingProblem }                     from "./reading-check";
import type { Battery }                      from "./battery";

// ── Local Wi-Fi dongle protocol ───────────────────────────────────────────────
//
// Each Felicity battery's Wi-Fi dongle answers on TCP port 53970, without
// authentication. A client sends an ASCII command, reads the JSON reply up to
// its first "}" (the payload holds arrays but no nested objects) and writes a
// single "." back as an acknowledgement. Several commands can share one
// connection. Data refreshes every ~4–5 s.
//
// Only the read commands below are ever sent. The dongle has no authentication,
// so this module must never send anything else.

export const LOCAL_PORT = 53970;

export const LOCAL_COMMANDS = Object.freeze({
  REAL:  "wifilocalMonitor:get dev real infor",
  BASIC: "wifilocalMonitor:get dev basice infor",
  DATE:  "wifilocalMonitor:get Date",
} as const);
export type LocalCommand = typeof LOCAL_COMMANDS[keyof typeof LOCAL_COMMANDS];

const LOCAL_TIMEOUT_MS    = 5_000;
/** Default poll interval when reading dongles (they refresh every ~4–5 s). */
export const LOCAL_POLL_MS_DEFAULT = 5_000;
const LOCAL_MAX_REPLY     = 64 * 1024;

/** Where to read one battery: its dongle's address and an optional display name. */
export interface LocalHost {
  host:  string;
  port:  number;
  alias: string | null;
}

export type DataSource = "cloud" | "local" | "hybrid";

const HOST_RE  = /^(?:\d{1,3}(?:\.\d{1,3}){3}|[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*)$/;
const ALIAS_RE = /^[A-Za-z0-9 _-]{1,32}$/;

/**
 * Parses a comma-separated host list: `[alias@]host[:port]`, e.g.
 * `pack-a@192.0.2.10, pack-b@192.0.2.11:53970, 192.0.2.12`.
 * Throws on any malformed entry rather than silently skipping it.
 */
export function parseLocalHosts(spec: string | null | undefined): LocalHost[] {
  if (!spec?.trim()) return [];
  return spec.split(",").map((raw) => raw.trim()).filter(Boolean).map((entry) => {
    let rest  = entry;
    let alias: string | null = null;
    const at  = rest.indexOf("@");
    if (at !== -1) {
      alias = rest.slice(0, at).trim();
      rest  = rest.slice(at + 1).trim();
      if (!ALIAS_RE.test(alias)) throw new Error(`FELICITY_LOCAL_HOSTS: invalid alias in "${entry}"`);
    }
    let port = LOCAL_PORT;
    const m  = rest.match(/^(.*):(\d+)$/);
    if (m) {
      rest = m[1];
      port = Number(m[2]);
      if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error(`FELICITY_LOCAL_HOSTS: invalid port in "${entry}"`);
    }
    if (!HOST_RE.test(rest)) throw new Error(`FELICITY_LOCAL_HOSTS: invalid host in "${entry}"`);
    return { host: rest, port, alias };
  });
}

/**
 * Decides where battery data comes from. `FELICITY_SOURCE` wins when set;
 * otherwise local hosts alone mean `local`, local hosts plus cloud credentials
 * mean `hybrid`, and anything else stays `cloud` (the behaviour before local
 * support existed).
 */
export function resolveSource(env: Record<string, string | undefined>): { source: DataSource; hosts: LocalHost[] } {
  const hosts    = parseLocalHosts(env.FELICITY_LOCAL_HOSTS);
  const hasCloud = !!env.FELICITY_USER?.trim() && !!env.FELICITY_PASS?.trim();
  const raw      = env.FELICITY_SOURCE?.trim().toLowerCase();

  let source: DataSource;
  if (raw) {
    if (raw !== "cloud" && raw !== "local" && raw !== "hybrid") {
      throw new Error(`FELICITY_SOURCE must be cloud, local or hybrid (got "${env.FELICITY_SOURCE}")`);
    }
    source = raw;
  } else {
    source = hosts.length === 0 ? "cloud" : hasCloud ? "hybrid" : "local";
  }

  if (source !== "cloud" && hosts.length === 0) throw new Error(`FELICITY_SOURCE=${source} needs FELICITY_LOCAL_HOSTS`);
  if (source !== "local" && !hasCloud)          throw new Error(`FELICITY_SOURCE=${source} needs FELICITY_USER and FELICITY_PASS`);
  return { source, hosts };
}

/**
 * Sends `commands` over one connection to a dongle and returns one parsed reply
 * per command, in order. Rejects on timeout, a closed socket, an oversized or
 * unparsable reply.
 */
export function queryDongle(
  host: string,
  port: number,
  commands: readonly LocalCommand[],
  timeoutMs: number = LOCAL_TIMEOUT_MS,
): Promise<Record<string, unknown>[]> {
  return new Promise((resolve, reject) => {
    const replies: Record<string, unknown>[] = [];
    let buf     = Buffer.alloc(0);
    let done    = false;
    const socket = net.createConnection({ host, port });

    const finish = (err: Error | null): void => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      socket.destroy();
      if (err) reject(err); else resolve(replies);
    };
    const timer = setTimeout(() => finish(new Error(`${host}:${port} timed out after ${timeoutMs} ms`)), timeoutMs);

    const sendNext = (): void => {
      if (replies.length === commands.length) { finish(null); return; }
      socket.write(commands[replies.length]);
    };

    socket.on("connect", sendNext);
    socket.on("data", (chunk: Buffer) => {
      buf = Buffer.concat([buf, chunk]);
      if (buf.length > LOCAL_MAX_REPLY) { finish(new Error(`${host}:${port} reply too large`)); return; }
      const end = buf.indexOf("}");
      if (end === -1) return;
      const text = buf.subarray(0, end + 1).toString("utf8");
      buf = Buffer.alloc(0);
      try {
        const parsed: unknown = JSON.parse(text);
        if (parsed == null || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("not an object");
        replies.push(parsed as Record<string, unknown>);
      } catch {
        finish(new Error(`${host}:${port} sent an unparsable reply`));
        return;
      }
      socket.write(".");
      sendNext();
    });
    socket.on("error", (err) => finish(new Error(`${host}:${port} ${err.message}`)));
    socket.on("close", () => finish(new Error(`${host}:${port} closed the connection`)));
  });
}

// ── Payload → Battery ─────────────────────────────────────────────────────────

// Values the firmware uses for "channel not populated".
const SENTINELS = new Set([65535, 32767]);

function at(data: Record<string, unknown>, key: string, row: number, col: number): number | null {
  const table = data[key];
  if (!Array.isArray(table)) return null;
  const line = table[row];
  if (!Array.isArray(line)) return null;
  const v = line[col];
  return typeof v === "number" && Number.isFinite(v) && !SENTINELS.has(v) ? v : null;
}

function row(data: Record<string, unknown>, key: string, r: number): number[] {
  const table = data[key];
  const line  = Array.isArray(table) ? table[r] : null;
  return Array.isArray(line)
    ? line.filter((v): v is number => typeof v === "number" && Number.isFinite(v) && !SENTINELS.has(v))
    : [];
}

const scaled = (v: number | null, divisor: number): number | null => (v == null ? null : Math.round((v / divisor) * 1000) / 1000);

/**
 * Models whose nameplate the payload cannot tell us. The BMS reports a capacity
 * class (e.g. 350 Ah for the 314 Ah FLB48314TG1), so known models use the
 * nameplate instead. Keyed by the payload's `Type/SubType`.
 */
export const LOCAL_KNOWN_MODELS: Readonly<Record<string, { model: string; capacityAh: number; ratedEnergyKwh: number }>> = Object.freeze({
  "112/7353": { model: "FLB48314TG1", capacityAh: 314, ratedEnergyKwh: 16 },
});

// Bstate bits (same register the cloud calls bmsState).
const BSTATE_DISCHARGING = 1 << 12;
const BSTATE_CHARGING    = 1 << 13;
const BSTATE_BALANCING   = 64;      // assumed, unconfirmed (see BMS_BALANCING_BIT)
const BSTATE_HEATING     = 1 << 14;

function popcount(n: number): number {
  let c = 0;
  for (let v = n >>> 0; v; v &= v - 1) c++;
  return c;
}

/** "20261216111112" → "2026-12-16 11:11:12" (dongle local time, like the cloud's dataTimeStr). */
function formatDongleDate(v: unknown): string | null {
  if (typeof v !== "string" || !/^\d{14}$/.test(v)) return null;
  return `${v.slice(0, 4)}-${v.slice(4, 6)}-${v.slice(6, 8)} ${v.slice(8, 10)}:${v.slice(10, 12)}:${v.slice(12, 14)}`;
}

/**
 * Builds a Battery from a dongle's `get dev real infor` reply, plus the optional
 * `get dev basice infor` (firmware) and `get Date` (Wi-Fi signal) replies.
 * Field mapping verified against the same battery's cloud readings (FLB48314TG1).
 */
export function buildLocalBattery(
  real: Record<string, unknown>,
  extra: { basic?: Record<string, unknown> | null; date?: Record<string, unknown> | null; alias?: string | null } = {},
): Battery {
  const sn      = String(real.DevSN ?? "");
  const known   = LOCAL_KNOWN_MODELS[`${real.Type}/${real.SubType}`];

  const voltage = scaled(at(real, "BattList", 0, 0), 1000) ?? 0;
  const current = scaled(at(real, "BattList", 1, 0), 10)   ?? 0;
  const soc     = scaled(at(real, "BatsocList", 0, 0), 100) ?? 0;
  const soh     = scaled(at(real, "BatsocList", 0, 1), 10)  ?? 100;
  const bmsCap  = scaled(at(real, "BatsocList", 0, 2), 1000);

  const cells     = row(real, "BatcelList", 0);
  const cellTemps = row(real, "BtemList", 0).slice(0, 4).map((t) => t / 10).filter((t) => t < TEMP_SENTINEL_MAX_C);

  const bstate  = typeof real.Bstate === "number" ? real.Bstate : null;
  const bfault  = typeof real.Bfault === "number" ? real.Bfault : 0;
  const bwarn   = typeof real.Bwarn  === "number" ? real.Bwarn  : 0;
  const chargingState: ChargingState = bstate == null              ? ChargingState.STANDBY
                                     : bstate & BSTATE_CHARGING    ? ChargingState.CHARGING
                                     : bstate & BSTATE_DISCHARGING ? ChargingState.DISCHARGING
                                     : ChargingState.STANDBY;

  const maxIdx = at(real, "BMaxMin", 1, 0);
  const minIdx = at(real, "BMaxMin", 1, 1);
  const limit  = (r: number, c: number): number | null => scaled(at(real, "BLVolCu", r, c), 10) || null;

  const ratedEnergyKwh = known?.ratedEnergyKwh ?? null;
  const cycles         = typeof real.BmsCnt === "number" && !SENTINELS.has(real.BmsCnt) ? real.BmsCnt : null;
  const rssi           = extra.date?.rssi;

  return {
    sn,
    alias:          extra.alias ?? sn,
    model:          known?.model ?? `Felicity ${String(real.Type ?? "?")}/${String(real.SubType ?? "?")}`,
    status:         bfault ? "FL" : bwarn ? "AL" : "NM",
    soc,
    soh,
    voltage,
    current,
    power:          Math.round(voltage * current * 100) / 100,
    chargingState,
    tempMax:        cellTemps.length ? Math.max(...cellTemps) : 0,
    tempMin:        cellTemps.length ? Math.min(...cellTemps) : 0,
    cellTemps,
    cellVoltages:   cells,
    cellVoltageMax: cells.length ? Math.max(...cells) : null,
    cellVoltageMin: cells.length ? Math.min(...cells) : null,
    cellDelta:      cells.length ? Math.max(...cells) - Math.min(...cells) : null,
    // The dongle reports the max/min cell as a 0-based index; Battery uses 1-based numbers.
    maxCellNum:     maxIdx == null ? null : maxIdx + 1,
    minCellNum:     minIdx == null ? null : minIdx + 1,
    modules:        buildModules(cells, cellTemps),
    chargeVoltLimit:      limit(0, 0),
    dischargeVoltLimit:   limit(0, 1),
    chargeCurrLimit:      limit(1, 0),
    dischargeCurrLimit:   limit(1, 1),
    batCycleIndex:        cycles,
    batFullCount:         null,
    batUnderVoltageCount: null,
    // The dongle sends a warning bitmask, not a count: count the active warnings.
    warningCount:         popcount(bwarn),
    remainingKwh:         ratedEnergyKwh ? ratedEnergyKwh * (soc / 100) : 0,
    capacityAh:           known?.capacityAh ?? bmsCap ?? 0,
    ratedEnergyKwh,
    dataTime:             formatDongleDate(real.date),
    reportFreqSec:        null,
    wifiSignal:           typeof rssi === "number" ? rssi : 0,
    bmsFirmware:          versionOrNull(extra.basic?.M1SwVer),
    wifiFirmware:         versionOrNull(extra.basic?.version ?? extra.date?.version),
    bmsState:             bstate,
    isBalancing:          bstate != null && (bstate & BSTATE_BALANCING) !== 0,
    isHeating:            bstate != null && (bstate & BSTATE_HEATING) !== 0,
  };
}

/**
 * Why a dongle's reply cannot be used as a reading, or null when it can.
 * `battery` is what `buildLocalBattery()` made of `real`, where a missing SOC is 0.
 */
export function localReadingProblem(real: Record<string, unknown>, battery: Battery): string | null {
  return readingProblem(battery) ?? (at(real, "BatsocList", 0, 0) == null ? "no SOC" : null);
}
