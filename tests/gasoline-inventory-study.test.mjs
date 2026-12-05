import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
const ledger = JSON.parse(readFileSync(new URL('../public/data/gasoline-inventory/study.json',import.meta.url)));
const cents = dollars => Math.round(Number(dollars) * 100);
test('gasoline release study reconciles paper fills, timestamps, direction and coverage', () => {
  const rows = ledger.events;
  assert.equal(new Set(rows.map(row=>row.release_date)).size, rows.length);
  assert.equal(rows.length,ledger.summary.release_count);
  assert.equal(rows.filter(r=>r.survey).length,ledger.summary.survey_count);
  assert.equal(rows.filter(r=>r.receipt).length,ledger.summary.timed_signal_count);
  const trades=rows.filter(r=>r.paper_trade);
  assert.equal(trades.length,ledger.summary.paper_count);
  let total=0, wins=0, losses=0;
  for (const r of trades) {
    assert.ok(Date.parse(r.survey.published_at_utc) < Date.parse(r.receipt.observed_by_utc));
    if (r.scheduled_release_at_utc) assert.ok(Date.parse(r.survey.published_at_utc)<Date.parse(r.scheduled_release_at_utc));
    const surprise=r.actual_change_thousand_bbl-r.survey.forecast_change_thousand_bbl;
    assert.equal(surprise,r.surprise_thousand_bbl);
    const direction=-Math.sign(surprise);
    const {entry,exit}=r.paper_trade;
    const eligibleMinute = Math.floor((Date.parse(r.receipt.observed_by_utc)+1000)/60000)*60000 + 60000;
    assert.ok([0,60000].includes(Date.parse(entry.window_start_utc)-eligibleMinute));
    assert.ok([3600000,3660000].includes(Date.parse(exit.window_start_utc)-Date.parse(entry.window_start_utc)));
    const gasoline=direction*cents(42000*(+exit.RB.open-entry.RB.open));
    const crude=-direction*cents(1000*(+exit.CL.open-entry.CL.open));
    assert.equal(cents(r.paper_trade.gasoline_pnl_usd),gasoline);
    assert.equal(cents(r.paper_trade.wti_pnl_usd),crude);
    assert.equal(cents(r.paper_trade.pnl_usd),gasoline+crude);
    total+=gasoline+crude;
    wins+=gasoline+crude>0;
    losses+=gasoline+crude<0;
  }
  assert.equal(total,cents(ledger.summary.paper_sum_usd));
  assert.equal(wins,ledger.summary.wins);
  assert.equal(losses,ledger.summary.losses);
  const direct=trades.filter(r=>r.exchange_spread?.status==='measured');
  assert.equal(direct.length,ledger.summary.exchange_spread_comparison.count);
  if (direct.length) {
    const cash=direct.reduce((sum,r)=>{
      const m=r.exchange_spread;
      const direction=-Math.sign(r.surprise_thousand_bbl);
      const pnl=direction*cents(1000*(m.exit.open-m.entry.open));
      assert.equal(cents(m.pnl_usd),pnl);
      assert.ok(m.entry.volume>0 && m.exit.volume>0);
      return sum+pnl;
    },0);
    assert.equal(cash,cents(ledger.summary.exchange_spread_comparison.spread_pnl_usd));
    assert.equal(direct.reduce((sum,r)=>sum+cents(r.paper_trade.pnl_usd),0),cents(ledger.summary.exchange_spread_comparison.leg_pnl_usd));
  }
  assert.equal(ledger.fees_usd,'0');
  assert.equal(ledger.commission_usd,'0');
  assert.equal(ledger.modeled_slippage_usd,'0');
});

test('dashboard pairs each historical leg and spread result with its reference percentage',()=>{
  const page=readFileSync(new URL('../dist/projects/ai-commodities-research/reverse-carry/index.html', import.meta.url),'utf8');
  const table=page.split('aria-label="Gasoline and WTI paper trades"')[1].split('</tbody>')[0];
  const rows=table.split(/<tbody[^>]*>/)[1].match(/<tr[^>]*>[\s\S]*?<\/tr>/g);
  const trades=ledger.events.filter(event=>event.paper_trade).reverse();
  assert.equal(rows.length,trades.length);
  for(const [i, row] of rows.entries()){
    const values=[...row.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].slice(-3).map(m=>m[1]);
    const trade=trades[i].paper_trade;
    for(const [j,field] of ['gasoline_pnl_usd','wti_pnl_usd','pnl_usd'].entries()){
      const ratio=Number(trade[field])/1_000_000;
      const pct=new Intl.NumberFormat('en-US',{style:'percent',minimumFractionDigits:2,maximumFractionDigits:Math.abs(ratio)<0.0001?6:2}).format(ratio);
      assert.ok(values[j].includes('('+pct+')'),trades[i].release_date+' '+field);
    }
  }
});
