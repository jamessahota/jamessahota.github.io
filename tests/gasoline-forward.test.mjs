import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { acceptForward, gasolineRuleSha, validateForward } from '../src/lib/gasoline-forward.ts';

const launch = JSON.parse(readFileSync(new URL('../public/data/gasoline-inventory/forward-launch.json', import.meta.url)));

test('the signed-out dashboard publishes the prospective launch separately from historical P&L', () => {
  if (launch) {
    validateForward(launch, gasolineRuleSha);
    assert.equal(launch.settled_count, 0);
    assert.equal(launch.eligible_count, 0);
    assert.equal(launch.cumulative_pnl_usd, null);
  }
  const html = readFileSync(new URL('../dist/projects/ai-commodities-research/reverse-carry/index.html', import.meta.url), 'utf8');
  const panel = html.slice(html.indexOf('id="gasoline-forward"'), html.indexOf('class="history-heading'));
  for (const label of ['Forward paper test', 'Public ledger', '15 minutes', '60 minutes', 'Eligible releases', 'Closed spreads', 'Pending', 'Max drawdown']) {
    assert.ok(panel.includes(label), label);
  }
  assert.ok(html.indexOf('Historical study') > html.indexOf('id="gasoline-forward"'));
});

test('the feed preserves pending results and rejects fills with conflicting leg P&L, late forecasts and historical entries', () => {
  const date = '2026-12-09';
  const at = time => date+'T'+time+':00Z';
  const row = {
    release_date: date, scheduled_at_utc: at('15:30'), status: 'settled', reason: null,
    forecast: {forecast_change_thousand_bbl: 100, published_at_utc: at('13:10'), observed_at_utc: at('14:30'), source_url: 'https://example.org/forecast'},
    actual: {actual_change_thousand_bbl: -400, observed_at_utc: at('15:30'), source_url: 'https://example.org/report'},
    signal: 'long_crack', eligible: true, signal_recorded_at_utc: at('15:30'), entry_target_utc: at('15:46'), exit_target_utc: at('16:46'),
    contracts: {RB: {ticker: 'RBF27'}, CL: {ticker: 'CLF27'}},
    entry: {window_start_utc: at('15:46'), RB:{open:'2.3000'}, CL:{open:'79.11'}},
    exit: {window_start_utc: at('16:46'), RB:{open:'2.3001'}, CL:{open:'79.21'}},
    gasoline_pnl_usd: '4.20', wti_pnl_usd: '-100.00', pnl_usd: '-95.80', cumulative_pnl_usd:'-95.80', drawdown_usd: '-95.80',
  };
  const feed = {schema:'gasoline-inventory-forward-v1', rule_sha256:gasolineRuleSha, frozen_at_utc: '2026-12-03T18:00:00Z', first_release_date:date,
    target_eligible:20, review_status:'collecting', transaction_cost_usd:'0.00',
    eligible_count:1, settled_count:1, cumulative_pnl_usd:row.pnl_usd, drawdown_usd:row.pnl_usd, max_drawdown_usd:row.pnl_usd, releases:[row]};
  validateForward(feed, gasolineRuleSha);
  acceptForward(feed, structuredClone(feed));
  const changed = structuredClone(feed);
  changed.releases[0].forecast.forecast_change_thousand_bbl = 110;
  assert.throws(() => acceptForward(feed, changed));
  validateForward({...feed, eligible_count:0, settled_count:0, releases:[], cumulative_pnl_usd:null, drawdown_usd:null, max_drawdown_usd:null}, gasolineRuleSha);
  for (const edit of [
    r => { r.rule_sha256 = 'b'.repeat(64); },
    r => { r.releases[0].forecast.observed_at_utc = at('15:30'); },
    r => { r.releases[0].forecast.source_url = 'javascript:alert(1)'; },
    r => { r.releases[0].release_date = '2026-12-02'; },
    r => { r.releases[0].gasoline_pnl_usd = '42.00'; },
    r => { r.releases[0].status = 'entered'; r.settled_count = 0; },
  ]) {
    const bad = structuredClone(feed);
    edit(bad);
    assert.throws(() => validateForward(bad, gasolineRuleSha));
  }
});
