import { exactSumEquals, pnlOnCapital } from './reverse-carry.ts';

export const gasolineForwardUrl = 'https://cushing-paper-status.satohj412.chatgpt.site/v1/gasoline-inventory/track-record.json';
export const firstGasolineRelease = '2026-12-09';
export const eligibleTarget = 20;
export const gasolineReferenceUsd = 100_000;
export const gasolineReferenceLabel = '$' + gasolineReferenceUsd.toLocaleString('en-US');
export const gasolinePnl = (pnl: Cash | undefined) => pnlOnCapital(pnl, gasolineReferenceUsd);
export const gasolineRuleSha = 'b9eb9a6a552e46aecf99af2ffca3ce5f498ffc7faeee715341254c987c5aa62e';

export const releaseStatuses = {
  awaiting_forecast: 'Awaiting forecast',
  forecast_recorded: 'Forecast recorded',
  signal_recorded: 'Awaiting entry',
  entered: 'Open paper trade',
  settled: 'Closed',
  flat: 'Flat',
  skipped: 'Skipped',
  missing_entry: 'Entry unavailable',
  missing_exit: 'Exit unavailable',
} as const;

type Cash = string | null;
type Source = {source_url: string; observed_at_utc: string};
type Mark = {window_start_utc: string; RB: {open: string}; CL: {open: string}};
export interface ForwardRelease {
  release_date: string;
  scheduled_at_utc: string;
  status: keyof typeof releaseStatuses;
  reason: string | null;
  forecast: (Source & {published_at_utc: string; forecast_change_thousand_bbl: number}) | null;
  actual: (Source & {actual_change_thousand_bbl: number}) | null;
  signal: 'long_crack' | 'short_crack' | 'flat' | null;
  signal_recorded_at_utc: string | null;
  eligible: boolean;
  contracts: {RB: {ticker: string}; CL: {ticker: string}} | null;
  entry_target_utc: string | null;
  exit_target_utc: string | null;
  entry: Mark | null;
  exit: Mark | null;
  gasoline_pnl_usd: Cash;
  wti_pnl_usd: Cash;
  pnl_usd: Cash;
  cumulative_pnl_usd: Cash;
  drawdown_usd: Cash;
}
export interface ForwardRecord {
  schema: string;
  rule_sha256: string;
  frozen_at_utc: string;
  first_release_date: string;
  target_eligible: number;
  eligible_count: number;
  settled_count: number;
  review_status: 'collecting' | 'awaiting_outcomes' | 'incomplete_outcomes' | 'ready_for_review';
  cumulative_pnl_usd: Cash;
  drawdown_usd: Cash;
  max_drawdown_usd: Cash;
  transaction_cost_usd: string;
  releases: ForwardRelease[];
}

const validTime = (s: unknown) => typeof s === 'string' && s.endsWith('Z') && Number.isFinite(Date.parse(s));
const validNumber = (s: unknown) => typeof s === 'string' && /^-?\d+(?:\.\d+)?$/.test(s) && Number.isFinite(Number(s));
const validSource = (s: Source) => validTime(s.observed_at_utc) && new URL(s.source_url).protocol === 'https:';
const reject = () => { throw new Error('Gasoline forward record could not be verified'); };

export function validateForward(record: ForwardRecord, expectedSha: string) {
  if (record.schema !== 'gasoline-inventory-forward-v1' || record.rule_sha256 !== expectedSha ||
      !/^[a-f0-9]{64}$/.test(expectedSha) || !validTime(record.frozen_at_utc) ||
      record.first_release_date !== firstGasolineRelease || record.target_eligible !== eligibleTarget ||
      !validNumber(record.transaction_cost_usd) || Number(record.transaction_cost_usd) !== 0 || !Array.isArray(record.releases)) reject();
  const settled = record.releases.filter(row => row.status === 'settled');
  if (record.eligible_count !== record.releases.filter(row => row.eligible).length || record.eligible_count > eligibleTarget ||
      record.settled_count !== settled.length || settled.length > record.eligible_count ||
      !['collecting', 'awaiting_outcomes', 'incomplete_outcomes', 'ready_for_review'].includes(record.review_status)) reject();
  if (record.review_status !== 'collecting' && record.eligible_count !== eligibleTarget ||
      record.review_status === 'ready_for_review' && record.settled_count !== eligibleTarget) reject();
  const dates = new Set<string>();
  for (const row of record.releases) {
    if (typeof row.release_date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(row.release_date) ||
        row.release_date < firstGasolineRelease || dates.has(row.release_date) || !validTime(row.scheduled_at_utc) ||
        !Object.hasOwn(releaseStatuses, row.status) || typeof row.eligible !== 'boolean') reject();
    dates.add(row.release_date);
    if (row.forecast && (!validSource(row.forecast) || !validTime(row.forecast.published_at_utc) ||
        !Number.isFinite(row.forecast.forecast_change_thousand_bbl) ||
        Date.parse(row.forecast.observed_at_utc) >= Date.parse(row.scheduled_at_utc))) reject();
    if (row.actual && (!validSource(row.actual) || !Number.isFinite(row.actual.actual_change_thousand_bbl))) reject();
    if (row.signal !== null && !['long_crack', 'short_crack', 'flat'].includes(row.signal)) reject();
    for (const t of [row.signal_recorded_at_utc, row.entry_target_utc, row.exit_target_utc]) {
      if (t !== null && !validTime(t)) reject();
    }
    for (const mark of [row.entry, row.exit]) {
      if (mark && (!row.contracts?.RB.ticker || !row.contracts?.CL.ticker || !validTime(mark.window_start_utc) ||
          !validNumber(mark.RB.open) || !validNumber(mark.CL.open))) reject();
    }
    const legCash = [row.gasoline_pnl_usd, row.wti_pnl_usd];
    if (row.status === 'settled') {
      if (!row.eligible || !row.entry || !row.exit || !legCash.every(validNumber) || !validNumber(row.pnl_usd) ||
          !exactSumEquals(legCash as string[], row.pnl_usd!)) reject();
    } else if ([...legCash, row.pnl_usd].some(v => v !== null)) reject();
    for (const v of [row.cumulative_pnl_usd, row.drawdown_usd]) if (v !== null && !validNumber(v)) reject();
  }
  const totals = [record.cumulative_pnl_usd, record.drawdown_usd, record.max_drawdown_usd];
  if (settled.length === 0) {
    if (totals.some(v => v !== null)) reject();
  } else if (!totals.every(validNumber) || !exactSumEquals(settled.map(row => row.pnl_usd!), record.cumulative_pnl_usd!) ||
      Number(record.drawdown_usd) > 0 || Number(record.max_drawdown_usd) > Number(record.drawdown_usd)) reject();
}

export function acceptForward(previous: ForwardRecord | null, next: ForwardRecord) {
  validateForward(next, gasolineRuleSha);
  if (!previous) return;
  if (previous.frozen_at_utc !== next.frozen_at_utc || previous.eligible_count > next.eligible_count ||
      previous.settled_count > next.settled_count) reject();
  const rows = new Map(next.releases.map(row => [row.release_date, row]));
  for (const old of previous.releases) {
    const row = rows.get(old.release_date);
    if (!row || old.scheduled_at_utc !== row.scheduled_at_utc) throw new Error('Release history changed');
    if (['settled','flat','skipped','missing_entry','missing_exit'].includes(old.status) && row.status !== old.status) reject();
    const fixed = ['forecast', 'actual', 'signal', 'signal_recorded_at_utc', 'entry_target_utc',
      'exit_target_utc', 'entry', 'exit', 'pnl_usd', 'gasoline_pnl_usd', 'wti_pnl_usd'] as const;
    if (old.eligible && (old.contracts?.RB.ticker !== row.contracts?.RB.ticker || old.contracts?.CL.ticker !== row.contracts?.CL.ticker)) reject();
    for (const key of fixed) {
      if (old[key] !== null && JSON.stringify(row[key]) !== JSON.stringify(old[key])) reject();
    }
  }
}
