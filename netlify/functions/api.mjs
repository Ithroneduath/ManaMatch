import {
  MAX_GUESSES,
  GAME_EPOCH,
  GAME_TIME_ZONE,
  GameError,
  puzzleDateNow,
  puzzleNumber,
  validatePuzzleDate,
  searchCards,
  createGameSession,
  acceptGameGuess,
  assertSecureSecret,
  dataInfo
} from '../lib/game.mjs';

function json(data, status = 200) {
  return Response.json(data, {
    status,
    headers: {
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Content-Type': 'application/json; charset=utf-8'
    }
  });
}

function routePath(req) {
  const pathname = new URL(req.url).pathname.replace(/\/+$/, '');
  return pathname || '/';
}

async function bodyJson(req) {
  if (req.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') {
    throw new GameError('Content-Type must be application/json.', 415, 'BAD_CONTENT_TYPE');
  }
  const size = Number(req.headers.get('content-length') || 0);
  if (size > 8192) throw new GameError('Request is too large.', 413, 'BODY_TOO_LARGE');
  const text = await req.text();
  if (Buffer.byteLength(text) > 8192) throw new GameError('Request is too large.', 413, 'BODY_TOO_LARGE');
  try {
    const body = JSON.parse(text);
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('Invalid body');
    return body;
  } catch {
    throw new GameError('Invalid JSON object.', 400, 'BAD_JSON');
  }
}

function handleInfo() {
  const today = puzzleDateNow();
  return json({
    app: 'ManaMatch',
    today,
    epoch: GAME_EPOCH,
    timeZone: GAME_TIME_ZONE,
    puzzleNumber: puzzleNumber(today),
    maxGuesses: MAX_GUESSES,
    data: dataInfo()
  });
}

function handleSearch(req) {
  const url = new URL(req.url);
  const q = (url.searchParams.get('q') || '').slice(0, 100);
  const date = validatePuzzleDate(url.searchParams.get('date') || puzzleDateNow());
  return json({ results: searchCards(q, date, 12) });
}

async function handleStart(req) {
  const body = await bodyJson(req);
  const mode = body.mode ?? 'daily';
  return json(createGameSession(mode, body.date));
}

async function handleGuess(req) {
  const body = await bodyJson(req);
  // Client-provided attempts/modes/dates are NEVER trusted. The encrypted
  // session binds puzzle identity and the complete accepted guess history.
  return json(acceptGameGuess(body.token, body.cardId));
}

export default async (req) => {
  try {
    const path = routePath(req);
    assertSecureSecret();
    if (path === '/api/info' && req.method === 'GET') return handleInfo();
    if (path === '/api/search' && req.method === 'GET') return handleSearch(req);
    if (path === '/api/game/start' && req.method === 'POST') return await handleStart(req);
    if (path === '/api/guess' && req.method === 'POST') return await handleGuess(req);
    return json({ error: 'Not found.' }, 404);
  } catch (error) {
    if (error instanceof GameError) {
      return json({ error: error.message, code: error.code }, error.status);
    }
    console.error(error);
    return json({ error: 'Unexpected server error.' }, 500);
  }
};

export const config = {
  path: '/api/*',
  rateLimit: {
    windowLimit: 100,
    windowSize: 60,
    aggregateBy: ['ip', 'domain']
  }
};
