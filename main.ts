// Six-hour sprint trader for the pump.fun paper replay.
//
// Protocol shape: a hello line configures caps and fees, then every slot
// batch expects exactly one reply line carrying that batch's orders. The
// strategy snipes brand-new curves only after a small crowd has shown up:
// a coin must be at most 28 slots old, have at least 7 trades from 3 to 7
// distinct non-creator buyers, hold 0.8..35 SOL of real reserve, and its
// creator must not have sold nor opened with more than 2.2 SOL. Position
// size is capped at 0.18 SOL and at 90% of the per-reply reserve cap, so
// no single rug can hurt much. Exits: +14% take profit, -13% stop loss,
// 55-slot time stop, or immediately when the creator dumps. A pacing probe
// keeps the distinct-coin count on a linear path toward 90 coins over the
// 6-hour window by opening tiny 0.015 SOL round trips on liquid coins
// whenever the count falls behind pace (at most 3 probes open at once).
// Every buy is at least 0.012 SOL so each round trip clears the 0.01 SOL
// guardrail minimum. If marked equity ever falls under 6 SOL, new main
// entries stop entirely, keeping drawdown far from the 50% cap. The bot is
// deterministic: it reads only the batch stream, iterates maps in insertion
// order, and never touches a clock or a random source.

type Order = {
  side: string;
  client_id: string;
  mint: string;
  quote_lamports?: string;
  token_amount?: string;
  max_slippage_bps: number;
};

class Curve {
  born = -1;
  creator = "";
  vQuote = 0n;
  vToken = 0n;
  rQuote = 0n;
  done = false;
  trades = 0;
  buyers = new Set<string>();
  creatorBag = 0;
  creatorSold = false;
  tried = false;
  dead = false;
}

class Held {
  since: number;
  feesSol: number;
  probe: boolean;
  constructor(since: number, feesSol: number, probe: boolean) {
    this.since = since;
    this.feesSol = feesSol;
    this.probe = probe;
  }
}

const LAMPORTS = 1_000_000_000;
const FLOOR_BUY = 12_000_000n;
const PROBE_SIZE = 15_000_000n;
const MAX_STAKE = 180_000_000n;
const COIN_GOAL = 90;
const WINDOW_SEC = 21_600;
const FEE_BPS = 125n;
const EQUITY_FLOOR = 6_000_000_000n;

const book = new Map<string, Curve>();
const held = new Map<string, Held>();
const inflight = new Map<string, { mint: string; side: string; amount: bigint }>();
const counted = new Set<string>();
let seq = 0;
let capOpen = 5;
let capBatch = 16;
let capBps = 100n;
let txFee = 105_000n;
let cash = 10_000_000_000n;
let bags = new Map<string, { tokens: bigint; cost: bigint }>();
let t0: number | null = null;
let tNow: number | null = null;

const curveOf = (mint: string): Curve => {
  let c = book.get(mint);
  if (!c) {
    c = new Curve();
    book.set(mint, c);
  }
  return c;
};

const exitValue = (tokens: bigint, c: Curve): bigint => {
  if (tokens <= 0n || c.vToken <= 0n) return 0n;
  const gross = (tokens * c.vQuote) / (c.vToken + tokens);
  return gross - (gross * FEE_BPS + 9_999n) / 10_000n;
};

const mintId = (): string => `k${++seq}`;

const slotsUsed = (): number => {
  const s = new Set<string>(bags.keys());
  for (const p of inflight.values()) if (p.side === "buy") s.add(p.mint);
  return s.size;
};

const spendable = (): bigint => {
  let f = cash;
  for (const p of inflight.values()) {
    f -= txFee;
    if (p.side === "buy") f -= p.amount;
  }
  return f;
};

const inflightSide = (mint: string): string | null => {
  for (const p of inflight.values()) if (p.mint === mint) return p.side;
  return null;
};

const equity = (): bigint => {
  let total = cash;
  for (const [mint, bag] of bags) {
    const c = book.get(mint);
    if (c) total += exitValue(bag.tokens, c);
  }
  return total;
};

function onBatch(batch: any): Order[] {
  const slot: number = batch.slot;
  const active: string[] = [];
  const seenActive = new Set<string>();

  for (const ev of batch.events ?? []) {
    if (typeof ev.block_time === "number") {
      if (t0 === null) t0 = ev.block_time;
      if (tNow === null || ev.block_time > tNow) tNow = ev.block_time;
    }
    const c = curveOf(ev.mint);
    if (ev.event === "CreateEvent") {
      c.born = ev.slot;
      c.creator = ev.creator;
      c.vQuote = BigInt(ev.virtual_quote_reserves);
      c.vToken = BigInt(ev.virtual_token_reserves);
      c.rQuote = 0n;
    } else if (ev.event === "TradeEvent") {
      c.vQuote = BigInt(ev.virtual_quote_reserves);
      c.vToken = BigInt(ev.virtual_token_reserves);
      c.rQuote = BigInt(ev.real_quote_reserves);
      c.trades += 1;
      if (ev.is_buy) {
        if (ev.user === c.creator) {
          if (ev.slot === c.born) c.creatorBag += Number(ev.sol_amount) / LAMPORTS;
        } else {
          c.buyers.add(ev.user);
        }
      } else if (ev.user === c.creator) {
        c.creatorSold = true;
      }
      if (!seenActive.has(ev.mint)) {
        seenActive.add(ev.mint);
        active.push(ev.mint);
      }
    } else if (ev.event === "CompleteEvent") {
      c.done = true;
      c.dead = true;
    }
  }

  for (const mark of batch.marks ?? []) {
    const c = curveOf(mark.mint);
    c.vQuote = BigInt(mark.virtual_quote_reserves);
    c.vToken = BigInt(mark.virtual_token_reserves);
    c.rQuote = BigInt(mark.real_quote_reserves);
  }

  for (const fill of batch.fills ?? []) {
    inflight.delete(fill.client_id);
    if (fill.client_id.startsWith("_")) continue;
    const h = held.get(fill.mint);
    if (fill.status === "filled" && fill.side === "buy") {
      if (BigInt(fill.quote_lamports) >= 10_000_000n) counted.add(fill.mint);
      if (!h) held.set(fill.mint, new Held(fill.slot, Number(fill.tx_fee_lamports) / LAMPORTS, false));
    } else if (h) {
      h.feesSol += Number(fill.tx_fee_lamports) / LAMPORTS;
    }
  }

  cash = BigInt(batch.account.cash_lamports);
  bags = new Map<string, { tokens: bigint; cost: bigint }>();
  for (const pos of batch.account.positions ?? []) {
    const tokens = BigInt(pos.token_amount);
    if (tokens > 0n) bags.set(pos.mint, { tokens, cost: BigInt(pos.cost_lamports) });
  }

  const orders: Order[] = [];
  const sold = new Set<string>();
  const txSol = Number(txFee) / LAMPORTS;
  // Final stretch: once 95% of the window has elapsed, flatten everything
  // and open nothing new, so late volatility cannot erase the result.
  const closingTime =
    t0 !== null && tNow !== null && tNow - t0 >= WINDOW_SEC * 0.95;

  // Exits first so a freed slot can be reused within the same reply.
  for (const [mint, h] of held) {
    const bag = bags.get(mint);
    if (!bag) {
      if (inflightSide(mint) === null) held.delete(mint);
      continue;
    }
    const c = book.get(mint);
    if (!c || c.done) continue;
    if (inflightSide(mint) === "sell" || sold.has(mint)) continue;
    const value = Number(exitValue(bag.tokens, c)) / LAMPORTS - txSol;
    const basis = Number(bag.cost) / LAMPORTS + h.feesSol;
    const leave =
      closingTime ||
      h.probe ||
      c.creatorSold ||
      slot - h.since >= 55 ||
      (basis > 0 && value >= basis * 1.14) ||
      (basis > 0 && value <= basis * 0.87);
    if (!leave) continue;
    if (orders.length >= capBatch) break;
    orders.push({
      side: "sell",
      client_id: mintId(),
      mint,
      token_amount: bag.tokens.toString(),
      max_slippage_bps: 10_000,
    });
    sold.add(mint);
    c.dead = true;
  }

  // Main entries: fresh curves with a proven early crowd.
  let free = spendable();
  let used = slotsUsed();
  const healthy = !closingTime && equity() >= EQUITY_FLOOR;
  if (healthy) {
    for (const mint of active) {
      if (orders.length >= capBatch || used >= capOpen) break;
      const c = book.get(mint)!;
      if (c.dead || c.done || c.tried || c.born < 0) continue;
      if (held.has(mint) || bags.has(mint)) continue;
      if (slot - c.born > 28 || c.creatorSold) {
        c.dead = true;
        continue;
      }
      const reserve = Number(c.rQuote) / LAMPORTS;
      if (reserve < 0.8 || reserve > 35) continue;
      if (c.creatorBag > 2.2 || c.trades < 7) continue;
      if (c.buyers.size < 3 || c.buyers.size > 7) continue;
      const cap = ((c.rQuote * capBps) / 10_000n) * 9n / 10n;
      const amount = cap > MAX_STAKE ? MAX_STAKE : cap;
      if (amount < FLOOR_BUY || free < amount + txFee) continue;
      orders.push({
        side: "buy",
        client_id: mintId(),
        mint,
        quote_lamports: amount.toString(),
        max_slippage_bps: 10_000,
      });
      c.tried = true;
      free -= amount + txFee;
      used += 1;
    }
  }

  // Pacing probe: keep distinct coins on pace toward the goal.
  if (!closingTime && t0 !== null && tNow !== null && used < capOpen && orders.length < capBatch) {
    const pace = Math.min(1, Math.max(0, tNow - t0) / WINDOW_SEC);
    const due = Math.ceil(COIN_GOAL * pace);
    let probesOpen = 0;
    for (const h of held.values()) if (h.probe) probesOpen += 1;
    if (counted.size < due && probesOpen < 3) {
      for (const mint of active) {
        if (counted.has(mint) || held.has(mint) || bags.has(mint)) continue;
        if (inflightSide(mint) !== null) continue;
        const c = book.get(mint)!;
        if (c.dead || c.done || c.tried) continue;
        const cap = ((c.rQuote * capBps) / 10_000n) * 9n / 10n;
        if (cap < PROBE_SIZE) continue;
        if (free < PROBE_SIZE + txFee) break;
        orders.push({
          side: "buy",
          client_id: mintId(),
          mint,
          quote_lamports: PROBE_SIZE.toString(),
          max_slippage_bps: 10_000,
        });
        c.tried = true;
        held.set(mint, new Held(slot, 0, true));
        break;
      }
    }
  }

  for (const o of orders) {
    inflight.set(o.client_id, {
      mint: o.mint,
      side: o.side,
      amount: o.quote_lamports ? BigInt(o.quote_lamports) : 0n,
    });
  }
  return orders;
}

async function run(): Promise<void> {
  let buf = "";
  const dec = new TextDecoder();
  for await (const chunk of process.stdin) {
    buf += typeof chunk === "string" ? chunk : dec.decode(chunk as Uint8Array, { stream: true });
    let cut = buf.indexOf("\n");
    while (cut >= 0) {
      const line = buf.slice(0, cut).trim();
      buf = buf.slice(cut + 1);
      cut = buf.indexOf("\n");
      if (line === "") continue;
      const msg = JSON.parse(line);
      if (msg.type === "hello") {
        capOpen = msg.caps.max_open_positions;
        capBatch = msg.caps.max_orders_per_batch;
        capBps = BigInt(msg.caps.max_order_bps_of_real_reserve);
        txFee = BigInt(msg.fees.base_fee_lamports) + BigInt(msg.fees.priority_fee_lamports);
        cash = BigInt(msg.capital.lamports);
      } else if (msg.type === "batch") {
        const orders = onBatch(msg);
        process.stdout.write(`${JSON.stringify({ type: "reply", seq: msg.seq, orders })}\n`);
      } else if (msg.type === "done") {
        return;
      }
    }
  }
}

await run();
