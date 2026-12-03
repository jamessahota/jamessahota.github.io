import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readFileSync} from 'node:fs';
import {acceptGasFeed, sharedWindow, validateGasFeed} from '../src/lib/gas-spread.ts';

function entry(day,next,identifier) {
  return {session:day,source_event_sha256:identifier.repeat(64),settlement_at_utc:day+'T19:30:00Z',
    signal:{status:'recorded',recorded_at_utc:day+'T20:30:00Z',for_session:next,deadline_utc:next+'T19:28:00Z',near:'NGF27',deferred:'NGG27',
      target_contracts:-2,entry_premium_pct:'7.5',reason:'hold',premium_pct:'7.5',seasonal_low_pct:'0',seasonal_high_pct:'4',seasonal_median_pct:'2'},
    positions:{},trades:[],performance_started:false,equity_usd:'1000000',peak_equity_usd:'1000000',
    daily_return_pct:null,cumulative_return_pct:null,daily_pnl_usd:null,cumulative_pnl_usd:null,drawdown_pct:null,max_drawdown_pct:null};
}
function sample() {
  const first=entry('2026-12-04','2026-12-07','a'), second=entry('2026-12-07','2026-12-08','b'), third=entry('2026-12-08','2026-12-09','c');
  first.signal.reason='enter_short_january';
  second.positions = {NGF27:-2,NGG27:2};
  second.trades = Object.entries(second.positions).map(([ticker,q])=>({ticker,signed_quantity:q,settlement_price:'3.105',filled_at_utc:second.settlement_at_utc,signal_recorded_at_utc:first.signal.recorded_at_utc}));
  Object.assign(third,{positions:{...second.positions},performance_started:true,daily_pnl_usd:'-250',cumulative_pnl_usd:'-250',
    equity_usd:'999750',daily_return_pct:'-0.025',cumulative_return_pct:'-0.025',drawdown_pct:'-0.025',max_drawdown_pct:'-0.025'});
  return {schema:'gas-spread-public-v1',rule_id:'henry-hub-seasonal-spread-v1',rule_sha256:'f1b2d5c9e7154fed2b459f19f4f3981c239255888066ba4f3c0e39987d4a3595',frozen_at_utc:'2026-12-03T21:44:00Z',
    first_signal_session:first.session,transaction_cost_usd:'0',reference_capital_usd:'1000000',as_of_session:third.session,sessions:[first,second,third]};
}
test('frozen gas launch, signal, fill and first marked result stay distinct',()=>{
  const f=sample(); validateGasFeed(f);
  const launch={...f,as_of_session:null,sessions:[]};
  assert.equal(acceptGasFeed(null,launch),true);
  assert.equal(acceptGasFeed(launch,f),true);
  assert.equal(acceptGasFeed(f,structuredClone(f)),false);
  for (const edit of [f=>f.sessions[0].daily_pnl_usd='0',f=>f.sessions[1].trades[0].signal_recorded_at_utc=f.sessions[1].settlement_at_utc,
    f=>f.sessions[2].daily_return_pct='1',f=>f.sessions[2].drawdown_pct='0',f=>f.sessions[2].positions.NGF27=4]) {
    const bad=structuredClone(f);edit(bad);assert.throws(()=>validateGasFeed(bad));
  }
  const changed=structuredClone(f);changed.sessions[1].trades[0].settlement_price='3.04';assert.throws(()=>acceptGasFeed(f,changed));
});
test('fresh comparison anchors at Dec 3, resets the peak and stops at the shared settlement',()=>{
  const g=sample();
  const rc={sessions:['2026-12-02','2026-12-03',...g.sessions.map(s=>s.session)].map((session,i)=>({
    session,event_sha256:i<2?'0'.repeat(64):g.sessions[i-2].source_event_sha256,books:{with_wti:{equity_usd:['1020','800','880','836','800'][i]}},
  }))};
  const window=sharedWindow({...rc,sessions:rc.sessions.slice(0,-1)},g);
  assert.equal(window.through,'2026-12-07'); assert.equal(window.reversePnl,36);
  assert.ok(Math.abs(window.reverseReturn-4.5)<1e-8); assert.ok(Math.abs(window.reverseWorst+5)<1e-8);
  assert.equal(window.gas.performance_started,false);
  assert.equal(sharedWindow(rc,{...g,sessions:[]}),null);
  const conflict=structuredClone(rc);conflict.sessions[2].event_sha256='d'.repeat(64);assert.throws(()=>sharedWindow(conflict,g));
});
test('both daily methods have signed-out sections and a separate benchmark toggle',()=>{
  const html=readFileSync(new URL('../dist/projects/ai-commodities-research/reverse-carry/index.html',import.meta.url),'utf8');
  for(const text of ['Fresh-data comparison','Seasonal gas spread','Reverse-carry benchmark','December 4','gas-spread/track-record.json','compare-without-wti'])assert.ok(html.includes(text),text);
});
