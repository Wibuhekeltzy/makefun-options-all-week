// Quiet Theta Harbor — live tick bot for predicted-options-all-week-01.
//
// MPPM(gamma=10) punishes variance, and long options bleed theta, so this
// book is boring on purpose: most equity stays in cash and the bot buys
// small tranches (~$150 premium) of deep in-the-money, long-dated Deribit
// BTC/ETH calls AND puts (delta 0.80-0.97, expiry at least 21 days out,
// quoted spread at most 4% of mid). Deep-ITM premium is mostly intrinsic
// value, so theta per dollar is small; holding calls and puts on both
// underlyings keeps net delta near flat while any large move pays on one
// side. Hard caps: 20% of equity in option premium overall (80% cash), ~$700
// per contract, at most 16 buys per tick, one side never dominates (buys
// alternate call/put). Exits bank a 25% premium gain, cut a 30% premium
// loss, and close anything inside 10 days to expiry so no position can
// expire worthless in-window. One US listed leg (1 deep-ITM SPY call,
// ~35+ days out) is bought during NYSE regular hours when none is held,
// which also puts the window on the NYSE trading-day grid.
//
// One run = one tick. Every race order is tagged mf1.<commit8>.<n> with a
// counter persisted in BOT_STATE before each order is sent, so a crashed
// or restarted tick never reuses a client_order_id. A symbol with a
// resting open order is skipped, so ticks never stack duplicates.
// Prices/greeks: Deribit public ticker API (predicted.gg serves no
// quotes); SPY spot for strike choice: Stooq public quote, falling back
// to skipping the US leg that tick.
//
// Env (never commit keys): CT_API_KEY, RACE_COMMIT8; optional BOT_STATE,
// PREDICTED_API_URL / CT_API_URL, DRY_RUN=1 (scan and report, no orders).
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { homedir } from "node:os";

const API = (process.env.PREDICTED_API_URL || process.env.CT_API_URL
  || "https://api.predicted.gg").replace(/\/+$/, "");
const DERIBIT = "https://www.deribit.com/api/v2/public";
const DAY = 86_400_000;

const MAX_PREMIUM_FRAC = 0.20;   // whole book: at most 20% of equity in premium, 80% cash
const MAX_CONTRACT_USD = 700;    // per-contract premium cap
const TRANCHE_USD = 150;         // premium per buy (venue qty steps set the floor)
const MAX_BUYS_PER_TICK = 16;
const MIN_DAYS_TO_EXPIRY = 21;   // long-dated only: slow theta
const EXIT_DAYS_TO_EXPIRY = 10;  // close before expiry risk
const DELTA_MIN = 0.80;          // deep in the money
const DELTA_MAX = 0.97;
const MAX_SPREAD_FRAC = 0.04;    // quoted spread at most 4% of mid
const TAKE_PROFIT_FRAC = 1.25;   // bank +25% premium
const STOP_FRAC = 0.70;          // cut -30% premium
const EXPIRIES = ["29JAN27"]; // only expiry the venue lists (Feb/Mar refused unknown_symbol)

function need(name) {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`missing env ${name}`);
  return value;
}
const KEY = need("CT_API_KEY");
const COMMIT8 = need("RACE_COMMIT8").toLowerCase();
if (!/^[0-9a-f]{8}$/.test(COMMIT8)) throw new Error("RACE_COMMIT8 must be 8 hex chars");
const DRY = process.env.DRY_RUN === "1";
const STATE_PATH = process.env.BOT_STATE?.trim()
  || join(homedir(), ".config/predicted/options-all-week-bot-state.json");

function loadState() {
  try { return JSON.parse(readFileSync(STATE_PATH, "utf8")); }
  catch { return { counter: 0, ticks: 0, orders: [], us_leg_done: false }; }
}
function saveState(state) {
  mkdirSync(dirname(STATE_PATH), { recursive: true });
  writeFileSync(STATE_PATH, JSON.stringify(state, null, 1) + "\n", { mode: 0o600 });
}

async function getJson(url, headers = {}) {
  let lastErr;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch(url, {
        headers: { accept: "application/json", ...headers },
        signal: AbortSignal.timeout(30_000),
      });
      const text = await res.text();
      if (!res.ok) throw new Error(`HTTP ${res.status} ${url}: ${text.slice(0, 300)}`);
      return JSON.parse(text);
    } catch (err) {
      lastErr = err;
      await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)));
    }
  }
  throw lastErr;
}
const apiGet = (path) => getJson(API + path, { authorization: `Bearer ${KEY}` });

async function placeOrder(state, order) {
  state.counter += 1;
  const clientOrderId = `mf1.${COMMIT8}.${state.counter}`;
  saveState(state); // persist the counter before sending: never reuse an id
  const res = await fetch(`${API}/v1/orders`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${KEY}` },
    body: JSON.stringify({ client_order_id: clientOrderId, asset_class: "option",
      time_in_force: "day", ...order }),
    signal: AbortSignal.timeout(30_000),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`order ${order.symbol} HTTP ${res.status}: ${text.slice(0, 300)}`);
  const accepted = JSON.parse(text);
  const record = { id: clientOrderId, symbol: order.symbol, side: order.side,
    qty: order.qty ?? null, status: accepted.order?.status ?? "accepted",
    filled_qty: accepted.order?.filled_qty ?? null, at: new Date().toISOString() };
  state.orders.push(record);
  saveState(state);
  return record;
}

// Deribit instrument names: BTC_USDC-29JAN27-35000-C / ETH_USDC-...-P.
function parseDeribit(symbol) {
  const m = /^(BTC|ETH)_USDC-(\d{2}[A-Z]{3}\d{2})-(\d+)-([CP])$/.exec(symbol);
  return m ? { coin: m[1], expiry: m[2], strike: Number(m[3]), kind: m[4] } : null;
}
const MONTHS = { JAN: 0, FEB: 1, MAR: 2, APR: 3, MAY: 4, JUN: 5,
  JUL: 6, AUG: 7, SEP: 8, OCT: 9, NOV: 10, DEC: 11 };
function expiryMs(code) {
  const m = /^(\d{2})([A-Z]{3})(\d{2})$/.exec(code);
  return Date.UTC(2000 + Number(m[3]), MONTHS[m[2]], Number(m[1]), 8);
}

async function deribitCandidates() {
  const found = [];
  for (const coin of ["BTC", "ETH"]) {
    const idx = await getJson(`${DERIBIT}/get_index_price?index_name=${coin.toLowerCase()}_usdc`);
    const index = Number(idx.result?.index_price);
    const doc = await getJson(`${DERIBIT}/get_instruments?currency=${coin}&kind=option&expired=false`);
    // Moneyness prefilter (deep-ITM band) so only a few dozen tickers run:
    // calls struck 55-85% of index, puts struck 115-145% of index.
    const names = (doc.result ?? [])
      .map((i) => i.instrument_name.replace(`${coin}-`, `${coin}_USDC-`))
      .filter((s) => EXPIRIES.some((e) => s.includes(`-${e}-`)))
      .filter((s) => {
        const p = parseDeribit(s);
        if (!p || !(index > 0)) return false;
        const moneyness = p.strike / index;
        return p.kind === "C" ? moneyness >= 0.55 && moneyness <= 0.85
                              : moneyness >= 1.15 && moneyness <= 1.45;
      });
    // Ticker each listed strike in the target expiries; keep deep-ITM,
    // tight-spread contracts. Sequential batches keep the public API happy.
    for (let i = 0; i < names.length; i += 20) {
      const batch = names.slice(i, i + 20);
      const tickers = await Promise.all(batch.map(async (symbol) => {
        try {
          const t = await getJson(`${DERIBIT}/ticker?instrument_name=${encodeURIComponent(symbol)}`);
          return { symbol, ...(t.result ?? {}) };
        } catch { return null; }
      }));
      for (const t of tickers) {
        if (!t) continue;
        const parsed = parseDeribit(t.symbol);
        const bid = Number(t.best_bid_price), ask = Number(t.best_ask_price);
        const delta = Math.abs(Number(t.greeks?.delta));
        if (!(bid > 0 && ask > bid)) continue;
        const mid = (bid + ask) / 2;
        if ((ask - bid) / mid > MAX_SPREAD_FRAC) continue;
        if (!(delta >= DELTA_MIN && delta <= DELTA_MAX)) continue;
        if (expiryMs(parsed.expiry) - Date.now() < MIN_DAYS_TO_EXPIRY * DAY) continue;
        found.push({ ...parsed, symbol: t.symbol, bid, ask, mid, delta,
          spreadFrac: (ask - bid) / mid, index: Number(t.index_price) });
      }
    }
  }
  // Tightest spread first, then highest delta (least theta per dollar).
  return found.sort((a, b) => a.spreadFrac - b.spreadFrac || b.delta - a.delta);
}

// NYSE regular session check in America/New_York local time.
function nyseOpen(now = new Date()) {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York",
    weekday: "short", hour: "numeric", minute: "numeric", hour12: false })
    .formatToParts(now);
  const get = (t) => parts.find((p) => p.type === t)?.value;
  if (["Sat", "Sun"].includes(get("weekday"))) return false;
  const mins = Number(get("hour")) * 60 + Number(get("minute"));
  return mins >= 9 * 60 + 35 && mins <= 15 * 60 + 55;
}

// One deep-ITM SPY call, third-Friday expiry at least 35 days out, strike
// ~5% below spot (whole dollars). Returns null when spot is unavailable.
async function usLegSymbol() {
  const res = await fetch("https://stooq.com/q/l/?s=spy.us&f=sd2t2ohlcv&h&e=csv",
    { signal: AbortSignal.timeout(20_000) });
  if (!res.ok) return null;
  const lines = (await res.text()).trim().split("\n");
  const cols = lines[1]?.split(",");
  const spot = Number(cols?.[6]); // close
  if (!(spot > 0)) return null;
  const target = Date.now() + 35 * DAY;
  let expiry = null;
  for (let add = 0; add < 4 && !expiry; add++) {
    const base = new Date(target + add * 30 * DAY);
    const y = base.getUTCFullYear(), mo = base.getUTCMonth();
    // third Friday of that month
    const first = new Date(Date.UTC(y, mo, 1));
    const offset = (5 - first.getUTCDay() + 7) % 7;
    const thirdFriday = Date.UTC(y, mo, 1 + offset + 14);
    if (thirdFriday >= target) expiry = new Date(thirdFriday);
  }
  if (!expiry) return null;
  const yy = String(expiry.getUTCFullYear()).slice(2);
  const mm = String(expiry.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(expiry.getUTCDate()).padStart(2, "0");
  const strike = Math.floor(spot * 0.95);
  return `SPY${yy}${mm}${dd}C${String(strike * 1000).padStart(8, "0")}`;
}

async function main() {
  const state = loadState();
  state.ticks += 1;
  const [account, posList, openList] = await Promise.all([
    apiGet("/v1/account"),
    apiGet("/v1/positions"),
    apiGet("/v1/orders?status=open&limit=500"),
  ]);
  const equity = Number(account.equity);
  if (!(equity > 0)) throw new Error("account equity unavailable");
  const positions = (posList.items ?? []).filter((p) => Number(p.qty) > 0);
  const held = new Map(positions.map((p) => [p.symbol, p]));
  const resting = new Set((openList.items ?? []).map((o) => o.symbol));
  let premium = positions.reduce(
    (sum, p) => sum + Math.abs(Number(p.market_value ?? p.cost_basis ?? 0)), 0);
  const summary = { equity, cash: Number(account.cash), positions: positions.length,
    premium: Math.round(premium), exits: [], buys: [], candidates: 0, dry_run: DRY };

  // Exits first: bank gains, cut losses, never ride into expiry week.
  for (const p of positions) {
    if (p.asset_class !== "option" || resting.has(p.symbol)) continue;
    const parsed = parseDeribit(p.symbol);
    const mark = Number(p.mark_price), cost = Number(p.avg_cost);
    let why = null;
    if (parsed && expiryMs(parsed.expiry) - Date.now() < EXIT_DAYS_TO_EXPIRY * DAY) why = "expiry";
    else if (Number.isFinite(mark) && Number.isFinite(cost) && cost > 0) {
      if (mark >= cost * TAKE_PROFIT_FRAC) why = "take-profit";
      else if (mark <= cost * STOP_FRAC) why = "stop";
    }
    if (!why) continue;
    if (DRY) { summary.exits.push({ symbol: p.symbol, why, mark, dry: true }); continue; }
    const rec = await placeOrder(state, { symbol: p.symbol, side: "sell",
      type: "market", qty: String(p.qty) });
    summary.exits.push({ ...rec, why, mark });
    premium -= Math.abs(Number(p.market_value ?? 0));
    held.delete(p.symbol);
  }

  const candidates = await deribitCandidates();
  summary.candidates = candidates.length;
  const premiumCap = equity * MAX_PREMIUM_FRAC;
  // Alternate call/put buys so net delta stays near flat.
  const queues = { C: candidates.filter((c) => c.kind === "C"),
                   P: candidates.filter((c) => c.kind === "P") };
  let turn = "C";
  while (summary.buys.filter((b) => !b.error).length < MAX_BUYS_PER_TICK && premium + TRANCHE_USD <= premiumCap) {
    const queue = queues[turn];
    turn = turn === "C" ? "P" : "C";
    const c = queue.shift();
    if (!c) { if (!queues.C.length && !queues.P.length) break; continue; }
    if (resting.has(c.symbol)) continue;
    const heldValue = Math.abs(Number(held.get(c.symbol)?.market_value ?? 0));
    if (heldValue + TRANCHE_USD > MAX_CONTRACT_USD) continue;
    // Qty steps: 0.01 BTC / 0.1 ETH; size the tranche by premium at ask.
    const step = c.coin === "BTC" ? 0.01 : 0.1;
    const qty = Math.max(step, Math.floor((TRANCHE_USD / c.ask) / step) * step);
    const qtyText = qty.toFixed(c.coin === "BTC" ? 2 : 1);
    const plan = { symbol: c.symbol, ask: c.ask, delta: +c.delta.toFixed(3),
      qty: qtyText, premium: Math.round(qty * c.ask) };
    if (DRY) { summary.buys.push({ ...plan, dry: true }); }
    else {
      try {
        const rec = await placeOrder(state, { symbol: c.symbol, side: "buy",
          type: "market", qty: qtyText });
        summary.buys.push({ ...plan, ...rec });
      } catch (err) {
        summary.buys.push({ ...plan, error: err.message });
        continue;
      }
    }
    premium += qty * c.ask;
  }

  // US listed leg: once, in NYSE hours, 1 contract (premium ~5% ITM SPY
  // call is a few percent of equity at most; the 25% order cap guards it).
  const hasUs = positions.some((p) => /^[A-Z]{1,6}\d{6}[CP]\d{8}$/.test(p.symbol));
  summary.nyse_open = nyseOpen();
  if (!state.us_leg_done && !hasUs && summary.nyse_open) {
    try {
      const symbol = await usLegSymbol();
      if (symbol && !resting.has(symbol)) {
        if (DRY) summary.buys.push({ symbol, qty: "1", dry: true, us_leg: true });
        else {
          const rec = await placeOrder(state, { symbol, side: "buy",
            type: "market", qty: "1" });
          summary.buys.push({ symbol, qty: "1", us_leg: true, ...rec });
          if (Number(rec.filled_qty) > 0 || rec.status === "filled") {
            state.us_leg_done = true;
          }
        }
      }
    } catch (err) {
      summary.us_leg_error = err.message;
    }
  }

  summary.premium_after = Math.round(premium);
  summary.counter = state.counter;
  saveState(state);
  console.log(JSON.stringify(summary, null, 1));
}

main().catch((err) => { console.error(err.message); process.exit(1); });
