// Which word is the answer on which day, and which words count as guesses. Worker-only: the
// answers never reach the browser before a day is solved or failed.

import { DICTIONARY_WORDS } from './data/dictionary'
import { ANSWERS, SCHEDULE } from './data/puzzles'

let dictionary: Set<string> | null = null

export function isValidGuess(word: string): boolean {
  if (!dictionary) {
    dictionary = new Set()
    for (let i = 0; i < DICTIONARY_WORDS.length; i += 5) dictionary.add(DICTIONARY_WORDS.slice(i, i + 5))
  }
  return dictionary.has(word)
}

/** A small seeded PRNG (mulberry32 over an FNV-1a hash of the seed). */
function rng(seed: string) {
  let h = 2166136261
  for (let i = 0; i < seed.length; i++) h = Math.imul(h ^ seed.charCodeAt(i), 16777619)
  let a = h >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

export function seededShuffle<T>(items: readonly T[], seed: string): T[] {
  const out = [...items]
  const next = rng(seed)
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(next() * (i + 1))
    ;[out[i], out[j]] = [out[j]!, out[i]!]
  }
  return out
}

let rest: string[] | null = null
const cycles = new Map<number, string[]>()

/** The answers not scheduled, in the fixed order they follow the schedule. */
function unscheduled(): string[] {
  if (!rest) {
    const scheduled = new Set(SCHEDULE)
    rest = seededShuffle(
      ANSWERS.filter((word) => !scheduled.has(word)),
      'wordbuff:after-schedule',
    )
  }
  return rest
}

/** Cycle n (0, 1, ...) of the whole pool, once the schedule and the rest are used up. */
function cycle(n: number): string[] {
  let order = cycles.get(n)
  if (!order) {
    order = seededShuffle(ANSWERS, `wordbuff:cycle:${n}`)
    // Never the same word two days running across the seam between two lists.
    const before = n === 0 ? (unscheduled().at(-1) ?? SCHEDULE.at(-1)) : cycle(n - 1).at(-1)
    if (order[0] === before && order.length > 1) [order[0], order[1]] = [order[1]!, order[0]!]
    if (cycles.size > 8) cycles.clear()
    cycles.set(n, order)
  }
  return order
}

/**
 * The answer for a puzzle number (day 1 and later): the schedule first, then the answers not
 * scheduled in a fixed shuffled order, then the whole pool again, one shuffled cycle at a time.
 * Every day has a word, and the same day always has the same word.
 */
export function answerForDay(day: number): string {
  if (!Number.isInteger(day) || day < 1) throw new Error(`No puzzle for day ${day}`)
  if (day <= SCHEDULE.length) return SCHEDULE[day - 1]!
  let k = day - SCHEDULE.length - 1
  const after = unscheduled()
  if (k < after.length) return after[k]!
  k -= after.length
  return cycle(Math.floor(k / ANSWERS.length))[k % ANSWERS.length]!
}
