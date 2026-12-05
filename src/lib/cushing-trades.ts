import { displayTime, releaseTime, readPublicRecord, type Report } from './cushing-status.ts';

export const strategyNames = {
  original: 'Original',
  reversed: 'Reversed',
  seeded_random: 'Seeded random',
} as const;
type Strategy = keyof typeof strategyNames;
export const strategies = Object.keys(strategyNames) as Strategy[];
type Leg = {contract: string; entry_price: string; exit_price: string};
type Result = {near_quantity: number; far_quantity: number; gross_usd: string};
export type Trade = {
  release_date: string;
  kind: 'forward' | 'historical_replay';
  entry_at: string;
  exit_at: string;
  legs: [Leg, Leg];
  strategies: Record<Strategy, Result>;
};

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('Invalid trade record');
  return value as Record<string, unknown>;
}
function decimal(value: unknown): string {
  if (typeof value !== 'string' || !/^-?(?:0|[1-9]\d{0,8})(?:\.\d{1,2}0*)?$/.test(value)) throw Error('Invalid USD figure');
  return value;
}
function cents(value: string): bigint {
  const [units, fraction = ''] = value.replace('-', '').split('.');
  const amount = BigInt(units + fraction.padEnd(2, '0').slice(0, 2));
  return value.startsWith('-') ? -amount : amount;
}
function leg(value: unknown): Leg {
  const row = record(value);
  if (typeof row.contract !== 'string' || !/^CL[FGHJKMNQUVXZ]\d{1,2}$/.test(row.contract)) throw Error('Unknown WTI contract');
  return {contract: row.contract, entry_price: decimal(row.entry_price), exit_price: decimal(row.exit_price)};
}
function markTime(value: unknown, release: number, first: number, last: number): string {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:00(?:\.0+)?(?:Z|\+00:00)$/.test(value)) throw Error('Invalid fill timestamp');
  const minutes = (Date.parse(value) - release) / 60000;
  if (!Number.isInteger(minutes) || minutes < first || minutes > last) throw Error('Fill outside primary trading window');
  return value;
}
export function validateTrade(raw: unknown, day: string, kind: Trade['kind']): Trade {
  const row = record(raw);
  if (row.release_date !== day || row.kind !== kind || !Array.isArray(row.legs) || row.legs.length !== 2) throw Error('Mismatched trade');
  const legs: [Leg, Leg] = [leg(row.legs[0]), leg(row.legs[1])];
  if (legs[0].contract === legs[1].contract) throw Error('Identical spread legs');
  const results = record(row.strategies);
  const move = (item: Leg) => cents(item.exit_price) - cents(item.entry_price);
  const longSpreadCents = (move(legs[0]) - move(legs[1])) * 1000n;
  function strategy(key: Strategy): Result {
    const {near_quantity, far_quantity, gross_usd} = record(results[key]);
    if ((near_quantity !== 1 && near_quantity !== -1) || far_quantity !== -near_quantity) throw Error('Invalid spread size');
    const gross = decimal(gross_usd);
    if (cents(gross) !== BigInt(near_quantity) * longSpreadCents) throw Error('Unreconciled trade P&L');
    return {near_quantity, far_quantity, gross_usd: gross};
  }
  const original = strategy('original');
  const reversed = strategy('reversed');
  if (original.near_quantity !== -reversed.near_quantity) throw Error('Unreconciled reversed direction');
  return {release_date: day, kind, legs, entry_at: markTime(row.entry_at, releaseTime(day), 5, 7),
    exit_at: markTime(row.exit_at, releaseTime(day), 60, 62), strategies: {original, reversed, seeded_random: strategy('seeded_random')}};
}
function usd(value: string, signed = false) {
  const amount = cents(value);
  const absolute = amount < 0n ? -amount : amount;
  const sign = amount < 0n ? '−' : signed && amount > 0n ? '+' : '';
  return sign + '$' + (absolute / 100n).toLocaleString('en-US') + '.' + String(absolute % 100n).padStart(2, '0');
}
export const startingEquityUsd = 100_000;
const returnFormat = new Intl.NumberFormat('en-US', {
  style: 'percent', minimumFractionDigits: 2, maximumFractionDigits: 2, signDisplay: 'exceptZero',
});

export function tradeCells(trade: Trade): Record<string, string> {
  const cells: Record<string, string> = {entry_at: displayTime(trade.entry_at), exit_at: displayTime(trade.exit_at)};
  trade.legs.forEach((item, i) => {
    cells['contract' + i] = item.contract;
    cells['entry' + i] = usd(item.entry_price);
    cells['exit' + i] = usd(item.exit_price);
  });
  for (const key of strategies) {
    const result = trade.strategies[key];
    const position = (quantity: number) => (quantity > 0 ? 'Long ' : 'Short ') + Math.abs(quantity);
    cells[key + '_near'] = position(result.near_quantity);
    cells[key + '_far'] = position(result.far_quantity);
    cells[key + '_pnl'] = usd(result.gross_usd, true);
    cells[key + '_return'] = returnFormat.format(Number(cents(result.gross_usd)) / (100 * startingEquityUsd)).replace('-', '−');
  }
  return cells;
}
export async function fetchSettledTrade(status: Report, fetcher: typeof fetch = fetch): Promise<Trade | null> {
  if (status.state !== 'settled') return null;
  const raw = await readPublicRecord('trades', status.release_date, fetcher);
  if (raw === null) return null;
  const trade = validateTrade(raw, status.release_date, 'forward');
  const original = trade.strategies.original.near_quantity > 0 ? 'long_near_short_next' : 'short_near_long_next';
  if (status.original !== original || !status.settled_at || Date.parse(trade.exit_at) > Date.parse(status.settled_at)) {
    throw Error('Trade does not match the settlement receipt');
  }
  return trade;
}

export const replayReasons = {
  unchanged_stocks: 'Cushing inventories were unchanged, so the rule generated no position.',
  ineligible_release:'The release fell outside a verified regular NYMEX WTI session.',
  near_expiry_ineligible: 'The nearby WTI contract had fewer than four exchange sessions remaining.',
  no_matched_entry: 'The two WTI legs had no common minute with trading volume in the entry window.',
  no_matched_exit: 'The two WTI legs had no common minute with trading volume in the exit window.',
  altered_release: 'EIA listed a schedule exception for that reporting week. The replay requires a regular Wednesday release.',
} as const;
type ReplayReason = keyof typeof replayReasons;
export type ReplayOutcome = {release_date:string; kind:'historical_no_trade'; reason:ReplayReason};

export async function fetchReplay(day: string, fetcher: typeof fetch = fetch): Promise<Trade | ReplayOutcome | null> {
  const raw = await readPublicRecord('trades',day,fetcher);
  if (raw !== null) return record(raw).kind === 'forward' ? null : validateTrade(raw,day,'historical_replay');
  const outcome = await readPublicRecord('replay-outcomes',day,fetcher);
  if (outcome === null) return null;
  const {release_date, kind, reason} = record(outcome);
  if (release_date !== day || kind !== 'historical_no_trade' || typeof reason !== 'string' || !Object.hasOwn(replayReasons,reason)) {
    throw Error('Unverified replay outcome');
  }
  return {release_date:day, kind, reason:reason as ReplayReason};
}
