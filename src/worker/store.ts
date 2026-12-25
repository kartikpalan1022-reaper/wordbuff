// Everything Wordbuff keeps in D1: players, today's progress, one result per player per day,
// the crowd's opening words and rate-limit counters. Stats and streaks are worked out from the
// results, so they are always consistent with them (and with a guest merged into an account).

import { MAX_GUESSES, markGuess, type Mark } from '../shared/marks'

export interface Row {
  word: string
  marks: Mark[]
}

export type GameStatus = 'new' | 'playing' | 'won' | 'lost'

export interface Game {
  day: number
  rows: Row[]
  status: GameStatus
  hard: boolean
  /** Started on its own day, so it ranks on that day's board and counts toward streaks. */
  counted: boolean
  /** Only once the game is over. */
  answer?: string
  ms?: number
}

export interface Stats {
  played: number
  wins: number
  /** Solved days in a row, still alive (it ends today or yesterday). */
  streak: number
  best: number
  /** Wins in 1 to 6 guesses. */
  dist: number[]
}

export interface BoardEntry {
  rank: number
  handle: string
  verified: boolean
  guesses: number
  ms: number
  me: boolean
}

export interface Board {
  day: number
  entries: BoardEntry[]
  me: { rank: number; guesses: number; ms: number } | null
  solvers: number
}

export interface StreakEntry {
  rank: number
  handle: string
  verified: boolean
  streak: number
  me: boolean
}

export interface StreakBoard {
  entries: StreakEntry[]
  me: { rank: number; streak: number } | null
}

export interface Crowd {
  players: number
  solved: number
  /** Solves in 1 to 6 guesses. */
  dist: number[]
  openers: Array<{ word: string; share: number }>
}

const SCHEMA = [
  // Same table verify-game-token.ts makes on first use, so the sweep below can always run.
  'CREATE TABLE IF NOT EXISTS fb_game_sessions (token_hash TEXT PRIMARY KEY, player_id TEXT NOT NULL, handle TEXT NOT NULL, display_name TEXT NOT NULL, authenticated INTEGER NOT NULL DEFAULT 0, origin TEXT NOT NULL, expires_at INTEGER NOT NULL)',
  'CREATE TABLE IF NOT EXISTS players (player_id TEXT PRIMARY KEY, handle TEXT NOT NULL, verified INTEGER NOT NULL DEFAULT 0, played INTEGER NOT NULL DEFAULT 0, wins INTEGER NOT NULL DEFAULT 0, streak INTEGER NOT NULL DEFAULT 0, streak_day INTEGER NOT NULL DEFAULT 0, best_streak INTEGER NOT NULL DEFAULT 0, dist TEXT NOT NULL DEFAULT \'0,0,0,0,0,0\', updated_at INTEGER NOT NULL)',
  'CREATE INDEX IF NOT EXISTS players_streak ON players(streak_day, streak)',
  'CREATE TABLE IF NOT EXISTS progress (player_id TEXT NOT NULL, day INTEGER NOT NULL, words TEXT NOT NULL DEFAULT \'\', hard INTEGER NOT NULL DEFAULT 0, counted INTEGER NOT NULL, started_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, PRIMARY KEY (player_id, day))',
  'CREATE TABLE IF NOT EXISTS results (player_id TEXT NOT NULL, day INTEGER NOT NULL, solved INTEGER NOT NULL, guesses INTEGER NOT NULL, ms INTEGER NOT NULL, hard INTEGER NOT NULL, counted INTEGER NOT NULL, finished_at INTEGER NOT NULL, PRIMARY KEY (player_id, day))',
  'CREATE INDEX IF NOT EXISTS results_board ON results(day, counted, solved, guesses, ms, finished_at)',
  'CREATE TABLE IF NOT EXISTS openers (day INTEGER NOT NULL, word TEXT NOT NULL, n INTEGER NOT NULL, PRIMARY KEY (day, word))',
  'CREATE TABLE IF NOT EXISTS rate (bucket TEXT PRIMARY KEY, n INTEGER NOT NULL, expires_at INTEGER NOT NULL)',
  'CREATE INDEX IF NOT EXISTS rate_expiry ON rate(expires_at)',
  'CREATE TABLE IF NOT EXISTS guest_merges (guest_id TEXT PRIMARY KEY, account_id TEXT NOT NULL, merged_at INTEGER NOT NULL)',
]

const ready = new WeakMap<D1Database, Promise<void>>()

export function ensureSchema(db: D1Database): Promise<void> {
  let pending = ready.get(db)
  if (!pending) {
    pending = db
      .batch(SCHEMA.map((sql) => db.prepare(sql)))
      .then(() => undefined)
      .catch((error) => {
        ready.delete(db)
        throw error
      })
    ready.set(db, pending)
  }
  return pending
}

/** Adds one to a counter that lasts `windowMs`; resolves to the count, this one included. */
export async function bump(db: D1Database, key: string, windowMs: number, nowMs: number): Promise<number> {
  const window = Math.floor(nowMs / windowMs)
  const row = await db
    .prepare(
      'INSERT INTO rate (bucket, n, expires_at) VALUES (?, 1, ?) ON CONFLICT(bucket) DO UPDATE SET n = n + 1 RETURNING n',
    )
    .bind(`${key}:${window}`, (window + 1) * windowMs)
    .first<{ n: number }>()
  return row?.n ?? 1
}

export async function sweepExpired(db: D1Database, nowMs: number): Promise<void> {
  await db.batch([
    db.prepare('DELETE FROM rate WHERE expires_at < ?').bind(nowMs),
    db.prepare('DELETE FROM fb_game_sessions WHERE expires_at < ?').bind(nowMs),
  ])
}

export async function upsertPlayer(
  db: D1Database,
  player: { playerId: string; handle: string; verified: boolean },
  nowMs: number,
): Promise<void> {
  await db
    .prepare(
      'INSERT INTO players (player_id, handle, verified, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(player_id) DO UPDATE SET handle = excluded.handle, verified = excluded.verified',
    )
    .bind(player.playerId, player.handle, player.verified ? 1 : 0, nowMs)
    .run()
}

interface ProgressRow {
  words: string
  hard: number
  counted: number
  started_at: number
}

interface ResultRow {
  solved: number
  guesses: number
  ms: number
}

const splitWords = (words: string) => (words ? words.split(',') : [])

/** A player's game for a day: rows marked against the answer, which shows only once it is over. */
export async function loadGame(db: D1Database, playerId: string, day: number, answer: string): Promise<Game> {
  const [progress, result] = await Promise.all([
    db
      .prepare('SELECT words, hard, counted, started_at FROM progress WHERE player_id = ? AND day = ?')
      .bind(playerId, day)
      .first<ProgressRow>(),
    db
      .prepare('SELECT solved, guesses, ms FROM results WHERE player_id = ? AND day = ?')
      .bind(playerId, day)
      .first<ResultRow>(),
  ])
  const rows = splitWords(progress?.words ?? '').map((word) => ({ word, marks: markGuess(word, answer) }))
  const game: Game = {
    day,
    rows,
    status: result ? (result.solved ? 'won' : 'lost') : progress ? 'playing' : 'new',
    hard: Boolean(progress?.hard),
    counted: Boolean(progress?.counted),
  }
  if (result) {
    game.answer = answer
    game.ms = result.ms
  }
  return game
}

/** Opens a day for a player (starting its clock) if they have not opened it already. */
export async function startGame(
  db: D1Database,
  playerId: string,
  day: number,
  today: number,
  nowMs: number,
): Promise<void> {
  await db
    .prepare(
      'INSERT INTO progress (player_id, day, words, hard, counted, started_at, updated_at) VALUES (?, ?, \'\', 0, ?, ?, ?) ON CONFLICT(player_id, day) DO NOTHING',
    )
    .bind(playerId, day, day === today ? 1 : 0, nowMs, nowMs)
    .run()
}

/**
 * Saves a scored guess. Writes only if the stored guesses are still the ones it was scored
 * against, so two tabs guessing at once cannot both add a row. Resolves false when it lost
 * that race.
 */
export async function saveGuess(
  db: D1Database,
  input: {
    playerId: string
    day: number
    before: string[]
    word: string
    hard: boolean
    counted: boolean
    startedAt: number
    /** Set when this guess ends the game. */
    finished: { solved: boolean } | null
    nowMs: number
  },
): Promise<boolean> {
  const words = [...input.before, input.word].join(',')
  const update = await db
    .prepare('UPDATE progress SET words = ?, hard = ?, updated_at = ? WHERE player_id = ? AND day = ? AND words = ?')
    .bind(words, input.hard ? 1 : 0, input.nowMs, input.playerId, input.day, input.before.join(','))
    .run()
  if (!update.meta.changes) return false
  const writes: D1PreparedStatement[] = []
  if (input.before.length === 0 && input.counted) {
    // Openers come only from games played on their day, so the crowd is that day's players.
    writes.push(
      db
        .prepare('INSERT INTO openers (day, word, n) VALUES (?, ?, 1) ON CONFLICT(day, word) DO UPDATE SET n = n + 1')
        .bind(input.day, input.word),
    )
  }
  if (input.finished) {
    writes.push(
      db
        .prepare(
          'INSERT INTO results (player_id, day, solved, guesses, ms, hard, counted, finished_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(player_id, day) DO NOTHING',
        )
        .bind(
          input.playerId,
          input.day,
          input.finished.solved ? 1 : 0,
          input.before.length + 1,
          Math.max(1000, input.nowMs - input.startedAt),
          input.hard ? 1 : 0,
          input.counted ? 1 : 0,
          input.nowMs,
        ),
    )
  }
  if (writes.length) await db.batch(writes)
  if (input.finished && input.counted) await refreshStats(db, input.playerId, input.nowMs)
  return true
}

/** The stored progress a guess is scored against. */
export async function readProgress(db: D1Database, playerId: string, day: number) {
  const row = await db
    .prepare('SELECT words, hard, counted, started_at FROM progress WHERE player_id = ? AND day = ?')
    .bind(playerId, day)
    .first<ProgressRow>()
  if (!row) return null
  const done = await db
    .prepare('SELECT 1 AS done FROM results WHERE player_id = ? AND day = ?')
    .bind(playerId, day)
    .first<{ done: number }>()
  return {
    words: splitWords(row.words),
    hard: Boolean(row.hard),
    counted: Boolean(row.counted),
    startedAt: row.started_at,
    finished: Boolean(done),
  }
}

/** Works out stats and streaks from the counted results (the plays made on their own day). */
export function computeStats(rows: ReadonlyArray<{ day: number; solved: number; guesses: number }>) {
  const dist = [0, 0, 0, 0, 0, 0]
  let wins = 0
  let best = 0
  let run = 0
  let previous = 0
  let streak = 0
  let streakDay = 0
  for (const row of [...rows].sort((a, b) => a.day - b.day)) {
    if (row.solved) {
      wins += 1
      dist[Math.min(MAX_GUESSES, Math.max(1, row.guesses)) - 1]! += 1
      run = previous === row.day - 1 && run > 0 ? run + 1 : 1
      best = Math.max(best, run)
    } else {
      run = 0
    }
    previous = row.day
    streak = run
    streakDay = row.day
  }
  return { played: rows.length, wins, dist, best, streak, streakDay }
}

export async function refreshStats(db: D1Database, playerId: string, nowMs: number): Promise<void> {
  const { results } = await db
    .prepare('SELECT day, solved, guesses FROM results WHERE player_id = ? AND counted = 1')
    .bind(playerId)
    .all<{ day: number; solved: number; guesses: number }>()
  const stats = computeStats(results ?? [])
  await db
    .prepare(
      'UPDATE players SET played = ?, wins = ?, streak = ?, streak_day = ?, best_streak = ?, dist = ?, updated_at = ? WHERE player_id = ?',
    )
    .bind(stats.played, stats.wins, stats.streak, stats.streakDay, stats.best, stats.dist.join(','), nowMs, playerId)
    .run()
}

const liveStreak = (streak: number, streakDay: number, today: number) => (streakDay >= today - 1 ? streak : 0)

export async function loadStats(db: D1Database, playerId: string, today: number): Promise<Stats> {
  const row = await db
    .prepare('SELECT played, wins, streak, streak_day, best_streak, dist FROM players WHERE player_id = ?')
    .bind(playerId)
    .first<{ played: number; wins: number; streak: number; streak_day: number; best_streak: number; dist: string }>()
  if (!row) return { played: 0, wins: 0, streak: 0, best: 0, dist: [0, 0, 0, 0, 0, 0] }
  const dist = row.dist.split(',').map((n) => Number(n) || 0)
  return {
    played: row.played,
    wins: row.wins,
    streak: liveStreak(row.streak, row.streak_day, today),
    best: row.best_streak,
    dist: [0, 1, 2, 3, 4, 5].map((i) => dist[i] ?? 0),
  }
}

/** A day's board: solved on the day, fewest guesses first, then the fastest. */
export async function loadBoard(db: D1Database, day: number, playerId: string, limit = 10): Promise<Board> {
  const [top, mine, count] = await Promise.all([
    db
      .prepare(
        'SELECT r.player_id, p.handle, p.verified, r.guesses, r.ms FROM results r JOIN players p ON p.player_id = r.player_id WHERE r.day = ? AND r.counted = 1 AND r.solved = 1 ORDER BY r.guesses, r.ms, r.finished_at LIMIT ?',
      )
      .bind(day, limit)
      .all<{ player_id: string; handle: string; verified: number; guesses: number; ms: number }>(),
    db
      .prepare('SELECT guesses, ms, finished_at FROM results WHERE player_id = ? AND day = ? AND counted = 1 AND solved = 1')
      .bind(playerId, day)
      .first<{ guesses: number; ms: number; finished_at: number }>(),
    db
      .prepare('SELECT COUNT(*) AS n FROM results WHERE day = ? AND counted = 1 AND solved = 1')
      .bind(day)
      .first<{ n: number }>(),
  ])
  let me: Board['me'] = null
  if (mine) {
    const ahead = await db
      .prepare(
        'SELECT COUNT(*) AS n FROM results WHERE day = ? AND counted = 1 AND solved = 1 AND (guesses < ? OR (guesses = ? AND (ms < ? OR (ms = ? AND finished_at < ?))))',
      )
      .bind(day, mine.guesses, mine.guesses, mine.ms, mine.ms, mine.finished_at)
      .first<{ n: number }>()
    me = { rank: (ahead?.n ?? 0) + 1, guesses: mine.guesses, ms: mine.ms }
  }
  return {
    day,
    entries: (top.results ?? []).map((row, i) => ({
      rank: i + 1,
      handle: row.handle,
      verified: Boolean(row.verified),
      guesses: row.guesses,
      ms: row.ms,
      me: row.player_id === playerId,
    })),
    me,
    solvers: count?.n ?? 0,
  }
}

/** The longest streaks still alive. */
export async function loadStreaks(db: D1Database, today: number, playerId: string, limit = 10): Promise<StreakBoard> {
  const [top, mine] = await Promise.all([
    db
      .prepare(
        'SELECT player_id, handle, verified, streak FROM players WHERE streak_day >= ? AND streak > 0 ORDER BY streak DESC, streak_day DESC, updated_at LIMIT ?',
      )
      .bind(today - 1, limit)
      .all<{ player_id: string; handle: string; verified: number; streak: number }>(),
    db
      .prepare('SELECT streak, streak_day FROM players WHERE player_id = ?')
      .bind(playerId)
      .first<{ streak: number; streak_day: number }>(),
  ])
  let me: StreakBoard['me'] = null
  const mineLive = mine ? liveStreak(mine.streak, mine.streak_day, today) : 0
  if (mineLive > 0) {
    const ahead = await db
      .prepare('SELECT COUNT(*) AS n FROM players WHERE streak_day >= ? AND streak > ?')
      .bind(today - 1, mineLive)
      .first<{ n: number }>()
    me = { rank: (ahead?.n ?? 0) + 1, streak: mineLive }
  }
  return {
    entries: (top.results ?? []).map((row, i) => ({
      rank: i + 1,
      handle: row.handle,
      verified: Boolean(row.verified),
      streak: row.streak,
      me: row.player_id === playerId,
    })),
    me,
  }
}

/** How everyone did on a day (plays made on the day only). */
export async function loadCrowd(db: D1Database, day: number): Promise<Crowd> {
  const [groups, openers] = await Promise.all([
    db
      .prepare('SELECT solved, guesses, COUNT(*) AS n FROM results WHERE day = ? AND counted = 1 GROUP BY solved, guesses')
      .bind(day)
      .all<{ solved: number; guesses: number; n: number }>(),
    db
      .prepare('SELECT word, n, (SELECT SUM(n) FROM openers WHERE day = ?) AS total FROM openers WHERE day = ? ORDER BY n DESC, word LIMIT 3')
      .bind(day, day)
      .all<{ word: string; n: number; total: number }>(),
  ])
  const dist = [0, 0, 0, 0, 0, 0]
  let players = 0
  let solved = 0
  for (const row of groups.results ?? []) {
    players += row.n
    if (row.solved) {
      solved += row.n
      dist[Math.min(MAX_GUESSES, Math.max(1, row.guesses)) - 1]! += row.n
    }
  }
  return {
    players,
    solved,
    dist,
    openers: (openers.results ?? []).map((row) => ({ word: row.word, share: row.total ? row.n / row.total : 0 })),
  }
}

/** The player's finished and unfinished days, for the archive. */
export async function loadArchive(db: D1Database, playerId: string) {
  const [results, progress] = await Promise.all([
    db
      .prepare('SELECT day, solved, guesses, counted FROM results WHERE player_id = ?')
      .bind(playerId)
      .all<{ day: number; solved: number; guesses: number; counted: number }>(),
    db
      .prepare('SELECT day FROM progress WHERE player_id = ? AND words != \'\'')
      .bind(playerId)
      .all<{ day: number }>(),
  ])
  const days: Record<number, { status: GameStatus; guesses?: number; counted?: boolean }> = {}
  for (const row of progress.results ?? []) days[row.day] = { status: 'playing' }
  for (const row of results.results ?? []) {
    days[row.day] = { status: row.solved ? 'won' : 'lost', guesses: row.guesses, counted: Boolean(row.counted) }
  }
  return days
}
