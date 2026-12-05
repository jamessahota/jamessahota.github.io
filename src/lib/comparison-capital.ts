import { usd } from './reverse-carry.ts';

export const comparisonCapitalUsd = 1_000_000;
export const comparisonCapitalLabel = '$' + comparisonCapitalUsd.toLocaleString('en-US');

const standard = new Intl.NumberFormat('en-US', {style: 'percent', minimumFractionDigits: 2, maximumFractionDigits: 2});
const small = new Intl.NumberFormat('en-US', {style: 'percent', minimumFractionDigits: 2, maximumFractionDigits: 6});

export function comparisonReturn(pnl: string | number) {
  const fraction = Number(pnl) / comparisonCapitalUsd;
  const format = Math.abs(fraction) < 0.0001 ? small : standard;
  return format.format(fraction);
}

export function comparisonPnl(pnl: string | number | null | undefined) {
  return pnl == null ? 'Pending' : usd(pnl) + ' (' + comparisonReturn(pnl) + ')';
}
