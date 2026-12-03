const firstDay = '2026-12-09';
const timeZone = 'America/Chicago';
const relay = 'https://cushing-paper-status.satohj412.chatgpt.site';
const localDate = new Intl.DateTimeFormat('en-US', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' });
const localHour = new Intl.DateTimeFormat('en-GB', { timeZone, hourCycle: 'h23', hour: '2-digit' });
const localTime = new Intl.DateTimeFormat('en-US', {
  timeZone, month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', second: '2-digit', timeZoneName: 'short',
});
const labelDate = new Intl.DateTimeFormat('en-GB', {timeZone: 'UTC', dateStyle:'long'});

const side = {
  long_near_short_next: 'Long nearby WTI, short next month',
  short_near_long_next: 'Short nearby WTI, long next month',
  flat: 'Flat',
} as const;
type Direction = keyof typeof side;
type PublicState = 'captured' | 'settled' | 'skipped' | 'no_result';
export type Report = {
  release_date: string;
  state: PublicState;
  captured_at: string;
  settled_at: string | null;
  original: Direction;
  reversed: Direction;
};

export function releaseTime(day: string) {
  const winter = Date.parse(day + 'T15:30:00Z');
  return winter - (Number(localHour.format(winter)) - 9) * 3_600_000;
}
export function currentRelease(now: Date) {
  const parts = localDate.formatToParts(now);
  const iso = ['year', 'month', 'day'].map(name => parts.find(p => p.type === name)?.value).join('-');
  if (iso <= firstDay) return firstDay;
  const day = new Date(iso + 'T12:00:00Z');
  day.setUTCDate(day.getUTCDate() - ((day.getUTCDay() + 4) % 7));
  return day.toISOString().slice(0, 10);
}
export function releaseLabel(day: string) {
  return labelDate.format(new Date(day + 'T12:00:00Z'));
}
export function displayTime(iso: string) {
  return localTime.format(new Date(iso));
}
export const directionLabel = (direction: Direction) => side[direction];
const instant = (value: unknown): number => typeof value === 'string' &&
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?(Z|[+-]\d{2}:\d{2})$/.test(value) ? Date.parse(value) : NaN;
const isSide = (value: unknown): value is Direction => typeof value === 'string' && Object.hasOwn(side, value);

export function validateStatus(raw: unknown, day: string): Report {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw Error('Invalid status');
  const obj = raw as Record<string, unknown>;
  const {release_date, state, captured_at, settled_at, original, reversed} = obj;
  const at = instant(captured_at);
  const opposite = {long_near_short_next:'short_near_long_next', short_near_long_next:'long_near_short_next', flat:'flat'};
  if (release_date !== day || !['captured','settled','skipped','no_result'].includes(String(state)) ||
      !isSide(original) || !isSide(reversed) || reversed !== opposite[original] ||
      typeof captured_at !== 'string' || !(at >= releaseTime(day) && at < releaseTime(day) + 300_000) ||
      (state === 'captured' ? settled_at !== null : typeof settled_at !== 'string' || !(instant(settled_at) >= at)) ||
      ((state === 'settled' || state === 'no_result') && original === 'flat') || (state === 'skipped' && original !== 'flat')) throw Error('Unverified status');
  // Return only the public projection. No other incoming field is passed to the page.
  return {release_date:day, state:state as PublicState, captured_at, settled_at:settled_at as string|null, original, reversed};
}

export function pendingLabel(day: string, now: Date, unavailable = false) {
  const delta = now.getTime() - releaseTime(day);
  if (delta < 0) return 'Awaiting scheduled EIA release';
  if (unavailable || delta >= 300_000) return 'Verified status unavailable';
  return 'Awaiting a verified capture';
}
export const stateLabel = (s: Report) => s.state === 'captured' ? 'Signal recorded · settlement pending'
    : s.state === 'settled' ? 'Paper trade settled' : s.state === 'no_result' ? 'No verified result' : 'Skipped · no modeled trade';

export async function readPublicRecord(collection: 'status' | 'trades' | 'replay-outcomes', day: string, fetcher: typeof fetch): Promise<unknown> {
  const response = await fetcher(relay + '/v1/' + collection + '/' + day, {credentials:'omit', mode:'cors', redirect:'error',
    referrerPolicy:'no-referrer', cache:'no-store', signal:AbortSignal.timeout(8000)});
  if (response.status === 404) return null;
  if (!response.ok || !response.headers.get('content-type')?.includes('application/json')) throw Error('Status unavailable');
  return response.json();
}
export async function fetchStatus(day: string, fetcher: typeof fetch = fetch): Promise<Report | null> {
  const raw = await readPublicRecord('status', day, fetcher);
  return raw === null ? null : validateStatus(raw, day);
}

export async function fetchPublishedDates(fetcher: typeof fetch = fetch): Promise<string[]> {
  const response = await fetcher(relay + '/v1/releases', {credentials:'omit', mode:'cors',
    redirect:'error', cache:'no-store', signal:AbortSignal.timeout(8000)});
  if (!response.ok || !response.headers.get('content-type')?.includes('application/json'))
    throw Error('Release archive unavailable');
  const data = await response.json() as {release_dates?:unknown};
  if (!Array.isArray(data.release_dates) ||
    !data.release_dates.every(day=>typeof day==='string' && /^\d{4}-\d{2}-\d{2}$/.test(day) &&
      Number.isFinite(releaseTime(day)) && new Date(day+'T12:00:00Z').toISOString().slice(0,10)===day &&
      new Date(day+'T12:00:00Z').getUTCDay()===3))
    throw Error('Invalid release archive');
  return data.release_dates;
}
