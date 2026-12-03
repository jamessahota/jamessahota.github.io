/** @jsxImportSource preact */
import { books, day, percent, usd, type Book, type Session } from '../lib/reverse-carry';
interface Props {
  sessions: Session[];
  metric: 'equity_usd' | 'drawdown_pct';
  title: string;
  firstResults: Record<Book, number>;
  compare?: boolean;
}

export function ReverseCarryChart({sessions, metric, title, firstResults, compare = false}: Props) {
  const format = metric === 'equity_usd' ? usd : percent;
  const traces = books.filter(book => compare || book.id === 'with_wti').map(book => {
    const first = metric === 'equity_usd' ? 0 : firstResults[book.id];
    const values = sessions.slice(first).map(s => Number(s.books[book.id][metric]));
    return { ...book, first, values };
  });
  const first = Math.min(...traces.map(t => t.first));
  const dates = sessions.slice(first);
  function plot() {
    if (!dates.length) return null;
    const values = traces.flatMap(t => t.values);
    const low = Math.min(...values);
    const high = Math.max(...values);
    const x = (i: number) => dates.length === 1 ? 205 : 9 + (i / (dates.length - 1)) * 392;
    const y = (n: number) => low === high ? 49 : 88 - (n - low) / (high - low) * 78;
    const [primary, comparison] = traces;
    const overlap = comparison && primary.first === comparison.first
      && primary.values.every((value, index) => value === comparison.values[index]);
    const series = (overlap ? [primary] : traces).map(t => {
      const points = t.values.map((v, i) => [x(t.first - first + i), y(v)]);
      return { id: t.id, points, last: points.at(-1) };
    });
    const description = traces.map(t => {
      const last = t.values.at(-1);
      return t.name + ' ' + (last === undefined ? 'pending' : format(last));
    }).join('. ');
    const pending = traces.find(t => !t.values.length);
    const caption = pending ? pending.name + ' pending'
      : dates.length === 1 && metric === 'equity_usd' ? 'Opening balance' : '';
    return { low, high, flat: low === high, series, description, caption };
  }
  const chart = plot();
  return (
    <figure class="plot">
      <figcaption><h3>{title}</h3>{!chart ? <span>Pending</span> : chart.caption && <span>{chart.caption}</span>}</figcaption>
      {chart ? <>
        <div class="chart" role="img" aria-label={title + ' from ' + day(dates[0].session) + ' to ' + day(dates[dates.length - 1].session) + '. ' + chart.description + '. Exact values in the daily ledger.'}>
          <div class={chart.flat ? 'scale flat' : 'scale'}><span>{format(chart.high)}</span>{!chart.flat && <span>{format(chart.low)}</span>}</div>
          <svg viewBox="0 0 410 98" preserveAspectRatio="none" aria-hidden="true" focusable="false">
            {(chart.flat ? [49] : [10, 49, 88]).map(row => <line x1="0" x2="410" y1={row} y2={row} class="grid" />)}
            {chart.series.map((s,i) => s.last && <g class={s.id}>
              {s.points.length > 1 && <polyline points={s.points.map(p => p.join(',')).join(' ')} fill="none" vector-effect="non-scaling-stroke" />}
              <circle cx={s.last[0]} cy={s.last[1]} r={i === 0 ? 4.5 : 2.3} />
            </g>)}
          </svg>
        </div>
        <div class={dates.length === 1 ? 'xaxis single' : 'xaxis'}><span>{day(dates[0].session)}</span>{dates.length > 1 && <span>{day(dates[dates.length - 1].session)}</span>}</div>
      </> : <p class="pending">Drawdown will appear after the first position has been held between two settlements.</p>}
    </figure>
  );
}
