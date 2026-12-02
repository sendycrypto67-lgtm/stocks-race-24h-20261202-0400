// Breakout Surfer — a session trend bot for the stocks race.
//
// One idea, executed cleanly: buy the morning breakout, ride it with a
// pyramid top-up and scaled profit-taking, and be flat before the overnight
// bleed. Everything is decided from the bars the harness has already sent:
// no clock, no network, no randomness.
//
// Rules (all in bigint, truncating like the harness):
// - Universe: NVDAX, QQQX, SPYX, TSLAX against USDC, long only, $1,000 start.
// - Entry: the close breaks above its trailing 60-bar high, and only between
//   04:00 and 21:00 UTC. First tranche 25% of equity (half the 50% weight cap).
// - Pyramid: one top-up to the 50% weight cap when the position is +60bp from
//   entry, never in the same reply as a scale-out.
// - Scale-outs: sell an equal share of the remainder at +100bp, +200bp and
//   +300bp from entry. A position fully scaled out is disarmed: it may only
//   re-enter after the close dips back below its trailing 60-bar high.
// - Trailing stop: sell the remainder when the close falls 150bp below the
//   peak since entry.
// - End of day: sell everything on the first batch after 21:00 UTC. The dev
//   window shows all four assets bleeding overnight, so the bot never holds
//   through the night.
// - Re-arm: after any full exit, the asset may only re-enter once its close
//   has dipped back below its trailing 60-bar high, so a breakout is never
//   chased twice in a row.
// - Pullback sleeve (NVDAX and TSLAX only): in an uptrend, buy a dip of 75bp
//   or more below the 60-bar mean at 25% of equity, exit at +75bp from entry
//   or after 240 bars. A second, independent signal so the bot keeps working
//   on days when breakouts are scarce.

import { runBars, type BarsState, type OrderInput } from './vendor/makefun-bars.ts';

const LOOKBACK_BARS = 60;
const EXIT_DD_BP = 150n;
const PYRAMID_GAIN_BP = 60n;
const SCALE_OUT_BPS = [100n, 200n, 300n];
const MAX_WEIGHT_BPS = 5000n;
const FIRST_TRANCHE_BPS = 2500n;
const MIN_TRANCHE_QUOTE_UNITS = 10_000_000n; // $10
const MIN_NOTIONAL_QUOTE_UNITS = 1_000_000n; // $1
const MAX_SLIPPAGE_BPS = 1000;
const BPS = 10000n;
const PULL_DIP_BP = 75n;
const PULL_EXIT_BP = 75n;
const PULL_HOLD_BARS = 240;
const PULL_SIZE_BPS = 2500n;
const PULL_ASSETS = new Set(['NVDAX', 'TSLAX']);

const SYMBOLS = ['NVDAX', 'QQQX', 'SPYX', 'TSLAX'] as const;

interface AssetState {
  mode: 'trend' | 'pull' | null;
  entry: bigint | null;
  peak: bigint | null;
  stage: number;
  tranches: number;
  armed: boolean;
  pullEntry: bigint | null;
  pullBars: number;
}

function freshAsset(): AssetState {
  return { mode: null, entry: null, peak: null, stage: 0, tranches: 0, armed: true, pullEntry: null, pullBars: 0 };
}

/** Minutes since midnight UTC for a bar close time (ms since epoch). */
function minutesOfDay(tMs: number): number {
  return Math.floor(tMs / 60000) % 1440;
}

function inRegularSession(tMs: number): boolean {
  const m = minutesOfDay(tMs);
  return m >= 14 * 60 + 30 && m <= 21 * 60;
}

function entriesOpen(tMs: number): boolean {
  const m = minutesOfDay(tMs);
  return m >= 4 * 60 && m < 21 * 60;
}

/** Each symbol's closes so far (latest last). */
const history = new Map<string, bigint[]>();
const assets = new Map<string, AssetState>();
for (const s of SYMBOLS) assets.set(s, freshAsset());
let prevT = -1;

await runBars({
  onBatch(state: BarsState) {
    const orders: OrderInput[] = [];
    const soldNow = new Map<string, bigint>();
    let cashLeft = state.cash;
    const t = state.t;
    const reg = inRegularSession(t);

    // End of day: first batch after 21:00 UTC sells everything.
    if (!reg && prevT >= 0 && inRegularSession(prevT)) {
      for (const s of SYMBOLS) {
        const p = state.positions.get(s);
        if (p !== undefined && p.qty > 0n) {
          orders.push({ side: 'sell', symbol: s, qty: p.qty, max_slippage_bps: MAX_SLIPPAGE_BPS });
          assets.set(s, { ...freshAsset(), armed: false });
        }
      }
      prevT = t;
      return orders;
    }
    prevT = t;

    for (const s of SYMBOLS) {
      const closes = history.get(s) ?? [];
      closes.push(state.close(s));
      history.set(s, closes);
      if (closes.length < Math.max(LOOKBACK_BARS, 240) + 1) continue;
      const last = closes[closes.length - 1]!;
      const a = assets.get(s)!;
      const held = (state.positions.get(s)?.qty ?? 0n) > 0n;

      // Trailing 60-bar high (the 60 closes before the latest one).
      let hi = closes[closes.length - 2]!;
      for (let k = closes.length - 3; k >= closes.length - LOOKBACK_BARS - 1; k--) {
        if (closes[k]! > hi) hi = closes[k]!;
      }
      // Re-arm when the close dips back below the trailing high.
      if (!a.armed && last <= hi) a.armed = true;

      if (held) {
        if (a.mode === 'pull' && a.pullEntry !== null) {
          a.pullBars += 1;
          const gain = ((last - a.pullEntry) * BPS) / a.pullEntry;
          if (gain >= PULL_EXIT_BP || a.pullBars >= PULL_HOLD_BARS) {
            orders.push({ side: 'sell', symbol: s, qty: state.positions.get(s)!.qty, max_slippage_bps: MAX_SLIPPAGE_BPS });
            assets.set(s, { ...freshAsset(), armed: false });
          }
          continue;
        }
        if (a.mode !== 'trend' || a.entry === null) continue;
        if (a.peak === null || last > a.peak) a.peak = last;
        const gain = ((last - a.entry) * BPS) / a.entry;
        let scaled = false;
        // Scaled exits: an equal share of the remainder at each level.
        while (a.stage < SCALE_OUT_BPS.length && gain >= SCALE_OUT_BPS[a.stage]!) {
          const remain = (state.positions.get(s)?.qty ?? 0n) - (soldNow.get(s) ?? 0n);
          const q = remain / BigInt(SCALE_OUT_BPS.length - a.stage);
          if (q > 0n && state.value(s, q, last) >= MIN_NOTIONAL_QUOTE_UNITS) {
            orders.push({ side: 'sell', symbol: s, qty: q, max_slippage_bps: MAX_SLIPPAGE_BPS });
            soldNow.set(s, (soldNow.get(s) ?? 0n) + q);
            scaled = true;
          }
          a.stage += 1;
        }
        // Fully scaled out: disarm, only re-enter after a dip below the high.
        if ((state.positions.get(s)?.qty ?? 0n) - (soldNow.get(s) ?? 0n) <= 0n) {
          assets.set(s, { ...freshAsset(), armed: false });
          continue;
        }
        // Pyramid top-up to the weight cap at +60bp, never with a scale-out.
        if (a.tranches === 1 && a.stage === 0 && !scaled && gain >= PYRAMID_GAIN_BP) {
          const room = ((MAX_WEIGHT_BPS * state.equity) / BPS) - state.value(s, state.positions.get(s)!.qty, last);
          const notional = cashLeft < room ? cashLeft : room;
          if (notional >= MIN_TRANCHE_QUOTE_UNITS) {
            orders.push({ side: 'buy', symbol: s, notional_quote_units: notional, max_slippage_bps: MAX_SLIPPAGE_BPS });
            cashLeft -= notional;
            a.tranches = 2;
          }
        }
        // Trailing stop on the remainder.
        if (a.peak !== null && ((a.peak - last) * BPS) / a.peak >= EXIT_DD_BP) {
          const q = (state.positions.get(s)?.qty ?? 0n) - (soldNow.get(s) ?? 0n);
          if (q > 0n) {
            orders.push({ side: 'sell', symbol: s, qty: q, max_slippage_bps: MAX_SLIPPAGE_BPS });
            assets.set(s, { ...freshAsset(), armed: false });
          }
        }
      } else {
        if (!entriesOpen(t)) continue;
        // Trend breakout, only when armed.
        let bought = false;
        if (a.armed && last > hi) {
          const notional = (FIRST_TRANCHE_BPS * state.equity) / BPS;
          const capped = notional < cashLeft ? notional : cashLeft;
          if (capped >= MIN_NOTIONAL_QUOTE_UNITS) {
            orders.push({ side: 'buy', symbol: s, notional_quote_units: capped, max_slippage_bps: MAX_SLIPPAGE_BPS });
            cashLeft -= capped;
            a.mode = 'trend';
            a.entry = last;
            a.peak = last;
            a.tranches = 1;
            a.stage = 0;
            bought = true;
          }
        }
        // Pullback sleeve: uptrend plus a dip below the 60-bar mean.
        if (!bought && PULL_ASSETS.has(s)) {
          let mean240 = 0n;
          for (let k = closes.length - 241; k <= closes.length - 2; k++) mean240 += closes[k]!;
          mean240 /= 240n;
          let mean60 = 0n;
          for (let k = closes.length - 61; k <= closes.length - 2; k++) mean60 += closes[k]!;
          mean60 /= 60n;
          if (last > mean240 && ((mean60 - last) * BPS) / mean60 >= PULL_DIP_BP) {
            const notional = (PULL_SIZE_BPS * state.equity) / BPS;
            const capped = notional < cashLeft ? notional : cashLeft;
            if (capped >= MIN_NOTIONAL_QUOTE_UNITS) {
              orders.push({ side: 'buy', symbol: s, notional_quote_units: capped, max_slippage_bps: MAX_SLIPPAGE_BPS });
              cashLeft -= capped;
              a.mode = 'pull';
              a.pullEntry = last;
              a.pullBars = 0;
            }
          }
        }
      }
    }

    // Safety valve: never more than the 16-order cap (dev never exceeds 4).
    if (orders.length > 16) {
      const sells = orders.filter((o) => o.side === 'sell');
      const buys = orders.filter((o) => o.side === 'buy');
      return [...sells, ...buys].slice(0, 16);
    }
    return orders;
  },
});
