/** @jsxImportSource preact */
import { day, usd, percent, pnlWithReturn, type TrackRecord } from '../lib/reverse-carry';
import { comparisonAnchor, firstSignalSession, gasUrl, sharedWindow, type GasRecord, type GasRow, type GasSignal } from '../lib/gas-spread';

const chicago = new Intl.DateTimeFormat('en-US',{timeZone:'America/Chicago',month:'short',day:'numeric',year:'numeric',hour:'numeric',minute:'2-digit',second:'2-digit',timeZoneName:'short'});
const time = (iso: string) => <time dateTime={iso}>{chicago.format(new Date(iso))}</time>;
const pct = (v: string | number | null | undefined) => v == null ? 'Pending' : percent(v);
const money = (v: string | null | undefined) => v == null ? 'Pending' : usd(v);

function target(sig: GasSignal) {
  const q = sig.target_contracts;
  if (q === null) return 'Signal deadline missed';
  if (q === 0) return 'Flat';
  return (q>0?'Long ':'Short ') + Math.abs(q) + ' ' + sig.near + ' / ' + (q>0?'short ':'long ') + Math.abs(q) + ' ' + sig.deferred;
}
function held(row?: GasRow) {
  const legs = Object.entries(row?.positions ?? {}).filter(([,q]) => q !== 0);
  return legs.length ? legs.map(([ticker,q]) => (q>0?'Long ':'Short ')+Math.abs(q)+' '+ticker).join(' / ') : 'Flat';
}

export function MethodComparison({reverse,gas}:{reverse:TrackRecord|null;gas:GasRecord|null}) {
  let comparison: ReturnType<typeof sharedWindow> = null;
  let conflict = false;
  const opening = reverse?.sessions.find(row=>row.session===comparisonAnchor)?.books.with_wti.equity_usd;
  try { comparison=sharedWindow(reverse,gas); } catch { conflict=true; }
  return <section class="block" id="comparison" aria-labelledby="comparison-title">
    <h2 id="comparison-title">Fresh-data comparison</h2>
    <p class="context">Both methods use zero trading costs. Returns and drawdowns start at the {day(comparisonAnchor)} close
      {comparison ? <> and run through <strong>{day(comparison.through)}</strong>, the latest shared settlement.</> : '. The first comparison date is '+day(firstSignalSession)+'.'}</p>
    <div class="table-scroll"><table aria-label="Profit, returns and drawdowns over the same dates"><thead><tr>
      <th scope="col">Method</th><th scope="col">P&amp;L</th><th scope="col">Return</th><th scope="col">Current drawdown</th><th scope="col">Max drawdown</th>
    </tr></thead><tbody>
      <tr><th scope="row"><a href="#portfolios">Reverse carry</a><small>With WTI</small></th><td>{comparison ? usd(comparison.reversePnl) : 'Pending'}</td><td>{pct(comparison?.reverseReturn)}</td><td>{pct(comparison?.reverseDrawdown)}</td><td>{pct(comparison?.reverseWorst)}</td></tr>
      <tr><th scope="row"><a href="#gas-spread">Seasonal gas spread</a><small>January / February Henry Hub</small></th><td>{money(comparison?.gas.cumulative_pnl_usd)}</td><td>{pct(comparison?.gas.cumulative_return_pct)}</td><td>{pct(comparison?.gas.drawdown_pct)}</td><td>{pct(comparison?.gas.max_drawdown_pct)}</td></tr>
    </tbody></table></div>
    <p class="subtext">{conflict ? 'Comparison unavailable while the two settlement records are reconciled.' : 'Reverse carry enters this window with its existing positions'+(opening ? ' and '+usd(opening)+' in equity' : '')+'. The gas spread starts with $1 million in cash. Its performance is pending until an open position has crossed a settlement.'}</p>
  </section>;
}

export function GasSpread({feed,error=false}:{feed:GasRecord|null;error?:boolean}) {
  const latest=feed?.sessions.at(-1), signal=latest?.signal;
  return <section class="block" id="gas-spread" aria-labelledby="spread-title">
    <div class="section-line"><h2 id="spread-title">Seasonal gas spread</h2><a class="arrow-link" href={gasUrl}>Public ledger</a></div>
    <p class="context">A winter relative-value trade in January and February Henry Hub natural gas futures.</p>
    {error && <p class="paper-status" role="status">Live ledger unavailable. {feed ? 'Showing the last verified record.' : 'The cloud record will appear here when available.'}</p>}
    <div class="book-grid"><section class="book spread-book" aria-label="Seasonal gas spread account">
      <div class="section-line"><h3>{signal ? 'Signal for '+day(signal.for_session) : 'Awaiting first forward signal'}</h3>
        {signal?.recorded_at_utc && <span class="subtext">Recorded {time(signal.recorded_at_utc)}</span>}</div>
      {signal ? <><p class="paper-status"><strong>{target(signal)}</strong> · {describeReason(signal.reason)}</p>
        {signal.premium_pct !== null && <p class="subtext">January premium {percent(signal.premium_pct)}
          {signal.seasonal_low_pct !== null && signal.seasonal_high_pct !== null && <> · Comparable winter range {percent(signal.seasonal_low_pct)} to {percent(signal.seasonal_high_pct)}</>}</p>}</>
        : <p class="subtext">First signal after the December 4 settlement. The premium widened on December 3, so the two-settlement entry rule keeps the book flat for December 7. The earliest possible opening fill is December 8.</p>}
      <dl class="metrics">
        <div class="equity"><dt>{latest ? 'Portfolio equity' : 'Opening balance'}</dt><dd>{usd(latest?.equity_usd ?? '1000000')}</dd></div>
        <div><dt>{latest?'P&L on '+day(latest.session):'Daily P&L'}</dt><dd>{money(latest?.daily_pnl_usd)}</dd></div>
        <div><dt>{latest?'Return on '+day(latest.session):'Daily return'}</dt><dd>{pct(latest?.daily_return_pct)}</dd></div>
        <div><dt>Cumulative P&amp;L</dt><dd>{money(latest?.cumulative_pnl_usd)}</dd></div><div><dt>Cumulative return</dt><dd>{pct(latest?.cumulative_return_pct)}</dd></div>
        <div><dt>Current drawdown</dt><dd>{pct(latest?.drawdown_pct)}</dd></div><div><dt>Max drawdown</dt><dd>{pct(latest?.max_drawdown_pct)}</dd></div>
      </dl>
      <p class="holdings"><strong>Held after settlement</strong> {held(latest)}</p>
      {latest && !latest.performance_started && <p class="subtext">{Object.values(latest.positions).some(q=>q!==0) ? 'First fill recorded, awaiting first result.' : 'Awaiting first fill.'}</p>}
    </section></div>
    <details class="gas-rules" id="gas-rule"><summary><strong>Frozen trading rule</strong></summary>
      <div class="rules">
        <div><h3>When to enter</h3><p>Compare January’s premium over February with those same delivery months at a similar time before expiry in six earlier winters. Above that range, two consecutive settlements of narrowing trigger a January short and February long. Below the range, two consecutive settlements of widening trigger the opposite trade. Otherwise the book can stay in cash.</p></div>
        <div><h3>How much to hold</h3><p>Both legs use the same whole number of contracts. Recent daily changes in the spread determine size, with a $2,500 daily volatility target and a $500,000 limit on each leg at entry.</p></div>
        <div><h3>When to exit</h3><p>Close at the seasonal median, on a move back beyond the entry signal’s extreme, or before the roll. Record the target before the next pricing window and paper-fill at that settlement. Only an already held position earns settlement-to-settlement P&amp;L.</p></div>
      </div>{feed && <p class="subtext">Rule frozen {time(feed.frozen_at_utc)}.</p>}
    </details>
    {feed && feed.sessions.length>0 && <div class="sessions"><h3>Gas spread ledger</h3>
      {[...feed.sessions].reverse().map(row=><details id={'gas-session-'+row.session} key={row.session}>
        <summary><strong>{day(row.session)}</strong><span>{row.trades.length ? row.trades.length+' leg fills' : 'No fills'} · {pnlWithReturn(row.daily_pnl_usd,row.daily_return_pct)}{row.daily_pnl_usd===null?' P&L':''}</span></summary>
        <div class="session-body">
          <p><strong>Next target for {day(row.signal.for_session)}</strong> · {target(row.signal)}. {describeReason(row.signal.reason)}.</p>
          <p class="subtext">{row.signal.recorded_at_utc ? <>Signal recorded {time(row.signal.recorded_at_utc)}.</> : <>Decision deadline {time(row.signal.deadline_utc)}.</>} Settlement {time(row.settlement_at_utc)}.</p>
          <p class="book-entry"><strong>Held after settlement</strong> · {held(row)}</p>
          {!!row.trades.length && <div class="table-scroll"><table aria-label={'Gas spread fills on '+day(row.session)}><thead><tr><th>Contract</th><th>Paper fill</th><th>Price ($/MMBtu)</th><th>Signal recorded</th><th>Fill time</th></tr></thead><tbody>
            {row.trades.map(t=><tr key={t.ticker}><th scope="row">{t.ticker}</th><td>{t.signed_quantity>0?'Buy':'Sell'} {Math.abs(t.signed_quantity)}</td><td>{t.settlement_price}</td><td>{time(t.signal_recorded_at_utc)}</td><td>{time(t.filled_at_utc)}</td></tr>)}
          </tbody></table></div>}
          <div class="table-scroll"><table aria-label={'Gas spread performance on '+day(row.session)}><thead><tr><th>Daily P&amp;L</th><th>Daily return</th><th>Cumulative P&amp;L</th><th>Cumulative return</th><th>Equity</th><th>Drawdown</th><th>Max drawdown</th></tr></thead><tbody><tr>
            <td>{money(row.daily_pnl_usd)}</td><td>{pct(row.daily_return_pct)}</td><td>{money(row.cumulative_pnl_usd)}</td><td>{pct(row.cumulative_return_pct)}</td><td>{usd(row.equity_usd)}</td><td>{pct(row.drawdown_pct)}</td><td>{pct(row.max_drawdown_pct)}</td>
          </tr></tbody></table></div>
        </div></details>)}
    </div>}
  </section>;
}

function describeReason(value:string) {
  const reasons: Record<string,string> = {
    outside_season:'Outside the January–February trading season',
    roll_buffer:'Inside the pre-expiry buffer',
    missing_reference:'Comparable winter marks unavailable',
    awaiting_confirmation:'Waiting for two settlements moving toward the seasonal median',
    within_seasonal_range:'Premium inside the historical winter range',
    insufficient_risk_history:'Too few daily spread changes to size a trade',
    risk_limit:'A single spread would exceed the risk budget',
    enter_short_january:'High premium narrowed on two consecutive settlements',
    enter_long_january:'Low premium widened on two consecutive settlements',
    hold:'Existing spread still meets its holding rule',
    exit_median:'Premium reached the seasonal median',
    exit_extreme:'Premium moved beyond the entry signal’s extreme',
    exit_roll:'Close before the contract roll',
    exit_missing_reference:'Close because the seasonal reference is unavailable',
    missed_deadline:'Existing holdings carry forward',
  };
  return reasons[value] ?? value.replaceAll('_',' ');
}
