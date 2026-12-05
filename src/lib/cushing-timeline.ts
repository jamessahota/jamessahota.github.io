import { currentRelease, pendingLabel, releaseTime } from './cushing-status.ts';

export const replayDay = '2026-11-25';
export const decemberReplayDay = '2026-12-02';
export const cloudDay = '2026-12-09';
export type Inventory = {
  date: string; week: string; change: string; source_url: string;
  inventory_million_bbl?: string; prior_inventory_million_bbl?: string;
};
function daysAfter(day: string, count: number) {
  const result = new Date(day + 'T12:00:00Z');
  result.setUTCDate(result.getUTCDate() + count);
  return result.toISOString().slice(0,10);
}
export function weeklyDates(now: Date, archivedDates: string[] = []) {
  const current = currentRelease(now);
  const checks = now.getTime() < releaseTime(current) ? [current] : [current, daysAfter(current,7)];
  return checks.filter(day => !archivedDates.includes(daysAfter(day,1)));
}
export function timelineDates(records: Inventory[], now: Date) {
  return [...new Set([replayDay, decemberReplayDay, cloudDay, ...records.map(r=>r.date), ...weeklyDates(now,records.map(r=>r.date))])].sort().reverse();
}
export function latestReleased(records: Inventory[], now: Date) {
  const days = [replayDay, ...records.map(r=>r.date)].filter(day=>releaseTime(day)<=now.getTime());
  return days.sort().at(-1) || replayDay;
}
export function movement(value: string, priorInventory?: string) {
  const change = Number(value);
  const previous = Number(priorInventory);
  const magnitude = Number.isFinite(previous) && previous > 0
    ? (Math.abs(change) / previous).toLocaleString('en-US', {style: 'percent', minimumFractionDigits: 2, maximumFractionDigits: 2})
    : null;
  const description = change === 0 ? 'unchanged' : (change < 0 ? 'down ' : 'up ') + value.replace(/^[+-]/, '') + ' million barrels';
  return magnitude ? description + ' (' + magnitude + ')' : description;
}

export function forwardLabel(day: string, now: Date, failed = false) {
  if (releaseTime(day) > now.getTime()) return day===cloudDay ? 'Upcoming · 9:30 a.m. Chicago time' : 'Scheduled weekly check';
  return pendingLabel(day,now,failed);
}
