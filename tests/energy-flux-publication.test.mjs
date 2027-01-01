import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const html = (path) => readFileSync(new URL(`../dist/${path}`, import.meta.url), 'utf8');
const slug = 'henry-hubs-hidden-subsidy';
const original = 'https://www.energyflux.news/henry-hub-gas-has-a-hidden-subsidy/';

test('Energy Flux publication is attributed, searchable and separate from scored views', () => {
  const page = html(`research/${slug}/index.html`);
  const archive = html('research/index.html');
  const row = [...archive.matchAll(/<li\b[^>]*data-search="([^"]*)"[^>]*>[\s\S]*?<\/li>/g)]
    .find(([markup]) => markup.includes(`/research/${slug}/`));
  assert.ok(row, 'published Energy Flux research is missing from the archive');
  for (const term of ['henry hub', 'energy flux', 'permian', 'lng', 'natural gas', 'associated gas', 'seb kennedy']) {
    assert.ok(row[1].includes(term), `search cannot find ${term}`);
  }
  assert.match(row[0], /data-topics="gas-lng"/);
  assert.match(page, /Co-authored with Seb Kennedy/);
  assert.match(page, /datetime="2026-12-21"/);
  assert.ok(page.includes(`href="${original}"`));
  const report = JSON.parse(page.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/)[1]).mainEntity;
  assert.deepEqual(report.author.map(({name}) => name), ['James Sahota', 'Seb Kennedy']);
  assert.equal(report.publisher.name, 'Energy Flux');
  assert.equal(report.url, original);
  assert.ok(!page.includes('id="trade-setup"'));
  assert.ok(!readFileSync(new URL('../src/content/views.yaml', import.meta.url), 'utf8').includes(slug));
  assert.ok(html('sitemap.xml').includes(`https://jsahota.com/research/${slug}/`));
  assert.ok(!archive.includes('id="in-progress-heading"'));
});

test('selected research leads with Energy Flux and keeps Panama in the archive', () => {
  const home = html('index.html');
  const selected = [...home.matchAll(/<article\b[^>]*class="rcard[^"]*"[^>]*data-vt-key="([^"]+)"/g)].map((match) => match[1]);
  assert.deepEqual(selected, [slug, 'oil-above-100-supply-shock', 'totalenergies-cash-returns', 'uk-energy-security-critique']);
  assert.ok(html('research/index.html').includes('/research/panama-canal-el-nino-asia-energy-costs/'));
  assert.ok(home.includes('https://www.energyflux.news/author/james/'));
  assert.ok(html('experience/index.html').includes(`/research/${slug}/`));
  assert.ok(html('about/index.html').includes(`/research/${slug}/`));
});

test('the CV build preserves the exact approved public asset', () => {
  const publicCV = readFileSync(new URL('../public/James-Sahota-Resume.pdf', import.meta.url));
  assert.deepEqual(readFileSync(new URL('../dist/James-Sahota-Resume.pdf', import.meta.url)), publicCV);
  const profile = readFileSync(new URL('../src/content/profile.yaml', import.meta.url), 'utf8');
  const updated = profile.match(/^  updated: ([A-Z][a-z]+ \d{4})$/m)?.[1];
  assert.ok(updated, 'CV needs an update month and year');
  assert.ok(html('cv/index.html').includes(`Curriculum vitae · Updated ${updated}`));
});
