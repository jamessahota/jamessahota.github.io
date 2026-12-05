import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import {cushingReader, gasMetrics, gasolineMetrics, reverseMetrics} from '../src/lib/research-overview.ts';
import {reconcileFillPrices,fillLabel} from '../src/lib/reverse-fill-prices.ts';

const local = path => JSON.parse(readFileSync(new URL(path,import.meta.url)));
const feed = local('../public/data/reverse-carry/track-record.json');
const fills = local('../public/data/reverse-carry/fill-prices.json');

test('sealed price snapshot covers both books and rejects a changed price or a mismatched session',()=>{
  const prices=reconcileFillPrices(feed,fills);
  assert.equal(fillLabel('RBF27',prices.get('2026-11-30').RBF27),'Settlement price $2.4172 / gallon');
  for (const corrupt of [r=>r.sessions[1].prices.RBF27='0',r=>r.sessions[1].event_sha256='0'.repeat(64),
      r=>delete r.sessions[1].prices.NGF27,r=>r.sessions[1].prices.CLF27='80.00']) {
    const copy=structuredClone(fills); corrupt(copy); assert.throws(()=>reconcileFillPrices(feed,copy,fills));
  }
  assert.match(reverseMetrics({...feed,sessions:feed.sessions.slice(0,2)}).activity,/^0 P&L sessions/);
  assert.equal(reverseMetrics({...feed,sessions:feed.sessions.slice(0,2)}).pnl,'Pending');
  assert.equal(gasMetrics({sessions:[]}).pnl,'Pending');
});

test('only settled, matched Cushing forward trades contribute to the original-rule curve',async()=>{
  const template=local('../src/data/cushing-replay-2026-11-25.json');
  const dec='2026-12-09', other='2026-12-16';
  const trade={...template,release_date:dec,kind:'forward',entry_at:dec+'T15:35:00Z',exit_at:dec+'T16:30:00Z'};
  const verified=day=>({release_date:day,captured_at:day+'T15:31:00Z',settled_at:day===dec?day+'T19:30:00Z':null,
    state:day===dec?'settled':'captured',original:'long_near_short_next',reversed:'short_near_long_next'});
  const audit=cushingReader(async url=>{
    if(url.endsWith('/releases'))return Response.json({release_dates:['2026-11-25',dec,other]});
    if(url.includes('/status/'))return Response.json(verified(url.split('/').at(-1)));
    assert.ok(url.endsWith('/trades/'+dec)); return Response.json(trade);
  });
  const first=await audit();
  assert.deepEqual(first,await audit());
  assert.equal(first.activity,'1 closed · 2 directional signals');assert.equal(first.pnl,'$30.00 (0.003%)');
  assert.equal(first.worst,'$0.00');
});

test('overview cumulative percentages use each strategy’s own return basis and keep unmeasured results pending',()=>{
  const fraction = v => new Intl.NumberFormat('en-US',{style:'percent',minimumFractionDigits:2}).format(v);
  const latest = feed.sessions.at(-1).books.with_wti;
  assert.ok(reverseMetrics(feed).pnl.endsWith('('+fraction(Number(latest.cumulative_pnl_usd)/Number(feed.reference_capital_usd))+')'));
  assert.equal(gasMetrics({sessions:[{positions:{},cumulative_pnl_usd:'-550',cumulative_return_pct:'-0.055',session:'2026-12-08'}]}).pnl,'-$550.00 (-0.06%)');
  assert.equal(gasolineMetrics({releases:[],cumulative_pnl_usd:null}).pnl,'Pending');
});
