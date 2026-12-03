import { h } from 'preact';
import renderToString from 'preact-render-to-string';
import { ReverseCarryBooks } from '../components/ReverseCarryBooks';
import { day, timestamp, type TrackRecord } from './reverse-carry';
import { staticPath, cloudUrl, readFeed, validateRecord, verifiedAppend } from './reverse-carry-feed';

export function connectReverseCarry(article: HTMLElement, onRecord?: (record: TrackRecord) => void) {
  let accepted: TrackRecord | null = null;
  let checking = false;

  function display(feed: TrackRecord, dataPath: string) {
    const digest=feed.sessions.at(-1)!.event_sha256;
    if (digest===article.dataset.eventSha256) return;
    const panel=article.querySelector<HTMLElement>('[data-live-books]')!;
    const compare=panel.querySelector<HTMLInputElement>('#compare-without-wti')!.checked;
    const focused=document.activeElement instanceof HTMLElement && panel.contains(document.activeElement)
      ? document.activeElement.id : '';
    const open=Array.from(panel.querySelectorAll<HTMLDetailsElement>('details[open]'),el=>el.id);
    panel.innerHTML=renderToString(h(ReverseCarryBooks,{feed,dataPath}));
    panel.querySelector<HTMLInputElement>('#compare-without-wti')!.checked=compare;
    for (const id of open) {
      const item=document.getElementById(id);
      if (item instanceof HTMLDetailsElement) item.open=true;
    }
    if (focused) document.getElementById(focused)?.focus({preventScroll:true});
    const session=article.querySelector<HTMLTimeElement>('[data-session-date]')!;
    session.dateTime=feed.as_of_session;
    session.textContent=day(feed.as_of_session);
    const recorded=article.querySelector<HTMLTimeElement>('[data-record-time]')!;
    recorded.dateTime=feed.updated_at_utc;
    recorded.textContent=timestamp(feed.updated_at_utc);
    article.querySelector<HTMLAnchorElement>('[data-record-source]')!.href=dataPath;
    article.dataset.asOf=feed.as_of_session;
    article.dataset.eventSha256=digest;
  }

  async function refresh() {
    if (checking || document.hidden) return;
    checking=true;
    try {
      if (!accepted) {
        const baseline=await readFeed(staticPath);
        validateRecord(baseline);
        const initial=baseline.sessions.find(s=>s.session===article.dataset.asOf);
        if (initial?.event_sha256!==article.dataset.eventSha256) return;
        display(baseline,staticPath);
        accepted=baseline;
        onRecord?.(baseline);
      }
      const cloud=await readFeed(cloudUrl);
      if (verifiedAppend(accepted,cloud)) {
        display(cloud,cloudUrl);
        accepted=cloud;
        onRecord?.(cloud);
      }
    } catch { /* Keep the last reconciled page on a transient or conflicting read. */ }
    finally { checking=false; }
  }
  void refresh();
  window.addEventListener('pageshow',refresh);
  document.addEventListener('visibilitychange',refresh);
  window.setInterval(refresh,60_000);
}
