export const books = [
  { id: 'with_wti', name: 'With WTI', markets: 'WTI crude, natural gas and RBOB gasoline' },
  { id: 'without_wti', name: 'Without WTI', markets: 'Natural gas and RBOB gasoline' },
] as const;
export type Book = typeof books[number]['id'];
export const markets: Record<string, string> = { CL: 'WTI crude', NG: 'Natural gas', RB: 'RBOB gasoline' };
export type Positions = Record<string, string>;

interface Trade {
  ticker: string;
  signed_quantity: string;
  before: string;
  after: string;
  filled_at_utc: string;
  signal_recorded_at_utc: string;
}
interface Account {
  positions: Positions;
  entry_status: string;
  daily_pnl_usd: string;
  cumulative_pnl_usd: string;
  equity_usd: string;
  peak_equity_usd: string;
  drawdown_pct: string;
  max_drawdown_pct: string;
  daily_market_pnl_usd: Record<string, string>;
  trades: Trade[];
}
interface Curve { near: string; deferred: string; trade_contract: string; annualized_carry: string | null; }
interface Signal {
  status: 'recorded' | 'missed_deadline';
  recorded_at_utc: string | null;
  for_session: string;
  settlement_at_utc: string;
  deadline_utc: string;
  curves: Record<string, Curve>;
  books: Partial<Record<Book, { positions: Positions; weights: Record<string, string> }>>;
}
export interface Session {
  session: string;
  event_sha256: string;
  settlement_at_utc: string;
  processed_at_utc: string;
  books: Record<Book, Account>;
  signal: Signal;
}
export interface TrackRecord {
  schema: string;
  inception_session: string;
  as_of_session: string;
  updated_at_utc: string;
  reference_capital_usd: string;
  mandate_sha256: string;
  transaction_cost_usd: string;
  collateral_income_usd: string;
  sessions: Session[];
}

const hasPosition = (positions: Positions) => Object.values(positions).some(qty => Number(qty) !== 0);

export function firstResultIndices(sessions: Session[]): Record<Book, number> {
  function firstResult(book: Book) {
    // A settlement fill can first earn P&L at the following settlement.
    const heldAt = sessions.findIndex(s => hasPosition(s.books[book].positions));
    return heldAt >= 0 && heldAt + 1 < sessions.length ? heldAt + 1 : Infinity;
  }
  return { with_wti: firstResult('with_wti'), without_wti: firstResult('without_wti') };
}

function ledgerAmount(value: string, field: string): number {
  const amount = Number(value);
  if (typeof value !== 'string' || !value.trim() || !Number.isFinite(amount)) {
    throw new Error('Invalid paper ledger amount for ' + field);
  }
  return amount;
}

// Ledger values are Python Decimal strings, including scientific notation for small amounts.
// Align the decimal places before adding so even sub-cent differences remain visible to validation.
export function exactSumEquals(values: string[], expected: string): boolean {
  const amounts = [expected, ...values].map(value => {
    const parts = typeof value === 'string' && /^([+-]?)(\d+)(?:\.(\d+))?(?:e([+-]?\d+))?$/i.exec(value);
    if (!parts) throw new Error('Invalid decimal in the paper ledger.');
    const fraction = parts[3] ?? '';
    const coefficient = BigInt(parts[1] + parts[2] + fraction);
    if (coefficient === 0n) return { coefficient, scale: 0 };
    if (!Number.isFinite(Number(value)) || Number(value) === 0) {
      throw new Error('Paper ledger amount is outside the supported range.');
    }
    return { coefficient, scale: fraction.length - Number(parts[4] ?? 0) };
  });
  const scale = Math.max(...amounts.map(amount => amount.scale));
  const [total, ...terms] = amounts.map(amount => amount.coefficient * 10n ** BigInt(scale - amount.scale));
  return terms.reduce((sum, term) => sum + term, 0n) === total;
}

export function samePositions(left: Positions, right: Positions): boolean {
  const tickers = new Set([...Object.keys(left), ...Object.keys(right)]);
  return [...tickers].every(ticker => exactSumEquals([left[ticker] ?? '0'], right[ticker] ?? '0'));
}

export const attributionMarkets = ['NG', 'RB', 'CL'] as const;
type Market = typeof attributionMarkets[number];

export function checkedMarketPnl(session: Session, book: Book) {
  const account = session.books[book];
  const amounts = account.daily_market_pnl_usd;
  const eligible = attributionMarkets.filter(root => root !== 'CL' || book === 'with_wti');
  if (!amounts || Object.keys(amounts).length !== eligible.length || !eligible.every(root => Object.hasOwn(amounts, root))) {
    throw new Error('Incomplete or unexpected attribution markets for ' + book + ' on ' + session.session);
  }
  if (!exactSumEquals(eligible.map(root => amounts[root]), account.daily_pnl_usd)) {
    throw new Error('Market attribution does not reconcile to daily P&L for ' + book + ' on ' + session.session);
  }
  return amounts;
}

export function dailyAttribution(session: Session, book: Book, hasResult: boolean, previousEquity: string | undefined): Record<Market, string> {
  const amounts = hasResult ? checkedMarketPnl(session, book) : null;
  const display = (root: Market) => amounts ? pnlOnCapital(amounts[root], previousEquity) : 'Pending';
  return { NG: display('NG'), RB: display('RB'), CL: book === 'with_wti' ? display('CL') : 'Outside portfolio' };
}

export function sameAttribution(session: Session, withResult: boolean, withoutResult: boolean): boolean {
  if (withResult !== withoutResult) return false;
  if (!withResult) return true;
  const withWti = checkedMarketPnl(session, 'with_wti');
  const withoutWti = checkedMarketPnl(session, 'without_wti');
  return attributionMarkets.every(root => exactSumEquals([withWti[root]], root === 'CL' ? '0' : withoutWti[root]));
}

export function portfolioReturns(feed: TrackRecord, index: number, book: Book, firstResult: number):
  { daily: number | null; cumulative: number | null } {
  if (index < firstResult) return { daily: null, cumulative: null };
  const account = feed.sessions[index].books[book];
  const previousEquity = ledgerAmount(feed.sessions[index - 1].books[book].equity_usd, 'prior equity');
  const capital = ledgerAmount(feed.reference_capital_usd, 'opening capital');
  if (capital <= 0) throw new Error('Opening capital must be positive.');
  const dailyPnl = ledgerAmount(account.daily_pnl_usd, 'daily P&L');
  const cumulativePnl = ledgerAmount(account.cumulative_pnl_usd, 'cumulative P&L');
  const daily = previousEquity === 0 ? null : dailyPnl / previousEquity * 100;
  const cumulative = cumulativePnl / capital * 100;
  if ((daily !== null && !Number.isFinite(daily)) || !Number.isFinite(cumulative)) {
    throw new Error('Calculated paper portfolio return is outside the supported range.');
  }
  return { daily, cumulative };
}

export function measuredDailyAverages(feed: TrackRecord, book: Book, firstResult: number):
  { count: number; pnl: number | null; dailyReturn: number | null } {
  if (firstResult >= feed.sessions.length) return { count: 0, pnl: null, dailyReturn: null };
  const count = feed.sessions.length - firstResult;
  let pnlSum = 0;
  let returnSum: number | null = 0;
  for (let index = firstResult; index < feed.sessions.length; index++) {
    const account = feed.sessions[index].books[book];
    pnlSum += ledgerAmount(account.daily_pnl_usd, 'daily P&L');
    const { daily } = portfolioReturns(feed, index, book, firstResult);
    returnSum = returnSum === null || daily === null ? null : returnSum + daily;
  }
  if (!Number.isFinite(pnlSum) || (returnSum !== null && !Number.isFinite(returnSum))) {
    throw new Error('Average paper portfolio result is outside the supported range.');
  }
  return { count, pnl: pnlSum / count, dailyReturn: returnSum === null ? null : returnSum / count };
}

export function paperStatus(session: Session, book: Book, hasResult: boolean): string | null {
  if (hasResult) return null;
  if (hasPosition(session.books[book].positions)) return 'First fill recorded, awaiting first result.';
  const target = session.signal.books[book];
  if (session.signal.status === 'recorded' && target && hasPosition(target.positions)) {
    return 'Signal recorded, awaiting first fill.';
  }
  return 'Awaiting first position.';
}

const dates = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeZone: 'UTC' });
const times = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric', month: 'short', year: 'numeric',
  hour: '2-digit', minute: '2-digit', second: '2-digit', timeZone: 'America/New_York',
});
const dollars = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
const percents = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export const day = (value: string) => dates.format(new Date(value + 'T12:00:00Z'));
export const timestamp = (value: string) => times.format(new Date(value)) + ' ET';
export const usd = (value: string | number) => dollars.format(Number(value));
export const percent = (value: string | number) => percents.format(Number(value)) + '%';
type Metric = string | number | null | undefined;

export function pnlWithReturn(pnl: Metric, returnPct: Metric) {
  if (pnl == null) return 'Pending';
  return usd(pnl) + ' (' + (returnPct == null ? 'return unavailable' : percent(returnPct)) + ')';
}

export function pnlOnCapital(pnl: Metric, capital: Metric) {
  const basis = Number(capital);
  return pnlWithReturn(pnl, basis > 0 ? Number(pnl) / basis * 100 : null);
}

export function quantity(value: string) {
  const abs = value.replace(/^[+-]/, '');
  return abs.includes('.') ? abs.replace(/0+$/, '').replace(/\.$/, '') : abs;
}
export const direction = (value: string) => Number(value) > 0 ? 'Long' : Number(value) < 0 ? 'Short' : 'Flat';
