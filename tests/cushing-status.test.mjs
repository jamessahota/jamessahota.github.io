import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { currentRelease, fetchStatus, pendingLabel, stateLabel, validateStatus } from '../src/lib/cushing-status.ts';

const day = '2026-12-09';
const captured = {release_date:day,state:'captured',captured_at:'2026-12-09T15:31:02.123Z',settled_at:null,
  original:'long_near_short_next', reversed:'short_near_long_next'};
const terminal = {...captured,state:'settled',settled_at:'2026-12-10T01:00:00Z'};

test('public status chooses the current Chicago release through weekend and handles daylight saving',()=>{
  assert.equal(currentRelease(new Date('2026-12-02T10:00:00Z')),day);
  assert.equal(currentRelease(new Date('2026-12-15T22:00:00Z')),day);
  assert.equal(currentRelease(new Date('2026-12-16T10:00:00Z')),'2026-12-16');
  assert.equal(pendingLabel(day,new Date('2026-12-09T15:29:59Z')),'Awaiting scheduled EIA release');
  assert.equal(pendingLabel(day,new Date('2026-12-09T15:34:01Z')),'Awaiting a verified capture');
  assert.equal(pendingLabel(day,new Date('2026-12-09T15:35:00Z')),'Verified status unavailable');
  assert.equal(pendingLabel('2027-07-07',new Date('2027-07-07T14:30:00Z')),'Awaiting a verified capture');
});

test('only verified, timely public fields enter the panel',()=>{
  assert.deepEqual(validateStatus({...captured,raw_private_marker:'never render'},day),captured);
  assert.equal(stateLabel(validateStatus(terminal,day)),'Paper trade settled');
  assert.equal(stateLabel(validateStatus({...terminal,state:'no_result'},day)),'No verified result');
  assert.equal(stateLabel(validateStatus({...terminal,state:'skipped',original:'flat',reversed:'flat'},day)),'Skipped · no modeled trade');
  for(const invalid of [{...captured,release_date:'2026-12-16'}, {...captured,captured_at:'2026-12-09T15:35:00Z'},
      {...captured,settled_at:'2026-12-09T15:34:00Z'}, {...terminal,settled_at:null},
      {...captured,reversed:captured.original},{...terminal,state:'skipped'},{...terminal,original:'flat',reversed:'flat'}])
    assert.throws(()=>validateStatus(invalid,day));
});

test('remote lookup omits credentials and distinguishes an absent record from a service failure',async()=>{
  const result=await fetchStatus(day,async(url,options)=>{
    assert.equal(url,'https://cushing-paper-status.satohj412.chatgpt.site/v1/status/2026-12-09');
    assert.equal(options.credentials,'omit');
    assert.equal(options.redirect,'error');
    assert.equal(options.cache,'no-store');
    assert.equal(options.referrerPolicy,'no-referrer');
    assert.ok(!options.headers);
    return Response.json(captured);
  });
  assert.deepEqual(result,captured);
  assert.equal(await fetchStatus(day,async()=>new Response(null,{status:404})),null);
  await assert.rejects(fetchStatus(day,async()=>new Response(null,{status:503})));
  await assert.rejects(fetchStatus(day,async()=>new Response('sign in',{headers:{'content-type':'text/html'}})));
  const url=new URL('../dist/projects/ai-commodities-research/cushing-results/index.html',import.meta.url);
  assert.match(readFileSync(url,'utf8'),/data-cushing-live/);
});
