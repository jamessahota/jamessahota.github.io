import { cloudUrl } from './reverse-carry-feed.ts';
import type { TrackRecord } from './reverse-carry.ts';

export interface FillPrices { schema: string; sessions: {session:string; event_sha256:string; prices:Record<string,string>}[] }
const priceUrl = new URL('fill-prices.json', cloudUrl).href;
export function reconcileFillPrices(feed: TrackRecord, record: FillPrices, prior?: FillPrices) {
  if (record.schema !== 'reverse-carry-fill-prices-v1' || !Array.isArray(record.sessions)) throw Error('Invalid fill price ledger');
  const count = Math.min(feed.sessions.length, record.sessions.length);
  for (let i=0; i<count; i++) {
    const session = feed.sessions[i], row = record.sessions[i], previous = prior?.sessions[i];
    if (session.session !== row.session || session.event_sha256 !== row.event_sha256) throw Error('Different fill price history');
    const tickers = new Set(Object.values(session.books).flatMap(book => book.trades.map(t => t.ticker)));
    if (Object.keys(row.prices).length !== tickers.size) throw Error('Unmatched fill tickers');
    for (const symbol of tickers) {
      const value = row.prices[symbol];
      if (typeof value !== 'string' || !/^-?\d+(\.\d+)?$/.test(value) || !Number.isFinite(Number(value)) ||
          (previous && value !== previous.prices[symbol])) throw Error('Unverified settlement price');
    }
  }
  if (prior && count < Math.min(prior.sessions.length, feed.sessions.length)) throw Error('Incomplete fill price history');
  return new Map(record.sessions.slice(0,count).map(row => [row.session, row.prices]));
}

export function fillLabel(ticker: string, price?: string) {
  if (price == null) return 'Settlement price pending';
  const unit = {NG:'MMBtu', RB:'gallon', CL:'barrel'}[ticker.slice(0,2)];
  return 'Settlement price $'+price+' / '+unit;
}

export function connectFillPrices(article: HTMLElement, baseline: FillPrices) {
  let feed: TrackRecord | undefined;
  let latest = baseline;
  let busy = false;
  function display() {
    if (!feed) return;
    const prices = reconcileFillPrices(feed, latest);
    for (const el of article.querySelectorAll<HTMLElement>('[data-fill-ticker][data-fill-session]')) {
      const symbol = el.dataset.fillTicker!;
      el.textContent = fillLabel(symbol, prices.get(el.dataset.fillSession!)?.[symbol]);
    }
  }
  async function refresh() {
    if (!feed || busy || document.hidden || latest.sessions.length >= feed.sessions.length) return;
    busy = true;
    try {
      const res = await fetch(priceUrl, {cache:'no-store', credentials:'omit', redirect:'error', signal:AbortSignal.timeout(15000)});
      if (!res.ok) throw Error('Fill price feed unavailable');
      const next: FillPrices = await res.json();
      reconcileFillPrices(feed,next,latest);
      latest = {...next, sessions:next.sessions.slice(0,feed.sessions.length)};
      display();
    } catch { /* Verified prices stay visible. A missing price remains pending and is retried. */ }
    finally { busy = false; }
  }
  window.setInterval(refresh, 60_000);
  document.addEventListener('visibilitychange', refresh);
  return (accepted: TrackRecord) => { feed=accepted; display(); void refresh(); };
}
