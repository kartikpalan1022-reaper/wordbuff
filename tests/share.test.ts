import { describe, expect, test } from 'bun:test'

import { BRAND } from '../src/brand'
import { clockTime, countdown, shareText } from '../src/client/share'
import { markGuess } from '../src/shared/marks'

describe('the shared result', () => {
  const rows = ['crane', 'shark', 'spark'].map((word) => ({ word, marks: markGuess(word, 'spark') }))

  test('is the puzzle number, the score, a grid of glyphs and the link', () => {
    const text = shareText({ day: 7, rows, won: true, hard: false, url: 'https://freebuff.com/community/p/abc' })
    expect(text).toBe(['Wordbuff No. 7 · 3/6', '◇◈◆◇◇', '◆◇◆◆◆', '◆◆◆◆◆', 'https://freebuff.com/community/p/abc'].join('\n'))
  })

  test('never carries a guessed letter', () => {
    const text = shareText({ day: 7, rows, won: true, hard: true, url: 'https://x.test/' })
    const grid = text.split('\n').slice(1, -1).join('')
    expect(grid).not.toMatch(/[a-z]/i)
    expect([...grid].every((c) => Object.values(BRAND.glyphs).includes(c))).toBe(true)
    expect(text.split('\n')[0]).toBe('Wordbuff No. 7 · 3/6 · hard')
  })

  test('a missed day scores X', () => {
    const missed = Array.from({ length: 6 }, () => ({ marks: markGuess('crane', 'spark') }))
    expect(shareText({ day: 2, rows: missed, won: false, hard: false, url: 'u' }).split('\n')[0]).toBe('Wordbuff No. 2 · X/6')
  })

  test('times read as a clock', () => {
    expect(clockTime(65_000)).toBe('1:05')
    expect(clockTime(3_723_000)).toBe('1:02:03')
    expect(countdown(5 * 3_600_000 + 12 * 60_000 + 33_000)).toBe('05:12:33')
    expect(countdown(-5)).toBe('00:00:00')
  })
})
