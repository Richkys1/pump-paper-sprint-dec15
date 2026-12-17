// SPDX-License-Identifier: MIT
// Dip Ladder — a buy-the-dip paper trader for pump.fun bonding curves.
//
// The idea is boring on purpose. Most fresh coins die, so I never chase a
// launch and never buy strength. I wait for a coin that has already proved
// people want it — it ran well above its launch price, gathered a real SOL
// reserve and a crowd of distinct buyers — then sold off hard, and is now
// clawing a little of that drop back. That first reclaim is the entry: not
// the falling knife itself, the moment buyers show up again.
//
// Sizing is a ladder, not a single bet. The first tranche is modest. If the
// coin dips further below where I got in and then reclaims again, I add a
// bigger tranche; a third, bigger still, if it repeats. Scaling in harder
// as the dip deepens pulls the average entry down, so the bounce needed to
// get paid keeps shrinking — but every add needs fresh evidence of buying,
// never just a lower price. Three tranches max, hard cap per coin, and the
// per-reply size cap (1% of the curve's real reserve) is respected with a
// small safety margin.
//
// Exits: bank half on a solid pop, trail the rest, cut it if the thesis is
// wrong, and don't let a trade go stale — in a six-hour sprint a position
// that has done nothing for minutes is just a blocked slot (only five can
// be open at once). Small "filler" dips late in the window keep the
// 20-coin round-trip guardrail honest without risking real size on them.
//
// Everything is a pure function of the batches the harness sends: no clock,
// no randomness, no network, no files. Two graded runs match byte for byte.

import { runBot, type BotState, type Batch, type Mark, type OrderInput } from './vendor/makefun-bot.ts';

const SOL = 1_000_000_000n;

// --- entry quality gates (main tier) ---
const MIN_RESERVE = 12n * SOL; // real SOL in the curve before I trust a dip
const MIN_PEAK_MULT = 3.0; // peak price vs first-seen price
const MIN_BUYERS = 25; // distinct buyers seen on the coin
const DIP_MIN = 0.15; // at least this far below the peak...
const DIP_MAX = 0.45; // ...but no further (deeper is a collapse, not a dip)
const MIN_VS_LAUNCH = 1.6; // still comfortably above launch price
const RECLAIM = 0.06; // bounced at least this much off the trough
const PEAK_MAX_AGE = 4200; // slots since the peak (~28 min); older peaks are stale news
const COIN_MAX_AGE = 18000; // slots since first seen (~2h)

// --- ladder sizing ---
const TRANCHES = [200_000_000n, 320_000_000n, 480_000_000n]; // 0.20 / 0.32 / 0.48 SOL, harder each rung
const MAX_POSITION = 1_000_000_000n; // 1.0 SOL committed per coin, all-in
const ADD_DROP = 0.06; // add only after a further ~6% drop below last entry...
const ADD_RECLAIM = 0.03; // ...followed by a reclaim off that new trough
const MIN_BUY = 12_000_000n; // below this the tx fee eats the trade

// --- exits ---
const TAKE_HALF = 0.22; // sell half at +22% spot value vs cost
const TRAIL = 0.09; // then trail the peak liquidation value by 10%
const STOP = -0.1; // thesis wrong: out at -10%, before a dip becomes a rug
const TIME_STOP = 900; // ~6 min: out unless it is working
const HARD_STOP_AGE = 2250; // ~15 min: out regardless, recycle the slot // slots (~7.5 min) without resolution: out
const COOLDOWN = 500; // slots before the same coin can be re-entered

// --- guardrail filler tier ---
const FILLER_SIZE = 20_000_000n; // 0.02 SOL probes, safely over the 0.01 round-trip bar
const FILLER_MIN_RESERVE = 10n * SOL;
const FILLER_DIP = 0.12;
const FILLER_TIME_STOP = 450;
const GUARDRAIL_COINS = 24; // aim a little past the required 20

interface Coin {
  firstPrice: number;
  firstSlot: number;
  peak: number;
  peakSlot: number;
  trough: number; // lowest price since the peak (reset when a new peak prints)
  buyers: Set<string>;
  lastPrice: number;
  lastReal: bigint;
  trades: number;
  // position bookkeeping
  entrySlot: number;
  lastBuySlot: number;
  lastEntryPrice: number;
  addTrough: number;
  committed: bigint;
  tranches: number;
  tookHalf: boolean;
  peakValue: number; // best liquidation/cost ratio seen while held
  exiting: boolean;
  filler: boolean;
  coolUntil: number;
}

const coins = new Map<string, Coin>();
let startSlot = -1;
let roundTrips = 0;
const countedCoins = new Set<string>();

function coin(mint: string, slot: number): Coin {
  let c = coins.get(mint);
  if (!c) {
    c = {
      firstPrice: 0, firstSlot: slot, peak: 0, peakSlot: slot, trough: Infinity,
      buyers: new Set(), lastPrice: 0, lastReal: 0n, trades: 0,
      entrySlot: -1, lastBuySlot: -1, lastEntryPrice: 0, addTrough: Infinity, committed: 0n,
      tranches: 0, tookHalf: false, peakValue: 0, exiting: false,
      filler: false, coolUntil: -1,
    };
    coins.set(mint, c);
  }
  return c;
}

/** Buy cap for this reply, shaved 3% so our own earlier flow can't push us over. */
function buyCap(state: BotState, mint: string): bigint {
  return (state.maxBuyLamports(mint) * 97n) / 100n;
}


function onBatch(state: BotState, batch: Batch): OrderInput[] {
  const slot = batch.slot;
  if (startSlot < 0) startSlot = slot;
  const elapsed = slot - startSlot;

  const touched: string[] = [];
  for (const e of batch.events) {
    if (e.event === 'CreateEvent') {
      // Launch price comes from the create, not the first trade: the run-up
      // multiple is only honest measured from where the curve started.
      const vt0 = BigInt(e.virtual_token_reserves);
      const p0 = vt0 === 0n ? 0 : Number(BigInt(e.virtual_quote_reserves)) / Number(vt0);
      const c0 = coin(e.mint, slot);
      if (p0 > 0 && c0.firstPrice === 0) { c0.firstPrice = p0; c0.peak = p0; c0.peakSlot = slot; c0.trough = p0; }
      continue;
    }
    if (e.event !== 'TradeEvent') continue;
    const c = coin(e.mint, slot);
    const vt = BigInt(e.virtual_token_reserves);
    const price = vt === 0n ? 0 : Number(BigInt(e.virtual_quote_reserves)) / Number(vt);
    if (price > 0) {
      if (c.firstPrice === 0) { c.firstPrice = price; c.peak = price; c.peakSlot = slot; }
      if (price > c.peak) { c.peak = price; c.peakSlot = slot; c.trough = price; }
      else if (price < c.trough) c.trough = price;
      if (c.entrySlot >= 0 && price < c.addTrough) c.addTrough = price;
      c.lastPrice = price;
    }
    c.lastReal = BigInt(e.real_quote_reserves);
    c.trades++;
    if (e.is_buy && c.buyers.size < 400) c.buyers.add(e.user);
    if (!touched.includes(e.mint)) touched.push(e.mint);
  }

  // Resolve fills into bookkeeping: count finished round trips for the
  // guardrail, free the coin after an exit, forget entries that never filled.
  for (const f of batch.fills) {
    const c = coins.get(f.mint);
    if (!c) continue;
    if (f.side === 'sell' && f.status === 'filled' && !state.positions.has(f.mint)) {
      if (c.committed >= 10_000_000n && !countedCoins.has(f.mint)) {
        countedCoins.add(f.mint);
        roundTrips++;
      }
      c.committed = 0n; c.tranches = 0; c.entrySlot = -1; c.exiting = false;
      c.tookHalf = false; c.peakValue = 0; c.filler = false;
      c.coolUntil = slot + COOLDOWN;
    } else if (f.side === 'sell') {
      c.exiting = false; // rejected/failed sell: we may retry next batch
    } else if (f.status !== 'filled' && !state.positions.has(f.mint)) {
      let pending = false;
      for (const o of state.pending.values()) if (o.order.mint === f.mint) pending = true;
      if (!pending && c.tranches <= 1) { c.committed = 0n; c.tranches = 0; c.entrySlot = -1; }
    }
  }

  const orders: OrderInput[] = [];
  const cap = state.hello.caps.max_orders_per_batch;
  const tx = state.txFeeLamports();
  const marks = new Map<string, Mark>();
  for (const m of batch.marks) marks.set(m.mint, m);
  const pendingMints = new Set<string>();
  for (const o of state.pending.values()) pendingMints.add(o.order.mint);
  let free = state.freeCashLamports();

  // 1) Manage held positions first — exits before entries, always.
  for (const mint of [...state.positions.keys()].sort()) {
    if (orders.length >= cap) break;
    const held = state.positions.get(mint)!;
    const c = coin(mint, slot);
    const curve = state.curves.get(mint);
    if (!curve || curve.complete || c.exiting || pendingMints.has(mint)) continue;
    if (c.entrySlot < 0) c.entrySlot = slot;
    // Exit triggers use the spot mark (price x tokens vs cost), not the
    // liquidation value: liquidation haircuts every reading by the curve's
    // price impact, which delays take-profits until the pop has faded and
    // fires stops on noise. The spot ratio is the cleaner signal; the
    // actual fill still pays whatever the curve gives.
    const mark = marks.get(mint);
    const spot = mark && BigInt(mark.virtual_token_reserves) > 0n
      ? Number(BigInt(mark.virtual_quote_reserves)) / Number(BigInt(mark.virtual_token_reserves))
      : c.lastPrice;
    const ratio = held.cost_lamports > 0n
      ? (Number(held.token_amount) * spot) / Number(held.cost_lamports)
      : 0;
    if (ratio > c.peakValue) c.peakValue = ratio;
    const gain = ratio - 1;
    const age = slot - c.entrySlot;
    const timeStop = c.filler ? FILLER_TIME_STOP : TIME_STOP;

    const sellAll = () => {
      orders.push({ side: 'sell', mint, token_amount: held.token_amount, max_slippage_bps: 4000 });
      c.exiting = true;
      pendingMints.add(mint);
    };

    if (c.filler) {
      if (gain >= 0.1 || gain <= -0.08 || age >= timeStop) { sellAll(); continue; }
    } else if (gain <= STOP || age >= HARD_STOP_AGE || (age >= timeStop && gain < 0.03)) {
      sellAll(); continue;
    }
    // A pop that is already fading before the half-bank level: take it all.
    if (!c.filler && !c.tookHalf && gain >= 0.1 && ratio <= c.peakValue * 0.93) { sellAll(); continue; }
    if (!c.tookHalf && gain >= TAKE_HALF) {
      const half = held.token_amount / 2n;
      if (half > 0n) {
        orders.push({ side: 'sell', mint, token_amount: half, max_slippage_bps: 3000 });
        c.tookHalf = true;
        pendingMints.add(mint);
        continue;
      }
    }
    if (c.tookHalf && c.peakValue > 0 && ratio <= c.peakValue * (1 - TRAIL)) { sellAll(); continue; }

    // Ladder add: deeper dip + fresh reclaim, bigger tranche each rung.
    if (c.filler || c.tranches >= TRANCHES.length || c.committed >= MAX_POSITION) continue;
    if (slot - c.lastBuySlot < 150) continue; // let a tranche settle before judging the next dip
    if (c.lastEntryPrice <= 0 || c.addTrough === Infinity) continue;
    const dropped = c.addTrough <= c.lastEntryPrice * (1 - ADD_DROP);
    const reclaimed = c.lastPrice >= c.addTrough * (1 + ADD_RECLAIM);
    if (!dropped || !reclaimed) continue;
    let amount = TRANCHES[c.tranches]!;
    if (amount > MAX_POSITION - c.committed) amount = MAX_POSITION - c.committed;
    const sizeCap = buyCap(state, mint);
    if (amount > sizeCap) amount = sizeCap;
    if (amount < MIN_BUY || free < amount + tx) continue;
    orders.push({ side: 'buy', mint, quote_lamports: amount, max_slippage_bps: 550 });
    free -= amount + tx;
    c.committed += amount;
    c.tranches++;
    c.lastBuySlot = slot;
    c.lastEntryPrice = c.lastPrice;
    c.addTrough = c.lastPrice;
    pendingMints.add(mint);
  }

  // 2) New entries from coins that traded this slot, best dip first. A coin
  // that already gave us a round trip is done — re-entering the same curve
  // over and over is how fees quietly eat the whole sprint.
  let open = state.committedPositionCount();
  const maxOpen = state.hello.caps.max_open_positions;
  const owed = GUARDRAIL_COINS - roundTrips - open;
  const fillerDue = owed > 0 && elapsed > 4_500;
  // Fillers never hog the last slots a real dip might want.
  const fillerSlotCap = elapsed > 30_000 ? maxOpen - 1 : maxOpen - 2;

  interface Candidate { mint: string; main: boolean; score: number; strong: boolean }
  const candidates: Candidate[] = [];
  for (const mint of touched) {
    if (state.positions.has(mint) || pendingMints.has(mint) || countedCoins.has(mint)) continue;
    const curve = state.curves.get(mint);
    if (!curve || curve.complete) continue;
    const c = coin(mint, slot);
    if (slot < c.coolUntil || c.firstPrice <= 0 || c.peak <= 0) continue;
    if (slot - c.firstSlot > COIN_MAX_AGE || slot - c.peakSlot > PEAK_MAX_AGE) continue;
    const dip = 1 - c.lastPrice / c.peak;
    const reclaim = c.trough > 0 && c.trough !== Infinity ? c.lastPrice / c.trough - 1 : 0;
    const runMult = c.peak / c.firstPrice;
    const vsLaunch = c.lastPrice / c.firstPrice;

    const mainTier =
      c.lastReal >= MIN_RESERVE && runMult >= MIN_PEAK_MULT &&
      c.buyers.size >= MIN_BUYERS &&
      dip >= DIP_MIN && dip <= DIP_MAX && vsLaunch >= MIN_VS_LAUNCH &&
      reclaim >= RECLAIM;

    const fillerTier =
      !mainTier && fillerDue &&
      c.lastReal >= FILLER_MIN_RESERVE && runMult >= 2.5 &&
      c.buyers.size >= 20 &&
      dip >= FILLER_DIP && dip <= 0.4 && vsLaunch >= 1.4 &&
      reclaim >= 0.04;

    if (!mainTier && !fillerTier) continue;
    const reserveSol = Number(c.lastReal) / 1e9;
    const score = runMult * (1 + reclaim * 4) * Math.min(reserveSol, 60) / 60;
    candidates.push({
      mint, main: mainTier, score: mainTier ? score + 100 : score,
      strong: reclaim >= 0.2 && c.lastReal >= 25n * SOL,
    });
  }
  candidates.sort((a, b) => b.score - a.score || (a.mint < b.mint ? -1 : 1));

  let entries = 0;
  for (const cand of candidates) {
    if (orders.length >= cap || entries >= 2 || open >= maxOpen) break;
    if (!cand.main && open >= fillerSlotCap) continue;
    const mint = cand.mint;
    const c = coin(mint, slot);
    let amount = cand.main ? (cand.strong ? 280_000_000n : TRANCHES[0]!) : FILLER_SIZE;
    const sizeCap = buyCap(state, mint);
    if (amount > sizeCap) amount = sizeCap;
    if (amount < (cand.main ? 50_000_000n : 14_000_000n)) continue;
    if (free < amount + tx) continue;
    // 5.5% slippage room: tighter caps mostly bought rejections in replay,
    // because a reclaiming dip is moving while the order is in flight.
    orders.push({ side: 'buy', mint, quote_lamports: amount, max_slippage_bps: 550 });
    free -= amount + tx;
    c.entrySlot = slot;
    c.lastBuySlot = slot;
    c.lastEntryPrice = c.lastPrice;
    c.addTrough = c.lastPrice;
    c.committed = amount;
    c.tranches = 1;
    c.tookHalf = false;
    c.peakValue = 0;
    c.exiting = false;
    c.filler = !cand.main;
    pendingMints.add(mint);
    entries++;
    open++;
    if (!cand.main) break; // one filler at a time keeps the churn orderly
  }

  return orders;
}

await runBot({ onBatch });
