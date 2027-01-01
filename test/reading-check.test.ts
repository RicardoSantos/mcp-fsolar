import { test, describe } from "node:test";
import assert              from "node:assert/strict";
import { readingProblem, isSocJump, isLaterReport } from "../src/reading-check";
import { buildBattery, type Battery } from "../src/battery";

const CELLS = Array.from({ length: 16 }, () => 3300);
const good: Battery = buildBattery(
  { deviceSn: "SN1", alias: "Bat1" },
  { battSoc: "60", battSoh: "100", battVolt: "52.8", bmsVoltageList: CELLS, dataTimeStr: "2026-12-16 11:11:12" },
);
const withCell = (mv: number): number[] => [mv, ...CELLS.slice(1)];

describe("readingProblem", () => {
  test("a normal reading has none", () => assert.equal(readingProblem(good), null));
  test("an empty battery at 0 % is a reading like any other", () => assert.equal(readingProblem({ ...good, soc: 0 }), null));
  test("a badly worn or unbalanced battery is never hidden", () => {
    assert.equal(readingProblem({ ...good, soh: 35 }), null);
    assert.equal(readingProblem({ ...good, cellVoltages: withCell(1900) }), null);
    assert.equal(readingProblem({ ...good, cellVoltages: withCell(4200) }), null);
  });
  test("what cannot be true", () => {
    assert.match(readingProblem({ ...good, sn: "" })!, /serial/);
    assert.match(readingProblem({ ...good, voltage: 0 })!, /pack voltage/);
    assert.match(readingProblem({ ...good, cellVoltages: [] })!, /cell voltages/);
    assert.match(readingProblem({ ...good, soc: 240 })!, /SOC/);
    assert.match(readingProblem({ ...good, soc: NaN })!, /SOC/);
    assert.match(readingProblem({ ...good, soh: 0 })!, /SOH/);
    assert.match(readingProblem({ ...good, cellVoltages: withCell(0) })!, /cell voltage/);
    assert.match(readingProblem({ ...good, cellVoltages: withCell(65000) })!, /cell voltage/);
  });
  test("a dead cell the BMS itself reports is shown", () => {
    assert.equal(readingProblem({ ...good, status: "FL", cellVoltages: withCell(0) }), null);
  });
});

describe("isSocJump", () => {
  const at = (soc: number): Battery => ({ ...good, soc });
  test("normal use is not a jump", () => assert.equal(isSocJump(at(60), at(59), 30_000), false));
  test("more than a battery can do in the time", () => {
    assert.equal(isSocJump(at(85), at(36), 30_000), true);
    assert.equal(isSocJump(at(85), at(36), 60 * 60_000), false);
  });
  test("another battery on the same address is not a jump", () => {
    assert.equal(isSocJump(at(85), { ...at(36), sn: "SN2" }, 30_000), false);
  });
});

describe("isLaterReport", () => {
  const at = (dataTime: string | null): Battery => ({ ...good, dataTime });
  test("compares report times", () => {
    assert.equal(isLaterReport(at("2026-12-16 11:15:00"), at("2026-12-16 11:11:12")), true);
    assert.equal(isLaterReport(at("2026-12-14 23:00:00"), at("2026-12-16 11:11:12")), false);
  });
  test("a report without a time is never the later one", () => {
    assert.equal(isLaterReport(at(null), at("2026-12-16 11:11:12")), false);
    assert.equal(isLaterReport(at("2026-12-16 11:11:12"), at(null)), true);
  });
});
