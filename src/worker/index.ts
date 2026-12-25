// Wordbuff's Worker. It holds the answers and the dictionary, decides which day it is, marks
// every guess and keeps players, progress, results and the crowd in D1. The browser only ever
// learns an answer once that player has solved or failed the day.

import { dayDate, dayNumber, dayStartsAt } from '../shared/day'
import { MAX_GUESSES, WORD_LENGTH, hardModeProblem, isSolved, markGuess } from '../shared/marks'
import { mergeGuestIntoAccount } from './guest-merge'
import { answerForDay, isValidGuess } from './puzzles'
import {
  bump,
  ensureSchema,
  loadArchive,
  loadBoard,
  loadCrowd,
  loadGame,
  loadStats,
  loadStreaks,
  readProgress,
  saveGuess,
  startGame,
  sweepExpired,
  upsertPlayer,
  type Game,
} from './store'
import {
  FREEBUFF_FRAME_ANCESTORS_CSP,
  createGameSessionStore,
  extractBearerToken,
  isSameOriginWrite,
  resolveExpectedOrigin,
  sha256Hex,
  type GameSessionUser,
  type JwkSet,
} from './verify-game-token'

export interface WorkerEnv {
  ASSETS?: { fetch(request: Request): Promise<Response> }
  DB?: D1Database
  APP_ORIGIN?: string
}

export interface HandleWorkerOptions {
  /** Tests and the local harness: a throwaway signing key instead of Freebuff's. */
  jwks?: JwkSet
  fetchImpl?: typeof fetch
  nowMs?: () => number
}

const SESSION_TTL_MS = 180 * 86_400_000
/** Guesses (valid or not) a player may send in a minute. */
export const GUESSES_PER_MINUTE = 30
/** Sessions one address may open in a minute. */
export const SESSIONS_PER_MINUTE = 20

const sessions = createGameSessionStore({ ttlMs: SESSION_TTL_MS, guestPrefix: 'reader' })

const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'private, no-store',
      'Content-Security-Policy': FREEBUFF_FRAME_ANCESTORS_CSP,
    },
  })

const fail = (status: number, code: string, error: string) => json({ code, error }, status)

function withFraming(response: Response): Response {
  const headers = new Headers(response.headers)
  // Community embeds the game in an iframe: never X-Frame-Options, only frame-ancestors.
  headers.delete('X-Frame-Options')
  headers.set('Content-Security-Policy', FREEBUFF_FRAME_ANCESTORS_CSP)
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers })
}

async function readJson(request: Request, maxBytes = 4096): Promise<Record<string, unknown>> {
  const text = await request.text().catch(() => '')
  if (!text || text.length > maxBytes) return {}
  try {
    const value = JSON.parse(text) as unknown
    return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}

/** The day a request asks about: today when absent, refused when it is in the future. */
function pickDay(raw: unknown, today: number): number | 'future' | null {
  if (raw === undefined || raw === null || raw === '') return today
  const day = typeof raw === 'number' ? raw : Number(raw)
  if (!Number.isInteger(day) || day < 1) return null
  if (day > today) return 'future'
  return day
}

function publicGame(game: Game) {
  return {
    day: game.day,
    date: dayDate(game.day),
    rows: game.rows,
    status: game.status,
    hard: game.hard,
    counted: game.counted,
    ...(game.answer ? { answer: game.answer, ms: game.ms } : {}),
  }
}

/** Stats, boards and (once this player has finished the day) the crowd. */
async function standings(db: D1Database, user: GameSessionUser, game: Game, today: number) {
  const over = game.status === 'won' || game.status === 'lost'
  const [stats, board, streaks, crowd] = await Promise.all([
    loadStats(db, user.playerId, today),
    loadBoard(db, game.day, user.playerId),
    loadStreaks(db, today, user.playerId),
    over ? loadCrowd(db, game.day) : Promise.resolve(null),
  ])
  return { stats, board, streaks, crowd }
}

export async function handleWorkerRequest(
  request: Request,
  env: WorkerEnv,
  options?: HandleWorkerOptions,
): Promise<Response> {
  const url = new URL(request.url)
  const path = url.pathname
  if (!path.startsWith('/api/')) {
    if (!env.ASSETS) return new Response('Not found', { status: 404 })
    return withFraming(await env.ASSETS.fetch(request))
  }

  const nowMs = options?.nowMs?.() ?? Date.now()
  const today = dayNumber(nowMs)
  const origin = resolveExpectedOrigin(request, env)
  const verify = options ? { jwks: options.jwks, fetchImpl: options.fetchImpl, nowMs } : undefined

  if (request.method !== 'GET' && !isSameOriginWrite(request, origin)) {
    return fail(403, 'origin', 'Cross-origin request refused.')
  }
  if (path === '/api/health') return json({ ok: true, today, db: Boolean(env.DB) })
  if (!env.DB) return fail(503, 'no-database', 'This site has no database yet.')
  const db = env.DB
  await ensureSchema(db)

  // A visitor becomes a lasting guest; a Freebuff sign-in becomes fb:<sub> and takes over the
  // guest's days once.
  if (path === '/api/session') {
    if (request.method !== 'POST') return fail(405, 'method', 'Use POST.')
    const address = request.headers.get('CF-Connecting-IP') ?? 'local'
    if ((await bump(db, `s:${await sha256Hex(address)}`, 60_000, nowMs)) > SESSIONS_PER_MINUTE) {
      return fail(429, 'slow-down', 'Too many sign-ins. Try again in a minute.')
    }
    await sweepExpired(db, nowMs)
    const body = await readJson(request)
    const handle = typeof body.handle === 'string' && body.handle.toLowerCase() !== 'guest' ? body.handle : undefined
    if (body.resume === true && typeof body.bridgeToken !== 'string') {
      const presented = extractBearerToken(request)
      const resumed = await sessions.resumeGuestSession(request, { handle }, origin, db, verify)
      if (resumed) {
        if (presented) {
          // The old token keeps working a little longer (another tab may hold it), then lapses.
          await db
            .prepare('UPDATE fb_game_sessions SET expires_at = MIN(expires_at, ?) WHERE token_hash = ?')
            .bind(nowMs + 3_600_000, await sha256Hex(presented))
            .run()
        }
        await upsertPlayer(db, { playerId: resumed.user.playerId, handle: resumed.user.handle, verified: false }, nowMs)
        return json({
          playerId: resumed.user.playerId,
          handle: resumed.user.handle,
          authenticated: false,
          token: resumed.token,
          expiresAt: nowMs + SESSION_TTL_MS,
        })
      }
    }
    const issued = await sessions.issueSession(
      { bridgeToken: typeof body.bridgeToken === 'string' ? body.bridgeToken : undefined, handle },
      origin,
      db,
      verify,
    )
    if (!issued.ok) return fail(issued.status, 'session', issued.error)
    const user = issued.user
    await upsertPlayer(db, { playerId: user.playerId, handle: user.handle, verified: user.authenticated }, nowMs)
    let guestMerged = false
    if (user.authenticated && typeof body.guestToken === 'string') {
      const guest = await sessions.findGuestSession(body.guestToken, origin, db, verify)
      if (guest) guestMerged = (await mergeGuestIntoAccount(db, guest.playerId, user.playerId, nowMs)).merged
    }
    return json({
      playerId: user.playerId,
      handle: user.handle,
      authenticated: user.authenticated,
      token: issued.token,
      expiresAt: nowMs + SESSION_TTL_MS,
      guestMerged,
    })
  }

  const user = await sessions.authenticateRequest(request, origin, db, verify)
  if (!user) return fail(401, 'session', 'Sign in again.')
  if (today < 1) {
    return json({ code: 'not-yet', error: 'The first puzzle opens soon.', now: nowMs, opensAt: dayStartsAt(1) }, 425)
  }
  const clock = { now: nowMs, today, nextAt: dayStartsAt(today + 1) }

  if (path === '/api/state' && request.method === 'GET') {
    const day = pickDay(url.searchParams.get('day'), today)
    if (day === 'future') return fail(400, 'future', 'That puzzle is not out yet.')
    if (day === null) return fail(400, 'day', 'No such puzzle.')
    const game = await loadGame(db, user.playerId, day, answerForDay(day))
    return json({
      ...clock,
      me: { handle: user.handle, verified: user.authenticated },
      game: publicGame(game),
      ...(await standings(db, user, game, today)),
    })
  }

  if (path === '/api/archive' && request.method === 'GET') {
    return json({ ...clock, days: await loadArchive(db, user.playerId) })
  }

  if (path === '/api/start' && request.method === 'POST') {
    const body = await readJson(request)
    const day = pickDay(body.day, today)
    if (day === 'future') return fail(400, 'future', 'That puzzle is not out yet.')
    if (day === null) return fail(400, 'day', 'No such puzzle.')
    await startGame(db, user.playerId, day, today, nowMs)
    const game = await loadGame(db, user.playerId, day, answerForDay(day))
    return json({ ...clock, game: publicGame(game) })
  }

  if (path === '/api/guess' && request.method === 'POST') {
    if ((await bump(db, `g:${user.playerId}`, 60_000, nowMs)) > GUESSES_PER_MINUTE) {
      return fail(429, 'slow-down', 'Slow down a little.')
    }
    const body = await readJson(request)
    const day = pickDay(body.day, today)
    if (day === 'future') return fail(400, 'future', 'That puzzle is not out yet.')
    if (day === null) return fail(400, 'day', 'No such puzzle.')
    const word = typeof body.word === 'string' ? body.word.trim().toLowerCase() : ''
    if (!new RegExp(`^[a-z]{${WORD_LENGTH}}$`).test(word)) {
      return fail(400, 'length', `Guesses are ${WORD_LENGTH} letters.`)
    }
    await startGame(db, user.playerId, day, today, nowMs)
    const progress = await readProgress(db, user.playerId, day)
    if (!progress) return fail(500, 'progress', 'Could not open the puzzle.')
    if (progress.finished || progress.words.length >= MAX_GUESSES) {
      return fail(409, 'over', 'This puzzle is finished.')
    }
    if (!isValidGuess(word)) return fail(422, 'not-a-word', 'Not in the word list')
    const answer = answerForDay(day)
    const earlier = progress.words.map((w) => ({ word: w, marks: markGuess(w, answer) }))
    // Hard mode is chosen with the first guess. It can be turned off later, never on.
    const hard = progress.words.length === 0 ? body.hard === true : progress.hard && body.hard !== false
    if (hard) {
      const problem = hardModeProblem(word, earlier)
      if (problem) return fail(422, 'hard', problem)
    }
    const marks = markGuess(word, answer)
    const solved = isSolved(marks)
    const over = solved || progress.words.length + 1 >= MAX_GUESSES
    const saved = await saveGuess(db, {
      playerId: user.playerId,
      day,
      before: progress.words,
      word,
      hard,
      counted: progress.counted,
      startedAt: progress.startedAt,
      finished: over ? { solved } : null,
      nowMs,
    })
    if (!saved) return fail(409, 'stale', 'This puzzle changed in another tab. Reload to carry on.')
    const game = await loadGame(db, user.playerId, day, answer)
    return json({
      ...clock,
      row: { word, marks },
      game: publicGame(game),
      ...(over ? await standings(db, user, game, today) : {}),
    })
  }

  return fail(404, 'route', 'No such route.')
}

export default {
  fetch(request: Request, env: WorkerEnv): Promise<Response> {
    return handleWorkerRequest(request, env)
  },
}
