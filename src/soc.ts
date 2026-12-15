import type { Battery } from "./battery";
import {
  SOC_REST_CURRENT_A, SOC_PEER_MAX_MV,
  LFP_PLATEAU_MV_MIN, LFP_PLATEAU_MV_MAX,
} from "./constants";

/**
 * Independent SOC estimates that sit *alongside* the BMS-reported `Battery.soc` —
 * they never replace it. See docs/ALGORITHMS.md § "SOC estimates".
 *
 *   - per-cell SOC from each cell's voltage (LFP open-circuit-voltage curve)
 *   - pack SOC from the average cell voltage (same curve)
 *   - peer SOC: what the other packs on the same bus report, when their cell
 *     voltages match this one — exposes BMS coulomb-counter drift
 */

export interface OcvPoint {
  /** Cell voltage at rest (mV). */
  mv:  number;
  /** State of charge at that voltage (%). */
  soc: number;
}

/**
 * Typical LiFePO4 rested open-circuit-voltage curve (~20–25 °C), ascending by mV.
 * Between ~3270 and ~3330 mV the curve is nearly flat, so a few mV of noise moves
 * the result by many percent — see {@link SocConfidence}.
 */
export const LFP_OCV_CURVE: readonly OcvPoint[] = Object.freeze([
  { mv: 2500, soc: 0   },
  { mv: 3000, soc: 5   },
  { mv: 3200, soc: 20  },
  { mv: 3250, soc: 30  },
  { mv: 3280, soc: 40  },
  { mv: 3300, soc: 55  },
  { mv: 3320, soc: 70  },
  { mv: 3340, soc: 85  },
  { mv: 3400, soc: 98  },
  { mv: 3450, soc: 100 },
]);

const round1 = (n: number): number => Math.round(n * 10) / 10;

/**
 * SOC (%) for one cell voltage by linear interpolation on an OCV curve.
 * Clamped to the curve's end points; returns `null` for non-finite or non-positive input.
 */
export function ocvSoc(mv: number, curve: readonly OcvPoint[] = LFP_OCV_CURVE): number | null {
  if (!Number.isFinite(mv) || mv <= 0 || curve.length === 0) return null;
  const first = curve[0];
  const last  = curve[curve.length - 1];
  if (mv <= first.mv) return first.soc;
  if (mv >= last.mv)  return last.soc;
  for (let i = 1; i < curve.length; i++) {
    const hi = curve[i];
    if (mv <= hi.mv) {
      const lo = curve[i - 1];
      const t  = (mv - lo.mv) / (hi.mv - lo.mv);
      return round1(lo.soc + t * (hi.soc - lo.soc));
    }
  }
  return last.soc;
}

/**
 * How much to trust the voltage-derived numbers for one pack:
 *   - `high` — pack at rest and average cell voltage outside the flat plateau
 *   - `low`  — pack at rest but inside the plateau (a few mV ≈ many %)
 *   - `load` — current flowing; voltage is offset by polarisation / IR drop
 */
export const SocConfidence = Object.freeze({
  HIGH: "high",
  LOW:  "low",
  LOAD: "load",
} as const);
export type SocConfidence = typeof SocConfidence[keyof typeof SocConfidence];

export interface BatterySocEstimate {
  sn:            string;
  alias:         string;
  /** BMS-reported SOC, unchanged (`Battery.soc`). */
  bmsSoc:        number;
  /** |current| ≤ `restCurrentA`. */
  atRest:        boolean;
  /** Mean cell voltage (mV), or null when the pack reports no cells. */
  avgCellMv:     number | null;
  /** Pack SOC from the mean cell voltage via the OCV curve. */
  ocvSoc:        number | null;
  confidence:    SocConfidence;
  /** Per-cell OCV SOC (%), same order and length as `Battery.cellVoltages`. */
  cellSoc:       Array<number | null>;
  /** max − min of `cellSoc`, or null with fewer than two valid cells. */
  cellSocSpread: number | null;
  /** Mean BMS SOC of peer packs whose mean cell voltage is within `peerMaxMv`. */
  socPeer:       number | null;
  /** `bmsSoc − socPeer` (percentage points); negative = this BMS reads low vs its peers. */
  socDrift:      number | null;
  /** Aliases of the packs used for `socPeer`. */
  peers:         string[];
}

export interface SocEstimateOptions {
  curve?:        readonly OcvPoint[];
  /** Max |current| (A) to treat a pack as at rest. Default {@link SOC_REST_CURRENT_A}. */
  restCurrentA?: number;
  /** Max mean-cell-voltage difference (mV) for two packs to count as peers. Default {@link SOC_PEER_MAX_MV}. */
  peerMaxMv?:    number;
}

function meanCellMv(bat: Battery): number | null {
  const cells = (bat.cellVoltages ?? []).filter((v) => Number.isFinite(v) && v > 0);
  if (!cells.length) return null;
  return cells.reduce((s, v) => s + v, 0) / cells.length;
}

/**
 * Computes {@link BatterySocEstimate} for every pack. Pure: no I/O, no state, does not
 * mutate the input. Output order matches input order.
 */
export function computeSocEstimates(
  batteries: Battery[],
  opts: SocEstimateOptions = {},
): BatterySocEstimate[] {
  const curve        = opts.curve        ?? LFP_OCV_CURVE;
  const restCurrentA = opts.restCurrentA ?? SOC_REST_CURRENT_A;
  const peerMaxMv    = opts.peerMaxMv    ?? SOC_PEER_MAX_MV;

  const avgs = batteries.map(meanCellMv);

  return batteries.map((bat, i) => {
    const avg     = avgs[i];
    const atRest  = Math.abs(bat.current ?? 0) <= restCurrentA;
    const cellSoc = (bat.cellVoltages ?? []).map((v) => ocvSoc(v, curve));
    const valid   = cellSoc.filter((s): s is number => s != null);

    const inPlateau  = avg != null && avg >= LFP_PLATEAU_MV_MIN && avg <= LFP_PLATEAU_MV_MAX;
    const confidence: SocConfidence = !atRest ? SocConfidence.LOAD
                                    : inPlateau ? SocConfidence.LOW
                                    : SocConfidence.HIGH;

    const peerIdx = avg == null ? [] : batteries
      .map((_, j) => j)
      .filter((j) => j !== i && avgs[j] != null && Math.abs((avgs[j] as number) - avg) <= peerMaxMv);
    const socPeer = peerIdx.length
      ? round1(peerIdx.reduce((s, j) => s + batteries[j].soc, 0) / peerIdx.length)
      : null;

    return {
      sn:            bat.sn,
      alias:         bat.alias,
      bmsSoc:        bat.soc,
      atRest,
      avgCellMv:     avg == null ? null : round1(avg),
      ocvSoc:        avg == null ? null : ocvSoc(avg, curve),
      confidence,
      cellSoc,
      cellSocSpread: valid.length >= 2 ? round1(Math.max(...valid) - Math.min(...valid)) : null,
      socPeer,
      socDrift:      socPeer == null ? null : round1(bat.soc - socPeer),
      peers:         peerIdx.map((j) => batteries[j].alias),
    };
  });
}
