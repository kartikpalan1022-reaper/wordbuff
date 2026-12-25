// How a guess is marked against the answer, and what hard mode asks of the next guess.
// The Worker runs both; the browser only uses them to draw what the Worker sent back.

export const WORD_LENGTH = 5
export const MAX_GUESSES = 6

/** set: right letter, right place. loose: in the word, elsewhere. out: not in the word. */
export type Mark = 'set' | 'loose' | 'out'

/**
 * Marks each letter of `guess` against `answer`. Places that match are `set` first; then, left
 * to right, a letter is `loose` only while the answer still has an unmatched copy of it, so a
 * repeated letter is never marked more times than the answer holds it.
 */
export function markGuess(guess: string, answer: string): Mark[] {
  const marks: Mark[] = Array.from({ length: guess.length }, () => 'out')
  const unmatched = new Map<string, number>()
  for (let i = 0; i < guess.length; i++) {
    if (guess[i] === answer[i]) marks[i] = 'set'
    else unmatched.set(answer[i]!, (unmatched.get(answer[i]!) ?? 0) + 1)
  }
  for (let i = 0; i < guess.length; i++) {
    if (marks[i] === 'set') continue
    const left = unmatched.get(guess[i]!) ?? 0
    if (left > 0) {
      marks[i] = 'loose'
      unmatched.set(guess[i]!, left - 1)
    }
  }
  return marks
}

export const isSolved = (marks: readonly Mark[]) => marks.every((mark) => mark === 'set')

const ORDINALS = ['1st', '2nd', '3rd', '4th', '5th', '6th', '7th', '8th']

/**
 * Hard mode: every revealed hint must be used. A `set` letter stays in its place, and each
 * letter appears at least as often as one earlier guess showed it to be in the word. Returns
 * why `guess` breaks that, or null when it is allowed.
 */
export function hardModeProblem(
  guess: string,
  earlier: ReadonlyArray<{ word: string; marks: readonly Mark[] }>,
): string | null {
  const needed = new Map<string, number>()
  for (const { word, marks } of earlier) {
    for (let i = 0; i < word.length; i++) {
      if (marks[i] === 'set' && guess[i] !== word[i]) {
        return `${ORDINALS[i]} letter must be ${word[i]!.toUpperCase()}`
      }
    }
    const shown = new Map<string, number>()
    for (let i = 0; i < word.length; i++) {
      if (marks[i] !== 'out') shown.set(word[i]!, (shown.get(word[i]!) ?? 0) + 1)
    }
    for (const [letter, count] of shown) needed.set(letter, Math.max(needed.get(letter) ?? 0, count))
  }
  for (const [letter, count] of needed) {
    const have = [...guess].filter((c) => c === letter).length
    if (have < count) {
      return count > 1 ? `Use ${letter.toUpperCase()} ${count} times` : `Use the ${letter.toUpperCase()}`
    }
  }
  return null
}

/** The best thing known about each letter, for the keyboard: set beats loose beats out. */
export function letterStates(rows: ReadonlyArray<{ word: string; marks: readonly Mark[] }>): Record<string, Mark> {
  const rank: Record<Mark, number> = { out: 0, loose: 1, set: 2 }
  const best: Record<string, Mark> = {}
  for (const { word, marks } of rows) {
    for (let i = 0; i < word.length; i++) {
      const letter = word[i]!
      const mark = marks[i]!
      const known = best[letter]
      if (!known || rank[mark] > rank[known]) best[letter] = mark
    }
  }
  return best
}
