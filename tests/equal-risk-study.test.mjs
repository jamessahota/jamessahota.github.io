import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';

const read = path=>readFileSync(new URL(path,import.meta.url),'utf8');
test('all eight risk curves reconcile to the displayed returns and closing drawdowns',()=>{
  const s=JSON.parse(read('../public/data/equal-risk/winter-2025.json'));
  const csv=read('../public/data/equal-risk/winter-2025-daily.csv').trim().split(/\r?\n/).slice(1).map(l=>l.split(','));
  const page=read('../dist/projects/ai-commodities-research/reverse-carry/index.html');
  assert.ok(page.includes('id="equal-risk"'));
  assert.equal(csv.length,8*s.sessions);
  for(const [mode,books] of Object.entries(s.summary)){
    for(const [name,result] of Object.entries(books)){
      const rows=csv.filter(r=>r[0]===mode && r[1]===name);
      assert.equal(rows.length,41);
      let equity=1e6,peak=equity,worst=0;
      for(const r of rows){
        equity+=Number(r[3]);peak=Math.max(equity,peak);
        worst=Math.min(worst,100*(equity/peak-1));
        assert.ok(Math.abs(equity-Number(r[7]))<1e-6);
        if(mode==='exact' && r[9])assert.ok(Math.abs(Number(r[9])-2500)<1e-6);
      }
      assert.ok(Math.abs(100*(equity/1e6-1)-Number(result.return_pct))<1e-8);
      assert.ok(Math.abs(worst-Number(result.max_drawdown_pct))<1e-8);
    }
  }
});
