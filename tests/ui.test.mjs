import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const html = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');
const app = await readFile(new URL('../public/assets/app.js', import.meta.url), 'utf8');
const toml = await readFile(new URL('../netlify.toml', import.meta.url), 'utf8');
const readme = await readFile(new URL('../README.md', import.meta.url), 'utf8');

test('footer credits Enchant Worldle and removes old unofficial wording', () => {
  assert.match(html, /Inspired by[\s\S]*Enchant Worldle/);
  assert.doesNotMatch(html, /Unofficial fan project/);
});

test('public data note no longer displays development secret warning', () => {
  assert.doesNotMatch(app, /Development secret is active/);
});

test('header includes WUBRG mana icons in order', () => {
  const w = html.indexOf('ms-w ms-cost');
  const u = html.indexOf('ms-u ms-cost');
  const b = html.indexOf('ms-b ms-cost');
  const r = html.indexOf('ms-r ms-cost');
  const g = html.indexOf('ms-g ms-cost');
  assert.ok(w >= 0 && w < u && u < b && b < r && r < g);
});

test('v2.8 uses versioned assets and revalidation', () => {
  assert.match(html, /styles\.css\?v=2\.8\.0/);
  assert.match(html, /app\.js\?v=2\.8\.0/);
  assert.doesNotMatch(toml, /max-age=31536000, immutable/);
  assert.match(toml, /max-age=3600, must-revalidate/);
});

test('README contains detailed build hook instructions and automatic icon explanation', () => {
  assert.match(readme, /Developer settings → Continuous deployment → Build hooks/);
  assert.match(readme, /NETLIFY_BUILD_HOOK_URL/);
  assert.match(readme, /Do new set icons appear automatically\?/);
  assert.match(readme, /icon_svg_uri/);
});


test('daily heading uses the full Magic: The Gathering name', () => {
  assert.match(html, /Guess the Magic: The Gathering Card/);
  assert.match(app, /Guess the Magic: The Gathering Card/);
  assert.doesNotMatch(html, />Guess the Magic card</i);
});


test('header branding is enlarged and includes a rolling d20 remaining-guesses indicator', async () => {
  const styles = await readFile(new URL('../public/assets/styles.css', import.meta.url), 'utf8');
  assert.match(styles, /brand-copy strong[\s\S]*clamp\(32px/);
  assert.match(styles, /mana-sequence \.ms[\s\S]*clamp\(24px/);
  assert.match(html, /class="remaining-die"/);
  assert.match(html, /id="remainingDieValue">20</);
  assert.match(html, /class="d20-art"/);
  assert.match(app, /remainingDieValue\.textContent = String\(remaining\)/);
  assert.match(app, /remainingDie\.setAttribute\('aria-label', remainingLabel\)/);
});


test('d20 rolls after an accepted guess and respects reduced motion', async () => {
  const styles = await readFile(new URL('../public/assets/styles.css', import.meta.url), 'utf8');
  assert.match(app, /function rollRemainingDie\(finalValue\)/);
  assert.match(app, /rollRemainingDie\(Math\.max\(0, state\.info\.maxGuesses - state\.rows\.length\)\)/);
  assert.match(app, /prefers-reduced-motion: reduce/);
  assert.match(styles, /\.remaining-die\.is-rolling/);
  assert.match(styles, /@keyframes d20-tumble/);
  assert.match(styles, /@media \(prefers-reduced-motion: reduce\)/);
});


test('CSP and anti-clickjacking headers are configured, twice-weekly refresh is preserved', () => {
  assert.match(toml, /Content-Security-Policy/);
  assert.match(toml, /frame-ancestors 'none'/);
  assert.match(toml, /script-src 'self'/);
  assert.match(toml, /X-Frame-Options = "DENY"/);
  assert.match(toml, /Strict-Transport-Security/);
  assert.match(toml, /schedule = "17 7 \* \* 1,4"/);
});

test('client submits authenticated session token, not client-selected attempt', () => {
  assert.match(app, /state.sessionToken = token/);
  assert.match(app, /mode: 'practice'/);
  assert.doesNotMatch(app, /attempt: state.rows.length \+ 1/);
  assert.match(app, /manamatch:v3/);
  assert.match(app, /manamatch:v2/); // stats migration
});
