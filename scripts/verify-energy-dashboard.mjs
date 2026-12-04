// Read-only verification of the public gasoline forward ledger and its deployed dashboard.
// node scripts/verify-energy-dashboard.mjs readiness|pre|evening|followup YYYY-MM-DD
import { pathToFileURL } from 'node:url';
import { gasolineForwardUrl, gasolineRuleSha, validateForward } from '../src/lib/gasoline-forward.ts';

const dashboard = 'https://jsahota.com/projects/ai-commodities-research/reverse-carry/';
const minute = 60_000;
const day = 24 * 60 * minute;
const phases = ['readiness', 'pre', 'evening', 'followup'];
const checksum = /^[a-f\d]{64}$/;
const survey = 'https://tradingeconomics.com/united-states/gasoline-stocks-change';

function requireCondition(condition, reason) {
  if (!condition) throw new Error(reason);
}

function utc(value, label) {
  requireCondition(typeof value === 'string' && value.endsWith('Z') && Number.isFinite(Date.parse(value)), label);
  return Date.parse(value);
}

function expectedWeek(date) {
  const release = new Date(date + 'T00:00:00Z');
  const daysAfterFriday = (release.getUTCDay() + 2) % 7 || 7;
  return new Date(release.getTime() - daysAfterFriday * day).toISOString().slice(0, 10);
}

function verifySource(row, field, releaseTime, now) {
  const fact = row[field];
  requireCondition(fact, 'missing_' + field);
  requireCondition(fact.release_date === row.release_date && fact.week_ending === expectedWeek(row.release_date),
    field + '_wrong_reporting_week');
  requireCondition(checksum.test(fact.source_sha256) && checksum.test(fact.record_sha256) &&
    Number.isSafeInteger(fact[field + '_change_thousand_bbl']), field + '_invalid_evidence');
  const observed = utc(fact.observed_at_utc, field + '_observation_time_missing');
  const recorded = utc(fact.recorded_at_utc, field + '_receipt_time_missing');
  requireCondition(observed <= recorded && recorded <= now, field + '_receipt_time_invalid');
  if (field === 'forecast') {
    requireCondition(fact.source_url === survey && /^tradingeconomics:calendar:\d+$/.test(fact.source_id),
      'forecast_provider_mismatch');
    const published = utc(fact.published_at_utc, 'forecast_publication_time_missing');
    requireCondition(published <= observed && recorded < releaseTime, 'forecast_late');
  } else {
    const source = ['psw01.2.xlsx', 'table1.csv'].find(file => fact.source_url === 'https://ir.eia.gov/wpsr/' + file);
    requireCondition(source && fact.source_id === 'eia:wpsr:' + row.release_date + ':' + source, 'actual_provider_mismatch');
    requireCondition(observed >= releaseTime && recorded < releaseTime + 15 * minute, 'actual_outside_capture_window');
  }
  return recorded;
}

function scaled(value, decimals) {
  const parts = typeof value === 'string' && /^(-?)(\d+)(?:\.(\d+))?$/.exec(value);
  requireCondition(parts && (parts[3]?.length ?? 0) <= decimals, 'invalid_price_or_cash_precision');
  return BigInt(parts[1] + parts[2] + (parts[3] ?? '').padEnd(decimals, '0'));
}

function verifyMark(fill, target, now, phase) {
  const traded = utc(fill.window_start_utc, phase + '_minute_missing');
  const recorded = utc(fill.recorded_at_utc, phase + '_receipt_missing');
  requireCondition((traded === target || traded === target + minute) && traded + minute <= recorded && recorded <= now,
    phase + '_fill_time_invalid');
  for (const [root, digits] of [['RB', 4], ['CL', 2]]) {
    const leg = fill[root];
    requireCondition(leg && checksum.test(leg.source_sha256) && Number.isSafeInteger(leg.volume) && leg.volume > 0 &&
      Number.isSafeInteger(leg.transactions) && leg.transactions > 0, phase + '_missing_print_' + root);
    scaled(leg.open, digits);
  }
  return traded;
}

function pending(target, now, phase) {
  requireCondition(now < target + day, phase + '_overdue_after_24h');
  return (now < target + (8 * 60 + 2) * minute ? 'awaiting_' : 'delayed_') + phase;
}

export function auditLedger(record, date, phase, now = Date.now()) {
  requireCondition(phases.includes(phase), 'unknown_phase');
  requireCondition(/^\d{4}-\d{2}-\d{2}$/.test(date), 'invalid_release_date');
  const row = record.releases?.find(item => item.release_date === date);
  requireCondition(row, 'missing_dated_release');
  const scheduled = utc(row.scheduled_at_utc, 'scheduled_time_missing');
  requireCondition(row.scheduled_at_utc.startsWith(date + 'T') && (date !== '2026-12-09' ||
    scheduled === Date.parse('2026-12-09T15:30:00Z')), 'scheduled_release_mismatch');
  if (row.forecast) verifySource(row, 'forecast', scheduled, now);
  if (row.actual) verifySource(row, 'actual', scheduled, now);
  validateForward(record, gasolineRuleSha);
  requireCondition(record.rule_id === 'gasoline-wti-eia-delay15-hold60-forward-v1', 'frozen_rule_mismatch');
  if (phase === 'readiness' || phase === 'pre') {
    requireCondition(now < scheduled, 'prerelease_check_ran_after_publication');
    requireCondition(row.status === (row.forecast ? 'forecast_recorded' : 'awaiting_forecast') &&
      !row.actual && !row.signal && !row.eligible && !row.entry && !row.exit, 'unexpected_prerelease_state');
    if (phase === 'pre') requireCondition(row.forecast, 'consensus_not_yet_recorded');
    return row.forecast ? 'pre_release_consensus_verified' : 'ready_awaiting_consensus';
  }
  requireCondition(now >= scheduled + 15 * minute, 'capture_window_still_open');
  requireCondition(row.status !== 'skipped', 'skipped_' + row.reason);
  requireCondition(row.forecast, 'forecast_missing_after_release');
  requireCondition(row.actual, 'actual_missing_after_release');
  const surprise = row.actual.actual_change_thousand_bbl - row.forecast.forecast_change_thousand_bbl;
  const expected = surprise === 0 ? 'flat' : surprise < 0 ? 'long_crack' : 'short_crack';
  requireCondition(row.signal === expected, 'signal_does_not_match_inventory_surprise');
  const signalTime = utc(row.signal_recorded_at_utc, 'signal_time_missing');
  requireCondition(signalTime >= Date.parse(row.actual.recorded_at_utc) && signalTime < scheduled + 15 * minute &&
    signalTime <= now, 'signal_outside_capture_window');
  if (row.signal === 'flat') {
    requireCondition(row.status === 'flat' && !row.eligible && !row.entry && !row.exit, 'invalid_flat_release');
    return 'flat_verified';
  }
  requireCondition(row.eligible && ['signal_recorded', 'entered', 'settled', 'missing_entry', 'missing_exit'].includes(row.status),
    'eligible_status_mismatch');
  const {RB, CL} = row.contracts ?? {};
  requireCondition(/^RB[FGHJKMNQUVXZ]\d{1,4}$/.test(RB?.ticker) && /^CL[FGHJKMNQUVXZ]\d{1,4}$/.test(CL?.ticker) &&
    RB.ticker.slice(2) === CL.ticker.slice(2) && RB.delivery_month === CL.delivery_month &&
    [RB, CL].every(c => c.reference_as_of === date && checksum.test(c.source_sha256)), 'named_pair_unverified');

  const entryTarget = (Math.floor((Date.parse(row.actual.observed_at_utc) + 15 * minute + 1000) / minute) + 1) * minute;
  requireCondition(utc(row.entry_target_utc, 'missing_entry_target') === entryTarget && signalTime < entryTarget,
    'entry_target_not_after_signal');
  if (row.status === 'missing_entry' || row.status === 'missing_exit') throw new Error(row.status + '_' + row.reason);
  if (!row.entry) {
    requireCondition(row.status === 'signal_recorded' && !row.exit && !row.exit_target_utc, 'entry_missing_from_reported_fill');
    return pending(entryTarget, now, 'entry');
  }
  const entered = verifyMark(row.entry, entryTarget, now, 'entry');
  const exitTarget = entered + 60 * minute;
  requireCondition(utc(row.exit_target_utc, 'missing_exit_target') === exitTarget, 'exit_target_not_one_hour_after_entry');
  if (!row.exit) {
    requireCondition(row.status === 'entered', 'exit_missing_from_reported_fill');
    return pending(exitTarget, now, 'exit');
  }
  requireCondition(row.status === 'settled', 'closed_spread_status_mismatch');
  verifyMark(row.exit, exitTarget, now, 'exit');
  const sign = expected === 'long_crack' ? 1n : -1n;
  const gas = sign * 420n * (scaled(row.exit.RB.open, 4) - scaled(row.entry.RB.open, 4));
  const crude = -sign * 1000n * (scaled(row.exit.CL.open, 2) - scaled(row.entry.CL.open, 2));
  requireCondition(scaled(row.gasoline_pnl_usd, 2) === gas && scaled(row.wti_pnl_usd, 2) === crude &&
    scaled(row.pnl_usd, 2) === gas + crude, 'named_leg_pnl_mismatch');
  return 'settled_verified';
}

async function readPublic(url, type, fetcher) {
  const response = await fetcher(url, {credentials: 'omit', redirect: 'error', cache: 'no-store',
    headers: {Accept: type === 'javascript' ? 'text/javascript, application/javascript' : type, Origin: new URL(dashboard).origin}, signal: AbortSignal.timeout(25_000)});
  requireCondition(response.ok && response.headers.get('content-type')?.includes(type), 'unavailable_' + url);
  if (url === gasolineForwardUrl) {
    const allowed = response.headers.get('access-control-allow-origin');
    requireCondition(allowed === '*' || allowed === new URL(dashboard).origin, 'public_ledger_cors_unavailable');
  }
  const maxBytes = 2_000_000;
  const parts = [];
  let size = 0;
  for await (const part of response.body) {
    size += part.length;
    requireCondition(size <= maxBytes, 'oversize_public_response');
    parts.push(part);
  }
  return Buffer.concat(parts).toString('utf8');
}

export async function verifyDashboard(date, phase, now = Date.now(), fetcher = fetch) {
  const html = await readPublic(dashboard, 'text/html', fetcher);
  for (const id of ['research-overview', 'gasoline-inventory', 'gasoline-forward']) {
    requireCondition(html.includes('id="' + id + '"'), 'missing_dashboard_section_' + id);
  }
  const lead = [...html.matchAll(/<article\b[^>]*>/g)].some(tag =>
    tag[0].includes('data-research-method="gasoline"') && tag[0].includes('data-forward-ledger="' + gasolineForwardUrl + '"'));
  requireCondition(lead && html.includes('href="' + gasolineForwardUrl + '"'),
    'dashboard_ledger_link_missing');
  const component = html.match(/<astro-island\b[^>]*\bcomponent-url="(\/_astro\/GasolineForward\.[\w-]+\.js)"[^>]*>/);
  requireCondition(component && /\bclient="(?:load|idle|visible|only|media)"/.test(component[0]), 'gasoline_live_component_missing');
  const js = await readPublic(new URL(component[1], dashboard).href, 'javascript', fetcher);
  requireCondition(js.includes('fetch('), 'gasoline_live_request_missing');
  if (!js.includes(gasolineForwardUrl)) {
    // A shared validator or endpoint constant can be split into an Astro asset.
    const deps = [...new Set([...js.matchAll(/\bfrom\s*["'](\.\/[\w.-]+\.js)["']/g)].map(m => m[1]))];
    requireCondition(deps.length > 0 && deps.length <= 20, 'gasoline_endpoint_disconnected');
    const imported = await Promise.all(deps.map(path => readPublic(new URL(path, new URL(component[1], dashboard)).href, 'javascript', fetcher)));
    requireCondition(imported.some(asset => asset.includes(gasolineForwardUrl)), 'gasoline_endpoint_disconnected');
  }
  const record = JSON.parse(await readPublic(gasolineForwardUrl, 'application/json', fetcher));
  const status = auditLedger(record, date, phase, now);
  return {date, phase, status, eligible:record.eligible_count, settled:record.settled_count, dashboard, ledger:gasolineForwardUrl};
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [phase, date] = process.argv.slice(2);
  if (!phases.includes(phase) || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    console.error('Usage: node scripts/verify-energy-dashboard.mjs readiness|pre|evening|followup YYYY-MM-DD');
    process.exitCode = 2;
  } else {
    try { console.log(JSON.stringify(await verifyDashboard(date, phase))); }
    catch (error) {
      console.error(JSON.stringify({date, phase, status:'unverified', reason:error.message, dashboard}));
      process.exitCode = 1;
    }
  }
}
