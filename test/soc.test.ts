import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { computeSocEstimates, ocvSoc, LFP_OCV_CURVE, SocConfidence } from "../src/soc";
import { SOC_PEER_MAX_MV } from "../src/constants";
import type { Battery } from "../src/battery";

function makeBat(overrides: Record<string, unknown> = {}): Battery {
  return {
    sn: "SN1", alias: "Bat1",
    soc: 50, current: 0,
    cellVoltages: Array(16).fill(3300),
    ...overrides,
  } as unknown as Battery;
}

const cells = (mv: number, n = 16): number[] => Array(n).fill(mv);

// ── ocvSoc ────────────────────────────────────────────────────────────────────

describe("ocvSoc", () => {
  test("returns the exact SOC on a curve point", () => {
    for (const p of LFP_OCV_CURVE) assert.equal(ocvSoc(p.mv), p.soc);
  });

  test("interpolates linearly between points", () => {
    // 3200 → 20 %, 3250 → 30 %  ⇒  3225 → 25 %
    assert.equal(ocvSoc(3225), 25);
    // 3300 → 55 %, 3320 → 70 %  ⇒  3310 → 62.5 %
    assert.equal(ocvSoc(3310), 62.5);
  });

  test("clamps outside the curve", () => {
    assert.equal(ocvSoc(2000), 0);
    assert.equal(ocvSoc(3650), 100);
  });

  test("monotonic non-decreasing across the LFP range", () => {
    let prev = -1;
    for (let mv = 2500; mv <= 3650; mv += 5) {
      const s = ocvSoc(mv) as number;
      assert.ok(s >= prev, `${mv} mV → ${s} < ${prev}`);
      prev = s;
    }
  });

  test("invalid input → null", () => {
    assert.equal(ocvSoc(NaN), null);
    assert.equal(ocvSoc(0), null);
    assert.equal(ocvSoc(-5), null);
    assert.equal(ocvSoc(3300, []), null);
  });

  test("accepts a custom curve", () => {
    const curve = [{ mv: 3000, soc: 0 }, { mv: 3400, soc: 100 }];
    assert.equal(ocvSoc(3200, curve), 50);
  });
});

// ── computeSocEstimates ──────────────────────────────────────────────────────

describe("computeSocEstimates", () => {
  test("keeps the BMS SOC untouched and does not mutate input", () => {
    const bat    = makeBat({ soc: 42 });
    const before = JSON.stringify(bat);
    const [e]    = computeSocEstimates([bat]);
    assert.equal(e.bmsSoc, 42);
    assert.equal(JSON.stringify(bat), before);
  });

  test("cellSoc has one entry per cell, in order", () => {
    const [e] = computeSocEstimates([makeBat({ cellVoltages: [3200, 3250, 3300] })]);
    assert.deepEqual(e.cellSoc, [20, 30, 55]);
    assert.equal(e.cellSocSpread, 35);
    assert.equal(e.avgCellMv, 3250);
    assert.equal(e.ocvSoc, 30);
  });

  test("invalid cell readings map to null and are excluded from the spread", () => {
    const [e] = computeSocEstimates([makeBat({ cellVoltages: [3200, 0, 3250] })]);
    assert.deepEqual(e.cellSoc, [20, null, 30]);
    assert.equal(e.cellSocSpread, 10);
    assert.equal(e.avgCellMv, 3225);
  });

  test("pack without cell data → nulls, no crash", () => {
    const [e] = computeSocEstimates([makeBat({ cellVoltages: [] })]);
    assert.deepEqual(e.cellSoc, []);
    assert.equal(e.avgCellMv, null);
    assert.equal(e.ocvSoc, null);
    assert.equal(e.cellSocSpread, null);
    assert.equal(e.socPeer, null);
  });

  test("confidence: load when current flows, low in plateau, high outside", () => {
    const [load]  = computeSocEstimates([makeBat({ current: 9.3,  cellVoltages: cells(3200) })]);
    const [plat]  = computeSocEstimates([makeBat({ current: 0.4,  cellVoltages: cells(3300) })]);
    const [high]  = computeSocEstimates([makeBat({ current: -1.0, cellVoltages: cells(3200) })]);
    assert.equal(load.confidence, SocConfidence.LOAD);
    assert.equal(load.atRest, false);
    assert.equal(plat.confidence, SocConfidence.LOW);
    assert.equal(high.confidence, SocConfidence.HIGH);
    assert.equal(high.atRest, true);
  });

  test("restCurrentA option overrides the default", () => {
    const [e] = computeSocEstimates([makeBat({ current: 5 })], { restCurrentA: 10 });
    assert.equal(e.atRest, true);
  });

  // Real fleet reading, 2026-12-15 05:02, all packs at rest: same cell voltages,
  // but Bat2's BMS reports 5 pp less — the drift this feature is meant to expose.
  test("socDrift exposes a BMS that reads low vs voltage-matched peers", () => {
    const fleet = [
      makeBat({ sn: "A", alias: "Bat1", soc: 30, cellVoltages: cells(3206.9) }),
      makeBat({ sn: "B", alias: "Bat2", soc: 25, cellVoltages: cells(3207.5) }),
      makeBat({ sn: "C", alias: "Bat3", soc: 30, cellVoltages: cells(3205.7) }),
    ];
    const [b1, b2, b3] = computeSocEstimates(fleet);
    assert.equal(b2.socPeer, 30);
    assert.equal(b2.socDrift, -5);
    assert.deepEqual(b2.peers, ["Bat1", "Bat3"]);
    assert.equal(b1.socPeer, 27.5);
    assert.equal(b1.socDrift, 2.5);
    assert.equal(b3.socDrift, 2.5);
  });

  test("packs further apart than peerMaxMv are not peers", () => {
    const fleet = [
      makeBat({ sn: "A", alias: "Bat1", soc: 60, cellVoltages: cells(3300) }),
      makeBat({ sn: "B", alias: "Bat2", soc: 40, cellVoltages: cells(3300 + SOC_PEER_MAX_MV + 1) }),
    ];
    const [a, b] = computeSocEstimates(fleet);
    assert.equal(a.socPeer, null);
    assert.equal(a.socDrift, null);
    assert.deepEqual(b.peers, []);
  });

  test("single pack has no peers", () => {
    const [e] = computeSocEstimates([makeBat()]);
    assert.equal(e.socPeer, null);
    assert.equal(e.socDrift, null);
  });

  test("empty fleet → empty array", () => {
    assert.deepEqual(computeSocEstimates([]), []);
  });
});
