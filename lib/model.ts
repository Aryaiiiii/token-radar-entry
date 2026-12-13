// Token Radar model.
//
// The snapshot has no fees, no revenue and no airdrop flag, so the only
// honest anchor for "what would a token be worth" is what the market already
// pays for comparable protocols that do have a token: market cap per dollar
// of TVL among tokenized peers. Everything else here is shrinkage and
// haircuts around that anchor, each one printed in the dashboard's audit
// panel so a reader can disagree with a specific number instead of a vibe.
//
//   implied = TVL x blended peer median(mcap/TVL)      <- the anchor
//             x 0.70   pre-token haircut (no token trades yet; illiquid,
//                      possibly never issued, possibly worthless if issued)
//             x growth 7d TVL momentum, damped and clamped
//             x age    time tracked with no token recorded
//             x conf   confidence shrink (few peers / missing fields)
//
// The result is a risk-adjusted expected value, and the board ranks by it.
// It is not a prediction that a token will launch, and the range beside it
// (peer p25-p75 through the same adjustments) is the honest part: for most
// rows the range is wider than the point estimate is precise.

export interface Protocol {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
}

export interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  watchlist: string[];
  protocols: Protocol[];
}

export interface PeerStats {
  source: string; // "Dexs peers" or "global peers (no Dexs peer)"
  n: number; // category peers actually used (0 = global fallback)
  nEff: number; // TVL-weighted peer count: a $12M peer is not evidence like a $500M one
  globalN: number;
  p25: number;
  median: number;
  p75: number;
  rawMedian: number; // category median before shrinkage (global if n=0)
  examples: string[]; // live-token peer names, largest TVL first
}

export interface Row {
  slug: string;
  name: string;
  category: string;
  chains: string[];
  status: 'watchlist' | 'early';
  tvl: number;
  change7d: number | null;
  ageDays: number | null;
  listedAt: string | null;
  implied: number;
  low: number;
  high: number;
  raw: number; // TVL x blended median, before every adjustment
  growthFactor: number;
  ageFactor: number;
  confFactor: number;
  confidence: number; // 0..100
  grade: string; // A B C D
  density: number; // implied per $1 of TVL
  capital: number; // suggested farm capital for the plan, USD
  peers: PeerStats;
  farmSteps: string[];
  invalidators: string[];
}

const HAIRCUT = 0.7;
const PEER_MIN_TVL = 10_000_000; // category peers: big enough to price, small enough to exist
const GLOBAL_MIN_TVL = 25_000_000; // global pool: steadier ratios
const SHRINK_K = 4; // pseudo-peers of global prior blended into a category

// Categories the house watchlist rule treats as wrapped/staked/bridged
// products of a token that already trades. The same exclusion is applied to
// early picks below the floor, so the board never farms a wrapper.
const EXCLUDED_CATEGORIES = new Set([
  'Bridge', 'Canonical Bridge', 'Liquid Staking', 'Liquid Restaking',
  'Restaked BTC', 'CEX',
]);
const EXCHANGE_PREFIXES = ['Binance', 'Coinbase', 'Bybit', 'Kraken', 'Bitget', 'OKX', 'Bitfinex', 'Gemini'];

export function recordsNoToken(p: Protocol): boolean {
  return p.gecko_id === null && p.symbol === null;
}

export function isEligiblePreToken(p: Protocol): boolean {
  if (!recordsNoToken(p)) return false;
  if (p.category !== null && EXCLUDED_CATEGORIES.has(p.category)) return false;
  if (/\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/.test(p.name)) return false;
  if (/\b(wrapped|staked|staking)\b/i.test(p.name)) return false;
  if (EXCHANGE_PREFIXES.some((e) => p.name.startsWith(e))) return false;
  return true;
}

function quantile(sorted: number[], q: number): number {
  if (sorted.length === 0) return 0;
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.min(lo + 1, sorted.length - 1);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

// Log-space shrinkage: a category with one loud peer (a DEX at 3.2x TVL)
// should not price every small DEX at 3.2x. The category estimate is pulled
// toward the global estimate with weight n/(n+K), so 1 peer moves it a
// little, 12 peers move it most of the way.
function shrink(catValue: number, globalValue: number, n: number): number {
  if (n === 0 || catValue <= 0) return globalValue;
  const w = n / (n + SHRINK_K);
  return Math.exp(w * Math.log(catValue) + (1 - w) * Math.log(globalValue));
}

export class PeerBook {
  private globalRatios: number[];
  private winLo: number;
  private winHi: number;
  private byCategory = new Map<string, Protocol[]>();
  readonly global: { n: number; p25: number; median: number; p75: number };

  constructor(protocols: Protocol[]) {
    const tokenized = protocols.filter((p) => p.mcap_usd !== null && p.mcap_usd > 0 && p.tvl_usd > 0);
    const globalPool = tokenized.filter((p) => p.tvl_usd >= GLOBAL_MIN_TVL);
    const rawGlobal = globalPool.map((p) => (p.mcap_usd as number) / p.tvl_usd).sort((a, b) => a - b);
    // Winsorize at the global p10/p90: one 400x outlier must not set the scale.
    this.winLo = quantile(rawGlobal, 0.1);
    this.winHi = quantile(rawGlobal, 0.9);
    this.globalRatios = rawGlobal.map((r) => clamp(r, this.winLo, this.winHi));
    this.global = {
      n: globalPool.length,
      p25: quantile(this.globalRatios, 0.25),
      median: quantile(this.globalRatios, 0.5),
      p75: quantile(this.globalRatios, 0.75),
    };
    for (const p of tokenized) {
      if (p.tvl_usd < PEER_MIN_TVL || p.category === null) continue;
      const list = this.byCategory.get(p.category) ?? [];
      list.push(p);
      this.byCategory.set(p.category, list);
    }
  }

  statsFor(category: string | null): PeerStats {
    const peers = category === null ? [] : (this.byCategory.get(category) ?? []);
    const ratios = peers
      .map((p) => clamp((p.mcap_usd as number) / p.tvl_usd, this.winLo, this.winHi))
      .sort((a, b) => a - b);
    const n = ratios.length;
    // Effective peer count: each peer weighs min(1, TVL/$100M). API3 sits in
    // Risk Curators with $12M TVL and a 3x ratio; unweighted, that one
    // misfiled oracle would double every curator's value. Weighted, it is
    // 0.12 of a peer and the global prior rightly dominates.
    const nEff = peers.reduce((sum, p) => sum + Math.min(1, p.tvl_usd / 100_000_000), 0);
    const catMedian = n ? quantile(ratios, 0.5) : this.global.median;
    const examples = [...peers]
      .sort((a, b) => b.tvl_usd - a.tvl_usd)
      .slice(0, 4)
      .map((p) => `${p.name} (${p.symbol ?? 'live'})`);
    return {
      nEff: Math.round(nEff * 100) / 100,
      source: n ? `${category} peers, shrunk to global` : `global peers (no ${category ?? 'uncategorised'} peer)`,
      n,
      globalN: this.global.n,
      p25: shrink(n ? quantile(ratios, 0.25) : this.global.p25, this.global.p25, nEff),
      median: shrink(catMedian, this.global.median, nEff),
      p75: shrink(n ? quantile(ratios, 0.75) : this.global.p75, this.global.p75, nEff),
      rawMedian: catMedian,
      examples,
    };
  }
}

function ageDays(listedAt: string | null, asOf: string): number | null {
  if (!listedAt) return null;
  const ms = Date.parse(asOf) - Date.parse(listedAt);
  if (!Number.isFinite(ms) || ms < 0) return null;
  return Math.floor(ms / 86_400_000);
}

// Young protocols have not survived anything yet; very old ones have had
// years to issue a token and have not. The factor peaks around 1-3 years.
function ageFactor(days: number | null): number {
  if (days === null) return 0.95;
  if (days < 90) return 0.85 + (days / 90) * 0.07;
  if (days < 365) return 0.92 + ((days - 90) / 275) * 0.08;
  if (days < 1095) return 1.0 + ((days - 365) / 730) * 0.05;
  return Math.max(0.9, 1.05 - ((days - 1095) / 730) * 0.1);
}

// 7d TVL change is mostly market beta and one whale; damp it hard.
function growthFactor(change7d: number | null): number {
  if (change7d === null) return 0.97;
  return 1 + clamp(change7d, -30, 30) * 0.006;
}

function confidence(p: Protocol, peers: PeerStats, days: number | null): number {
  let score = 20;
  score += Math.min(25, peers.nEff * 5); // peer evidence, TVL-weighted
  if (p.change_7d !== null) score += 10;
  if (days !== null) score += 10;
  if (p.category !== null) score += 5;
  if (p.chains.length >= 2) score += 5;
  if (p.tvl_usd >= 50_000_000) score += 10;
  else if (p.tvl_usd >= 20_000_000) score += 5;
  return clamp(Math.round(score), 5, 88);
}

const gradeOf = (c: number) => (c >= 75 ? 'A' : c >= 60 ? 'B' : c >= 45 ? 'C' : 'D');

// Suggested capital scales with protocol size but stays retail-sized: the
// point is a position a reader could actually hold for weeks, sized so the
// gas and the exit both stay boring.
function suggestedCapital(tvl: number): number {
  const raw = clamp(tvl * 0.00004, 400, 20_000);
  const step = raw < 2000 ? 100 : raw < 10_000 ? 500 : 1000;
  return Math.round(raw / step) * step;
}

export const money = (v: number) =>
  v >= 1_000_000_000 ? `$${(v / 1_000_000_000).toFixed(2)}B`
  : v >= 1_000_000 ? `$${(v / 1_000_000).toFixed(v >= 10_000_000 ? 0 : 1)}M`
  : v >= 1000 ? `$${Math.round(v / 1000)}k` : `$${Math.round(v)}`;

// Gas reality by chain family, used in every plan's budget line.
export function gasBudget(chain: string): string {
  if (chain === 'Ethereum') return '$40-120 in gas for the whole plan; batch actions and avoid peak hours';
  if (chain === 'Bitcoin') return '$15-60 in network fees; use one consolidated UTXO and slow fee settings';
  if (['Solana', 'Sui', 'Aptos', 'Near', 'Algorand', 'Stellar', 'Ripple', 'Tron'].includes(chain))
    return 'under $5 in network fees for the whole plan';
  return '$5-25 in gas for the whole plan on this chain';
}

interface Playbook {
  action: string; // what the capital does
  weekly: string; // the recurring habit
  risk: string; // the category-specific way it goes wrong
  hours: string;
  weeks: string;
}

// One playbook per category family. The snapshot does not say whether any
// of these run a points program, so no step promises points; each plan is
// "be a real, sized, durable user, cheaply, with an exit written down".
export const PLAYBOOKS: Record<string, Playbook> = {
  dex: {
    action: 'provide liquidity in the deepest stable or blue-chip pair (not a long-tail pair you cannot exit), split 70/30 between that pool and one volatile pair you understand',
    weekly: 'check pool depth and your share weekly; rebalance only if your share drifts past 5% of the pool or fees stop covering gas',
    risk: 'impermanent loss and a pool quietly draining; a thin pool you cannot exit in one transaction is the failure mode',
    hours: '1-1.5 hrs/week', weeks: '8-12 weeks',
  },
  lending: {
    action: 'supply a stablecoin or blue-chip asset to the main market and borrow a small amount against it (under 25% LTV) so both sides of the book carry your address',
    weekly: 'check utilisation, borrow rate and health factor weekly; top up collateral before health factor falls under 1.6, never after',
    risk: 'liquidation in a fast drawdown and bad debt in an isolated market; keep LTV low enough that a 40% drop is boring',
    hours: '45 min/week', weeks: '8-12 weeks',
  },
  yield: {
    action: 'deposit into the flagship vault/strategy (the one holding most TVL, not the highest advertised APY) and leave it compounding',
    weekly: 'check the vault strategy and APY source weekly; if yield comes from emissions rather than fees, halve the position',
    risk: 'strategy or curator risk hiding behind a smooth APY; read what the vault actually holds before sizing up',
    hours: '45 min/week', weeks: '8-12 weeks',
  },
  curator: {
    action: 'allocate to the curator vault with the longest track record and most depositors, not the newest vault with the headline rate',
    weekly: 'check vault allocations and curator changes weekly; a silent allocation shift into illiquid collateral is your exit cue',
    risk: 'curator discretion: your capital can be moved into markets you never chose; concentration in one curator is the risk',
    hours: '1 hr/week', weeks: '8-12 weeks',
  },
  rwa: {
    action: 'buy/hold the tokenised asset or vault share through the official route only, after reading redemption terms and who the custodian is',
    weekly: 'check NAV reporting and redemption windows weekly; note any pause, gate or custodian change the day it is announced',
    risk: 'off-chain counterparty and redemption gates: the token can be fine while the exit is closed; size for illiquidity',
    hours: '30 min/week', weeks: '12+ weeks',
  },
  derivatives: {
    action: 'trade small, real size on the most liquid market (maker limit orders where possible) and keep margin segregated from the rest of the plan',
    weekly: 'review funding paid/received and liquidation distance weekly; close and re-open rather than letting a position drift',
    risk: 'liquidation and funding bleed turn farming into paying rent; if two weeks of funding exceed your budget, stop',
    hours: '2 hrs/week', weeks: '6-10 weeks',
  },
  cdp: {
    action: 'mint or hold the stablecoin through the official vault/route and keep a conservative collateral ratio (above 200% where you mint)',
    weekly: 'check peg deviation and collateral mix weekly; a peg more than 1% off for 48 hours is an exit, not a buying opportunity',
    risk: 'depeg and collateral quality; the snapshot TVL says nothing about what backs the coin',
    hours: '30 min/week', weeks: '8-12 weeks',
  },
  chain: {
    action: 'bridge a working balance in, use the native apps (swap, lend, stake the gas asset if that is a real product), and keep the address active across weeks',
    weekly: 'do one or two genuine transactions a week on different apps; breadth of real use beats volume on one contract',
    risk: 'bridge and sequencer risk, and an ecosystem too thin to exit into; never bridge more than the plan budget',
    hours: '1 hr/week', weeks: '8-12 weeks',
  },
  restaking: {
    action: 'stake/restake through the official route into the most diversified operator set, reading the slashing and withdrawal terms first',
    weekly: 'check operator set, withdrawal queue length and any slashing discussion weekly; a growing queue is information',
    risk: 'slashing, correlated operator failure and a long withdrawal queue exactly when you want out',
    hours: '30 min/week', weeks: '12+ weeks',
  },
  prediction: {
    action: 'trade small positions in liquid markets you can price yourself, favouring maker orders, and settle rather than rolling everything',
    weekly: 'review resolved markets and fees paid weekly; if you cannot explain your edge in a market, do not farm it',
    risk: 'adverse selection: informed flow farms you back; resolution disputes can freeze capital',
    hours: '2 hrs/week', weeks: '6-10 weeks',
  },
  generic: {
    action: 'use the core product with real size through the official app: deposit, transact or hold whatever the protocol exists to do, in its deepest market',
    weekly: 'check TVL, product changes and your position weekly; write down one line a week on why you are still in',
    risk: 'an unproven product with no fee history in this snapshot; treat the whole position as tuition-sized',
    hours: '1 hr/week', weeks: '8-12 weeks',
  },
};

export function playbookKey(category: string): string {
  const c = category.toLowerCase();
  if (c.includes('dex') || c.includes('liquidity manager')) return 'dex';
  if (c.includes('lending') || c.includes('collateral market')) return 'lending';
  if (c.includes('curator') || c.includes('capital allocator')) return 'curator';
  if (c.includes('rwa') || c.includes('crypto card')) return 'rwa';
  if (c.includes('derivative') || c.includes('basis') || c.includes('options') || c.includes('synthetic') || c.includes('leveraged')) return 'derivatives';
  if (c.includes('cdp') || c.includes('stablecoin') || c.includes('algo-stable')) return 'cdp';
  if (c === 'chain') return 'chain';
  if (c.includes('restaking') || c.includes('staking')) return 'restaking';
  if (c.includes('prediction')) return 'prediction';
  if (c.includes('yield') || c.includes('farm') || c.includes('insurance') || c.includes('governance')) return 'yield';
  return 'generic';
}

// Farm steps are templates with {placeholders}, exported so main.ts can ship
// them to the dashboard: board.json and the detail view then carry the same
// words by construction, not by keeping two copies in sync by hand.
export const STEP_TEMPLATES = [
  'Verify {name} from its official site/docs and bookmark the real app domain; the snapshot records no token for it, so any token or airdrop claim page using its name today is a scam until the team says otherwise. Budget 20 minutes, $0.',
  'Fund a fresh wallet on {chain}{other} with about {capital} plus gas ({gas}). Keep this wallet for {name} only, so the activity history is clean and the blast radius of a bad approval is one position.',
  'Put the capital to work: {action}. Start at half size for the first week ({half}), then complete the position only if withdrawals and the interface behave exactly as documented.',
  'Stay {weeks} at roughly {hours}: {weekly}. Durable, sized use over weeks is the position; one large transaction and silence is not. Total time budget about {hours} plus 1 hour of setup.',
  'Watch the category risk: {risk}. Check TVL weekly against the snapshot baseline of {tvl}; a fall of 25% or more, or two straight weeks under -15% change, means halve or exit.',
  'Exit rules written in advance: leave if a token launches and the snapshot/claim window passes, if the team rules out a token, if TVL halves, or after 12 weeks with no product progress. Unwind in two tranches a week apart; keep records of every deposit for tax and claims.',
];

export function fillStep(template: string, vars: Record<string, string>): string {
  return template.replace(/\{(\w+)\}/g, (_, k) => vars[k] ?? `{${k}}`);
}

export function farmSteps(p: Protocol, capital: number): string[] {
  const book = PLAYBOOKS[playbookKey(p.category ?? '')];
  const chain = p.chains[0] ?? 'its main chain';
  const vars: Record<string, string> = {
    name: p.name,
    chain,
    other: p.chains.length > 1 ? ` (also on ${p.chains.slice(1, 3).join(', ')})` : '',
    capital: money(capital),
    half: money(capital / 2),
    gas: gasBudget(chain),
    tvl: money(p.tvl_usd),
    ...book,
  };
  return STEP_TEMPLATES.map((t) => fillStep(t, vars));
}

export function invalidators(p: Protocol, peers: PeerStats, days: number | null): string[] {
  const out: string[] = [];
  if (peers.n === 0) out.push(`No tokenized ${p.category ?? 'same-category'} peer at $10M+ TVL: priced off the global median, so the category could be worth far less.`);
  else if (peers.n <= 2) out.push(`Only ${peers.n} tokenized peer(s) in category: the median is shrunk to global and still fragile.`);
  if (p.change_7d !== null && p.change_7d < -10) out.push(`TVL fell ${Math.abs(p.change_7d).toFixed(1)}% in 7 days: momentum adjustment is a guess until it stabilises.`);
  if (p.change_7d === null) out.push('No 7d TVL change reported: momentum unknown, factor penalised.');
  if (days === null) out.push('No listed date in snapshot: age unknown, factor penalised.');
  else if (days > 1095) out.push(`Tracked ${Math.floor(days / 365)}+ years with no token recorded: it may simply never issue one.`);
  else if (days < 90) out.push('Tracked under 90 days: TVL may be launch incentives, not durable demand.');
  if (p.chains.length === 1) out.push(`Single-chain (${p.chains[0]}): chain-level failure or incentive end hits the whole position.`);
  out.push('Snapshot has no fees/revenue: a high-TVL, zero-fee protocol prices the same as a profitable one here.');
  return out.slice(0, 4);
}

export function buildRows(snapshot: Snapshot): Row[] {
  const watch = new Set(snapshot.watchlist);
  const book = new PeerBook(snapshot.protocols);
  // Board = every watchlist protocol, plus every eligible pre-token protocol
  // below the floor. Above-floor protocols the watchlist left out are left
  // out here too: the house rule excluded them for parent/wrapper reasons
  // the snapshot does not carry, and guessing them back in would farm
  // wrappers. Live-token protocols are peers/context, never board rows.
  const picked = snapshot.protocols.filter(
    (p) => watch.has(p.slug) || (p.tvl_usd < snapshot.floor_usd && isEligiblePreToken(p)),
  );
  const rows: Row[] = picked.map((p) => {
    const category = p.category ?? 'Uncategorised';
    const peers = book.statsFor(p.category);
    const days = ageDays(p.listed_at, snapshot.as_of);
    const conf = confidence(p, peers, days);
    const confFactor = 0.75 + 0.25 * (conf / 100);
    const g = growthFactor(p.change_7d);
    const a = ageFactor(days);
    const adjust = HAIRCUT * g * a * confFactor;
    const raw = p.tvl_usd * peers.median;
    const capital = suggestedCapital(p.tvl_usd);
    return {
      slug: p.slug,
      name: p.name,
      category,
      chains: p.chains,
      status: watch.has(p.slug) ? 'watchlist' : 'early',
      tvl: p.tvl_usd,
      change7d: p.change_7d,
      ageDays: days,
      listedAt: p.listed_at,
      implied: Math.max(1000, Math.round((raw * adjust) / 1000) * 1000),
      low: Math.max(1000, Math.round((p.tvl_usd * peers.p25 * adjust) / 1000) * 1000),
      high: Math.max(2000, Math.round((p.tvl_usd * peers.p75 * adjust) / 1000) * 1000),
      raw,
      growthFactor: g,
      ageFactor: a,
      confFactor,
      confidence: conf,
      grade: gradeOf(conf),
      density: (raw * adjust) / p.tvl_usd,
      capital,
      peers,
      farmSteps: farmSteps(p, capital),
      invalidators: invalidators(p, peers, days),
    };
  });
  rows.sort((x, y) => y.implied - x.implied || y.tvl - x.tvl || (x.slug < y.slug ? -1 : 1));
  return rows;
}

export const MODEL_CONSTANTS = { HAIRCUT, PEER_MIN_TVL, GLOBAL_MIN_TVL, SHRINK_K };
