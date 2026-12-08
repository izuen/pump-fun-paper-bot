// Pump.fun 6H Paper Bot Sprint — early-momentum sniper (paper money only).
//
// Idea: most pump.fun coins die within minutes, but the ones that catch a bid
// early keep running. This bot watches every new curve, and only buys when the
// first few trades show real buy pressure (price already +10% off the create
// price, at least 4 buys out of the first 5 trades, inside the first ~900
// slots). It then exits on a fixed take-profit, a stop-loss, a trailing stop
// once the trade is working, or a hard time limit so slots keep turning over
// and the 20-coin round-trip guardrail is met. One round trip per mint, at
// most 5 open positions, buys capped by the harness's 1%-of-real-reserve rule.
//
// Deterministic: no clock, no environment, no Math.random. Every decision is
// a pure function of the hello + the batches the harness delivered.

import { runBot, LAMPORTS_PER_SOL } from './vendor/makefun-bot.ts';
import type { Batch, BotState, OrderInput } from './vendor/makefun-bot.ts';

// ------------------------------------------------------------------ tuning

/** Target buy size: 0.30 SOL (the per-mint reserve cap usually binds first). */
const BUY_TARGET_LAMPORTS = 300_000_000n;
/** Guardrail floor: a round trip must be at least 0.01 SOL. */
const MIN_BUY_LAMPORTS = 10_000_000n;
/** Reject a fill worse than the decision price by more than 5%. */
const SLIPPAGE_BPS = 500;
/** Buys per batch, so sells + buys stay far under the 16-order reply cap. */
const MAX_BUYS_PER_BATCH = 3;

// Buy trigger: early momentum on a fresh curve.
const TRIGGER_TRADES = 5;
const TRIGGER_BUYS = 4;
const TRIGGER_GAIN_NUM = 110n; // price >= create price * 110/100
const TRIGGER_GAIN_DEN = 100n;
const TRIGGER_MIN_BUY_VOL_LAMPORTS = 50_000_000n; // 0.05 SOL of buys seen
const TRIGGER_MAX_AGE_SLOTS = 900;

// Exits, all measured against the actual fill price of the buy.
const TAKE_PROFIT_NUM = 140n; // sell at +40%
const TAKE_PROFIT_DEN = 100n;
const STOP_LOSS_NUM = 75n; // sell at -25%
const STOP_LOSS_DEN = 100n;
const TRAIL_ARM_NUM = 120n; // trailing stop arms once +20%
const TRAIL_ARM_DEN = 100n;
const TRAIL_DROP_NUM = 88n; // ... then sells on a 12% pullback from the peak
const TRAIL_DROP_DEN = 100n;
// Time exits (slots; the dev window runs ~4.6 slots/second).
const TIMEOUT_SOFT_SLOTS = 3600; // ~13 min: take it if slightly green
const TIMEOUT_SOFT_NUM = 103n;
const TIMEOUT_SOFT_DEN = 100n;
const TIMEOUT_HARD_SLOTS = 7200; // ~26 min: exit no matter what

// ------------------------------------------------------------------ state

type CoinStatus = 'watch' | 'pending' | 'held' | 'done';

interface Coin {
  mint: string;
  createdSlot: number | null;
  firstSlot: number;
  /** SOL per token at first sight (create price, or first trade/mark). */
  createPrice: number;
  trades: number;
  buys: number;
  buyVolLamports: bigint;
  lastPrice: number;
  peak: number;
  status: CoinStatus;
  /** Fill price of our buy (SOL per token); 0 until the buy fills. */
  buyPrice: number;
  buySlot: number;
  peakSinceBuy: number;
}

const coins = new Map<string, Coin>();

/** SOL per token from a curve's virtual reserves (0 when unusable). */
function priceOf(vq: bigint, vt: bigint): number {
  if (vt <= 0n || vq <= 0n) return 0;
  return Number(vq) / Number(vt);
}

/** price >= base * num / den, in integers where possible, floats where not. */
function atLeast(price: number, base: number, num: bigint, den: bigint): boolean {
  return price * Number(den) >= base * Number(num);
}

function atMost(price: number, base: number, num: bigint, den: bigint): boolean {
  return price * Number(den) <= base * Number(num);
}

function getCoin(mint: string, slot: number, price: number): Coin {
  let c = coins.get(mint);
  if (c === undefined) {
    c = {
      mint,
      createdSlot: null,
      firstSlot: slot,
      createPrice: price,
      trades: 0,
      buys: 0,
      buyVolLamports: 0n,
      lastPrice: price,
      peak: price,
      status: 'watch',
      buyPrice: 0,
      buySlot: 0,
      peakSinceBuy: 0,
    };
    coins.set(mint, c);
  }
  return c;
}

// ------------------------------------------------------------------ bot

await runBot({
  onBatch(state: BotState, batch: Batch): OrderInput[] {
    const orders: OrderInput[] = [];

    // 1. Fold in fills first: they decide what we actually hold and paid.
    for (const fill of batch.fills) {
      const coin = coins.get(fill.mint);
      if (coin === undefined) continue;
      if (fill.side === 'buy') {
        if (fill.status === 'filled') {
          const tokens = BigInt(fill.token_amount);
          const paid = BigInt(fill.quote_lamports);
          if (tokens > 0n && paid > 0n) {
            coin.status = 'held';
            coin.buyPrice = Number(paid) / Number(tokens);
            coin.buySlot = fill.slot;
            coin.peakSinceBuy = coin.buyPrice;
          } else {
            coin.status = 'done';
          }
        } else {
          // rejected or failed: never chase the same mint again.
          coin.status = 'done';
        }
      } else if (fill.side === 'sell' && fill.status === 'filled') {
        coin.status = 'done';
      }
    }

    // 2. Fold in this batch's events; remember which mints moved.
    const moved = new Set<string>();
    for (const e of batch.events) {
      if (e.event === 'CreateEvent') {
        const price = priceOf(BigInt(e.virtual_quote_reserves), BigInt(e.virtual_token_reserves));
        if (price <= 0) continue;
        const coin = getCoin(e.mint, e.slot, price);
        if (coin.createdSlot === null) {
          coin.createdSlot = e.slot;
          coin.createPrice = price;
          coin.lastPrice = price;
          coin.peak = price;
        }
      } else if (e.event === 'TradeEvent') {
        const price = priceOf(BigInt(e.virtual_quote_reserves), BigInt(e.virtual_token_reserves));
        if (price <= 0) continue;
        const coin = getCoin(e.mint, e.slot, price);
        coin.trades += 1;
        if (e.is_buy) {
          coin.buys += 1;
          coin.buyVolLamports += BigInt(e.sol_amount);
        }
        coin.lastPrice = price;
        if (price > coin.peak) coin.peak = price;
        moved.add(e.mint);
      } else {
        // CompleteEvent: the curve is done; never trade it again.
        const coin = coins.get(e.mint);
        if (coin !== undefined && coin.status === 'watch') coin.status = 'done';
      }
    }

    // 3. Exits for everything we hold. Note: state.positions is a Map keyed
    // by mint; the Holding value carries no mint field, so iterate entries.
    for (const [mint, pos] of state.positions) {
      const coin = coins.get(mint);
      if (coin === undefined || coin.status !== 'held' || coin.buyPrice <= 0) continue;
      const curve = state.curves.get(mint);
      if (curve === undefined || curve.complete) continue;
      const price = priceOf(curve.virtual_quote_reserves, curve.virtual_token_reserves);
      if (price <= 0) continue;
      if (price > coin.peakSinceBuy) coin.peakSinceBuy = price;

      const heldSlots = batch.slot - coin.buySlot;
      let sell = false;
      if (atLeast(price, coin.buyPrice, TAKE_PROFIT_NUM, TAKE_PROFIT_DEN)) sell = true;
      else if (atMost(price, coin.buyPrice, STOP_LOSS_NUM, STOP_LOSS_DEN)) sell = true;
      else if (
        atLeast(coin.peakSinceBuy, coin.buyPrice, TRAIL_ARM_NUM, TRAIL_ARM_DEN) &&
        atMost(price, coin.peakSinceBuy, TRAIL_DROP_NUM, TRAIL_DROP_DEN)
      ) {
        sell = true;
      } else if (heldSlots >= TIMEOUT_HARD_SLOTS) {
        sell = true;
      } else if (
        heldSlots >= TIMEOUT_SOFT_SLOTS &&
        atLeast(price, coin.buyPrice, TIMEOUT_SOFT_NUM, TIMEOUT_SOFT_DEN)
      ) {
        sell = true;
      }
      if (sell) {
        orders.push({
          side: 'sell',
          mint,
          token_amount: pos.token_amount,
          max_slippage_bps: SLIPPAGE_BPS,
        });
      }
    }

    // 4. Entries: only mints that traded in this batch, only while slots free.
    const maxPositions = state.hello.caps.max_open_positions;
    let buys = 0;
    for (const mint of moved) {
      if (buys >= MAX_BUYS_PER_BATCH) break;
      if (state.committedPositionCount() + buys >= maxPositions) break;
      const coin = coins.get(mint);
      if (coin === undefined || coin.status !== 'watch') continue;
      const curve = state.curves.get(mint);
      if (curve === undefined || curve.complete) continue;
      // Use the curve's latest reserves (marks included), not just the last
      // trade event, so the trigger reads the price the fill will be near.
      const price = priceOf(curve.virtual_quote_reserves, curve.virtual_token_reserves);
      if (price <= 0) continue;
      coin.lastPrice = price;
      if (price > coin.peak) coin.peak = price;
      const age = batch.slot - (coin.createdSlot ?? coin.firstSlot);
      if (age > TRIGGER_MAX_AGE_SLOTS) continue;
      if (coin.trades < TRIGGER_TRADES || coin.buys < TRIGGER_BUYS) continue;
      if (coin.buyVolLamports < TRIGGER_MIN_BUY_VOL_LAMPORTS) continue;
      if (!atLeast(price, coin.createPrice, TRIGGER_GAIN_NUM, TRIGGER_GAIN_DEN)) continue;

      const cap = state.maxBuyLamports(mint);
      let size = BUY_TARGET_LAMPORTS < cap ? BUY_TARGET_LAMPORTS : cap;
      const free = state.freeCashLamports();
      const afford = free - state.txFeeLamports();
      if (afford < size) size = afford;
      if (size < MIN_BUY_LAMPORTS) continue;

      orders.push({
        side: 'buy',
        mint,
        quote_lamports: size,
        max_slippage_bps: SLIPPAGE_BPS,
      });
      coin.status = 'pending';
      buys += 1;
    }

    return orders;
  },
});
