import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { dailyAttribution, day, firstResultIndices, measuredDailyAverages, paperStatus, portfolioReturns, sameAttribution, samePositions } from '../src/lib/reverse-carry.ts';

const root = new URL('../dist/', import.meta.url);
const path = 'projects/ai-commodities-research/reverse-carry/';
const asset = 'data/reverse-carry/track-record.json';
const read = (file) => readFileSync(new URL(file, root), 'utf8');
const record = JSON.parse(read(asset));
const page = read(path + 'index.html');
const books = ['with_wti', 'without_wti'];

const visible = (html) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
const settlement = (date) => page.match(new RegExp('<details\\b[^>]*id="session-' + date + '"[^>]*>([\\s\\S]*?)</details>'))?.[1];
const cardFor = (book) => page.match(new RegExp('aria-labelledby="name-' + book + '"[^>]*>([\\s\\S]*?)</section>'))?.[1];
const money = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });

function equalBalances(session) {
  const { with_wti: primary, without_wti: comparison } = session.books;
  return ['daily_pnl_usd', 'cumulative_pnl_usd', 'equity_usd', 'drawdown_pct', 'max_drawdown_pct']
    .every(field => Number(primary[field]) === Number(comparison[field]));
}

test('the tracker opens with the WTI portfolio and offers a labelled comparison control', () => {
  const toggle = page.match(/<input\b[^>]*\bid="compare-without-wti"[^>]*>/)?.[0];
  assert.ok(toggle);
  assert.match(toggle, /type="checkbox"/);
  assert.doesNotMatch(toggle, /\schecked(?:\s|=|>)/);
  const label = page.match(/<label\b[^>]*for="compare-without-wti"[^>]*>([\s\S]*?)<\/label>/)?.[1];
  assert.ok(label);
  assert.match(visible(label), /compare without WTI/i);
  assert.ok(cardFor('with_wti'));
  if (record.sessions.some(s => !samePositions(s.books.with_wti.positions, {}))
      && record.sessions.every(s => samePositions(s.books.with_wti.positions, s.books.without_wti.positions))) {
    assert.equal((visible(page).match(/(?:same|identical|matching) positions/gi) ?? []).length, 1);
  }
});

test('the opening archive distinguishes a signal and opening equity from measured performance', () => {
  const archive = settlement('2026-11-27');
  assert.ok(archive, 'Missing 27 November 2026 archive entry');
  assert.match(visible(archive), /Signal recorded, awaiting first fill\./i);
  const rows = [...archive.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/g)].map(m => visible(m[1]));
  for (const name of ['With WTI', 'Without WTI']) {
    const row = rows.find(text => text.includes(name))
      ?? (equalBalances(record.sessions[0]) && rows.find(text => text.includes('With WTI')));
    assert.ok(row, 'Missing opening ledger row for ' + name);
    assert.match(row, /\$1,000,000\.00/);
    assert.match(row, /pending/i);
    assert.doesNotMatch(row, /\$0\.00|\b0\.00%/);
  }
  if (record.as_of_session === record.inception_session) {
    for (const book of books) {
      const card = cardFor(book) ?? (equalBalances(record.sessions[0]) && cardFor('with_wti'));
      assert.ok(card, 'Missing portfolio summary for ' + book);
      const text = visible(card);
      assert.match(text, /Signal recorded, awaiting first fill\./i);
      assert.match(text, /\$1,000,000\.00/);
      assert.match(text, /pending/i);
      assert.doesNotMatch(text, /\$0\.00|\b0\.00%/);
    }
  }
});

test('each portfolio earns its first result only after holding exposure across a settlement', () => {
  const launch = structuredClone(record.sessions[0]);
  const monday = structuredClone(launch);
  const tuesday = structuredClone(launch);
  const wednesday = structuredClone(launch);
  monday.session = '2026-11-30';
  tuesday.session = '2026-12-01';
  wednesday.session = '2026-12-02';
  for (const session of [monday, tuesday, wednesday]) {
    for (const book of books) session.books[book].entry_status = 'settled_instructions';
  }
  const fill = (account, before, after) => {
    account.positions = after === 0 ? {} : { NGF27: String(after) };
    account.trades = [{ ticker: 'NGF27', before: String(before), after: String(after), signed_quantity: String(after - before) }];
  };
  fill(monday.books.with_wti, 0, -1);
  fill(tuesday.books.with_wti, -1, 0);
  fill(tuesday.books.without_wti, 0, -1);
  fill(wednesday.books.without_wti, -1, 0);
  for (const book of books) {
    assert.equal(paperStatus(launch, book, false), 'Signal recorded, awaiting first fill.');
  }
  assert.deepEqual(firstResultIndices([launch, monday]), { with_wti: Infinity, without_wti: Infinity });
  assert.equal(paperStatus(monday, 'with_wti', false), 'First fill recorded, awaiting first result.');
  assert.deepEqual(firstResultIndices([launch, monday, tuesday]), { with_wti: 2, without_wti: Infinity });
  assert.equal(tuesday.books.with_wti.daily_pnl_usd, '0');
  assert.equal(paperStatus(tuesday, 'with_wti', true), null);
  assert.equal(paperStatus(tuesday, 'without_wti', false), 'First fill recorded, awaiting first result.');
  assert.deepEqual(firstResultIndices([launch, monday, tuesday, wednesday]), { with_wti: 2, without_wti: 3 });
});

test('position comparisons distinguish tickers and signed quantities across rolls and resizing', () => {
  assert.ok(samePositions({ NGF27: '-1.000', RBF27: '2', CLF27: '0.0000' }, { RBF27: '2.000', NGF27: '-1' }));
  assert.equal(samePositions({ NGF27: '-1' }, { NGG27: '-1' }), false);
  assert.equal(samePositions({ NGF27: '-1' }, { NGF27: '1' }), false);
  assert.equal(samePositions({ NGF27: '-1.00000001' }, { NGF27: '-1' }), false);
});

test('attribution uses measured market amounts, distinguishes an excluded market, and reconciles before rounding', () => {
  const session = structuredClone(record.sessions[0]);
  const primary = session.books.with_wti;
  const comparison = session.books.without_wti;
  primary.daily_market_pnl_usd = { NG: '-3.12', RB: '7.12', CL: '2' };
  primary.daily_pnl_usd = '6';
  comparison.daily_market_pnl_usd = { NG: '-3.12', RB: '9.12' };
  comparison.daily_pnl_usd = '6';
  assert.deepEqual(dailyAttribution(session, 'with_wti', true, '1000'), { NG: '-$3.12 (-0.31%)', RB: '$7.12 (0.71%)', CL: '$2.00 (0.20%)' });
  assert.deepEqual(dailyAttribution(session, 'without_wti', false, '1000'), { NG: 'Pending', RB: 'Pending', CL: 'Outside portfolio' });
  assert.deepEqual(dailyAttribution(session, 'without_wti', true, '1000'), { NG: '-$3.12 (-0.31%)', RB: '$9.12 (0.91%)', CL: 'Outside portfolio' });
  assert.equal(sameAttribution(session, true, true), false, 'Equal totals can have different drivers');
  primary.daily_market_pnl_usd = { NG: '-3.120', RB: '9.120', CL: '-0.000' };
  assert.equal(sameAttribution(session, true, true), true);
  assert.equal(sameAttribution(session, true, false), false);
  primary.daily_market_pnl_usd.CL = '0.000001';
  assert.throws(() => dailyAttribution(session, 'with_wti', true, '1000'));
  primary.daily_market_pnl_usd.CL = '0';
  delete primary.daily_market_pnl_usd.NG;
  assert.throws(() => dailyAttribution(session, 'with_wti', true, '1000'));
});

test('the daily market breakdown shows each book’s published contributions only from its first result', () => {
  const first = firstResultIndices(record.sessions);
  for (const [index, session] of record.sessions.entries()) {
    const archive = settlement(session.session);
    assert.ok(archive);
    assert.match(visible(archive), /Daily P(?:&amp;|&)L by market/i);
    for (const market of ['NG', 'RB', 'CL']) {
      const row = archive.match(new RegExp('<tr\\b[^>]*data-market="' + market + '"[^>]*>([\\s\\S]*?)</tr>'))?.[1];
      assert.ok(row, 'Missing ' + market + ' on ' + session.session);
      const valueFor = (book) => {
        const cell = row.match(new RegExp('<td\\b[^>]*data-book="' + book + '"[^>]*>([\\s\\S]*?)</td>'))?.[1];
        return cell === undefined ? undefined : visible(cell).trim().replace(/^\+/, '');
      };
      const primaryValue = valueFor('with_wti');
      for (const book of books) {
        const amount = session.books[book].daily_market_pnl_usd[market];
        const value = valueFor(book);
        if (market === 'CL' && book === 'without_wti') {
          assert.match(value ?? visible(row), /outside portfolio|excluded/i);
        } else {
          assert.ok(Object.hasOwn(session.books[book].daily_market_pnl_usd, market));
          const expected = index < first[book] ? 'Pending' : money.format(Number(amount)) + ' (' + (100 * Number(amount) / Number(record.sessions[index - 1].books[book].equity_usd)).toFixed(2) + '%)';
          assert.equal(value ?? primaryValue, expected, session.session + ' ' + book + ' ' + market);
        }
      }
    }
  }
});

test('daily returns use prior book equity and cumulative returns use opening capital', () => {
  const account = (daily, cumulative, equity) => ({
    daily_pnl_usd: String(daily), cumulative_pnl_usd: String(cumulative), equity_usd: String(equity),
  });
  const session = (withWti, withoutWti) => ({ books: { with_wti: withWti, without_wti: withoutWti } });
  const feed = {
    reference_capital_usd: '1000',
    sessions: [
      session(account(0, 0, 1000), account(0, 0, 1000)),
      session(account(0, 0, 1000), account(0, 0, 1000)),
      session(account(250, 250, 1250), account(-250, -250, 750)),
      session(account(125, 375, 1375), account(-75, -325, 675)),
      session(account(0, 375, 1375), account(0, -325, 675)),
    ],
  };
  const pending = { daily: null, cumulative: null };
  for (const book of books) {
    assert.deepEqual(portfolioReturns(feed, 0, book, 2), pending);
    assert.deepEqual(portfolioReturns(feed, 1, book, 2), pending);
  }
  assert.deepEqual(portfolioReturns(feed, 2, 'with_wti', 2), { daily: 25, cumulative: 25 });
  assert.deepEqual(portfolioReturns(feed, 2, 'without_wti', Infinity), pending);
  assert.deepEqual(portfolioReturns(feed, 3, 'with_wti', 2), { daily: 10, cumulative: 37.5 });
  assert.deepEqual(portfolioReturns(feed, 3, 'without_wti', 2), { daily: -10, cumulative: -32.5 });
  assert.deepEqual(portfolioReturns(feed, 4, 'without_wti', 2), { daily: 0, cumulative: -32.5 });
  const zeroEquity = { ...feed, sessions: [
    ...feed.sessions,
    session(account(-1375, -1000, 0), account(0, -325, 675)),
    session(account(100, -900, 100), account(0, -325, 675)),
  ] };
  assert.deepEqual(portfolioReturns(zeroEquity, 6, 'with_wti', 2), { daily: null, cumulative: -90 });
});

test('daily averages exclude pending days, include measured zeros, and use each previous equity for returns', () => {
  const rows = [[0, 1000], [0, 1000], [200, 1200], [-120, 1080], [0, 1080]];
  const accounts = rows.map(([daily, equity]) => ({ daily_pnl_usd: String(daily), cumulative_pnl_usd: String(equity - 1000), equity_usd: String(equity) }));
  const feed = { reference_capital_usd: '1000', sessions: accounts.map(account => ({ books: { with_wti: account } })) };
  assert.deepEqual(measuredDailyAverages(feed, 'with_wti', Infinity), { count: 0, pnl: null, dailyReturn: null });
  assert.deepEqual(measuredDailyAverages(feed, 'with_wti', 2), { count: 3, pnl: 80 / 3, dailyReturn: 10 / 3 });
  feed.sessions.push(
    { books: { with_wti: { daily_pnl_usd: '-1080', cumulative_pnl_usd: '-1000', equity_usd: '0' } } },
    { books: { with_wti: { daily_pnl_usd: '50', cumulative_pnl_usd: '-950', equity_usd: '50' } } },
  );
  assert.deepEqual(measuredDailyAverages(feed, 'with_wti', 2), { count: 5, pnl: -190, dailyReturn: null });
});

test('the dated ledger displays each book’s eligible daily and cumulative returns', () => {
  const first = firstResultIndices(record.sessions);
  const numberFormat = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const cells = (html, element) => [...html.matchAll(new RegExp('<' + element + '\\b[^>]*>([\\s\\S]*?)</' + element + '>', 'g'))].map(m => visible(m[1]).trim());
  for (const [index, session] of record.sessions.entries()) {
    const archive = settlement(session.session);
    assert.ok(archive);
    const headings = cells(archive.match(/<thead\b[^>]*>([\s\S]*?)<\/thead>/)[1], 'th');
    for (const book of books) {
      const name = book === 'with_wti' ? 'With WTI' : 'Without WTI';
      const tableRows = [...archive.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/g)];
      const row = tableRows.find(m => cells(m[1], 'th')[0]?.startsWith(name))
        ?? (equalBalances(session) && tableRows.find(m => cells(m[1], 'th')[0]?.startsWith('With WTI')));
      assert.ok(row);
      const amounts = cells(row[1], 'td');
      const account = session.books[book];
      const pending = index < first[book];
      const prior = Number(record.sessions[index - 1]?.books[book].equity_usd);
      const daily = Number(account.daily_pnl_usd) / prior;
      const cumulative = Number(account.cumulative_pnl_usd) / Number(record.reference_capital_usd);
      for (const [label, result] of [['Daily return', daily], ['Cumulative return', cumulative]]) {
        const column = headings.findIndex(text => text.startsWith(label));
        assert.ok(column > 0, 'Missing ' + label + ' table column');
        const expected = pending ? 'Pending' : Number.isFinite(result) ? numberFormat.format(result * 100) + '%' : 'Unavailable';
        assert.equal(amounts[column - 1].replace(/^\+/, ''), expected, session.session + ' ' + name + ' ' + label);
      }
    }
  }
});

test('the summary distinguishes the dated result, averages per measured session, and cumulative performance', () => {
  const first = firstResultIndices(record.sessions);
  const latest = record.sessions.at(-1);
  const numberFormat = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const formatReturn = (fraction) => Number.isFinite(fraction) ? numberFormat.format(100 * fraction) + '%' : 'Unavailable';
  for (const book of books) {
    const card = cardFor(book) ?? (equalBalances(latest) && cardFor('with_wti'));
    assert.ok(card, 'Missing summary for ' + book);
    const cells = new Map([...card.matchAll(/<dt\b[^>]*>([\s\S]*?)<\/dt>\s*<dd\b[^>]*>([\s\S]*?)<\/dd>/g)]
      .map(([, label, value]) => [visible(label).replaceAll('&amp;', '&').trim(), visible(value).trim().replace(/^\+/, '')]));
    const measured = record.sessions.slice(first[book]);
    const count = measured.length;
    const amounts = measured.map(s => Number(s.books[book].daily_pnl_usd));
    const fractions = amounts.map((amount, i) => amount / Number(record.sessions[first[book] + i - 1].books[book].equity_usd));
    const cumulative = Number(latest.books[book].cumulative_pnl_usd);
    const total = (values) => values.reduce((sum, value) => sum + value, 0);
    const date = day(latest.session);
    const expected = {
      ['P&L on ' + date]: count ? money.format(amounts.at(-1)) : 'Pending',
      ['Return on ' + date]: count ? formatReturn(fractions.at(-1)) : 'Pending',
      'Average daily P&L': count ? money.format(total(amounts) / count) : 'Pending',
      'Average daily return': count ? formatReturn(total(fractions) / count) : 'Pending',
      'Cumulative P&L': count ? money.format(cumulative) : 'Pending',
      'Cumulative return': count ? formatReturn(cumulative / Number(record.reference_capital_usd)) : 'Pending',
    };
    for (const [label, expectedValue] of Object.entries(expected)) {
      assert.equal(cells.get(label), expectedValue, book + ' ' + label);
    }
    if (count) assert.match(visible(card), new RegExp('\\b' + count + ' measured (?:sessions?|days?)\\b', 'i'));
  }
});

test('the project, sitemap, public download and rendered tracker use the same record', () => {
  const latest = record.sessions.at(-1);
  assert.equal(record.schema, 'reverse-carry-public-v1');
  assert.equal(record.inception_session, record.sessions[0].session);
  assert.equal(record.as_of_session, latest.session);
  assert.ok(read('projects/ai-commodities-research/index.html').includes('href="/' + path + '"'));
  assert.ok(read('sitemap.xml').includes('/' + path + '</loc>'));
  assert.ok(page.includes('href="/' + asset + '"'));
  assert.ok(page.includes('data-as-of="' + latest.session + '"'));
  assert.ok(page.includes('data-event-sha256="' + latest.event_sha256 + '"'));
  assert.deepEqual(record, JSON.parse(readFileSync(new URL('../public/' + asset, import.meta.url))));
});

test('public paper fills trace to a timely signal and each portfolio retains its drawdowns', () => {
  const start = Number(record.reference_capital_usd);
  assert.equal(Number(record.transaction_cost_usd), 0);
  let previous = null;
  for (const row of record.sessions) {
    if (previous) assert.equal(previous.signal.for_session, row.session);
    if (row.signal.status === 'recorded') {
      assert.ok(Date.parse(row.signal.recorded_at_utc) < Date.parse(row.signal.deadline_utc));
    }
    for (const book of books) {
      const account = row.books[book];
      const prior = previous?.books[book];
      const equity = Number(account.equity_usd);
      const peak = Math.max(Number(prior?.peak_equity_usd ?? start), equity);
      assert.ok(Math.abs(equity - Number(prior?.equity_usd ?? start) - Number(account.daily_pnl_usd)) < 0.005);
      assert.ok(Math.abs(equity - start - Number(account.cumulative_pnl_usd)) < 0.005);
      assert.ok(Math.abs(peak - Number(account.peak_equity_usd)) < 0.005);
      assert.ok(Math.abs(Number(account.drawdown_pct) - 100 * (equity / peak - 1)) < 1e-7);
      assert.ok(Math.abs(Number(account.max_drawdown_pct) - Math.min(Number(prior?.max_drawdown_pct ?? 0), Number(account.drawdown_pct))) < 1e-7);
      for (const trade of account.trades) {
        assert.equal(previous?.signal.status, 'recorded');
        assert.equal(trade.signal_recorded_at_utc, previous.signal.recorded_at_utc);
        assert.equal(trade.filled_at_utc, row.settlement_at_utc);
        assert.equal(Number(trade.after), Number(account.positions[trade.ticker] ?? 0));
      }
      if (book === 'without_wti') {
        assert.ok(Object.keys(account.positions).every((ticker) => !ticker.startsWith('CL')));
      }
    }
    previous = row;
  }
});
