import { describe, expect, test } from 'bun:test'

import { GUESSES_PER_MINUTE } from '../src/worker/index'
import { answerForDay } from '../src/worker/puzzles'
import { ensureSchema, readProgress, saveGuess, startGame } from '../src/worker/store'
import { harness } from './support/harness'

// Day 1 is "spark", day 2 "brave", day 3 "cloud" (src/worker/data/puzzles.ts).
const MISSES = ['crane', 'blitz', 'mound', 'chewy', 'fifth', 'gecko']

describe('playing a day', () => {
  test('the Worker marks each guess and keeps the answer back until the day is over', async () => {
    const h = await harness()
    const token = await h.guest('witty_vowel_42')
    const fresh = await h.state(token)
    expect(fresh.status).toBe(200)
    expect(fresh.json.today).toBe(1)
    expect(fresh.json.game).toMatchObject({ day: 1, date: '2026-12-12', status: 'new', rows: [] })
    expect(JSON.stringify(fresh.json)).not.toContain('spark')

    const first = await h.guess(token, 'crane')
    expect(first.status).toBe(200)
    expect(first.json.row).toEqual({ word: 'crane', marks: ['out', 'loose', 'set', 'out', 'out'] })
    expect(first.json.game.status).toBe('playing')
    expect(first.json.game.answer).toBeUndefined()
    expect(JSON.stringify(first.json)).not.toContain('spark')

    // Not a word, or not five letters: refused, and no try is used up.
    const notWord = await h.guess(token, 'xqzvj')
    expect(notWord.status).toBe(422)
    expect(notWord.json.code).toBe('not-a-word')
    expect((await h.guess(token, 'abc')).status).toBe(400)
    expect((await h.guess(token, 'CRANE ')).status).toBe(200)

    // A reload resumes mid-puzzle, rows and marks included.
    const reload = await h.state(token)
    expect(reload.json.game.rows.map((row: { word: string }) => row.word)).toEqual(['crane', 'crane'])
    expect(reload.json.game.rows[0].marks).toEqual(['out', 'loose', 'set', 'out', 'out'])
    expect(reload.json.crowd).toBeNull()

    const win = await h.guess(token, 'spark')
    expect(win.json.game).toMatchObject({ status: 'won', answer: 'spark' })
    expect(win.json.stats).toEqual({ played: 1, wins: 1, streak: 1, best: 1, dist: [0, 0, 1, 0, 0, 0] })
    expect(win.json.board.me.rank).toBe(1)
    expect(win.json.board.entries[0]).toMatchObject({ rank: 1, handle: 'witty_vowel_42', guesses: 3, me: true })
    expect(win.json.crowd).toEqual({ players: 1, solved: 1, dist: [0, 0, 1, 0, 0, 0], openers: [{ word: 'crane', share: 1 }] })

    // One result per player per day: the day is closed now.
    expect((await h.guess(token, 'spark')).status).toBe(409)
  })

  test('six misses end the day and reveal the answer', async () => {
    const h = await harness()
    const token = await h.guest('quiet_quill_10')
    const end = await h.play(token, MISSES)
    expect(end.json.game).toMatchObject({ status: 'lost', answer: 'spark' })
    expect(end.json.game.rows).toHaveLength(6)
    expect(end.json.stats).toMatchObject({ played: 1, wins: 0, streak: 0 })
    expect(end.json.crowd).toMatchObject({ players: 1, solved: 0 })
    expect((await h.guess(token, 'spark')).status).toBe(409)
  })

  test('the Worker decides the day: future days are refused, past days play as the archive', async () => {
    const h = await harness()
    const token = await h.guest('keen_comma_31')
    expect((await h.guess(token, 'brave', 2)).json.code).toBe('future')
    expect((await h.state(token, 2)).status).toBe(400)
    expect((await h.call('/api/start', { token, body: { day: 9 } })).status).toBe(400)

    h.toDay(3)
    const today = await h.state(token)
    expect(today.json.today).toBe(3)
    expect(today.json.game.day).toBe(3)
    expect(today.json.nextAt).toBe(Date.UTC(2026, 11, 15))

    // Day 1 from the archive: playable, but it ranks nowhere and is not in the day's crowd.
    const archived = await h.play(token, ['crane', 'spark'], 1)
    expect(archived.json.game).toMatchObject({ day: 1, status: 'won', counted: false, answer: 'spark' })
    expect(archived.json.board.me).toBeNull()
    expect(archived.json.board.entries).toEqual([])
    expect(archived.json.crowd.players).toBe(0)
    expect(archived.json.stats).toMatchObject({ played: 0, streak: 0 })
    const archive = await h.call('/api/archive', { token })
    expect(archive.json.days).toEqual({ '1': { status: 'won', guesses: 2, counted: false } })
  })

  test('starting a day starts its clock', async () => {
    const h = await harness()
    const token = await h.guest('calm_cipher_77')
    await h.call('/api/start', { token, body: {} })
    h.clock.now += 90_000
    const win = await h.guess(token, 'spark')
    expect(win.json.game.ms).toBe(90_000)
  })
})

describe('the crowd and the boards', () => {
  test('a second player sees the first on the board and in the crowd; ranks go by guesses, then time', async () => {
    const h = await harness()
    const ana = await h.guest('ana_reads')
    const ben = await h.guest('ben_types')
    const cy = await h.guest('cy_guesses')
    const dee = await h.guest('dee_tries')

    await h.call('/api/start', { token: ana, body: {} })
    await h.play(ana, ['crane', 'spark'], undefined, 60_000) // 2 guesses, 120 s
    const benStart = await h.state(ben)
    expect(benStart.json.board.entries.map((e: { handle: string }) => e.handle)).toEqual(['ana_reads'])
    expect(benStart.json.board.me).toBeNull()
    expect(benStart.json.crowd).toBeNull()

    await h.call('/api/start', { token: ben, body: {} })
    await h.play(ben, ['stair', 'spark'], undefined, 5_000) // 2 guesses, 10 s
    await h.play(cy, ['crane', 'shark', 'spark'])
    await h.play(dee, MISSES)

    const seen = await h.state(dee)
    expect(seen.json.board.entries.map((e: any) => [e.rank, e.handle, e.guesses])).toEqual([
      [1, 'ben_types', 2],
      [2, 'ana_reads', 2],
      [3, 'cy_guesses', 3],
    ])
    expect(seen.json.board.solvers).toBe(3)
    expect(seen.json.board.me).toBeNull()
    expect(seen.json.crowd.players).toBe(4)
    expect(seen.json.crowd.solved).toBe(3)
    expect(seen.json.crowd.dist).toEqual([0, 2, 1, 0, 0, 0])
    expect(seen.json.crowd.openers[0]).toEqual({ word: 'crane', share: 0.75 })

    const anaView = await h.state(ana)
    expect(anaView.json.board.me).toEqual({ rank: 2, guesses: 2, ms: 120_000 })
    expect(anaView.json.board.entries.find((e: any) => e.me).handle).toBe('ana_reads')
  })

  test('streaks count days solved in a row on the day, and stay alive until a day is missed', async () => {
    const h = await harness()
    const token = await h.guest('spry_serif_12')
    const rival = await h.guest('bold_tilde_55')
    for (const day of [1, 2, 3]) {
      h.toDay(day)
      const end = await h.play(token, [answerForDay(day)])
      expect(end.json.stats.streak).toBe(day)
    }
    h.toDay(3, 20)
    await h.play(rival, [answerForDay(3)])

    h.toDay(4)
    const alive = await h.state(token)
    expect(alive.json.stats).toMatchObject({ played: 3, wins: 3, streak: 3, best: 3, dist: [3, 0, 0, 0, 0, 0] })
    expect(alive.json.streaks.entries.map((e: any) => [e.handle, e.streak])).toEqual([
      ['spry_serif_12', 3],
      ['bold_tilde_55', 1],
    ])
    expect(alive.json.streaks.me).toEqual({ rank: 1, streak: 3 })

    h.toDay(5)
    const broken = await h.state(token)
    expect(broken.json.stats).toMatchObject({ streak: 0, best: 3 })
    expect(broken.json.streaks.entries).toEqual([])
    expect((await h.play(token, [answerForDay(5)])).json.stats).toMatchObject({ streak: 1, best: 3, played: 4 })

    h.toDay(6)
    expect((await h.play(token, MISSES)).json.stats).toMatchObject({ streak: 0, best: 3, played: 5, wins: 4 })
  })
})

describe('rules the Worker enforces', () => {
  test('hard mode is chosen with the first guess and checked on the server', async () => {
    const h = await harness()
    const token = await h.guest('hard_player')
    expect((await h.guess(token, 'stone', 1, true)).json.game.hard).toBe(true)
    const refused = await h.guess(token, 'crane', 1, true)
    expect(refused.status).toBe(422)
    expect(refused.json).toEqual({ code: 'hard', error: '1st letter must be S' })
    // Leaving the flag off does not turn it off; saying false does.
    expect((await h.guess(token, 'crane', 1)).status).toBe(422)
    expect((await h.guess(token, 'shark', 1, true)).status).toBe(200)
    expect((await h.guess(token, 'crane', 1, false)).json.game.hard).toBe(false)

    // It cannot be turned on after the first guess.
    const easy = await h.guest('easy_player')
    await h.guess(easy, 'stone', 1, false)
    const late = await h.guess(easy, 'crane', 1, true)
    expect(late.status).toBe(200)
    expect(late.json.game.hard).toBe(false)
  })

  test('guesses are rate-limited per player', async () => {
    const h = await harness()
    const token = await h.guest('fast_fingers')
    for (let i = 0; i < GUESSES_PER_MINUTE; i++) expect((await h.guess(token, 'qqqqq')).status).toBe(422)
    expect((await h.guess(token, 'crane')).status).toBe(429)
    h.clock.now += 60_000
    expect((await h.guess(token, 'crane')).status).toBe(200)
  })

  test('writes from another site, and calls without a session, are refused', async () => {
    const h = await harness()
    const token = await h.guest('safe_player')
    const foreign = await h.call('/api/guess', { token, body: { word: 'crane' }, headers: { Origin: 'https://evil.example' } })
    expect(foreign.status).toBe(403)
    expect((await h.call('/api/state')).status).toBe(401)
    expect((await h.call('/api/state', { token: 'fbs_not-a-real-token' })).status).toBe(401)
  })

  test('two tabs cannot both add the same row', async () => {
    const h = await harness()
    const db = h.env.DB!
    await ensureSchema(db)
    await startGame(db, 'guest:tabs', 1, 1, h.clock.now)
    const seen = await readProgress(db, 'guest:tabs', 1)
    const base = { playerId: 'guest:tabs', day: 1, before: seen!.words, hard: false, counted: true, startedAt: 0, finished: null, nowMs: h.clock.now }
    expect(await saveGuess(db, { ...base, word: 'crane' })).toBe(true)
    expect(await saveGuess(db, { ...base, word: 'stone' })).toBe(false)
    expect((await readProgress(db, 'guest:tabs', 1))!.words).toEqual(['crane'])
  })
})

describe('guests', () => {
  test('a returning guest resumes as the same player, and can rename', async () => {
    const h = await harness()
    const token = await h.guest('brisk_glyph_20')
    await h.play(token, ['crane', 'spark'])
    const back = await h.call('/api/session', { token, body: { resume: true, handle: 'brisk_glyph_20' } })
    expect(back.json.authenticated).toBe(false)
    const again = await h.state(back.json.token)
    expect(again.json.game.status).toBe('won')

    const renamed = await h.call('/api/session', { token: back.json.token, body: { resume: true, handle: 'Wordsmith' } })
    expect(renamed.json.handle).toBe('Wordsmith')
    expect((await h.state(renamed.json.token)).json.board.entries[0].handle).toBe('Wordsmith')
  })

  test('nobody is ever called "guest", and nothing that looks like an email is shown', async () => {
    const h = await harness()
    const named = await h.call('/api/session', { body: { handle: 'guest' } })
    expect(named.json.handle.toLowerCase()).not.toBe('guest')
    const email = await h.call('/api/session', { body: { handle: 'me@example.com' }, headers: { 'CF-Connecting-IP': '10.9.9.9' } })
    expect(email.json.handle).not.toContain('@')
  })

  test('new sessions are rate-limited per address', async () => {
    const h = await harness()
    const statuses: number[] = []
    for (let i = 0; i < 22; i++) {
      statuses.push((await h.call('/api/session', { body: {}, headers: { 'CF-Connecting-IP': '10.1.1.1' } })).status)
    }
    expect(statuses.filter((s) => s === 429)).toHaveLength(2)
  })
})
