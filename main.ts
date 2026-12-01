// Burst rider for cbBTC: ride a fresh 22-bar burst while price sits above
// its 120-bar EMA, then leave on a 90 bps trailing stop from the peak
// close. Long only, full size, no fade exit, no take profit, no max hold.
// Every comparison is exact bigint math, so two runs agree bar for bar.
import { runBars } from "./vendor/makefun-bars.ts";
import type { BarsState, Batch, OrderInput } from "./vendor/makefun-bars.ts";

const SYMBOL = "CBBTC";
const LOOKBACK = 22;
const ENTRY_BPS = 60n;
const TRAIL_BPS = 90n;
const EMA_SPAN = 120n;
const COOLDOWN = 5;
const MIN_HOLD = 3;
const MAX_SLIPPAGE_BPS = 10000;
const BPS_BASE = 10000n;
const MIN_NOTIONAL = 1000000n;

const closes: bigint[] = [];
let ema: bigint | null = null;
let seenBars = 0;
let wasHolding = false;
let enteredBar = -1;
let peakClose = 0n;
let lastExitBar = -1000000;

function recordClose(close: bigint): void {
  closes.push(close);
  if (ema === null) {
    ema = close;
    return;
  }
  ema += ((close - ema) * 2n) / (EMA_SPAN + 1n);
}

function burstStrong(now: bigint): boolean {
  if (closes.length <= LOOKBACK) return false;
  const ref = closes[closes.length - LOOKBACK - 1]!;
  return now * BPS_BASE >= ref * (BPS_BASE + ENTRY_BPS);
}

function trailHit(now: bigint): boolean {
  return now * BPS_BASE <= peakClose * (BPS_BASE - TRAIL_BPS);
}

function sizeBuy(state: BarsState): bigint {
  // Never spend more than the cash on hand, and never let one buy push
  // the position past 100 percent of equity: weightRoom already nets the
  // value held, so the smaller of the two is the safe full size. The
  // order still names the widest slippage the protocol allows, because
  // the fill already pays the modelled slippage plus its own impact on
  // the pool, and a tight cap would only reject the fills we want.
  const room = state.weightRoom(SYMBOL);
  return state.cash < room ? state.cash : room;
}

function onBatch(state: BarsState, batch: Batch): OrderInput[] {
  const bar = batch.bars.find((b) => b.symbol === SYMBOL);
  if (bar === undefined) return [];
  const close = BigInt(bar.c);
  seenBars += 1;
  recordClose(close);
  const held = state.positions.get(SYMBOL);
  const qty = held === undefined ? 0n : held.qty;
  if (qty > 0n) {
    if (!wasHolding) {
      wasHolding = true;
      enteredBar = seenBars;
      peakClose = close;
    }
  } else {
    wasHolding = false;
  }
  if (qty > 0n) {
    if (close > peakClose) peakClose = close;
    const heldBars = seenBars - enteredBar;
    if (heldBars >= MIN_HOLD && trailHit(close)) {
      lastExitBar = seenBars;
      return [{ side: "sell", symbol: SYMBOL, qty, max_slippage_bps: MAX_SLIPPAGE_BPS }];
    }
    return [];
  }

  if (seenBars - lastExitBar <= COOLDOWN) return [];
  if (ema === null || close <= ema) return [];
  if (!burstStrong(close)) return [];
  const spend = sizeBuy(state);
  if (spend < MIN_NOTIONAL) return [];
  return [{ side: "buy", symbol: SYMBOL, notional_quote_units: spend, max_slippage_bps: MAX_SLIPPAGE_BPS }];

  return [];
}

runBars({ onBatch });
