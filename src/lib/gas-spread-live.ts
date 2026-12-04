import { gasMetrics, reverseMetrics, renderMetrics } from './research-overview';
import { h } from 'preact';
import renderToString from 'preact-render-to-string';
import { GasSpread, MethodComparison } from '../components/GasSpread';
import type { TrackRecord } from './reverse-carry';
import { acceptGasFeed, gasUrl, gasStaticPath, type GasRecord } from './gas-spread';

export function connectGasSpread(article: HTMLElement) {
  const gasPanel=article.querySelector<HTMLElement>('[data-gas-panel]')!;
  const comparison=article.querySelector<HTMLElement>('[data-method-comparison]')!;
  let gas: GasRecord|null=null, reverse: TrackRecord|null=null;
  let busy=false, failed=false;
  const showComparison=()=>{ comparison.innerHTML=renderToString(h(MethodComparison,{gas,reverse})); };
  function showGas() {
    if (gas) {
      const metrics = gasMetrics(gas);
      if (failed) metrics.asOf += ' · Live update unavailable';
      renderMetrics('gas', metrics);
    }
    const expanded=Array.from(gasPanel.querySelectorAll<HTMLDetailsElement>('details[open]'),d=>d.id);
    const current=document.activeElement instanceof HTMLElement && gasPanel.contains(document.activeElement)
      ? document.activeElement.closest('details')?.id : undefined;
    gasPanel.innerHTML=renderToString(h(GasSpread,{feed:gas,error:failed}));
    for (const id of expanded) {
      const el=document.getElementById(id); if (el instanceof HTMLDetailsElement) el.open=true;
    }
    if(current) document.getElementById(current)?.querySelector('summary')?.focus({preventScroll:true});
    showComparison();
  }
  async function read(url:string):Promise<GasRecord> {
    const result=await fetch(url,{cache:'no-store',credentials:'omit',redirect:'error',headers:{Accept:'application/json'},signal:AbortSignal.timeout(25000)});
    if(!result.ok) throw Error('Gas spread ledger unavailable');
    return result.json();
  }
  async function refresh() {
    if(busy||document.hidden)return;
    busy=true;
    try {
      if(!gas && gasPanel.dataset.ruleHash) {
        try {
          const previous=await read(gasStaticPath);
          if(previous.rule_sha256!==gasPanel.dataset.ruleHash || previous.frozen_at_utc!==gasPanel.dataset.frozenAt)throw Error('Launch identity mismatch');
          acceptGasFeed(null,previous);
          gas=previous;
          showGas();
        } catch { /* The independent public endpoint can still supply the frozen record. */ }
      }
      const result=await read(gasUrl);
      if(result.rule_sha256!==gasPanel.dataset.ruleHash || result.frozen_at_utc!==gasPanel.dataset.frozenAt)throw Error('Cloud launch identity mismatch');
      const changed=acceptGasFeed(gas,result);
      if (changed||failed) {gas=result;failed=false;showGas();}
    } catch {
      if(!failed) {
        failed=true;
        if(gas||!gasPanel.dataset.ruleHash)showGas();
        else gasPanel.querySelector<HTMLElement>('[data-gas-fallback-warning]')?.removeAttribute('hidden');
      }
    } finally {busy=false;}
  }
  void refresh();
  window.addEventListener('pageshow',refresh);
  document.addEventListener('visibilitychange',refresh);
  window.setInterval(refresh,60_000);
  return (record:TrackRecord)=>{renderMetrics('reverse',reverseMetrics(record));if(reverse?.sessions.at(-1)?.event_sha256!==record.sessions.at(-1)?.event_sha256) {reverse=record;showComparison();}};
}
