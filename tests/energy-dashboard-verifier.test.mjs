import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import {gasolineForwardUrl} from '../src/lib/gasoline-forward.ts';
import {auditLedger, verifyDashboard} from '../scripts/verify-energy-dashboard.mjs';

const launch = JSON.parse(readFileSync(new URL('../public/data/gasoline-inventory/forward-launch.json', import.meta.url)));
const date = '2026-12-09';
const at = time => date + 'T' + time + ':00.000Z';
const now = Date.parse('2026-12-10T02:45:00Z');
const hash = 'a'.repeat(64);
const survey = 'https://tradingeconomics.com/united-states/gasoline-stocks-change';

function source(kind, value) {
  const forecast = kind === 'forecast';
  return {release_date:date, week_ending:'2026-12-04', [kind + '_change_thousand_bbl']:value,
    source_id:forecast ? 'tradingeconomics:calendar:397524' : 'eia:wpsr:2026-12-09:psw01.2.xlsx',
    source_url:forecast ? survey : 'https://ir.eia.gov/wpsr/psw01.2.xlsx',
    source_sha256:hash, record_sha256:hash,
    observed_at_utc:at(forecast ? '14:00' : '15:30'), recorded_at_utc:at(forecast ? '14:00' : '15:30'),
    ...(forecast ? {published_at_utc:at('13:56')} : {})};
}

function contract(root) {
  return {ticker:root + 'F7', delivery_month:'2027-01', reference_as_of:date, source_sha256:hash};
}

function fill(time, gas, crude) {
  const leg = open => ({open, volume:6, transactions:4, source_sha256:hash});
  return {window_start_utc:at(time), recorded_at_utc:'2026-12-10T02:30:00Z', RB:leg(gas), CL:leg(crude)};
}

function settled() {
  const book = structuredClone(launch);
  Object.assign(book.releases[0], {status:'settled', eligible:true, signal:'long_crack',
    forecast:source('forecast', 100), actual:source('actual', -400), signal_recorded_at_utc:at('15:31'),
    contracts:{RB:contract('RB'), CL:contract('CL')}, entry_target_utc:at('15:46'), exit_target_utc:at('16:46'),
    entry:fill('15:46', '2.3000', '79.11'), exit:fill('16:46', '2.3001', '79.21'),
    gasoline_pnl_usd:'4.20', wti_pnl_usd:'-100.00', pnl_usd:'-95.80', cumulative_pnl_usd:'-95.80', drawdown_usd:'-95.80'});
  Object.assign(book, {eligible_count:1, settled_count:1, cumulative_pnl_usd:'-95.80', drawdown_usd:'-95.80', max_drawdown_usd:'-95.80'});
  return book;
}

test('readiness accepts the launch while the actionable pre-release check requires a saved dated consensus', () => {
  const book = structuredClone(launch);
  const before = Date.parse(at('15:24'));
  assert.equal(auditLedger(book, date, 'readiness', before), 'ready_awaiting_consensus');
  assert.throws(() => auditLedger(book, date, 'pre', before), /consensus_not_yet_recorded/);
  Object.assign(book.releases[0], {status:'forecast_recorded', forecast:source('forecast', 0)});
  assert.equal(auditLedger(book, date, 'pre', before), 'pre_release_consensus_verified');
  book.releases[0].forecast.week_ending = '2026-11-27';
  assert.throws(() => auditLedger(book, date, 'pre', before), /wrong_reporting_week/);
  book.releases[0].forecast.week_ending = '2026-12-04';
  book.releases[0].forecast.recorded_at_utc = at('15:30');
  assert.throws(() => auditLedger(book, date, 'evening', now), /forecast_late/);
});

test('a genuine flat release succeeds, and a skipped forecast or late actual reports the cause', () => {
  const book = structuredClone(launch);
  Object.assign(book.releases[0], {status:'flat', reason:'actual_equal_to_forecast',
    forecast:source('forecast', 50), actual:source('actual', 50), signal:'flat', signal_recorded_at_utc:at('15:31')});
  assert.equal(auditLedger(book, date, 'evening', now), 'flat_verified');
  book.releases[0].actual.recorded_at_utc = at('15:45');
  assert.throws(() => auditLedger(book, date, 'evening', now), /actual_outside_capture_window/);
  const skipped = structuredClone(launch);
  Object.assign(skipped.releases[0], {status:'skipped', reason:'no_forecast_recorded_before_release'});
  assert.throws(() => auditLedger(skipped, date, 'followup', now), /skipped_no_forecast_recorded_before_release/);
});

test('a settled release checks both named legs and catches cash reassigned between legs', () => {
  const book = settled();
  assert.equal(auditLedger(book, date, 'evening', now), 'settled_verified');
  Object.assign(book.releases[0], {gasoline_pnl_usd:'5.20', wti_pnl_usd:'-101.00'});
  assert.throws(() => auditLedger(book, date, 'evening', now), /named_leg_pnl_mismatch/);
  const other = settled();
  other.releases[0].contracts.RB.ticker = 'RBG7';
  assert.throws(() => auditLedger(other, date, 'evening', now), /named_pair_unverified/);
  const wrongMinute = settled();
  wrongMinute.releases[0].exit.window_start_utc = at('16:50');
  assert.throws(() => auditLedger(wrongMinute, date, 'evening', now), /exit_fill_time_invalid/);
  const wrongDecision = settled();
  wrongDecision.releases[0].signal = 'short_crack';
  assert.throws(() => auditLedger(wrongDecision, date, 'evening', now), /signal_does_not_match/);
});

test('an unresolved fill can wait through the feed delay, fails after 24h, and explicit missing remains distinct', () => {
  const book = settled();
  const row = book.releases[0];
  Object.assign(book, {settled_count:0, cumulative_pnl_usd:null, drawdown_usd:null, max_drawdown_usd:null});
  Object.assign(row, {status:'signal_recorded', entry:null, exit:null, exit_target_utc:null, gasoline_pnl_usd:null,
    wti_pnl_usd:null, pnl_usd:null, cumulative_pnl_usd:null, drawdown_usd:null});
  assert.equal(auditLedger(book, date, 'evening', Date.parse(at('17:00'))), 'awaiting_entry');
  assert.equal(auditLedger(book, date, 'evening', now), 'delayed_entry');
  assert.throws(() => auditLedger(book, date, 'followup', Date.parse('2026-12-10T15:47Z')), /entry_overdue_after_24h/);
  Object.assign(row, {status:'missing_entry', reason:'no_joint_positive_volume_entry_minute'});
  assert.throws(() => auditLedger(book, date, 'followup', now), /missing_entry_no_joint_positive_volume_entry_minute/);
  Object.assign(row, {status:'entered', reason:null, entry:fill('15:46', '2.3000', '79.11'), exit_target_utc:at('16:46')});
  assert.equal(auditLedger(book, date, 'evening', now), 'delayed_exit');
  assert.throws(() => auditLedger(book, date, 'followup', Date.parse('2026-12-10T16:47Z')), /exit_overdue_after_24h/);
});

test('signed-out audit validates dashboard sections, hydrated renderer and public CORS feed', async () => {
  const html = '<article id="research-overview" data-research-method="gasoline" data-forward-ledger="' + gasolineForwardUrl + '"></article><div id="gasoline-inventory"></div>' +
    '<astro-island component-url="/_astro/GasolineForward.example.js" client="load"><section id="gasoline-forward">' +
    '<a href="' + gasolineForwardUrl + '">Public ledger</a></section></astro-island>';
  const script = 'fetch("' + gasolineForwardUrl + '")';
  function mock(page, js, cors='*') {
    return async (url, init) => {
      assert.equal(init.credentials, 'omit');
      assert.equal(init.redirect, 'error');
      if (url === gasolineForwardUrl) return Response.json(launch,{headers:{'Access-Control-Allow-Origin':cors}});
      if (String(url).endsWith('.js')) return new Response(js, {headers:{'Content-Type':'text/javascript'}});
      return new Response(page, {headers:{'Content-Type':'text/html'}});
    };
  }
  const call = f => verifyDashboard(date, 'readiness', Date.parse(at('15:20')), f);
  assert.equal((await call(mock(html, script))).status,'ready_awaiting_consensus');
  await assert.rejects(call(mock(html.replace('gasoline-forward"', 'broken"'), script)), /missing_dashboard_section/);
  await assert.rejects(call(mock(html.replace('client="load"', ''), script)), /live_component_missing/);
  await assert.rejects(call(mock(html, 'fetch("wrong")')), /endpoint_disconnected/);
  await assert.rejects(call(mock(html, script, 'https://example.org')), /cors_unavailable/);
});
