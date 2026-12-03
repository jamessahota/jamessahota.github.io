import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {validateRecord,verifiedAppend,readFeed} from '../src/lib/reverse-carry-feed.ts';

const record=JSON.parse(readFileSync(new URL('../public/data/reverse-carry/track-record.json',import.meta.url)));
function prefix(n) {
  const sessions=structuredClone(record.sessions.slice(0,n)), last=sessions.at(-1);
  return {...record,sessions,as_of_session:last.session,updated_at_utc:last.processed_at_utc};
}
test('an authenticated public record may only extend the identical settled history',()=>{
  const known=prefix(2);
  validateRecord(known); assert.equal(verifiedAppend(known,record),true);
  assert.equal(verifiedAppend(record,structuredClone(record)),false);
  assert.throws(()=>verifiedAppend(record,known));
  const edited=structuredClone(record); edited.sessions[0].event_sha256='f'.repeat(64);
  assert.throws(()=>verifiedAppend(known,edited));
});
test('the reconciler rejects changed cash, attribution, drawdown, target and fill timing',()=>{
  const known=prefix(3), index=3;
  for(const tamper of [
    s=>s.books.with_wti.daily_pnl_usd='123.45',
    s=>s.books.without_wti.daily_market_pnl_usd.RB='123.45',
    s=>s.books.with_wti.max_drawdown_pct='1',
    s=>s.books.with_wti.trades[0].signal_recorded_at_utc=s.settlement_at_utc,
    s=>s.books.with_wti.trades.pop(),
    s=>s.signal.recorded_at_utc=s.signal.settlement_at_utc,
    s=>s.books.without_wti.positions.CLF27='1',
    s=>s.books.with_wti.private_raw='forbidden'
  ]) {
    const edited=structuredClone(record); tamper(edited.sessions[index]);
    assert.throws(()=>verifiedAppend(known,edited));
  }
});
test('an unavailable response cannot replace the local track record',async()=>{
  await assert.rejects(readFeed('https://example.com/',async()=>new Response('{}',{status:503})));
});
