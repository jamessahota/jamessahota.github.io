import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import {forwardLabel, latestReleased, timelineDates, weeklyDates} from '../src/lib/cushing-timeline.ts';

const records=JSON.parse(readFileSync(new URL('../src/data/cushing-eia-releases.json',import.meta.url)));
const example=records.filter(row=>row.date<='2026-12-02');
const now=new Date('2026-12-02T20:00:00Z');
test('all three dated rows are visible, with the most recent confirmed release open and an explicitly upcoming check',()=>{
  assert.deepEqual(timelineDates(example,now),['2026-12-09','2026-12-02','2026-11-25']);
  assert.equal(latestReleased(example,now),'2026-12-02');
  assert.match(forwardLabel('2026-12-09',now),/^Upcoming/);
  assert.equal(latestReleased([...example,{date:'2026-12-09'}],new Date('2026-12-09T17:00:00Z')),'2026-12-09');
  assert.deepEqual(weeklyDates(new Date('2026-12-09T15:31:00Z')),['2026-12-09','2026-12-16']);
  assert.deepEqual(weeklyDates(new Date('2027-01-21T23:00:00Z'),['2027-01-21']),['2027-01-27']);
});

test('initial public HTML unifies archive, retrospective and upcoming entries without a dropdown or duplicate dates',()=>{
  const page=readFileSync(new URL('../dist/projects/ai-commodities-research/cushing-results/index.html',import.meta.url),'utf8');
  const container=page.split('data-cushing-timeline="cloud"')[1].split('</section>')[0];
  assert.match(container,/Cushing releases and paper trades/);
  assert.doesNotMatch(container,/<select|Forward paper settlements|EIA release log|sign.in required/i);
  for(const day of ['2026-11-25','2026-12-02','2026-12-09']) assert.equal(container.split('data-release-date="'+day+'"').length-1,1);
  const missed=container.match(/<details[^>]+data-release-date="2026-12-02"[\s\S]*?<\/details>/)[0];
  assert.match(missed,/data-eia-change="-0.590"/);
  for(const phrase of ['0.590 million barrels','25.613 to 25.023','27 November 2026','Historical replay','after-the-fact','excluded from the forward test','data-replay-only']) assert.ok(missed.includes(phrase),phrase);
  assert.doesNotMatch(missed,/\$0|no paper trade|signal missed/i);
  assert.match(container, /data-release-date="2026-11-25" data-eia-change="-0.534"/);
  assert.match(container, /id="cushing-replay-example"/);
  assert.match(container, /id="cushing-cloud-releases"/);
  assert.match(page, /id="cushing-release-log"/);
});
