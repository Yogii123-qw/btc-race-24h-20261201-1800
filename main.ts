// Burst rider: long-only cbBTC bot for the make.fun 24h BTC race.
//
// Idea: on this market the money sits in rare, fast bursts. The bot waits
// flat until the 22-bar return clears +60 bps while price holds above its
// 120-bar EMA, buys full size, then rides the move with a wide 90 bps
// trailing stop and no fade exit, so a burst is not sold for noise. There
// is no take profit and no max hold: the trail alone decides the exit, and
// a 5-bar cooldown keeps the bot from re-entering on the same noise.
//
// Numbers come from a grid over the published dev window (1,440 1-minute
// bars, RISING, close-to-close +286.7 bps, buy-and-hold +25.26 USDC after
// fees), cross-checked on the previous falling dev window, and confirmed
// by the kit grader: entry 60 bps / trail 90 bps grades +31.64 USDC on
// this window, entry 65 bps grades +27.80 USDC and trail 100 bps grades
// +27.67 USDC on the same trades, so 60/90 is the measured peak with a
// cliff on both sides. The fade exit that won on an older window destroys
// this window (it exits the one big ride early and churns), so this bot
// has none. Exact integer math throughout, so two runs on the same data
// agree byte for byte.

import { BPS, runBars, type BarsState, type OrderInput } from './vendor/makefun-bars.ts';

const SYMBOL = 'CBBTC';
const LOOKBACK_BARS = 22;
const ENTRY_BPS = 60n;
const EMA_PERIOD = 120n;
const TRAIL_BPS = 90n;
const COOLDOWN_BARS = 5;
const MIN_HOLD_BARS = 3;
const MAX_SLIPPAGE_BPS = 10_000;

/** Closes by batch seq, so the 22-bar return is an exact integer ratio. */
const closes: bigint[] = [];
/** 120-bar EMA of the close, seeded at the first close. */
let ema120: bigint | null = null;
/** Highest close seen since the current position opened. */
let peakClose = 0n;
/** Batches held since the current position first appeared. */
let holdBars = 0;
/** Batches left before a new entry is allowed. */
let cooldown = 0;
/** True while a position is held, from the batch its fill is reported. */
let inPosition = false;

/** 22-bar return in bps, or null before enough history exists. */
function momentumBps(now: bigint): bigint | null {
  if (closes.length <= LOOKBACK_BARS) return null;
  const then = closes[closes.length - 1 - LOOKBACK_BARS]!;
  return ((now - then) * BPS) / then;
}

await runBars({
  onBatch(state: BarsState): OrderInput[] {
    const close = state.close(SYMBOL);
    if (close === null) return [];
    closes.push(close);
    if (ema120 === null) {
      ema120 = close;
    } else {
      ema120 = ema120 + (2n * (close - ema120)) / (EMA_PERIOD + 1n);
    }
    if (state.warmingUp) return [];

    const held = state.positions.get(SYMBOL);
    if (held !== undefined) {
      if (!inPosition) {
        inPosition = true;
        holdBars = 0;
        peakClose = close;
      }
      holdBars += 1;
      if (close > peakClose) peakClose = close;
      const trailHit = (close * BPS) / peakClose <= BPS - TRAIL_BPS;
      if (holdBars >= MIN_HOLD_BARS && trailHit) {
        inPosition = false;
        cooldown = COOLDOWN_BARS;
        return [{ side: 'sell', symbol: SYMBOL, qty: held.qty, max_slippage_bps: MAX_SLIPPAGE_BPS }];
      }
      return [];
    }

    inPosition = false;
    if (cooldown > 0) {
      cooldown -= 1;
      return [];
    }
    const mom = momentumBps(close);
    if (mom === null || mom <= ENTRY_BPS) return [];
    if (ema120 === null || close <= ema120) return [];
    const room = state.weightRoom(SYMBOL);
    const notional = state.cash < room ? state.cash : room;
    if (notional < BigInt(state.hello.fees.min_notional_quote_units)) return [];
    return [{ side: 'buy', symbol: SYMBOL, notional_quote_units: notional, max_slippage_bps: MAX_SLIPPAGE_BPS }];
  },
});
