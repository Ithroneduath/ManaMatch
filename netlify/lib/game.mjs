import {
  createHash,
  createHmac,
  createCipheriv,
  createDecipheriv,
  randomBytes,
  randomInt,
} from 'node:crypto';
import cards, { CARD_DATA_UPDATED_AT } from '../../data/cards.mjs';

export const MAX_GUESSES = 20;
export const DEFAULT_EPOCH = '2026-09-11';
export const DEFAULT_TIME_ZONE = 'America/Chicago';
export const GAME_EPOCH = process.env.GAME_EPOCH || DEFAULT_EPOCH;
export const GAME_TIME_ZONE = process.env.GAME_TIME_ZONE || DEFAULT_TIME_ZONE;

const RAW_SECRET = process.env.DAILY_SECRET || '';
const SESSION_KEY = createHash('sha256').update(`${RAW_SECRET}:game-session:v3`).digest();
const MAX_SESSION_TOKEN_LENGTH = 6000;
const SESSION_TTL_MS = 30 * 86400000;

// Fail closed: never use a known development secret for a real puzzle.
export function assertSecureSecret() {
  if (Buffer.byteLength(RAW_SECRET, 'utf8') < 32 ||
      /^(?:replace-with|development-only)/i.test(RAW_SECRET)) {
    throw new GameError('The game is not configured. Set a strong DAILY_SECRET in Netlify.', 503, 'MISSING_SECRET');
  }
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const byId = new Map(cards.map((card) => [card.id, card]));
const eligibleCache = new Map();
const answerCache = new Map();

// The set timeline contains only sets represented by at least one card's first
// eligible printing. Adjacency in this timeline drives the yellow set clue.
const firstSetByCode = new Map();
for (const card of cards) {
  const current = firstSetByCode.get(card.setCode);
  if (!current || card.releaseDate < current.releaseDate) {
    firstSetByCode.set(card.setCode, { code: card.setCode, name: card.setName, releaseDate: card.releaseDate });
  }
}
const SET_TIMELINE = [...firstSetByCode.values()]
  .sort((a, b) => a.releaseDate.localeCompare(b.releaseDate) || a.code.localeCompare(b.code));
const SET_POSITION = new Map(SET_TIMELINE.map((set, index) => [set.code, index]));

const RARITY_RANK = new Map([
  ['common', 1],
  ['uncommon', 2],
  ['rare', 3],
  ['mythic', 4]
]);

export function puzzleDateNow() {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: GAME_TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).formatToParts(new Date());
  const value = Object.fromEntries(parts.filter((p) => p.type !== 'literal').map((p) => [p.type, p.value]));
  return `${value.year}-${value.month}-${value.day}`;
}

export function isIsoDate(value) {
  if (!DATE_RE.test(String(value || ''))) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.valueOf()) && date.toISOString().slice(0, 10) === value;
}

export function validatePuzzleDate(value, { allowToday = true } = {}) {
  const date = String(value || '');
  if (!isIsoDate(date)) throw new GameError('Invalid puzzle date.', 400, 'BAD_DATE');
  if (date < GAME_EPOCH) throw new GameError(`Archive begins on ${GAME_EPOCH}.`, 400, 'DATE_BEFORE_EPOCH');
  const today = puzzleDateNow();
  if (date > today || (!allowToday && date === today)) throw new GameError('That puzzle is not available yet.', 400, 'FUTURE_DATE');
  return date;
}

export function puzzleNumber(date) {
  validatePuzzleDate(date);
  const start = Date.parse(`${GAME_EPOCH}T00:00:00Z`);
  const target = Date.parse(`${date}T00:00:00Z`);
  return Math.floor((target - start) / 86400000) + 1;
}

export function eligibleCardsThrough(date) {
  if (eligibleCache.has(date)) return eligibleCache.get(date);
  const list = cards.filter((card) => card.releaseDate <= date);
  eligibleCache.set(date, list);
  return list;
}

function secretDigest(label) {
  return createHmac('sha256', RAW_SECRET).update(label).digest();
}

export function dailyAnswer(date) {
  validatePuzzleDate(date);
  if (answerCache.has(date)) return answerCache.get(date);
  const pool = eligibleCardsThrough(date);
  if (!pool.length) throw new GameError('No eligible cards are available for this date.', 500, 'NO_CARDS');
  const digest = secretDigest(`daily:${date}`);
  const index = Number(digest.readBigUInt64BE(0) % BigInt(pool.length));
  const answer = pool[index];
  answerCache.set(date, answer);
  return answer;
}

export function currentCardCount() {
  return eligibleCardsThrough(puzzleDateNow()).length;
}

function normalizeSearch(text) {
  return String(text || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[’‘]/g, "'")
    .trim()
    .toLowerCase();
}

export function searchCards(query, date = puzzleDateNow(), limit = 12) {
  validatePuzzleDate(date);
  const needle = normalizeSearch(query);
  if (needle.length < 2) return [];

  const matches = [];
  for (const card of eligibleCardsThrough(date)) {
    const haystack = normalizeSearch(card.name);
    const index = haystack.indexOf(needle);
    if (index === -1) continue;
    let score = 3;
    if (index === 0) score = 0;
    else if (/\s|,|—|\/|\(/.test(haystack[index - 1] || '')) score = 1;
    else if (haystack.split(/\s+/).some((word) => word.startsWith(needle))) score = 2;
    matches.push({ card, score, index });
  }

  matches.sort((a, b) => a.score - b.score || a.index - b.index || a.card.name.localeCompare(b.card.name));
  return matches.slice(0, Math.max(1, Math.min(Number(limit) || 12, 20))).map(({ card }) => ({
    id: card.id,
    name: card.name,
    setCode: card.setCode,
    year: card.year
  }));
}

export function cardById(id) {
  return byId.get(String(id || '')) || null;
}

function sortedUnique(values) {
  return [...new Set(values || [])].sort();
}

function arrayStatus(guessValues, answerValues) {
  const g = sortedUnique(guessValues);
  const a = sortedUnique(answerValues);
  if (g.length === a.length && g.every((value, i) => value === a[i])) return 'exact';
  if (g.some((value) => a.includes(value))) return 'partial';
  return 'miss';
}

function numericClue(guess, answer) {
  if (guess === answer) return { status: 'exact', direction: null };
  return { status: 'miss', direction: answer > guess ? 'up' : 'down' };
}

function rarityClue(guess, answer) {
  if (guess === answer) return { status: 'exact', direction: null };
  const g = RARITY_RANK.get(guess);
  const a = RARITY_RANK.get(answer);
  return {
    status: 'miss',
    direction: g && a ? (a > g ? 'up' : 'down') : null
  };
}

function typeValues(card) {
  return sortedUnique([...(card.supertypes || []), ...(card.types || [])]);
}

export function compareCards(guess, answer) {
  const sameSet = guess.setCode === answer.setCode;
  const guessSetPosition = SET_POSITION.get(guess.setCode);
  const answerSetPosition = SET_POSITION.get(answer.setCode);
  const adjacentSet = !sameSet
    && Number.isInteger(guessSetPosition)
    && Number.isInteger(answerSetPosition)
    && Math.abs(guessSetPosition - answerSetPosition) === 1;
  return {
    cmc: numericClue(guess.cmc, answer.cmc),
    colors: { status: arrayStatus(guess.colors, answer.colors), direction: null },
    rarity: rarityClue(guess.rarity, answer.rarity),
    types: { status: arrayStatus(typeValues(guess), typeValues(answer)), direction: null },
    subtypes: { status: arrayStatus(guess.subtypes, answer.subtypes), direction: null },
    set: {
      status: sameSet ? 'exact' : (adjacentSet ? 'partial' : 'miss'),
      direction: sameSet ? null : (answerSetPosition > guessSetPosition ? 'up' : 'down')
    }
  };
}

export function publicGuessCard(card) {
  return {
    id: card.id,
    name: card.name,
    cmc: card.cmc,
    colors: card.colors,
    rarity: card.rarity,
    supertypes: card.supertypes,
    types: card.types,
    subtypes: card.subtypes,
    typeLine: card.typeLine,
    setCode: card.setCode,
    setName: card.setName,
    year: card.year,
    image: card.image || null
  };
}

export function revealedCard(card) {
  return {
    ...publicGuessCard(card),
    releaseDate: card.releaseDate,
    scryfallUri: card.scryfallUri
  };
}

function b64urlEncode(buffer) {
  return Buffer.from(buffer).toString('base64url');
}

function b64urlDecode(text) {
  return Buffer.from(String(text || ''), 'base64url');
}

// The session is authenticated AND encrypted. The client cannot change its guess
// count or selected practice answer, but this stateless approach cannot stop a
// visitor from replaying an old token or starting a new anonymous session.
function sealGameSession(state) {
  assertSecureSecret();
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', SESSION_KEY, iv);
  const payload = Buffer.from(JSON.stringify(state), 'utf8');
  const ciphertext = Buffer.concat([cipher.update(payload), cipher.final()]);
  return [b64urlEncode(iv), b64urlEncode(ciphertext), b64urlEncode(cipher.getAuthTag())].join('.');
}

export function openGameSession(token) {
  assertSecureSecret();
  if (typeof token !== 'string' || !token || token.length > MAX_SESSION_TOKEN_LENGTH) {
    throw new GameError('Invalid or missing game session. Start a new game.', 400, 'BAD_SESSION');
  }
  try {
    const parts = token.split('.');
    if (parts.length !== 3) throw new Error('Malformed token');
    const [iv, ciphertext, tag] = parts.map(b64urlDecode);
    if (iv.length !== 12 || tag.length !== 16 || !ciphertext.length) throw new Error('Malformed token');
    const decipher = createDecipheriv('aes-256-gcm', SESSION_KEY, iv);
    decipher.setAuthTag(tag);
    const payload = JSON.parse(Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8'));
    if (payload.v !== 3 || !['daily', 'archive', 'practice'].includes(payload.mode) ||
        !isIsoDate(payload.date) || !Number.isSafeInteger(payload.createdAt) ||
        !Array.isArray(payload.guesses) || payload.guesses.length > MAX_GUESSES ||
        payload.guesses.some((id) => typeof id !== 'string' || !byId.has(id)) ||
        new Set(payload.guesses).size !== payload.guesses.length) throw new Error('Invalid session payload');
    const age = Date.now() - payload.createdAt;
    if (age < -300000 || age > SESSION_TTL_MS) {
      throw new GameError('This game session has expired. Start a new game.', 400, 'SESSION_EXPIRED');
    }
    validatePuzzleDate(payload.date);
    if (payload.mode === 'daily' && payload.date !== puzzleDateNow()) {
      throw new GameError('Today’s puzzle has changed. Start today’s game.', 400, 'SESSION_EXPIRED');
    }
    if (typeof payload.answerId !== 'string' || !byId.has(payload.answerId)) {
      throw new Error('Invalid answer binding');
    }
    return payload;
  } catch (error) {
    if (error instanceof GameError) throw error;
    throw new GameError('Invalid game session. Start a new game.', 400, 'BAD_SESSION');
  }
}

export function answerForGameSession(session) {
  // Every session is bound to its own encrypted answer ID at creation. This
  // preserves an in-progress game if a Scryfall rebuild changes the card pool.
  const card = cardById(session.answerId);
  if (!card || card.releaseDate > session.date) {
    throw new GameError('The card for this game session is no longer available.', 400, 'BAD_SESSION');
  }
  return card;
}

export function createGameSession(mode, date) {
  assertSecureSecret();
  if (!['daily', 'archive', 'practice'].includes(mode)) {
    throw new GameError('Unknown game mode.', 400, 'BAD_MODE');
  }
  const today = puzzleDateNow();
  const puzzleDate = mode === 'practice' ? today : validatePuzzleDate(date || today);
  if (mode === 'daily' && puzzleDate !== today) {
    throw new GameError('Use Archive for earlier dates.', 400, 'NOT_TODAY');
  }
  const pool = eligibleCardsThrough(puzzleDate);
  if (!pool.length) throw new GameError('No eligible cards are available.', 500, 'NO_CARDS');
  const session = {
    v: 3, mode, date: puzzleDate,
    guesses: [], createdAt: Date.now(),
    answerId: mode === 'practice' ? pool[randomInt(pool.length)].id : dailyAnswer(puzzleDate).id
  };
  return {
    token: sealGameSession(session),
    mode,
    date: mode === 'practice' ? null : puzzleDate,
    puzzleNumber: mode === 'practice' ? null : puzzleNumber(puzzleDate),
    maxGuesses: MAX_GUESSES
  };
}

export function acceptGameGuess(token, cardId) {
  const session = openGameSession(token);
  if (session.guesses.length >= MAX_GUESSES) {
    throw new GameError('No guesses remaining.', 400, 'GAME_FINISHED');
  }
  const card = cardById(cardId);
  if (!card) throw new GameError('Please choose a valid card.', 400, 'UNKNOWN_CARD');
  if (card.releaseDate > session.date) {
    throw new GameError('That card had not been released for this puzzle.', 400, 'GUESS_AFTER_DATE');
  }
  if (session.guesses.includes(card.id)) {
    throw new GameError('You already guessed that card.', 400, 'DUPLICATE_GUESS');
  }
  const answer = answerForGameSession(session);
  if (session.guesses.includes(answer.id)) {
    throw new GameError('This puzzle is already solved.', 400, 'GAME_FINISHED');
  }
  const guesses = [...session.guesses, card.id];
  const attempt = guesses.length;
  const won = card.id === answer.id;
  const finished = won || attempt >= MAX_GUESSES;
  return {
    mode: session.mode,
    date: session.mode === 'practice' ? null : session.date,
    puzzleNumber: session.mode === 'practice' ? null : puzzleNumber(session.date),
    token: finished ? null : sealGameSession({ ...session, guesses }),
    attempt,
    maxGuesses: MAX_GUESSES,
    won,
    finished,
    guess: publicGuessCard(card),
    clues: compareCards(card, answer),
    ...(finished ? { answer: revealedCard(answer) } : {})
  };
}

export function dataInfo() {
  return {
    source: 'Scryfall',
    sourceUpdatedAt: CARD_DATA_UPDATED_AT,
    totalKnownPaperCards: cards.length,
    releasedCardCount: currentCardCount(),
    gameSetCount: SET_TIMELINE.length
  };
}

export class GameError extends Error {
  constructor(message, status = 400, code = 'GAME_ERROR') {
    super(message);
    this.name = 'GameError';
    this.status = status;
    this.code = code;
  }
}
