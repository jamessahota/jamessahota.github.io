import { exactSumEquals, type TrackRecord } from './reverse-carry.ts';

export const gasUrl = 'https://cushing-paper-status.satohj412.chatgpt.site/v1/gas-spread/track-record.json';
export const gasStaticPath = '/data/gas-spread/track-record.json';
export const firstSignalSession = '2026-12-04';
const frozenRuleSha = 'f1b2d5c9e7154fed2b459f19f4f3981c239255888066ba4f3c0e39987d4a3595';
export const comparisonAnchor = '2026-12-03';

export interface GasSignal {
  status: 'recorded' | 'missed_deadline';
  recorded_at_utc: string | null;
  for_session: string;
  deadline_utc: string;
  near: string | null;
  deferred: string | null;
  premium_pct: string | null;
  seasonal_low_pct: string | null;
  seasonal_median_pct: string | null;
  seasonal_high_pct: string | null;
  target_contracts: number | null;
  entry_premium_pct: string | null;
  reason: string;
}
interface GasTrade {
  ticker: string;
  signed_quantity: number;
  settlement_price: string;
  filled_at_utc: string;
  signal_recorded_at_utc: string;
}
export interface GasRow {
  session: string;
  settlement_at_utc: string;
  source_event_sha256: string;
  signal: GasSignal;
  positions: Record<string, number>;
  trades: GasTrade[];
  daily_pnl_usd: string | null;
  cumulative_pnl_usd: string | null;
  daily_return_pct: string | null;
  cumulative_return_pct: string | null;
  equity_usd: string;
  peak_equity_usd: string;
  drawdown_pct: string | null;
  max_drawdown_pct: string | null;
  performance_started: boolean;
}
export interface GasRecord {
  schema: string;
  rule_id: string;
  rule_sha256: string;
  frozen_at_utc: string;
  first_signal_session: string;
  reference_capital_usd: string;
  transaction_cost_usd: string;
  as_of_session: string | null;
  sessions: GasRow[];
}

function ensure(value: unknown): asserts value {
  if (!value) throw Error('Unverified gas spread ledger');
}
const sha = /^[a-f0-9]{64}$/;
const sessionDay = /^\d{4}-\d\d-\d\d$/;
const gasTicker = /^NG[FG]\d\d$/;
const utc = (value: string) => typeof value === 'string' && /(?:Z|\+00:00)$/.test(value) && Number.isFinite(Date.parse(value));
const decimal = (value: unknown) => typeof value === 'string' && /^-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(value) && Number.isFinite(Number(value));
const equalPct = (value: string | null, expected: number) => decimal(value) && Math.abs(Number(value) - expected) <= 0.00001;

export function validateGasFeed(feed: GasRecord) {
  ensure(feed.schema === 'gas-spread-public-v1' && feed.rule_id === 'henry-hub-seasonal-spread-v1' &&
    feed.rule_sha256 === frozenRuleSha && utc(feed.frozen_at_utc) && Date.parse(feed.frozen_at_utc) < Date.parse('2026-12-04T19:30:00Z') &&
    feed.first_signal_session === firstSignalSession && feed.reference_capital_usd === '1000000' &&
    feed.transaction_cost_usd === '0' && Array.isArray(feed.sessions));
  ensure((feed.sessions.at(-1)?.session ?? null) === feed.as_of_session);
  let previous: GasRow | undefined;
  for (const row of feed.sessions) {
    const sig = row.signal;
    ensure(sessionDay.test(row.session) && (previous ? row.session === previous.signal.for_session : row.session === firstSignalSession) &&
      utc(row.settlement_at_utc) && row.settlement_at_utc.slice(0,10) === row.session && sha.test(row.source_event_sha256) &&
      sessionDay.test(sig.for_session) && sig.for_session > row.session && utc(sig.deadline_utc) &&
      typeof sig.reason === 'string' && sig.reason.length > 0);
    if (sig.status === 'recorded') {
      ensure(sig.recorded_at_utc && utc(sig.recorded_at_utc) && Date.parse(sig.recorded_at_utc) >= Date.parse(row.settlement_at_utc) &&
        Date.parse(sig.recorded_at_utc) < Date.parse(sig.deadline_utc) && Number.isSafeInteger(sig.target_contracts));
    } else {
      ensure(sig.status === 'missed_deadline' && sig.recorded_at_utc === null && sig.target_contracts === null);
    }
    for (const value of [sig.premium_pct,sig.entry_premium_pct,sig.seasonal_low_pct,sig.seasonal_median_pct,sig.seasonal_high_pct]) {
      ensure(value === null || decimal(value));
    }
    if (sig.target_contracts) ensure(sig.near && /^NGF\d\d$/.test(sig.near) && sig.deferred === 'NGG'+sig.near.slice(3));
    ensure(row.positions && !Array.isArray(row.positions) && Array.isArray(row.trades));
    const holdings: Record<string,number> = {...previous?.positions};
    const printed = new Set<string>();
    for (const trade of row.trades) {
      ensure(gasTicker.test(trade.ticker) && !printed.has(trade.ticker) && Number.isSafeInteger(trade.signed_quantity) &&
        trade.signed_quantity !== 0 && decimal(trade.settlement_price) && trade.filled_at_utc === row.settlement_at_utc &&
        previous?.signal.status === 'recorded' && trade.signal_recorded_at_utc === previous.signal.recorded_at_utc);
      printed.add(trade.ticker);
      holdings[trade.ticker] = (holdings[trade.ticker] ?? 0) + trade.signed_quantity;
    }
    for (const ticker of new Set([...Object.keys(holdings), ...Object.keys(row.positions)])) {
      ensure(gasTicker.test(ticker) && (holdings[ticker] ?? 0) === (row.positions[ticker] ?? 0));
    }
    const started = previous?.performance_started || Object.values(previous?.positions ?? {}).some(q => q !== 0);
    ensure(row.performance_started === !!started && decimal(row.equity_usd) && decimal(row.peak_equity_usd));
    const priorEquity = previous?.equity_usd ?? feed.reference_capital_usd;
    const peak = Math.max(Number(previous?.peak_equity_usd ?? feed.reference_capital_usd), Number(row.equity_usd));
    ensure(Number(row.peak_equity_usd) === peak);
    const results = [row.daily_pnl_usd,row.cumulative_pnl_usd,row.daily_return_pct,row.cumulative_return_pct,row.drawdown_pct,row.max_drawdown_pct];
    if (row.performance_started) {
      ensure([row.daily_pnl_usd,row.cumulative_pnl_usd,row.cumulative_return_pct,row.drawdown_pct,row.max_drawdown_pct].every(decimal) && exactSumEquals([priorEquity,row.daily_pnl_usd!],row.equity_usd) &&
        exactSumEquals([feed.reference_capital_usd,row.cumulative_pnl_usd!],row.equity_usd) &&
        (Number(priorEquity) > 0 ? equalPct(row.daily_return_pct,100*Number(row.daily_pnl_usd)/Number(priorEquity)) : row.daily_return_pct===null) &&
        equalPct(row.cumulative_return_pct,100*Number(row.cumulative_pnl_usd)/Number(feed.reference_capital_usd)) &&
        equalPct(row.drawdown_pct,100*(Number(row.equity_usd)/peak-1)) &&
        equalPct(row.max_drawdown_pct,Math.min(Number(previous?.max_drawdown_pct ?? 0), Number(row.drawdown_pct))));
    } else ensure(results.every(value => value === null) && Number(row.equity_usd) === Number(feed.reference_capital_usd));
    previous = row;
  }
}

function stable(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(stable).join(',') + ']';
  if (value && typeof value === 'object') return '{' + Object.entries(value).sort(([a],[b]) => a.localeCompare(b))
    .map(([key,v]) => JSON.stringify(key) + ':' + stable(v)).join(',') + '}';
  return JSON.stringify(value);
}
export function acceptGasFeed(prior: GasRecord | null, next: GasRecord) {
  validateGasFeed(next);
  if (!prior) return true;
  ensure(prior.rule_sha256 === next.rule_sha256 && prior.frozen_at_utc === next.frozen_at_utc &&
    next.sessions.length >= prior.sessions.length && prior.sessions.every((s,i) => stable(s) === stable(next.sessions[i])));
  return next.sessions.length > prior.sessions.length;
}

export function sharedWindow(reverse: TrackRecord | null, gas: GasRecord | null) {
  if (!reverse || !gas) return null;
  const i = reverse.sessions.findIndex(row => row.session === comparisonAnchor);
  if (i < 0) return null;
  const opening = Number(reverse.sessions[i].books.with_wti.equity_usd);
  let peak = opening, worst = 0;
  let latest = null;
  for (let n=0; n<gas.sessions.length && i+n+1<reverse.sessions.length; n++) {
    const r = reverse.sessions[i+n+1], g = gas.sessions[n];
    ensure(r.session === g.session && r.event_sha256 === g.source_event_sha256);
    const equity = Number(r.books.with_wti.equity_usd);
    peak = Math.max(peak,equity);
    const dd = (equity/peak - 1)*100;
    worst = Math.min(worst,dd);
    latest = {through:r.session, reversePnl:equity-opening, reverseReturn:(equity/opening-1)*100, reverseDrawdown:dd, reverseWorst:worst, gas:g};
  }
  return latest;
}
