import { describe, expect, test } from 'bun:test'

import { answerForDay } from '../src/worker/puzzles'
import { harness } from './support/harness'

describe('Freebuff accounts through the fb-game-v1 bridge', () => {
  test('a signed-in player plays under their Freebuff handle', async () => {
    const h = await harness()
    const session = await h.signIn('pairwiseSubWordA1', 'victor_words')
    expect(session.status).toBe(200)
    expect(session.json).toMatchObject({ playerId: 'fb:pairwiseSubWordA1', handle: 'victor_words', authenticated: true })
    const token = session.json.token as string
    await h.play(token, ['crane', 'spark'])
    const board = (await h.state(token)).json.board
    expect(board.entries).toEqual([{ rank: 1, handle: 'victor_words', verified: true, guesses: 2, ms: 10_000, me: true }])

    // A new sign-in (a new tab) is the same player with the same day.
    const again = await h.signIn('pairwiseSubWordA1', 'victor_words')
    expect((await h.state(again.json.token)).json.game.status).toBe('won')
  })

  test('signing in moves the guest\'s days onto the account once, keeping the first finish of each day', async () => {
    const h = await harness()

    // Day 1: the guest (phone) finishes first; the account (laptop) finishes the same day later.
    const guest = await h.guest('phone_guest')
    await h.play(guest, ['crane', 'spark'])
    const laptop = (await h.signIn('pairwiseSubWordB2', 'ivy_lexicon')).json.token as string
    await h.play(laptop, ['stone', 'shark', 'stair', 'spark'])

    // Day 2: only the account plays. Day 3: only the guest. Day 4: the guest is midway.
    h.toDay(2)
    await h.play(laptop, [answerForDay(2)])
    h.toDay(3)
    await h.play(guest, ['crane', answerForDay(3)])
    h.toDay(4)
    await h.play(guest, ['crane'])

    const merged = await h.signIn('pairwiseSubWordB2', 'ivy_lexicon', guest)
    expect(merged.json.guestMerged).toBe(true)
    const token = merged.json.token as string

    const now = (await h.state(token)).json
    expect(now.game.rows.map((row: { word: string }) => row.word)).toEqual(['crane'])
    expect(now.stats).toEqual({ played: 3, wins: 3, streak: 3, best: 3, dist: [1, 2, 0, 0, 0, 0] })
    const day1 = (await h.state(token, 1)).json
    expect(day1.game.rows.map((row: { word: string }) => row.word)).toEqual(['crane', 'spark'])
    expect(day1.board.entries).toEqual([{ rank: 1, handle: 'ivy_lexicon', verified: true, guesses: 2, ms: 10_000, me: true }])
    expect((await h.state(token, 3)).json.game.status).toBe('won')

    // The guest is retired: its token is dead and it cannot be merged again, here or elsewhere.
    expect((await h.state(guest)).status).toBe(401)
    expect((await h.signIn('pairwiseSubWordB2', 'ivy_lexicon', guest)).json.guestMerged).toBe(false)
    const other = await h.signIn('pairwiseSubWordC3', 'someone_else', guest)
    expect(other.json.guestMerged).toBe(false)
    expect((await h.state(other.json.token)).json.stats.played).toBe(0)
  })

  test('a forged or other-site sign-in never becomes an account', async () => {
    const h = await harness()
    const forged = await h.call('/api/session', {
      body: { bridgeToken: 'eyJhbGciOiJub25lIn0.eyJzdWIiOiJmYWtlIn0.sig', handle: 'x_y' },
    })
    expect(forged.status).toBe(401)
    const otherSite = await h.signer.sign({ aud: 'https://other.freebuff.site', sub: 'pairwiseSubWordD4', handle: 'thief', nowMs: h.clock.now })
    expect((await h.call('/api/session', { body: { bridgeToken: otherSite } })).status).toBe(401)
  })
})
