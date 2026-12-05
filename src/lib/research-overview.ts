import { day, firstResultIndices, percent, usd, pnlOnCapital, pnlWithReturn, type TrackRecord } from './reverse-carry.ts';
import { type GasRecord } from './gas-spread.ts';
import { comparisonPnl } from './comparison-capital.ts';
import { type ForwardRecord } from './gasoline-forward.ts';
import { fetchPublishedDates, fetchStatus } from './cushing-status.ts';
import { fetchSettledTrade, type Trade } from './cushing-trades.ts';

export interface OverviewMetrics { activity: string; pnl: string; worst: string; asOf: string }
const cash = (value: string | null | undefined) => value == null ? 'Pending' : usd(value);

export function gasolineMetrics(feed: ForwardRecord): OverviewMetrics {
  const last = feed.releases.at(-1);
  return { activity: feed.settled_count+' closed · '+feed.eligible_count+' eligible', pnl: comparisonPnl(feed.cumulative_pnl_usd),
    worst: cash(feed.max_drawdown_usd), asOf: last ? 'Release of '+day(last.release_date) : 'Awaiting first release' };
}

export function reverseMetrics(feed: TrackRecord): OverviewMetrics {
  const book = feed.sessions.at(-1)!.books.with_wti;
  const count = Math.max(0, feed.sessions.length - firstResultIndices(feed.sessions).with_wti);
  const fills = feed.sessions.reduce((n, s) => n + s.books.with_wti.trades.length, 0);
  return { activity: count+' P&L sessions · '+fills+' leg fills', pnl: count ? pnlOnCapital(book.cumulative_pnl_usd, feed.reference_capital_usd) : 'Pending',
    worst: count ? percent(book.max_drawdown_pct) : 'Pending', asOf: 'Through '+day(feed.as_of_session) };
}

export function gasMetrics(feed: GasRecord): OverviewMetrics {
  const last = feed.sessions.at(-1);
  let held = false, closed = 0;
  for (const row of feed.sessions) {
    const open = Object.values(row.positions).some(q => q !== 0);
    if (held && !open) closed++;
    held = open;
  }
  return { activity: closed+' closed · '+feed.sessions.length+' observations', pnl: pnlWithReturn(last?.cumulative_pnl_usd,last?.cumulative_return_pct),
    worst: last?.max_drawdown_pct == null ? 'Pending' : percent(last.max_drawdown_pct),
    asOf: last ? 'Through '+day(last.session) : 'First observation December 4' };
}

export function renderMetrics(key: string, metrics: OverviewMetrics) {
  const card = document.querySelector('[data-research-method="'+key+'"]');
  for (const [field, value] of Object.entries(metrics)) {
    const cell = card?.querySelector('[data-metric="'+field+'"]');
    if (cell) cell.textContent = value;
  }
}

// The index includes historical replays. Only a timely forward receipt and its reconciled
// trade qualify for this running total. Terminal forward trades are immutable.
export function cushingReader(fetcher: typeof fetch = fetch) {
  const closed = new Map<string, Trade>();
  return async (): Promise<OverviewMetrics> => {
    const dates = [...new Set(await fetchPublishedDates(fetcher))].filter(d => d >= '2026-12-09').sort();
    if ([...closed.keys()].some(d => !dates.includes(d))) throw Error('Incomplete release index');
    let eligible = 0, completed = 0, peak = 0, balance = 0, worst = 0;
    for (const date of dates) {
      let trade = closed.get(date);
      if (!trade) {
        const status = await fetchStatus(date, fetcher);
        if (!status || status.original === 'flat') continue;
        eligible++;
        if (status.state !== 'settled') continue;
        const result = await fetchSettledTrade(status, fetcher);
        if (!result) throw Error('Settled release lacks its forward trade');
        closed.set(date, result);
        trade = result;
      } else eligible++;
      completed++;
      balance += Math.round(Number(trade.strategies.original.gross_usd) * 100);
      if (!Number.isSafeInteger(balance)) throw Error('Cushing total out of range');
      peak = Math.max(peak, balance);
      worst = Math.min(worst, balance - peak);
    }
    return { activity: completed+' closed · '+eligible+' directional signals',
      pnl: completed ? comparisonPnl(balance / 100) : 'Pending', worst: completed ? usd(worst / 100) : 'Pending',
      asOf: dates.length ? 'Release of '+day(dates.at(-1)!) : 'First forward release December 9' };
  };
}
