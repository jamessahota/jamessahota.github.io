/** @jsxImportSource preact */
import { books, markets, day, timestamp, usd, percent, quantity, direction, firstResultIndices, paperStatus, portfolioReturns, measuredDailyAverages, samePositions, dailyAttribution, sameAttribution, attributionMarkets, type Book, type Session, type TrackRecord } from '../lib/reverse-carry';
import { fillLabel } from '../lib/reverse-fill-prices';
import { ReverseCarryChart } from './ReverseCarryChart';

export function ReverseCarryBooks({feed, dataPath, prices}: {feed: TrackRecord; dataPath: string; prices?: Map<string, Record<string,string>>}) {
  const latest = feed.sessions.at(-1);
  if (feed.schema !== 'reverse-carry-public-v1' || !latest || latest.session !== feed.as_of_session) {
    throw new Error('Missing or inconsistent reverse-carry paper record.');
  }
  const history = [...feed.sessions].reverse();
  const firstResults = firstResultIndices(feed.sessions);
  const latestIndex = feed.sessions.length - 1;
  function performance(index: number, book: Book) {
    const session = feed.sessions[index];
    const account = session.books[book];
    const status = paperStatus(session, book, index >= firstResults[book]);
    const returns = portfolioReturns(feed, index, book, firstResults[book]);
    const missingReturn = status ? 'Pending' : 'Unavailable';
    const formatReturn = (value: number | null) => value === null ? missingReturn : percent(value);
    return {
      account, status,
      dailyPnl: status ? 'Pending' : usd(account.daily_pnl_usd),
      dailyReturn: formatReturn(returns.daily),
      cumulativePnl: status ? 'Pending' : usd(account.cumulative_pnl_usd),
      cumulativeReturn: formatReturn(returns.cumulative),
      drawdown: status ? 'Pending' : percent(account.drawdown_pct),
      maxDrawdown: status ? 'Pending' : percent(account.max_drawdown_pct),
    };
  }
  const signal = latest.signal;
  const matchingHoldings = (s: Session) => samePositions(s.books.with_wti.positions, s.books.without_wti.positions);
  const matchedThroughout = feed.sessions.every(matchingHoldings);
  const anyPositions = feed.sessions.some(s => !samePositions(s.books.with_wti.positions, {}));
  const holdingsNote = matchedThroughout && anyPositions
    ? 'Both portfolios have held the same positions through ' + day(latest.session) + '.'
    : matchedThroughout ? 'Both portfolios are awaiting their first position.'
    : matchingHoldings(latest) ? 'Both portfolios held the same positions at the ' + day(latest.session) + ' settlement.' : null;
  function matchingPerformance(s: Session, index: number) {
    const a = s.books.with_wti, b = s.books.without_wti;
    const fields = ['daily_pnl_usd', 'cumulative_pnl_usd', 'equity_usd', 'drawdown_pct', 'max_drawdown_pct'] as const;
    return fields.every(k => a[k] === b[k]) &&
      feed.sessions[index - 1]?.books.with_wti.equity_usd === feed.sessions[index - 1]?.books.without_wti.equity_usd &&
      paperStatus(s, 'with_wti', index >= firstResults.with_wti) === paperStatus(s, 'without_wti', index >= firstResults.without_wti);
  }
  function matchingTargets(s: Session) {
    const targets = s.signal.books;
    return !!targets.with_wti && !!targets.without_wti && samePositions(targets.with_wti.positions, targets.without_wti.positions);
  }
  const averages = {
    with_wti: measuredDailyAverages(feed, 'with_wti', firstResults.with_wti),
    without_wti: measuredDailyAverages(feed, 'without_wti', firstResults.without_wti),
  };
  const sharedCard = matchingHoldings(latest) && matchingPerformance(latest, latestIndex)
    && averages.with_wti.count === averages.without_wti.count
    && averages.with_wti.pnl === averages.without_wti.pnl
    && averages.with_wti.dailyReturn === averages.without_wti.dailyReturn;
  const sharedTargets = matchingTargets(latest);
  const charts = [
    {title:'Equity over time', metric:'equity_usd'},
    {title:'Drawdown from peak', metric:'drawdown_pct'},
  ] as const;
  const chartMatches = (metric: typeof charts[number]['metric']) => (metric === 'equity_usd' || firstResults.with_wti === firstResults.without_wti)
    && feed.sessions.every(s => s.books.with_wti[metric] === s.books.without_wti[metric]);
  return <>
    <section id="portfolios" class="block" aria-labelledby="portfolio-heading">
      <div class="section-line">
        <h2 id="portfolio-heading">Reverse-carry benchmark</h2>
        <label class="compare-control" htmlFor="compare-without-wti">
          <input type="checkbox" id="compare-without-wti" aria-controls="portfolio-results latest-signal journal" />
          Compare without WTI
        </label>
      </div>
      <p class="context">The full reverse-carry record starts on {day(feed.inception_session)} with $1 million in simulated equity per book. Trading costs and collateral interest are zero.</p>
      {holdingsNote && <p class="comparison-note" data-compare-only>{holdingsNote}</p>}
      <div id="portfolio-results">
      <div class="book-grid">
        {(sharedCard ? books.slice(0,1) : books).map((book,i) => {
          const p = performance(latestIndex, book.id);
          const {account: a, status} = p;
          const average = averages[book.id];
          return <section class={i === 1 ? 'book book--second' : 'book'} data-compare-only={i === 1 || undefined} aria-labelledby={'name-' + book.id}>
            <h3 id={'name-' + book.id}>{book.name}</h3><p class="universe">{book.markets}</p>
            {status && <p class="paper-status">{status}</p>}
            <dl class="metrics">
              <div class="equity"><dt>{latestIndex === 0 ? 'Opening balance' : 'Portfolio equity'}</dt><dd>{usd(a.equity_usd)}</dd></div>
              <div><dt>Cumulative P&amp;L</dt><dd>{p.cumulativePnl}</dd></div>
              <div><dt>Cumulative return</dt><dd>{p.cumulativeReturn}</dd></div>
              <div><dt>P&amp;L on {day(latest.session)}</dt><dd>{p.dailyPnl}</dd></div>
              <div><dt>Return on {day(latest.session)}</dt><dd>{p.dailyReturn}</dd></div>
              <div><dt>Average daily P&amp;L</dt><dd>{average.pnl === null ? 'Pending' : usd(average.pnl)}</dd></div>
              <div><dt>Average daily return</dt><dd>{average.dailyReturn === null ? (average.count ? 'Unavailable' : 'Pending') : percent(average.dailyReturn)}</dd></div>
              <div><dt>Current drawdown</dt><dd>{p.drawdown}</dd></div>
              <div><dt>Max drawdown</dt><dd>{p.maxDrawdown}</dd></div>
            </dl>
            {average.count > 0 && <p class="subtext">Daily averages cover {average.count} measured {average.count === 1 ? 'session' : 'sessions'}.</p>}
            {(i === 0 || !matchingHoldings(latest)) && <div class="holdings">
              <strong>Held after settlement</strong>
              {Object.keys(a.positions).length ? <ul>{Object.entries(a.positions).map(([ticker, qty]) => <li>{direction(qty)} {quantity(qty)} <b>{ticker}</b></li>)}</ul> : <span>Flat · 0 contracts</span>}
            </div>}
          </section>;
        })}
      </div>
      {!charts.every(c => chartMatches(c.metric)) && <div class="legend" data-compare-only><span><i></i>With WTI</span><span><i></i>Without WTI</span></div>}
      <div class="plots">
        {charts.map(c => chartMatches(c.metric)
          ? <ReverseCarryChart {...c} sessions={feed.sessions} firstResults={firstResults} />
          : <><div data-primary-only><ReverseCarryChart {...c} sessions={feed.sessions} firstResults={firstResults} /></div>
              <div data-compare-only><ReverseCarryChart {...c} compare sessions={feed.sessions} firstResults={firstResults} /></div></>)}
      </div>
      </div>
    </section>
    <section id="latest-signal" class="block" aria-labelledby="signal-heading">
      <h2 id="signal-heading">Latest signal</h2>
      <p class="context">We rank the markets once per trading day using their settlement prices. The next session’s settlement is the paper fill price. Morning checks can pick up a delayed settlement and preserve any signal already recorded.</p>
      {signal.status === 'recorded' && signal.recorded_at_utc ? <>
        <p class="context">Recorded <strong><time dateTime={signal.recorded_at_utc}>{timestamp(signal.recorded_at_utc)}</time></strong> for the <strong><time dateTime={signal.settlement_at_utc}>{timestamp(signal.settlement_at_utc)}</time></strong> paper settlement. The quantities below are target contracts.</p>
        <div class="table-scroll" tabIndex={0} role="region" aria-label="Latest market rankings and target contracts">
          <table>
            <caption class="visually-hidden">Latest annualised carry scores and target holdings for each portfolio</caption>
            <thead><tr><th scope="col">Market</th><th scope="col">Curve pair</th><th scope="col">Annualised carry</th><th scope="col">{sharedTargets
              ? <><span data-primary-only>With WTI target</span><span data-compare-only>Target contracts</span></> : 'With WTI target'}</th>{!sharedTargets && <th scope="col" data-compare-only>Without WTI target</th>}</tr></thead>
            <tbody>{Object.entries(signal.curves).sort(([,a],[,b]) => Number(a.annualized_carry ?? Infinity) - Number(b.annualized_carry ?? Infinity)).map(([root,c]) =>
              <tr><th scope="row">{markets[root]}<small>{c.trade_contract}</small></th><td>{c.near} / {c.deferred}</td><td>{c.annualized_carry === null ? 'Unavailable' : percent(Number(c.annualized_carry) * 100)}</td>
                {(sharedTargets ? books.slice(0,1) : books).map(book => {
                  const target = signal.books[book.id];
                  const qty = target?.positions[c.trade_contract] ?? '0';
                  return <td data-compare-only={book.id === 'without_wti' || undefined}>{target && Object.hasOwn(target.weights, root) ? <span class={Number(qty) !== 0 ? 'side active' : 'side'}>{direction(qty)}{Number(qty) !== 0 && ' ' + quantity(qty)}</span> : 'Outside portfolio'}</td>;
                })}
              </tr>)}</tbody>
          </table>
        </div>
      </> : <p class="context">The signal deadline for {day(signal.for_session)} passed. Existing positions carry forward.</p>}
    </section>

    <section id="journal" class="block" aria-labelledby="journal-heading">
      <div class="section-line"><h2 id="journal-heading">Daily ledger</h2><a href={dataPath} download class="arrow-link">Download record (JSON)<svg class="icon" data-icon="download" viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M8 2.5v7.5M4.5 7 8 10.5 11.5 7M3 13.5h10" /></svg></a></div>
      <p class="context">Select a settlement date to see the day’s results, paper fills and targets for the next session. All timestamps use New York time.</p>
      <div class="sessions">
        {history.map((s,index) => {
          const sessionIndex = latestIndex - index;
          const rows = books.map(({id, name}) => ({id, name, ...performance(sessionIndex, id)}));
          const sharedPerformance = matchingPerformance(s, sessionIndex);
          const sharedFills = JSON.stringify(s.books.with_wti.trades) === JSON.stringify(s.books.without_wti.trades)
            && s.books.with_wti.entry_status === s.books.without_wti.entry_status;
          const sharedNext = matchingTargets(s);
          const heldSame = sessionIndex === 0 || matchingHoldings(feed.sessions[sessionIndex - 1]);
          const prior = feed.sessions[sessionIndex - 1]?.books;
          const sharedAmounts = heldSame && prior?.with_wti.equity_usd === prior?.without_wti.equity_usd && sameAttribution(s, !rows[0].status, !rows[1].status);
          const amounts = rows.map(p => dailyAttribution(s, p.id, !p.status, prior?.[p.id].equity_usd));
          const summary = (p: typeof rows[number]) => p.status ?? (p.account.trades.length === 1 ? '1 paper fill' : p.account.trades.length + ' paper fills');
          return <details open={index === 0} id={'session-' + s.session}>
          <summary><strong><time dateTime={s.session}>{day(s.session)}</time></strong><span>{summary(rows[0])}</span>
            {summary(rows[0]) !== summary(rows[1]) && <span data-compare-only>Without WTI · {summary(rows[1])}</span>}</summary>
          <div class="session-body">
            <h3>Balances and trading performance</h3>
            <div class="table-scroll" tabIndex={0} role="region" aria-label={'Balances and trading performance on ' + s.session}>
              <table>
                <caption class="visually-hidden">Dollar P&amp;L, percentage returns, equity and drawdowns on {day(s.session)}</caption>
                <thead><tr><th scope="col">Portfolio</th><th scope="col">Daily P&amp;L</th><th scope="col">Daily return</th><th scope="col">Cumulative P&amp;L</th><th scope="col">Cumulative return</th><th scope="col">Equity</th><th scope="col">Drawdown</th><th scope="col">Max drawdown</th></tr></thead>
                <tbody>{(sharedPerformance ? rows.slice(0,1) : rows).map(p => <tr data-compare-only={p.id === 'without_wti' || undefined}>
                  <th scope="row">{sharedPerformance ? <><span data-primary-only>{p.name}</span><span data-compare-only>Both portfolios</span></> : p.name}{p.status && <small>{p.status}</small>}</th>
                  <td>{p.dailyPnl}</td><td>{p.dailyReturn}</td>
                  <td>{p.cumulativePnl}</td><td>{p.cumulativeReturn}</td>
                  <td>{usd(p.account.equity_usd)}</td>
                  <td>{p.drawdown}</td><td>{p.maxDrawdown}</td>
                </tr>)}</tbody>
              </table>
            </div>
            <h3>Daily P&amp;L by market</h3>
            <div class="table-scroll attribution" tabIndex={0} role="region" aria-label={'Daily P&L by market on ' + s.session}>
              <table>
                <caption>Each percentage is the market’s contribution to the daily portfolio return, measured against equity at the previous settlement.</caption>
                <thead><tr><th scope="col">Market</th><th scope="col">{sharedAmounts
                  ? <><span data-primary-only>With WTI</span><span data-compare-only>Both portfolios</span></> : 'With WTI'}</th>
                  {!sharedAmounts && <th scope="col" data-compare-only>Without WTI</th>}</tr></thead>
                <tbody>{attributionMarkets.map(root => <tr data-market={root}>
                  <th scope="row">{markets[root]}{root === 'CL' && sharedAmounts && <small data-compare-only>Excluded from the portfolio without WTI</small>}</th>
                  <td data-book="with_wti">{amounts[0][root]}</td>
                  {!sharedAmounts && <td data-book="without_wti" data-compare-only>{amounts[1][root]}</td>}
                </tr>)}</tbody>
              </table>
            </div>
            <div class="session-columns">
              <div><h3>Paper fills</h3><p class="subtext">Settlement <time dateTime={s.settlement_at_utc}>{timestamp(s.settlement_at_utc)}</time></p>
                {(sharedFills ? books.slice(0,1) : books).map(b => <div class="book-entry" data-compare-only={b.id === 'without_wti' || undefined}>{!sharedFills && <h4 data-compare-only>{b.name}</h4>}
                  {s.books[b.id].trades.length ? <ul class="entries">{s.books[b.id].trades.map(t =>
                    <li><strong>{Number(t.signed_quantity) > 0 ? 'Buy' : 'Sell'} {quantity(t.signed_quantity)} {t.ticker}</strong>
                      <small data-fill-session={s.session} data-fill-ticker={t.ticker}>{fillLabel(t.ticker,prices?.get(s.session)?.[t.ticker])}</small>
                      <small>Filled <time dateTime={t.filled_at_utc}>{timestamp(t.filled_at_utc)}</time></small>
                      <small>Signal <time dateTime={t.signal_recorded_at_utc}>{timestamp(t.signal_recorded_at_utc)}</time></small>
                      <small>Position after fill · {direction(t.after)} {quantity(t.after)}</small></li>)}</ul>
                    : <p>{s.books[b.id].entry_status === 'opening_cash' ? 'Opening cash. No paper fills.' : 'No paper fills this session.'}</p>}
                </div>)}
              </div>
              <div><h3>Next-session targets</h3>
                {s.signal.status === 'recorded' && s.signal.recorded_at_utc ? <>
                  <p class="subtext">Signal <time dateTime={s.signal.recorded_at_utc}>{timestamp(s.signal.recorded_at_utc)}</time><br/>Target settlement <time dateTime={s.signal.settlement_at_utc}>{timestamp(s.signal.settlement_at_utc)}</time></p>
                  {(sharedNext ? books.slice(0,1) : books).map(b => { const p = s.signal.books[b.id]?.positions ?? {}; return <div class="book-entry" data-compare-only={b.id === 'without_wti' || undefined}>{!sharedNext && <h4 data-compare-only>{b.name}</h4>}
                    {Object.keys(p).length ? <ul>{Object.entries(p).map(([ticker,q]) => <li>{direction(q)} {quantity(q)} <b>{ticker}</b></li>)}</ul> : <p>Flat · 0 contracts</p>}</div>; })}
                </> : <p class="subtext">Deadline missed for {day(s.signal.for_session)}. Existing holdings carry forward.</p>}
              </div>
            </div>
          </div>
        </details>; })}
      </div>
    </section>

  </>;
}
