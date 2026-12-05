import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fetchReplay, fetchSettledTrade, replayReasons, tradeCells, validateTrade } from '../src/lib/cushing-trades.ts';

const replay = JSON.parse(readFileSync(new URL('../src/data/cushing-replay-2026-11-25.json', import.meta.url)));
const forwardDay = '2026-12-09';
const forward = {...replay, kind:'forward', release_date:forwardDay,
  entry_at:forwardDay+'T15:35:00.000Z', exit_at:forwardDay+'T16:30:00.000Z'};
const receipt = {release_date:forwardDay, state:'settled', captured_at:forwardDay+'T15:31:00Z',
  settled_at:forwardDay+'T18:30:00Z', original:'long_near_short_next', reversed:'short_near_long_next'};

test('the frozen replay renders all four quotes, three opening positions, exact times and recorded dollars', () => {
  const cells = tradeCells(validateTrade(replay, replay.release_date, 'historical_replay'));
  assert.deepEqual([cells.entry0,cells.exit0,cells.entry1,cells.exit1],['$83.10','$82.94','$81.75','$81.56']);
  assert.deepEqual([cells.original_pnl,cells.reversed_pnl,cells.seeded_random_pnl],['+$30.00','−$30.00','+$30.00']);
  assert.deepEqual([cells.original_near,cells.original_far,cells.reversed_near,cells.reversed_far,cells.seeded_random_near,cells.seeded_random_far],
    ['Long 1','Short 1','Short 1','Long 1','Long 1','Short 1']);
  assert.match(cells.entry_at,/9:35:00 AM CST/);
  assert.match(cells.exit_at,/10:30:00 AM CST/);
  const html = readFileSync(new URL('../dist/projects/ai-commodities-research/cushing-results/index.html',import.meta.url),'utf8');
  assert.doesNotMatch(html,/sign-in required|private trade and P&amp;L ledger|Private settlement and P&amp;L/i);
  const history = html.split('id="cushing-replay-example"').at(-1);
  for (const expected of ['$83.10','$82.94','$81.75','$81.56','+$30.00','−$30.00','+0.003%','−0.003%','Short 1','Long 1', '/v1/trades/2026-11-25']) {
    assert.ok(history.includes(expected),expected);
  }
  for (const details of html.split('data-trade-details').slice(1)) {
    const table = details.split('</table>')[1];
    for (const strategy of ['original', 'reversed', 'seeded_random']) assert.ok(table.includes('data-cell="' + strategy + '_return"'));
  }
  assert.match(html, /down 0.590 million barrels \(2.30%\)/);
  assert.match(html, /down 0.534 million barrels \(2.04%\)/);
  assert.match(html,/id="cushing-cloud-releases"/);
  assert.match(html,/data-trade-details hidden/);
});

test('dated, opposite and reconciled decimal WTI results alone can be displayed',()=>{
  const validated = validateTrade({...forward,private_evidence:'never render'},forwardDay,'forward');
  assert.deepEqual(validated,forward);
  const invalid = [
    {...forward,release_date:'2026-12-16'}, replay, {...forward,entry_at:forwardDay+'T15:38:00Z'},
    {...forward,exit_at:forwardDay+'T16:29:00Z'}, {...forward,legs:[forward.legs[1],forward.legs[1]]},
    {...forward,legs:[{...forward.legs[0],entry_price:'83.101'},forward.legs[1]]},
    {...forward,strategies:{...forward.strategies,reversed:forward.strategies.original}},
    {...forward,strategies:{...forward.strategies,seeded_random:{...forward.strategies.seeded_random,gross_usd:'31.00'}}},
  ];
  for (const item of invalid) assert.throws(()=>validateTrade(item,forwardDay,'forward'));
});

test('the browser requests public forward fills only for a matching settled status, and retries absent fills later',async()=>{
  const fetcher=async(url,opts)=>{
    assert.equal(url,'https://cushing-paper-status.satohj412.chatgpt.site/v1/trades/2026-12-09');
    assert.equal(opts.credentials,'omit');
    assert.equal(opts.cache,'no-store');
    assert.equal(opts.referrerPolicy,'no-referrer');
    assert.equal(opts.headers,undefined);
    return Response.json(forward);
  };
  for (const state of ['captured','skipped','no_result']) assert.equal(await fetchSettledTrade({...receipt,state},()=>assert.fail('early lookup')),null);
  assert.deepEqual(await fetchSettledTrade(receipt,fetcher),forward);
  assert.equal(await fetchSettledTrade(receipt,async()=>new Response('absent',{status:404})),null);
  await assert.rejects(fetchSettledTrade({...receipt,original:receipt.reversed},fetcher));
  await assert.rejects(fetchSettledTrade({...receipt,settled_at:forwardDay+'T16:00:00Z'},fetcher));
});

test('dated replays require the archived record kind and retain their retrospective classification',async()=>{
  const date='2026-12-02';
  const record={...replay,release_date:date,entry_at:date+'T15:35:00Z',exit_at:date+'T16:30:00Z'};
  assert.deepEqual(await fetchReplay(date,async url=>{
    assert.equal(url,'https://cushing-paper-status.satohj412.chatgpt.site/v1/trades/2026-12-02');
    return Response.json(record);
  }),record);
  assert.equal(await fetchReplay(date,async()=>new Response(null,{status:404})),null);
  assert.equal(await fetchReplay(date,async()=>Response.json({...record,kind:'forward'})),null);
  await assert.rejects(fetchReplay(date,async()=>Response.json(replay)));
});

test('a signed-out replay outcome is used only after an absent trade, with matching date, kind and a verified reason',async()=>{
  const day='2026-12-02';
  const get=(outcome,paths=[])=>async(url,options)=>{
    const path = new URL(url).pathname;
    assert.equal(options.credentials,'omit');
    paths.push(path);
    if(path==='/v1/trades/'+day) return new Response(null,{status:404});
    assert.equal(path,'/v1/replay-outcomes/'+day);
    return Response.json(outcome);
  };
  for(const reason of Object.keys(replayReasons)){
    const data={release_date:day,kind:'historical_no_trade',reason};
    const paths=[];
    assert.deepEqual(await fetchReplay(day,get(data,paths)),data);
    assert.deepEqual(paths,['/v1/trades/'+day,'/v1/replay-outcomes/'+day]);
  }
  for(const data of [{release_date:'2026-12-09',kind:'historical_no_trade',reason:'unchanged_stocks'},
    {release_date:day,kind:'forward',reason:'unchanged_stocks'},{release_date:day,kind:'historical_no_trade',reason:'unknown'}]){
    await assert.rejects(fetchReplay(day,get(data)));
  }
  let count=0;
  assert.equal(await fetchReplay(day,async()=>{count++; return Response.json({kind:'forward'});}),null);
  assert.equal(count,1);
  await assert.rejects(fetchReplay(day,async()=>new Response(null,{status:503})));
});
