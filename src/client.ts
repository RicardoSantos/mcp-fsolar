import crypto from "crypto";
import { RSA_PUB, TOKEN_TTL_MS, APP_VERSION, EU_API_HOST, apiNodeFor, felicityRequest, resolveApiBaseUrl } from "./http";
import { snapshotStore as _defaultSnapshotStore,
         dailySnapshotStore as _defaultDailySnapshotStore,
         type BatterySnapshot }                                                from "./store";
import { buildBattery, BATTERY_DEVICE_TYPE }                                   from "./battery";
import { MemoryCacheAdapter, type CacheAdapter }                               from "./cache";
import { SOC_JUMP_CONFIRM_MS }                                                 from "./constants";
import { isLaterReport, isSocJump }                                            from "./reading-check";
import { LOCAL_COMMANDS, buildLocalBattery, localReadingProblem,
         parseLocalHosts, queryDongle,
         type DataSource, type LocalCommand, type LocalHost }                  from "./local";
import { logger }                                                              from "./logger";
import type { Battery }                                                        from "./battery";
import type { BatterySnapshotStore, DailySnapshotStore, BalanceTrend }        from "./store";

export interface BatteriesResult {
  batteries: Battery[];
  fetchedAt: string;
  fromCache: boolean;
  trend:     Record<string, BalanceTrend>;
}

export interface BatteryResult {
  battery:   Battery | null;
  fetchedAt: string;
  fromCache: boolean;
}

export interface FelicityClientOptions {
  /** Felicity cloud login. Required unless `source` is `"local"`. */
  user?:               string;
  pass?:               string;
  cache?:              CacheAdapter;
  ttl?:                number;
  snapshotStore?:      BatterySnapshotStore;
  dailySnapshotStore?: DailySnapshotStore;
  /**
   * Felicity cloud API host (e.g. a regional node). Bare hostname or `https://` URL.
   * Defaults to `FELICITY_API_HOST`, else the international Shine API host.
   * Login and all data calls use this same host — tokens are not valid across nodes.
   */
  apiHost?: string;
  /**
   * Battery Wi-Fi dongles to read directly on the LAN (TCP 53970, ~5 s fresh data).
   * Array, or the `FELICITY_LOCAL_HOSTS` string form `[alias@]host[:port],...`.
   */
  localHosts?: LocalHost[] | string;
  /**
   * Where data comes from: `"cloud"` (default without localHosts), `"local"`
   * (dongles only, no cloud account) or `"hybrid"` (dongles for live data, the
   * cloud for names/model/counters and, once its report is the later one, for
   * any battery whose dongle does not answer). Defaults to `"hybrid"` when both
   * localHosts and credentials are given, `"local"` when only localHosts are.
   */
  source?: DataSource;
  /** Internal: override HTTP transport (for testing). */
  _fetch?: typeof felicityRequest;
  /** Internal: override the dongle transport (for testing). */
  _localQuery?: typeof queryDongle;
}

/** In hybrid mode the cloud only adds names and counters; it changes every 5 min at most. */
const HYBRID_CLOUD_REFRESH_MS = 60_000;
/** Fsolar app API paths (moved under /app in the December 2026 server upgrade). */
const LOGIN_PATH = "/app/base/userlogin";
/** Login refusal for accounts moved to the European site. */
const EU_SITE_RE = /european site/i;
/** Firmware versions are re-read from each dongle this often. */
const LOCAL_BASIC_REFRESH_MS  = 10 * 60_000;

interface LocalState {
  /** Last reading that was believed, and when it was read. */
  battery:   Battery | null;
  readAt:    number;
  /** Since when the dongle reports a SOC too far from that reading; null when it does not. */
  jumpSince: number | null;
  basic:     Record<string, unknown> | null;
  basicAt:   number;
}

/** One round of the dongles: what they answered now, and the last reading of those that did not. */
interface LocalRead {
  fresh:  Battery[];
  held:   Battery[];
  errors: string[];
}

interface ApiResponse {
  code:    number;
  message?: string;
  data?:   unknown;
}

export class FelicityClient {
  private _user:               string;
  private _pass:               string;
  private _cache:              CacheAdapter;
  private _ttl:                number;
  private _fetch:              typeof felicityRequest;
  private _baseUrl:            string;
  private _token:              string | null     = null;
  private _tokenExpiry:        number            = 0;
  private _snapshotStore:      BatterySnapshotStore;
  private _dailySnapshotStore: DailySnapshotStore;
  private _reportSeen = new Map<string, { dataTime: string; at: string }>();
  private _source:             DataSource;
  private _localHosts:         LocalHost[];
  private _localQuery:         typeof queryDongle;
  private _local     = new Map<string, LocalState>();
  private _cloudLast: Battery[] | null = null;
  private _cloudAt    = 0;

  constructor({ user, pass, cache, ttl = 30, snapshotStore, dailySnapshotStore, apiHost, localHosts, source, _fetch = felicityRequest, _localQuery = queryDongle }: FelicityClientOptions) {
    this._user               = user ?? "";
    this._pass               = pass ?? "";
    this._localHosts         = typeof localHosts === "string" ? parseLocalHosts(localHosts) : (localHosts ?? []);
    this._source             = source ?? (this._localHosts.length === 0 ? "cloud" : this._user.trim() ? "hybrid" : "local");
    if (this._source !== "cloud" && this._localHosts.length === 0) throw new Error(`FelicityClient: source "${this._source}" needs localHosts`);
    this._localQuery         = _localQuery;
    this._cache              = cache ?? new MemoryCacheAdapter();
    this._ttl                = ttl;
    this._fetch              = _fetch;
    this._baseUrl            = resolveApiBaseUrl(apiHost ?? process.env.FELICITY_API_HOST);
    this._snapshotStore      = snapshotStore      ?? _defaultSnapshotStore;
    this._dailySnapshotStore = dailySnapshotStore ?? _defaultDailySnapshotStore;
  }

  // ── Auth ──────────────────────────────────────────────────────────────────

  private async _ensureToken(): Promise<string> {
    if (!this._user?.trim() || !this._pass?.trim()) throw new Error("FelicityClient: user and pass are required");
    if (this._token && Date.now() < this._tokenExpiry) return this._token;
    const encPass = crypto
      .publicEncrypt({ key: RSA_PUB, padding: crypto.constants.RSA_PKCS1_PADDING }, Buffer.from(this._pass))
      .toString("base64");
    const body = { userName: this._user, password: encPass, version: APP_VERSION };
    let resp = await this._fetch("POST", LOGIN_PATH, body, null, this._baseUrl, this._headers()) as ApiResponse;
    // Accounts moved to the European site are refused on the international one: switch and retry once.
    if (resp.code !== 200 && EU_SITE_RE.test(String(resp.message ?? "")) && apiNodeFor(this._baseUrl) !== "EU") {
      logger.warn("Felicity account is on the European site; switching API host", { host: EU_API_HOST });
      this._baseUrl = resolveApiBaseUrl(EU_API_HOST);
      resp = await this._fetch("POST", LOGIN_PATH, body, null, this._baseUrl, this._headers()) as ApiResponse;
    }
    if (resp.code !== 200) throw new Error(`Felicity login failed: ${resp.message ?? resp.code}`);
    const data = resp.data as Record<string, unknown> | null | undefined;
    const raw  = (data as Record<string, unknown> | null)?.token
      ?? (data as Record<string, Record<string, unknown>> | null)?.data?.token
      ?? data;
    this._token       = String(raw).replace(/^Bearer_/, "");
    this._tokenExpiry = Date.now() + TOKEN_TTL_MS;
    return this._token;
  }

  /** Headers the Fsolar app sends with every request (required since the 2026 server upgrade). */
  private _headers(): Record<string, string> {
    return { source: "ANDROID", version: APP_VERSION, Node: apiNodeFor(this._baseUrl), lang: "en_US" };
  }

  // ── Fetch ─────────────────────────────────────────────────────────────────

  /** Where this client reads battery data from. */
  get source(): DataSource { return this._source; }

  private async _fetchAll(): Promise<Battery[]> {
    if (this._source === "local")  return this._sorted(await this._fetchLocal());
    if (this._source === "hybrid") return this._sorted(await this._fetchHybrid());
    return this._fetchCloud();
  }

  private _sorted(batteries: Battery[]): Battery[] {
    return batteries.sort((a, b) => a.alias.localeCompare(b.alias));
  }

  // ── Local (LAN dongles) ───────────────────────────────────────────────────

  private _localKey(h: LocalHost): string { return `${h.host}:${h.port}`; }

  private _localState(key: string): LocalState {
    let state = this._local.get(key);
    if (!state) this._local.set(key, state = { battery: null, readAt: 0, jumpSince: null, basic: null, basicAt: 0 });
    return state;
  }

  /** Reads one dongle. Throws when it does not answer or when its answer cannot be true. */
  private async _readDongle(h: LocalHost, state: LocalState): Promise<Battery> {
    const wantBasic = Date.now() - state.basicAt >= LOCAL_BASIC_REFRESH_MS;
    const cmds: LocalCommand[] = [LOCAL_COMMANDS.REAL, LOCAL_COMMANDS.DATE];
    if (wantBasic) cmds.push(LOCAL_COMMANDS.BASIC);
    const [real, date, newBasic] = await this._localQuery(h.host, h.port, cmds);
    const basic   = newBasic ?? state.basic;
    const battery = buildLocalBattery(real, { basic, date, alias: h.alias });
    const now     = Date.now();

    const problem = localReadingProblem(real, battery);
    if (problem) throw new Error(`${this._localKey(h)} sent an unusable reading: ${problem}`);

    if (state.battery && isSocJump(state.battery, battery, now - state.readAt)) {
      state.jumpSince ??= now;
      if (now - state.jumpSince < SOC_JUMP_CONFIRM_MS) {
        throw new Error(`${this._localKey(h)} SOC went from ${state.battery.soc} to ${battery.soc} %: not believed until it lasts`);
      }
    }
    if (newBasic) { state.basic = newBasic; state.basicAt = now; }
    state.battery   = battery;
    state.readAt    = now;
    state.jumpSince = null;
    return battery;
  }

  private async _readDongles(): Promise<LocalRead> {
    const read: LocalRead = { fresh: [], held: [], errors: [] };
    await Promise.all(this._localHosts.map(async (h) => {
      const key   = this._localKey(h);
      const state = this._localState(key);
      try {
        read.fresh.push({ ...await this._readDongle(h, state) });
      } catch (err) {
        read.errors.push((err as Error).message);
        logger.warn("local battery read failed", { host: key, err: (err as Error).message });
        if (state.battery) read.held.push({ ...state.battery });
      }
    }));
    return read;
  }

  /**
   * A dongle that does not answer keeps its last reading: its report time then
   * stops moving, so stale-data detection (reportSeenAt) flags it. Throws only
   * when no dongle has ever answered.
   */
  private async _fetchLocal(): Promise<Battery[]> {
    const { fresh, held, errors } = await this._readDongles();
    if (!fresh.length && !held.length) throw new Error(`No battery dongle answered: ${errors.join("; ")}`);
    return [...fresh, ...held];
  }

  // ── Hybrid ────────────────────────────────────────────────────────────────

  private async _cloudForHybrid(): Promise<Battery[] | null> {
    if (this._cloudLast && Date.now() - this._cloudAt < HYBRID_CLOUD_REFRESH_MS) return this._cloudLast;
    try {
      this._cloudLast = await this._fetchCloud();
      this._cloudAt   = Date.now();
    } catch (err) {
      logger.warn("cloud read failed in hybrid mode; using local data", { err: (err as Error).message });
    }
    return this._cloudLast;
  }

  /**
   * Live values from the dongles; alias, model, capacity and the counters only
   * the cloud has, from the cloud. A battery whose dongle does not answer keeps
   * its last reading until the cloud has a later one: the cloud can be minutes
   * behind, or days when it stopped receiving.
   */
  private async _fetchHybrid(): Promise<Battery[]> {
    const [{ fresh, held }, cloud] = await Promise.all([this._readDongles(), this._cloudForHybrid()]);
    const cloudBySn = new Map((cloud ?? []).map((b) => [b.sn, b]));
    const local = [...fresh, ...held.filter((h) => {
      const c = cloudBySn.get(h.sn);
      return !c || !isLaterReport(c, h);
    })];
    if (!local.length && !cloud) throw new Error("Neither the battery dongles nor the Felicity cloud answered");
    const aliasBySn = new Map(this._localHosts.flatMap((h) => {
      const sn = this._local.get(this._localKey(h))?.battery?.sn;
      return sn && h.alias ? [[sn, h.alias] as const] : [];
    }));
    const merged = local.map((l): Battery => {
      const c = cloudBySn.get(l.sn);
      if (!c) return l;
      const ratedEnergyKwh = c.ratedEnergyKwh ?? l.ratedEnergyKwh;
      return {
        ...l,
        alias:                aliasBySn.get(l.sn) ?? c.alias,
        model:                c.model || l.model,
        capacityAh:           c.capacityAh || l.capacityAh,
        ratedEnergyKwh,
        remainingKwh:         ratedEnergyKwh ? ratedEnergyKwh * (l.soc / 100) : l.remainingKwh,
        batFullCount:         l.batFullCount         ?? c.batFullCount,
        batUnderVoltageCount: l.batUnderVoltageCount ?? c.batUnderVoltageCount,
        batCycleIndex:        l.batCycleIndex        ?? c.batCycleIndex,
        bmsFirmware:          l.bmsFirmware          ?? c.bmsFirmware,
        wifiFirmware:         l.wifiFirmware         ?? c.wifiFirmware,
      };
    });
    const seen = new Set(local.map((b) => b.sn));
    for (const c of cloud ?? []) if (!seen.has(c.sn)) merged.push({ ...c });
    return merged;
  }

  // ── Cloud ─────────────────────────────────────────────────────────────────

  private async _fetchCloud(): Promise<Battery[]> {
    const PAGE_SIZE = 100;
    let retried = false;
    // eslint-disable-next-line no-constant-condition
    while (true) {
      const token      = await this._ensureToken();
      let allDevices: Record<string, unknown>[] = [];
      let pageNum      = 1;
      let authFailed   = false;

      while (true) {
        const devResp = await this._fetch("POST", "/app/device/list_device_all_type", { pageNum, pageSize: PAGE_SIZE }, token, this._baseUrl, this._headers()) as ApiResponse;

        if (devResp.code !== 200) {
          if (!retried && (devResp.code === 401 || devResp.code === 403 || /token|auth|expired/i.test(devResp.message ?? ""))) {
            retried = true;
            this._token = null;
            this._tokenExpiry = 0;
            authFailed = true;
            break;
          }
          throw new Error(`Device list failed: ${devResp.message ?? devResp.code} — response: ${JSON.stringify(devResp).slice(0, 200)}`);
        }

        const page = ((devResp.data as Record<string, unknown>)?.dataList ?? []) as Record<string, unknown>[];
        allDevices.push(...page);
        if (page.length < PAGE_SIZE) break;
        pageNum++;
      }

      if (authFailed) continue;

      const devices = allDevices.filter((d) => d.deviceType === BATTERY_DEVICE_TYPE);
      const dateStr = new Date().toISOString().replace("T", " ").replace(/\.\d+Z$/, "");

      const batteries = await Promise.all(
        devices.map(async (dev) => {
          const snap = await this._fetch("POST", "/app/device/get_device_snapshot",
            { deviceSn: dev.deviceSn, deviceType: BATTERY_DEVICE_TYPE, dateStr }, token, this._baseUrl, this._headers()) as ApiResponse;
          if (snap.code !== 200) throw new Error(`Snapshot failed for ${dev.deviceSn}: ${snap.message ?? snap.code}`);
          return buildBattery(dev, snap.data as Record<string, unknown>);
        })
      );

      batteries.sort((a, b) => a.alias.localeCompare(b.alias));
      return batteries;
    }
  }

  // ── Public API ────────────────────────────────────────────────────────────

  async getBatteries(): Promise<BatteriesResult> {
    const CACHE_KEY = this._source === "cloud" ? `batteries:${this._user}` : `batteries:${this._source}:${this._user}`;
    const cached    = await this._cache.get(CACHE_KEY);
    if (cached) return { ...cached, fromCache: true, trend: this._snapshotStore.getAllTrends(cached.batteries) };

    const batteries = await this._fetchAll();
    const fetchedAt = new Date().toISOString();
    this._stampReportSeen(batteries, fetchedAt);
    await this._cache.set(CACHE_KEY, { batteries, fetchedAt }, this._ttl);
    this._snapshotStore.maybeAdd(batteries);
    this._dailySnapshotStore.maybeAdd(batteries, this._snapshotStore.getSnapshots());
    return { batteries, fetchedAt, fromCache: false, trend: this._snapshotStore.getAllTrends(batteries) };
  }

  // Records when each battery's report time last changed, by this server's clock.
  // After a restart every battery counts as just reported.
  private _stampReportSeen(batteries: Battery[], now: string): void {
    for (const bat of batteries) {
      if (bat.dataTime == null) continue;
      const prev = this._reportSeen.get(bat.sn);
      if (!prev || prev.dataTime !== bat.dataTime) this._reportSeen.set(bat.sn, { dataTime: bat.dataTime, at: now });
      bat.reportSeenAt = this._reportSeen.get(bat.sn)!.at;
    }
  }

  async getBattery(id: string): Promise<BatteryResult> {
    const { batteries, fetchedAt, fromCache } = await this.getBatteries();
    const battery = batteries.find(
      (b) => b.alias.toLowerCase() === id.toLowerCase() || b.sn === id
    );
    return { battery: battery ?? null, fetchedAt, fromCache };
  }
}
