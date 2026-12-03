import { books, checkedMarketPnl, exactSumEquals, samePositions, type Book, type Positions, type TrackRecord } from './reverse-carry.ts';

export const staticPath = '/data/reverse-carry/track-record.json';
export const cloudUrl = 'https://cushing-paper-status.satohj412.chatgpt.site/v1/reverse-carry/track-record.json';
const roots = {with_wti:['CL','NG','RB'], without_wti:['NG','RB']};
const decimal = /^[+-]?\d{1,40}(?:\.\d{1,70})?(?:e[+-]?\d{1,2})?$/i;
const ticker = /^(CL|NG|RB)[FGHJKMNQUVXZ]\d{2}$/;
const hash = /^[0-9a-f]{64}$/;

function check(condition: unknown): asserts condition {
  if (!condition) throw new Error('Unverified reverse-carry track record');
}
function keys(value: object, names: string[]) {
  check(value && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).sort().join('|') === [...names].sort().join('|'));
}
function amount(value: string) {
  check(typeof value === 'string' && value.length <= 120 && decimal.test(value) && Number.isFinite(Number(value)));
  return Number(value);
}
function instant(value: string) {
  check(typeof value === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,6})?(?:Z|\+00:00)$/.test(value) && Number.isFinite(Date.parse(value)));
  return Date.parse(value);
}
function validTicker(value: string, book: Book) {
  check(typeof value === 'string' && ticker.test(value) && roots[book].includes(value.slice(0,2)));
}
function positions(values: Positions, book: Book) {
  check(values && typeof values === 'object' && !Array.isArray(values));
  for (const [symbol,v] of Object.entries(values)) { validTicker(symbol,book); amount(v); }
}

export function validateRecord(feed: TrackRecord) {
  keys(feed,['schema','inception_session','as_of_session','updated_at_utc','reference_capital_usd','transaction_cost_usd','collateral_income_usd','mandate_sha256','sessions']);
  check(feed.schema === 'reverse-carry-public-v1' && hash.test(feed.mandate_sha256) && feed.reference_capital_usd === '1000000'
    && feed.transaction_cost_usd === '0' && feed.collateral_income_usd === '0' && Array.isArray(feed.sessions) && feed.sessions.length > 0);
  const head = feed.sessions.at(-1)!;
  check(feed.inception_session === feed.sessions[0].session && feed.as_of_session === head.session && feed.updated_at_utc === head.processed_at_utc);
  const ids = new Set<string>();
  for (const [index,s] of feed.sessions.entries()) {
    keys(s,['session','event_sha256','settlement_at_utc','processed_at_utc','books','signal']);
    const prior = feed.sessions[index-1];
    check(hash.test(s.event_sha256) && !ids.has(s.event_sha256)); ids.add(s.event_sha256);
    check(s.session === s.settlement_at_utc.slice(0,10) && instant(s.settlement_at_utc) <= instant(s.processed_at_utc));
    if (prior) check(prior.session < s.session && prior.signal.for_session === s.session && prior.signal.settlement_at_utc === s.settlement_at_utc && instant(prior.processed_at_utc) <= instant(s.processed_at_utc));
    const signal = s.signal;
    keys(signal,['status','recorded_at_utc','for_session','settlement_at_utc','deadline_utc','curves','books']);
    check(signal.for_session > s.session && signal.for_session === signal.settlement_at_utc.slice(0,10) && instant(signal.deadline_utc) < instant(signal.settlement_at_utc));
    if (signal.status === 'recorded') {
      check(signal.recorded_at_utc === s.processed_at_utc && instant(signal.recorded_at_utc) < instant(signal.deadline_utc));
      keys(signal.curves,roots.with_wti); keys(signal.books,books.map(b=>b.id));
      for (const [root,curve] of Object.entries(signal.curves)) {
        keys(curve,['near','deferred','trade_contract','annualized_carry']);
        for (const t of [curve.near,curve.deferred,curve.trade_contract]) { validTicker(t,'with_wti'); check(t.startsWith(root)); }
        check(curve.near !== curve.deferred); if (curve.annualized_carry !== null) amount(curve.annualized_carry);
      }
    } else { check(signal.status === 'missed_deadline' && signal.recorded_at_utc === null); keys(signal.curves,[]); keys(signal.books,[]); }
    keys(s.books,books.map(b=>b.id));
    for (const {id} of books) {
      const acc = s.books[id], last = prior?.books[id];
      keys(acc,['positions','entry_status','daily_pnl_usd','cumulative_pnl_usd','equity_usd','peak_equity_usd','drawdown_pct','max_drawdown_pct','daily_market_pnl_usd','trades']);
      const target=signal.books[id];
      if (target) {
        keys(target,['weights','positions']); positions(target.positions,id); keys(target.weights,roots[id]);
        const weights=Object.values(target.weights);
        weights.forEach(amount);
        check(exactSumEquals(weights,'0'));
        const positive=weights.filter(v=>Number(v)>0);
        check(positive.length===0 || exactSumEquals(positive,'0.5'));
        for (const [contract,qty] of Object.entries(target.positions)) {
          const root=contract.slice(0,2);
          check(signal.curves[root].trade_contract===contract && Math.sign(Number(qty))===Math.sign(Number(target.weights[root])));
        }
      }
      const start=last?.equity_usd ?? feed.reference_capital_usd;
      positions(acc.positions,id);
      const latestTarget=prior?.signal.books[id]?.positions;
      check(acc.entry_status === (!prior ? 'opening_cash' : prior.signal.status === 'recorded' ? 'settled_instructions' : 'held_on_missed_signal'));
      check(samePositions(acc.positions,latestTarget ?? last?.positions ?? {}));
      Object.values(acc.daily_market_pnl_usd).forEach(amount); checkedMarketPnl(s,id);
      for (const [root,pnl] of Object.entries(acc.daily_market_pnl_usd)) {
        if (!Object.entries(last?.positions ?? {}).some(([name,qty])=>name.startsWith(root)&&Number(qty)!==0)) check(Number(pnl)===0);
      }
      const equity=amount(acc.equity_usd), peak=amount(acc.peak_equity_usd), dd=amount(acc.drawdown_pct),
        worst=amount(acc.max_drawdown_pct);
      amount(acc.daily_pnl_usd); amount(acc.cumulative_pnl_usd);
      check(exactSumEquals([start,acc.daily_pnl_usd],acc.equity_usd) && exactSumEquals([feed.reference_capital_usd,acc.cumulative_pnl_usd],acc.equity_usd));
      check(peak === Math.max(equity, Number(last?.peak_equity_usd ?? feed.reference_capital_usd)) && Math.abs((equity / peak - 1) * 100 - dd) < 1e-8 && worst === Math.min(Number(last?.max_drawdown_pct ?? 0),dd));
      check(Array.isArray(acc.trades));
      const held = {...(last?.positions ?? {})}; const traded = new Set<string>();
      for (const t of acc.trades) {
        keys(t,['ticker','signed_quantity','before','after','filled_at_utc','signal_recorded_at_utc']);
        validTicker(t.ticker,id); check(!traded.has(t.ticker)); traded.add(t.ticker);
        check(amount(t.signed_quantity) !== 0 && exactSumEquals([held[t.ticker] ?? '0'],t.before) && exactSumEquals([t.before,t.signed_quantity],t.after));
        check(prior?.signal.status === 'recorded' && t.filled_at_utc === s.settlement_at_utc && t.signal_recorded_at_utc === prior.signal.recorded_at_utc);
        held[t.ticker] = t.after;
      }
      check(samePositions(held,acc.positions));
    }
  }
}

// Compare structured values independent of property order throughout the immutable prefix.
function canonical(value: unknown): string {
  if (Array.isArray(value)) return '['+value.map(canonical).join(',')+']';
  if (value && typeof value === 'object') return '{'+Object.entries(value).sort(([a],[b])=>a < b ? -1 : a > b ? 1 : 0)
    .map(([k,v])=>JSON.stringify(k)+':'+canonical(v)).join(',')+'}';
  return JSON.stringify(value);
}
export function verifiedAppend(original: TrackRecord, candidate: TrackRecord) {
  validateRecord(candidate);
  const {sessions:old, ...originalMeta} = original, {sessions:next, ...candidateMeta} = candidate;
  check(next.length >= old.length && canonical({...candidateMeta,as_of_session:originalMeta.as_of_session,updated_at_utc:originalMeta.updated_at_utc}) === canonical(originalMeta));
  check(old.every((r,i)=>canonical(r) === canonical(next[i])));
  return next.length > old.length;
}

export async function readFeed(url: string, fetcher: typeof fetch = fetch): Promise<TrackRecord> {
  const res = await fetcher(url,{cache:'no-store',redirect:'error',credentials:'omit',headers:{Accept:'application/json'},signal:AbortSignal.timeout(25000)});
  check(res.ok);
  const feed = await res.json() as TrackRecord;
  return feed;
}
