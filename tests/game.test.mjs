import test from 'node:test';
import assert from 'node:assert/strict';

process.env.DAILY_SECRET = 'unit-test-secret-that-does-not-change';
process.env.GAME_EPOCH = '2026-09-11';
process.env.GAME_TIME_ZONE = 'America/Chicago';

const game = await import('../netlify/lib/game.mjs');
const apiModule = await import('../netlify/functions/api.mjs');
const apiHandler = apiModule.default;

function card(name) {
  const found = game.searchCards(name, game.puzzleDateNow(), 20).find((c) => c.name === name);
  assert.ok(found, `Expected fixture card ${name}`);
  return game.cardById(found.id);
}

async function callApi(path, { method = 'GET', body, headers = {} } = {}) {
  return apiHandler(new Request(`http://localhost${path}`, {
    method,
    headers: body ? { 'Content-Type': 'application/json', ...headers } : headers,
    body: body ? JSON.stringify(body) : undefined
  }));
}

async function begin(mode = 'daily', date) {
  const response = await callApi('/api/game/start', { method: 'POST', body: { mode, date } });
  assert.equal(response.status, 200);
  return response.json();
}

test('daily answer is deterministic for the same card snapshot', () => {
  const today = game.puzzleDateNow();
  assert.equal(game.dailyAnswer(today).id, game.dailyAnswer(today).id);
});

test('comparison returns directions and partial matches', () => {
  const lightning = card('Lightning Bolt');
  const shivan = card('Shivan Dragon');
  const clues = game.compareCards(lightning, shivan);
  assert.equal(clues.cmc.direction, 'up');
  assert.equal(clues.colors.status, 'exact');
  assert.equal(clues.rarity.direction, 'up');
  assert.equal(clues.types.status, 'miss');
});

test('set clue is yellow only for adjacent first-printing sets', () => {
  const jace = card('Jace, the Mind Sculptor');
  const snapcaster = card('Snapcaster Mage');
  const lotus = card('Black Lotus');
  assert.equal(game.compareCards(jace, snapcaster).set.status, 'partial');
  assert.equal(game.compareCards(snapcaster, jace).set.status, 'partial');
  assert.equal(game.compareCards(lotus, snapcaster).set.status, 'miss');
  assert.equal(game.compareCards(jace, jace).set.status, 'exact');
});

test('public guessed-card previews do not expose the hidden answer', () => {
  const lightning = card('Lightning Bolt');
  const publicCard = game.publicGuessCard(lightning);
  assert.equal(Object.hasOwn(publicCard, 'image'), true);
  assert.equal(Object.hasOwn(publicCard, 'scryfallUri'), false);
});

test('info endpoint omits answer and secret-status information', async () => {
  const response = await callApi('/api/info');
  assert.equal(response.status, 200);
  const payload = await response.json();
  assert.equal('answer' in payload, false);
  assert.equal('secretConfigured' in payload, false);
  assert.equal(payload.maxGuesses, 20);
  assert.equal(response.headers.get('Cache-Control'), 'no-store');
});

test('search endpoint returns released cards', async () => {
  const response = await callApi(`/api/search?q=light&date=${game.puzzleDateNow()}`);
  const payload = await response.json();
  assert.ok(payload.results.some((r) => r.name === 'Lightning Bolt'));
});

test('guess endpoint refuses answer reveal without an authenticated session token', async () => {
  const guess = card('Lightning Bolt');
  const response = await callApi('/api/guess', {
    method: 'POST', body: { cardId: guess.id, attempt: 20 }
  });
  assert.equal(response.status, 400);
  const payload = await response.json();
  assert.equal('answer' in payload, false);
});

test('session determines the attempt number, ignoring forged client attempt=20', async () => {
  const start = await begin();
  const answer = game.dailyAnswer(game.puzzleDateNow());
  const guess = [card('Lightning Bolt'), card('Counterspell'), card('Serra Angel')].find((c) => c.id !== answer.id);
  const response = await callApi('/api/guess', {
    method: 'POST',
    body: { token: start.token, cardId: guess.id, attempt: 20, mode: 'practice', date: '2020-01-01' }
  });
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.equal(result.attempt, 1);
  assert.equal(result.finished, false);
  assert.equal(result.mode, 'daily');
  assert.equal(result.date, game.puzzleDateNow());
  assert.equal('answer' in result, false);
  assert.ok(result.token);
});

test('valid session enforces sequential unique guesses', async () => {
  const start = await begin();
  const answer = game.dailyAnswer(game.puzzleDateNow());
  const choices = [card('Lightning Bolt'), card('Counterspell'), card('Serra Angel')].filter((c) => c.id !== answer.id);
  assert.ok(choices.length >= 2);
  const firstResponse = await callApi('/api/guess', { method: 'POST', body: { token: start.token, cardId: choices[0].id } });
  const first = await firstResponse.json();
  const duplicate = await callApi('/api/guess', { method: 'POST', body: { token: first.token, cardId: choices[0].id } });
  assert.equal(duplicate.status, 400);
  assert.equal((await duplicate.json()).code, 'DUPLICATE_GUESS');
  const second = await callApi('/api/guess', { method: 'POST', body: { token: first.token, cardId: choices[1].id } });
  assert.equal((await second.json()).attempt, 2);
});

test('tampering with a token invalidates it', async () => {
  const start = await begin();
  const parts = start.token.split('.');
  parts[1] = parts[1][0] === 'A' ? `B${parts[1].slice(1)}` : `A${parts[1].slice(1)}`;
  const response = await callApi('/api/guess', { method: 'POST', body: { token: parts.join('.'), cardId: card('Lightning Bolt').id } });
  assert.equal(response.status, 400);
  assert.equal((await response.json()).code, 'BAD_SESSION');
});

test('answer is only revealed upon correctly identifying the card', async () => {
  const start = await begin();
  const answer = game.dailyAnswer(game.puzzleDateNow());
  const response = await callApi('/api/guess', { method: 'POST', body: { token: start.token, cardId: answer.id } });
  const result = await response.json();
  assert.equal(result.attempt, 1);
  assert.equal(result.won, true);
  assert.equal(result.finished, true);
  assert.equal(result.answer.id, answer.id);
  assert.equal(result.token, null);
});

test('practice sessions encrypt answer and accept correct guess', async () => {
  const start = await begin('practice');
  const session = game.openGameSession(start.token);
  const answer = game.answerForGameSession(session);
  assert.ok(answer?.id);
  assert.equal(start.token.includes(answer.name), false);
  const response = await callApi('/api/guess', { method: 'POST', body: { token: start.token, cardId: answer.id } });
  assert.equal((await response.json()).won, true);
});

test('API refuses non-JSON request bodies and oversized bodies', async () => {
  const wrongType = await apiHandler(new Request('http://localhost/api/game/start', {
    method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: 'anything'
  }));
  assert.equal(wrongType.status, 415);
  const tooLarge = await apiHandler(new Request('http://localhost/api/game/start', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ data: 'x'.repeat(9000) })
  }));
  assert.equal(tooLarge.status, 413);
});

test('API has per-IP Netlify rate limiting configuration', () => {
  assert.equal(apiModule.config.rateLimit.windowLimit, 100);
  assert.equal(apiModule.config.rateLimit.windowSize, 60);
  assert.ok(apiModule.config.rateLimit.aggregateBy.includes('ip'));
});
