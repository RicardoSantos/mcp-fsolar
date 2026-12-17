import { test, describe } from "node:test";
import assert              from "node:assert/strict";
import net                 from "net";
import { parseLocalHosts, resolveSource, queryDongle, buildLocalBattery,
         LOCAL_COMMANDS, LOCAL_PORT, type LocalCommand } from "../src/local";
import { FelicityClient }   from "../src/client";
import { ChargingState }    from "../src/enums";
import { BatterySnapshotStore, DailySnapshotStore } from "../src/store";

// Captured from an FLB48314TG1-H on BMS firmware 204 / Wi-Fi 2.19 (serials replaced).
const REAL = {
  CommVer: 1, wifiSN: "F000000000000000001", modID: 1, date: "20261216111112",
  DevSN: "000000000000000001", Type: 112, SubType: 7353, workM: 0, Estate: 960,
  Bfault: 0, Bwarn: 0, Bstate: 960, BBfault: 0, BBwarn: 0,
  BTemp: [[180, 180], [256, 256]], Batt: [[51200], [-8], [null]],
  Batsoc: [[3060, 1000, 1050000]], Templist: [[180, 180], [0, 0], [65535, 65535], [65535, 65535]],
  BattList: [[51260, 65535], [-2, -1]], BatsocList: [[3000, 1000, 350000]],
  BatcelList: [[3204, 3204, 3205, 3205, 3205, 3205, 3204, 3205, 3204, 3205, 3205, 3205, 3205, 3204, 3204, 3203], []],
  EMSpara: [[3, 14]], BMaxMin: [[3205, 3203], [2, 15]], LVolCur: [[576, 480], [4800, 4800]],
  BMSpara: [[3, 14]], BLVolCu: [[576, 480], [1600, 1600]],
  BtemList: [[180, 180, 180, 180, 32767, 32767, 32767, 32767]], BmsCnt: 108, mosTem: 20,
};
const BASIC = { CommVer: 1, version: "2.19", DevSN: "000000000000000001", Type: 112, SubType: 7353, DSwVer: 65535, M1SwVer: 204, M2SwVer: 8 };
const DATE  = { CommVer: 1, dateTime: "20261216111112", timeZMin: 60, rssi: -51, version: "2.19" };

const stores = () => ({ snapshotStore: new BatterySnapshotStore(), dailySnapshotStore: new DailySnapshotStore() });

describe("parseLocalHosts", () => {
  test("parses alias, host and port", () => {
    assert.deepEqual(parseLocalHosts("pack-a@192.0.2.10, 192.0.2.11:1234 ,battery-3.lan"), [
      { host: "192.0.2.10", port: LOCAL_PORT, alias: "pack-a" },
      { host: "192.0.2.11", port: 1234,       alias: null },
      { host: "battery-3.lan", port: LOCAL_PORT, alias: null },
    ]);
  });
  test("empty means no hosts", () => {
    assert.deepEqual(parseLocalHosts(undefined), []);
    assert.deepEqual(parseLocalHosts("  "), []);
  });
  test("rejects malformed entries", () => {
    assert.throws(() => parseLocalHosts("192.0.2.10:0"));
    assert.throws(() => parseLocalHosts("192.0.2.10:99999"));
    assert.throws(() => parseLocalHosts("http://192.0.2.10"));
    assert.throws(() => parseLocalHosts("bad alias!@192.0.2.10"));
    assert.throws(() => parseLocalHosts("host/path"));
  });
});

describe("resolveSource", () => {
  const creds = { FELICITY_USER: "u", FELICITY_PASS: "p" };
  test("cloud by default (unchanged behaviour)", () => {
    assert.equal(resolveSource(creds).source, "cloud");
  });
  test("local hosts alone → local; with credentials → hybrid", () => {
    assert.equal(resolveSource({ FELICITY_LOCAL_HOSTS: "10.0.0.2" }).source, "local");
    assert.equal(resolveSource({ ...creds, FELICITY_LOCAL_HOSTS: "10.0.0.2" }).source, "hybrid");
  });
  test("explicit FELICITY_SOURCE wins", () => {
    assert.equal(resolveSource({ ...creds, FELICITY_LOCAL_HOSTS: "10.0.0.2", FELICITY_SOURCE: "local" }).source, "local");
    assert.equal(resolveSource({ ...creds, FELICITY_LOCAL_HOSTS: "10.0.0.2", FELICITY_SOURCE: "Cloud" }).source, "cloud");
  });
  test("missing requirements are errors", () => {
    assert.throws(() => resolveSource({}), /FELICITY_USER/);
    assert.throws(() => resolveSource({ ...creds, FELICITY_SOURCE: "local" }), /FELICITY_LOCAL_HOSTS/);
    assert.throws(() => resolveSource({ FELICITY_LOCAL_HOSTS: "10.0.0.2", FELICITY_SOURCE: "hybrid" }), /FELICITY_USER/);
    assert.throws(() => resolveSource({ ...creds, FELICITY_SOURCE: "both" }), /cloud, local or hybrid/);
  });
});

describe("buildLocalBattery", () => {
  const b = buildLocalBattery(REAL, { basic: BASIC, date: DATE, alias: "pack-a" });

  test("identity and model", () => {
    assert.equal(b.sn, "000000000000000001");
    assert.equal(b.alias, "pack-a");
    assert.equal(b.model, "FLB48314TG1");
    assert.equal(b.status, "NM");
  });
  test("pack values match the cloud scaling", () => {
    assert.equal(b.voltage, 51.26);
    assert.equal(b.current, -0.2);
    assert.equal(b.power, -10.25);
    assert.equal(b.soc, 30);
    assert.equal(b.soh, 100);
    assert.equal(b.capacityAh, 314);
    assert.equal(b.ratedEnergyKwh, 16);
    assert.equal(b.remainingKwh, 4.8);
  });
  test("cells, temperatures and limits", () => {
    assert.equal(b.cellVoltages.length, 16);
    assert.equal(b.cellDelta, 2);
    assert.equal(b.maxCellNum, 3);
    assert.equal(b.minCellNum, 16);
    assert.deepEqual(b.cellTemps, [18, 18, 18, 18]);
    assert.equal(b.tempMax, 18);
    assert.equal(b.modules.length, 4);
    assert.equal(b.chargeVoltLimit, 57.6);
    assert.equal(b.dischargeVoltLimit, 48);
    assert.equal(b.chargeCurrLimit, 160);
    assert.equal(b.dischargeCurrLimit, 160);
  });
  test("state, counters, firmware and signal", () => {
    assert.equal(b.chargingState, ChargingState.STANDBY);
    assert.equal(b.bmsState, 960);
    assert.equal(b.isBalancing, true);
    assert.equal(b.isHeating, false);
    assert.equal(b.batCycleIndex, 108);
    assert.equal(b.warningCount, 0);
    assert.equal(b.bmsFirmware, "204");
    assert.equal(b.wifiFirmware, "2.19");
    assert.equal(b.wifiSignal, -51);
    assert.equal(b.dataTime, "2026-12-16 11:11:12");
  });
  test("Bstate charge/discharge bits", () => {
    assert.equal(buildLocalBattery({ ...REAL, Bstate: 9152 }).chargingState, ChargingState.CHARGING);
    assert.equal(buildLocalBattery({ ...REAL, Bstate: 5056 }).chargingState, ChargingState.DISCHARGING);
  });
  test("faults and warnings", () => {
    assert.equal(buildLocalBattery({ ...REAL, Bfault: 4 }).status, "FL");
    const w = buildLocalBattery({ ...REAL, Bwarn: 0b101 });
    assert.equal(w.status, "AL");
    assert.equal(w.warningCount, 2);
  });
  test("unknown model: BMS capacity, no rated energy, serial as alias", () => {
    const u = buildLocalBattery({ ...REAL, SubType: 9999 });
    assert.equal(u.model, "Felicity 112/9999");
    assert.equal(u.alias, "000000000000000001");
    assert.equal(u.capacityAh, 350);
    assert.equal(u.ratedEnergyKwh, null);
    assert.equal(u.remainingKwh, 0);
  });
  test("older firmware without a cycle counter", () => {
    const { BmsCnt: _omit, ...old } = REAL;
    assert.equal(buildLocalBattery(old).batCycleIndex, null);
  });
});

describe("queryDongle", () => {
  // A fake dongle: answers each known command in two chunks and expects "." after each reply.
  function fakeDongle(): Promise<{ port: number; received: string[]; close(): void }> {
    const received: string[] = [];
    const replies: Record<string, unknown> = { [LOCAL_COMMANDS.REAL]: REAL, [LOCAL_COMMANDS.DATE]: DATE, [LOCAL_COMMANDS.BASIC]: BASIC };
    const server = net.createServer((sock) => {
      let pending = "";
      sock.on("data", (d) => {
        received.push(d.toString());
        pending += d.toString();
        // Acks (".") and the next command can arrive in the same chunk.
        pending = pending.replace(/^\.+/, "");
        const cmd = Object.keys(replies).find((c) => pending.startsWith(c));
        if (!cmd) return;
        pending = pending.slice(cmd.length);
        const text = JSON.stringify(replies[cmd]);
        sock.write(text.slice(0, 20));
        setTimeout(() => sock.write(text.slice(20)), 5);
      });
    });
    return new Promise((resolve) => server.listen(0, "127.0.0.1", () => {
      const port = (server.address() as net.AddressInfo).port;
      resolve({ port, received, close: () => server.close() });
    }));
  }

  test("sends each command in turn, acknowledges, returns parsed replies", async () => {
    const d = await fakeDongle();
    try {
      const cmds: LocalCommand[] = [LOCAL_COMMANDS.REAL, LOCAL_COMMANDS.DATE];
      const [real, date] = await queryDongle("127.0.0.1", d.port, cmds);
      assert.equal(real.DevSN, REAL.DevSN);
      assert.equal(date.rssi, -51);
      assert.ok(d.received.join("").startsWith(LOCAL_COMMANDS.REAL + "."));
      assert.ok(d.received.join("").includes(LOCAL_COMMANDS.DATE));
    } finally { d.close(); }
  });

  test("times out when the dongle stays silent", async () => {
    const server = net.createServer(() => {});
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
    const port = (server.address() as net.AddressInfo).port;
    try {
      await assert.rejects(queryDongle("127.0.0.1", port, [LOCAL_COMMANDS.REAL], 100), /timed out/);
    } finally { server.close(); }
  });

  test("rejects when nothing listens", async () => {
    await assert.rejects(queryDongle("127.0.0.1", 1, [LOCAL_COMMANDS.REAL], 1000));
  });
});

describe("FelicityClient local and hybrid sources", () => {
  type Query = (host: string, port: number, cmds: readonly LocalCommand[]) => Promise<Record<string, unknown>[]>;
  const answer = (sn: string): Query => async (_h, _p, cmds) =>
    cmds.map((c) => c === LOCAL_COMMANDS.REAL ? { ...REAL, DevSN: sn } : c === LOCAL_COMMANDS.DATE ? DATE : BASIC);

  test("local mode needs no cloud account", async () => {
    const client = new FelicityClient({ localHosts: "pack-a@10.0.0.2", ttl: 0, _localQuery: answer("SN1"), ...stores() });
    assert.equal(client.source, "local");
    const { batteries } = await client.getBatteries();
    assert.equal(batteries.length, 1);
    assert.equal(batteries[0].alias, "pack-a");
    assert.equal(batteries[0].bmsFirmware, "204");
    assert.ok(batteries[0].reportSeenAt);
  });

  test("a dongle that stops answering keeps its last reading", async () => {
    let fail = false;
    const q: Query = async (h, p, c) => { if (fail && h === "10.0.0.3") throw new Error("down"); return answer(h === "10.0.0.2" ? "SN1" : "SN2")(h, p, c); };
    const client = new FelicityClient({ localHosts: "10.0.0.2,10.0.0.3", ttl: 0, _localQuery: q, ...stores() });
    assert.equal((await client.getBatteries()).batteries.length, 2);
    fail = true;
    const { batteries } = await client.getBatteries();
    assert.equal(batteries.length, 2);
    assert.ok(batteries.find((b) => b.sn === "SN2"));
  });

  test("throws when no dongle has ever answered", async () => {
    const client = new FelicityClient({ localHosts: "10.0.0.2", ttl: 0, _localQuery: async () => { throw new Error("down"); }, ...stores() });
    await assert.rejects(client.getBatteries(), /No battery dongle answered/);
  });

  test("a source other than cloud needs hosts", () => {
    assert.throws(() => new FelicityClient({ source: "local" }), /localHosts/);
  });

  // Minimal cloud stub: login, device list and one snapshot per battery.
  function cloudFetch(devices: { sn: string; alias: string }[], opts: { fail?: () => boolean } = {}) {
    return async (_m: string, path: string, body: Record<string, unknown>) => {
      if (opts.fail?.()) throw new Error("cloud down");
      if (path === "/app/base/userlogin") return { code: 200, data: { token: "t" } };
      if (path === "/app/device/list_device_all_type") {
        return { code: 200, data: { dataList: devices.map((d) => ({ deviceSn: d.sn, alias: d.alias, deviceType: "BP", deviceModel: "FLB48314TG1-H", bpVersion: "204" })) } };
      }
      const sn = body.deviceSn as string;
      return { code: 200, data: { battSoc: "12", battVolt: "50.0", battCurr: "0", bmsVoltageList: [], ratedEnergy: "16", battCapacity: "314", loopCount: 99, batFullCount: "7", dataTimeStr: `old-${sn}` } };
    };
  }

  test("hybrid: live values from the dongle, names and counters from the cloud", async () => {
    const client = new FelicityClient({
      user: "u", pass: "p", localHosts: "10.0.0.2", ttl: 0,
      _localQuery: answer("SN1"), _fetch: cloudFetch([{ sn: "SN1", alias: "pack-a" }, { sn: "SN2", alias: "pack-b" }]) as never,
      ...stores(),
    });
    assert.equal(client.source, "hybrid");
    const { batteries } = await client.getBatteries();
    const b1 = batteries.find((b) => b.sn === "SN1")!;
    assert.equal(b1.alias, "pack-a");
    assert.equal(b1.model, "FLB48314TG1-H");
    assert.equal(b1.soc, 30);              // dongle, not the cloud's 12
    assert.equal(b1.batCycleIndex, 108);   // dongle
    assert.equal(b1.batFullCount, 7);      // cloud only
    // SN2 has no dongle configured: taken from the cloud as is.
    assert.equal(batteries.find((b) => b.sn === "SN2")!.soc, 12);
  });

  test("hybrid: keeps working on local data when the cloud fails", async () => {
    const client = new FelicityClient({
      user: "u", pass: "p", localHosts: "pack-a@10.0.0.2", ttl: 0,
      _localQuery: answer("SN1"), _fetch: cloudFetch([], { fail: () => true }) as never,
      ...stores(),
    });
    const { batteries } = await client.getBatteries();
    assert.equal(batteries.length, 1);
    assert.equal(batteries[0].alias, "pack-a");
    assert.equal(batteries[0].soc, 30);
  });
});
