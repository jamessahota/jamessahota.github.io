/** @jsxImportSource preact */
import { comparisonCapitalLabel, comparisonPnl } from '../lib/comparison-capital';
import { gasolineMetrics, renderMetrics } from '../lib/research-overview';
import { useEffect, useState } from 'preact/hooks';
import { day, timestamp, usd } from '../lib/reverse-carry';
import { acceptForward, eligibleTarget, firstGasolineRelease, gasolineForwardUrl, releaseStatuses, type ForwardRecord, type ForwardRelease } from '../lib/gasoline-forward';

const cash = (value: string | null | undefined) => value == null ? 'Pending' : usd(value);
const change = new Intl.NumberFormat('en-US', {signDisplay: 'exceptZero'});
const stamp = (iso: string) => <time dateTime={iso}>{timestamp(iso)}</time>;
const side = {long_crack: 'Long gasoline / short WTI', short_crack: 'Short gasoline / long WTI', flat: 'Flat'} as const;
const reasons: Record<string, string> = {
  no_forecast_recorded_before_release: 'No forecast was recorded before publication.',
  no_timely_eia_actual: 'The EIA figure did not arrive within the capture window.',
  contract_master_unavailable_before_decision: 'The contract pair could not be verified before the signal deadline.',
  signal_recording_deadline_passed: 'The signal deadline passed before the decision was recorded.',
  actual_equal_to_forecast: 'Inventories changed by exactly the forecast amount.',
  no_joint_positive_volume_entry_minute: 'The two contracts had no shared qualifying entry minute.',
  no_joint_positive_volume_exit_minute: 'The two contracts had no shared qualifying exit minute.',
};

function Release({row}: {row: ForwardRelease}) {
  const contracts = row.contracts;
  return <details>
    <summary><strong>{day(row.release_date)}</strong><span>{releaseStatuses[row.status]}{row.pnl_usd !== null && <> · {comparisonPnl(row.pnl_usd)}</>}</span></summary>
    <div class="session-body">
      <p>Scheduled release {stamp(row.scheduled_at_utc)}.</p>
      <dl class="release-facts">
        <div><dt>Trading Economics consensus</dt><dd>{row.forecast ? <><a href={row.forecast.source_url}>{change.format(row.forecast.forecast_change_thousand_bbl)} thousand barrels</a><small>Forecast observed {stamp(row.forecast.observed_at_utc)}</small></> : row.status === 'skipped' ? 'No pre-release forecast recorded' : 'Awaiting verified forecast'}</dd></div>
        <div><dt>EIA reported change</dt><dd>{row.actual ? <><a href={row.actual.source_url}>{change.format(row.actual.actual_change_thousand_bbl)} thousand barrels</a><small>Captured {stamp(row.actual.observed_at_utc)}</small></> : row.status === 'skipped' ? 'No verified release in the ledger' : 'Awaiting verified release'}</dd></div>
        <div><dt>Signal</dt><dd>{row.signal ? side[row.signal] : 'No signal recorded'}{row.signal && contracts && <> · {contracts.RB.ticker} / {contracts.CL.ticker}</>}{row.signal_recorded_at_utc && <small>Recorded {stamp(row.signal_recorded_at_utc)}</small>}</dd></div>
      </dl>
      {row.reason && <p class="subtext">{reasons[row.reason] ?? row.reason.replaceAll('_', ' ')}</p>}
      {row.entry_target_utc && !row.entry && <p class="subtext">Scheduled entry {stamp(row.entry_target_utc)}.</p>}
      {row.exit_target_utc && !row.exit && <p class="subtext">Scheduled exit {stamp(row.exit_target_utc)}.</p>}
      {row.entry && contracts && <div class="table-scroll" role="region" aria-label={'Paper fills for '+day(row.release_date)} tabIndex={0}>
        <table><caption>One contract per leg · Paper fill times in New York</caption><thead><tr>
          <th scope="col">Position</th><th scope="col">Entry price</th><th scope="col">Exit price</th><th scope="col">Leg P&amp;L</th>
        </tr></thead><tbody>{(['RB', 'CL'] as const).map(root => {
          const isGas = root === 'RB';
          const action = (row.signal === 'long_crack') === isGas ? 'Long' : 'Short';
          return <tr key={root}><th scope="row">{action} {contracts[root].ticker}<small>{isGas ? 'Gasoline · $/gallon' : 'WTI · $/barrel'}</small></th>
            <td>{row.entry![root].open}<small>{stamp(row.entry!.window_start_utc)}</small></td>
            <td>{row.exit ? <>{row.exit[root].open}<small>{stamp(row.exit.window_start_utc)}</small></> : 'Pending'}</td>
            <td>{comparisonPnl(isGas ? row.gasoline_pnl_usd : row.wti_pnl_usd)}</td></tr>;
        })}</tbody></table>
      </div>}
      {row.pnl_usd !== null && <p class="book-entry">Spread P&amp;L <strong>{comparisonPnl(row.pnl_usd)}</strong> · Cumulative {comparisonPnl(row.cumulative_pnl_usd)} · Drawdown {cash(row.drawdown_usd)}</p>}
    </div>
  </details>;
}

export default function GasolineForward({initial}: {initial: ForwardRecord | null}) {
  const [feed, setFeed] = useState(initial);
  const [state, setState] = useState<'launch' | 'live' | 'failed'>('launch');
  useEffect(() => {
    let active = true;
    let busy = false;
    let latest = initial;
    async function refresh() {
      if (!active || busy || document.hidden) return;
      busy = true;
      try {
        const response = await fetch(gasolineForwardUrl, {cache: 'no-store', credentials: 'omit', redirect: 'error', headers: {Accept: 'application/json'}, signal: AbortSignal.timeout(25000)});
        if (!response.ok) throw new Error('Forward record unavailable');
        const record: ForwardRecord = await response.json();
        acceptForward(latest, record);
        if (active) { latest = record; setFeed(record); setState('live'); renderMetrics('gasoline', gasolineMetrics(record)); }
      } catch {
        if (active) {
          setState('failed');
          const date = document.querySelector('[data-research-method="gasoline"] [data-metric="asOf"]');
          if (date) date.textContent = 'Live update unavailable · showing last verified record';
        }
      } finally { busy = false; }
    }
    void refresh();
    const interval = window.setInterval(refresh, 60_000);
    window.addEventListener('pageshow', refresh);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      active = false;
      window.clearInterval(interval);
      window.removeEventListener('pageshow', refresh);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [initial]);
  const rows = [...(feed?.releases ?? [])].sort((a,b) => b.release_date.localeCompare(a.release_date));
  const first = 'First scheduled release '+day(firstGasolineRelease)+'.';
  const noFills = feed ? feed.eligible_count-feed.settled_count : 0;
  return <section id="gasoline-forward" aria-labelledby="gasoline-forward-heading">
    <div class="section-line"><h3 id="gasoline-forward-heading">Forward paper test</h3><a class="arrow-link" href={gasolineForwardUrl}>Public ledger</a></div>
    <p class="context">Record the Trading Economics analyst consensus before the EIA release. Wait 15 minutes after observing the EIA figure, take one gasoline contract against one WTI contract and hold for 60 minutes from entry. Trading costs are zero. The ledger records dollars per spread. Trade, leg and cumulative percentages use {comparisonCapitalLabel} of reference capital for comparison. The review comes after {eligibleTarget} eligible releases.</p>
    <dl class="metrics forward-metrics">
      <div><dt>Eligible releases</dt><dd>{feed ? feed.eligible_count+' / '+eligibleTarget : 'Pending'}</dd></div>
      <div><dt>Closed spreads</dt><dd>{feed?.settled_count ?? 'Pending'}</dd></div>
      <div><dt>Cumulative P&amp;L</dt><dd>{comparisonPnl(feed?.cumulative_pnl_usd)}</dd></div>
      <div><dt>Drawdown from peak</dt><dd>{cash(feed?.drawdown_usd)}</dd></div>
      <div><dt>Max drawdown</dt><dd>{cash(feed?.max_drawdown_usd)}</dd></div>
    </dl>
    <p class="paper-status">{feed?.review_status === 'ready_for_review' ? 'The 20-release sample is ready for review.' :
      feed?.review_status === 'awaiting_outcomes' ? 'All 20 signals are recorded. The review is awaiting final outcomes.' :
      feed?.review_status === 'incomplete_outcomes' ? 'All 20 signals are recorded. Missing fills leave the sample incomplete.' :
      rows.length === 0 ? first : feed?.settled_count === 0 ? 'Performance begins when both legs have an entry and an exit.' : 'P&L and drawdown use closed spreads.'}
      {noFills > 0 && (feed?.settled_count ?? 0) > 0 && <> {noFills} eligible {noFills === 1 ? 'release has' : 'releases have'} no settled P&amp;L.</>}</p>
    <p class="subtext" role="status">{state === 'failed' ? feed ? 'Live ledger unavailable. Showing the last verified snapshot. ' : 'Live ledger unavailable. ' : state === 'launch' && feed ? 'Launch snapshot. ' : ''}
      {feed ? <>Rule frozen {stamp(feed.frozen_at_utc)}.</> : 'The public ledger carries the latest release record.'}</p>
    {rows.length > 0 && <div class="sessions" aria-label="Forward release history">{rows.map(row => <Release key={row.release_date} row={row}/>)}</div>}
  </section>;
}
