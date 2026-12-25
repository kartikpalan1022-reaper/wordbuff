import { describe, expect, test } from 'bun:test'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

import { scowlWords } from '../scripts/build-dictionary'
import { dayDate } from '../src/shared/day'
import { BLOCKED, isBlocked, rot13 } from '../src/worker/data/blocked'
import { DICTIONARY_WORDS } from '../src/worker/data/dictionary'
import { ANSWERS, SCHEDULE } from '../src/worker/data/puzzles'
import { isValidGuess } from '../src/worker/puzzles'

const dictionary: string[] = []
for (let i = 0; i < DICTIONARY_WORDS.length; i += 5) dictionary.push(DICTIONARY_WORDS.slice(i, i + 5))

// SCOWL sizes 10 to 50 are the common and familiar words; 55 and up hold the obscure ones.
const familiar = scowlWords(50)
const scowlAll = new Set<string>()
for (const size of [10, 20, 35, 40, 50, 55, 60, 70]) {
  for (const variant of ['english', 'american', 'british', 'canadian', 'australian']) {
    const file = join(import.meta.dir, `../node_modules/wordlist-english/${variant}-words-${size}.json`)
    for (const word of JSON.parse(readFileSync(file, 'utf8')) as string[]) scowlAll.add(word)
  }
}

describe('the schedule', () => {
  test('covers 2026-12-12 to at least 2027-01-15, more than 35 days', () => {
    expect(SCHEDULE.length).toBeGreaterThanOrEqual(35)
    expect(dayDate(1)).toBe('2026-12-12')
    expect(dayDate(SCHEDULE.length) >= '2027-01-15').toBe(true)
  })

  test('never repeats a word', () => {
    expect(new Set(SCHEDULE).size).toBe(SCHEDULE.length)
  })

  test('draws every day from the curated answers', () => {
    const pool = new Set(ANSWERS)
    expect(SCHEDULE.filter((word) => !pool.has(word))).toEqual([])
  })
})

describe('the answers', () => {
  test('are at least 400 different five-letter words', () => {
    expect(ANSWERS.length).toBeGreaterThanOrEqual(400)
    expect(new Set(ANSWERS).size).toBe(ANSWERS.length)
    expect(ANSWERS.filter((word) => !/^[a-z]{5}$/.test(word))).toEqual([])
  })

  test('are all valid guesses', () => {
    expect(ANSWERS.filter((word) => !isValidGuess(word))).toEqual([])
  })

  test('are all common and familiar (SCOWL size 50 or below)', () => {
    expect(ANSWERS.filter((word) => !familiar.has(word))).toEqual([])
  })

  test('include no plurals ending in S', () => {
    // A word ending in S is a plural when what is left (less S, or less ES) is a word itself.
    const plural = (word: string) =>
      word.endsWith('s') && !word.endsWith('ss') && (scowlAll.has(word.slice(0, -1)) || (word.endsWith('es') && scowlAll.has(word.slice(0, -2))))
    expect(ANSWERS.filter(plural)).toEqual([])
    // The test can tell: it catches real plurals.
    expect(['books', 'ideas', 'boxes', 'cakes'].filter(plural)).toEqual(['books', 'ideas', 'boxes', 'cakes'])
    expect(['bonus', 'oasis', 'glass', 'chaos', 'atlas'].filter(plural)).toEqual([])
  })

  test('include nothing offensive', () => {
    expect(ANSWERS.filter(isBlocked)).toEqual([])
  })
})

describe('the dictionary', () => {
  test('is sorted, unique, five letters a-z each, from SCOWL', () => {
    expect(DICTIONARY_WORDS.length % 5).toBe(0)
    expect(dictionary.length).toBeGreaterThan(6000)
    expect(dictionary.every((word) => /^[a-z]{5}$/.test(word))).toBe(true)
    expect([...dictionary].sort()).toEqual(dictionary)
    expect(new Set(dictionary).size).toBe(dictionary.length)
    expect(dictionary.filter((word) => !scowlAll.has(word) && ![...scowlAll].some((w) => w.normalize('NFD').replace(/[̀-ͯ]/g, '') === word))).toEqual([])
  })

  test('is what `bun run words` makes from SCOWL today', () => {
    const expected = [...scowlWords()].filter((word) => !isBlocked(word)).sort()
    expect(dictionary).toEqual(expected)
  })

  test('accepts plurals and other forms players type', () => {
    for (const word of ['books', 'tears', 'taken', 'baked', 'crane', 'slate', 'adieu', 'melee']) {
      expect(isValidGuess(word)).toBe(true)
    }
    expect(isValidGuess('xxxxx')).toBe(false)
    expect(isValidGuess('abcde')).toBe(false)
  })
})

describe('the offensive-word filter', () => {
  test('decodes to real words and catches each, in any case', () => {
    expect(BLOCKED.size).toBeGreaterThan(40)
    for (const word of BLOCKED) {
      expect(word).toMatch(/^[a-z]{5}$/)
      expect(isBlocked(word)).toBe(true)
      expect(isBlocked(word.toUpperCase())).toBe(true)
    }
    expect(rot13(rot13('spark'))).toBe('spark')
    expect(isBlocked('spark')).toBe(false)
  })

  test('keeps every blocked word out of the dictionary and so out of play', () => {
    const blockedInScowl = [...BLOCKED].filter((word) => scowlAll.has(word))
    // Most are real SCOWL words, so the filter is doing work.
    expect(blockedInScowl.length).toBeGreaterThan(20)
    for (const word of BLOCKED) expect(isValidGuess(word)).toBe(false)
  })
})

describe('answer secrecy', () => {
  test('nothing the browser loads imports the Worker or its data', () => {
    const files: string[] = []
    const walk = (dir: string) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const path = join(dir, entry.name)
        if (entry.isDirectory()) walk(path)
        else if (/\.(ts|js)$/.test(entry.name)) files.push(path)
      }
    }
    walk(join(import.meta.dir, '../src/client'))
    walk(join(import.meta.dir, '../src/shared'))
    files.push(join(import.meta.dir, '../src/brand.ts'))
    for (const file of files) {
      expect(readFileSync(file, 'utf8')).not.toMatch(/from ['"][^'"]*worker/)
    }
  })
})
