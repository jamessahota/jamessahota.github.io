import { appendFile, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { cloudUrl, readFeed, staticPath, validateRecord, verifiedAppend } from '../src/lib/reverse-carry-feed.ts';

const asset = fileURLToPath(new URL('../public/data/reverse-carry/track-record.json', import.meta.url));
const baseline = JSON.parse(await readFile(asset,'utf8'));
validateRecord(baseline);
const candidate = await readFeed(cloudUrl);
const appended = verifiedAppend(baseline,candidate);
if (appended) await writeFile(asset,JSON.stringify(candidate,null,2)+'\n');
// A prior mirror commit may have reached main while a Pages deployment failed.
let deploy=appended;
if (!appended) {
  const digest=candidate.sessions.at(-1).event_sha256, q='?event='+digest, origin='https://jsahota.com';
  let served;
  try { served=await readFeed(origin+staticPath+q); } catch { deploy=true; }
  if (served) {
    validateRecord(served);
    // A divergent or newer public history requires review before any rebuild.
    deploy=verifiedAppend(served,candidate);
  }
  if (!deploy) try {
    const r=await fetch(origin+'/projects/ai-commodities-research/reverse-carry/'+q,
      {cache:'no-store',redirect:'error',signal:AbortSignal.timeout(25000)});
    const html=await r.text();
    deploy=!r.ok || !html.includes('data-as-of="'+candidate.as_of_session+'"') || !html.includes('data-event-sha256="'+digest+'"');
  } catch { deploy=true; }
}
if(process.env.GITHUB_OUTPUT) await appendFile(process.env.GITHUB_OUTPUT,'deploy='+deploy+'\n');
console.log(JSON.stringify({session:candidate.as_of_session,appended,deploy}));
