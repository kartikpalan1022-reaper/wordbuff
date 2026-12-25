import { describe, expect, test } from 'bun:test'

import { DAY_MS, dayDate, dayNumber, dayStartsAt } from '../src/shared/day'
import { ANSWERS, SCHEDULE } from '../src/worker/data/puzzles'
import { answerForDay, seededShuffle } from '../src/worker/puzzles'

describe('the day number', () => {
  test('day 1 is 2026-12-12 and every day turns over at 00:00 UTC', () => {
    expect(dayNumber(Date.UTC(2026, 11, 12, 0, 0, 0))).toBe(1)
    expect(dayNumber(Date.UTC(2026, 11, 12, 23, 59, 59, 999))).toBe(1)
    expect(dayNumber(Date.UTC(2026, 11, 13, 0, 0, 0))).toBe(2)
    expect(dayNumber(Date.UTC(2026, 11, 11, 23, 59, 59))).toBe(0)
    expect(dayNumber(Date.UTC(2027, 0, 15, 12))).toBe(35)
    expect(dayStartsAt(2) - dayStartsAt(1)).toBe(DAY_MS)
    expect(dayDate(1)).toBe('2026-12-12')
    expect(dayDate(21)).toBe('2027-01-01')
  })
})

describe('the answer for a day', () => {
  test('follows the schedule first', () => {
    SCHEDULE.forEach((word, i) => expect(answerForDay(i + 1)).toBe(word))
  })

  test('then goes through every answer not yet scheduled, without a repeat', () => {
    const scheduled = new Set(SCHEDULE)
    const rest = ANSWERS.filter((word) => !scheduled.has(word))
    const after = Array.from({ length: rest.length }, (_, i) => answerForDay(SCHEDULE.length + 1 + i))
    expect(new Set(after).size).toBe(rest.length)
    expect([...after].sort()).toEqual([...rest].sort())
  })

  test('then cycles the whole pool, each cycle a fresh order with no repeats', () => {
    const start = ANSWERS.length + 1
    for (let cycle = 0; cycle < 3; cycle++) {
      const words = Array.from({ length: ANSWERS.length }, (_, i) => answerForDay(start + cycle * ANSWERS.length + i))
      expect(new Set(words).size).toBe(ANSWERS.length)
    }
  })

  test('never leaves a day blank, never repeats two days running, and never changes', () => {
    let previous = ''
    for (let day = 1; day <= 4000; day++) {
      const word = answerForDay(day)
      expect(word).toMatch(/^[a-z]{5}$/)
      expect(word).not.toBe(previous)
      previous = word
    }
    expect(answerForDay(2500)).toBe(answerForDay(2500))
    expect(() => answerForDay(0)).toThrow()
  })

  test('the shuffle is fixed by its seed', () => {
    expect(seededShuffle([1, 2, 3, 4, 5, 6], 'a')).toEqual(seededShuffle([1, 2, 3, 4, 5, 6], 'a'))
    expect(seededShuffle([1, 2, 3, 4, 5, 6], 'a')).not.toEqual(seededShuffle([1, 2, 3, 4, 5, 6], 'b'))
  })
})
