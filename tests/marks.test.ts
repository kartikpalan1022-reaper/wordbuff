import { describe, expect, test } from 'bun:test'

import { hardModeProblem, isSolved, letterStates, markGuess, type Mark } from '../src/shared/marks'
import { DICTIONARY_WORDS } from '../src/worker/data/dictionary'

/** Marks as a string, one letter each: S set, L loose, . out. */
const show = (marks: Mark[]) => marks.map((m) => (m === 'set' ? 'S' : m === 'loose' ? 'L' : '.')).join('')
const mark = (guess: string, answer: string) => show(markGuess(guess, answer))

describe('marking a guess', () => {
  test('plain cases', () => {
    expect(mark('spark', 'spark')).toBe('SSSSS')
    expect(mark('crane', 'spark')).toBe('.LS..')
    expect(mark('ghost', 'quilt')).toBe('....S')
    expect(mark('vivid', 'fjord')).toBe('....S')
    expect(mark('blimp', 'tough')).toBe('.....')
    expect(isSolved(markGuess('spark', 'spark'))).toBe(true)
    expect(isSolved(markGuess('spare', 'spark'))).toBe(false)
  })

  test('a repeated guess letter is loose only as often as the answer has it unmatched', () => {
    // TIGER has one E: only the first E of the guess is loose, the rest are out.
    expect(mark('geese', 'tiger')).toBe('LL...')
    expect(mark('eerie', 'tiger')).toBe('L.LL.')
    // CRANE's one E is matched in place, so no other E is loose.
    expect(mark('eerie', 'crane')).toBe('..L.S')
  })

  test('an exact match is counted before any loose letter, wherever it sits', () => {
    // HELLO's two Ls are both matched in place, so the guess's first L is out.
    expect(mark('lulls', 'hello')).toBe('..SS.')
    expect(mark('lolly', 'hello')).toBe('.LSS.')
    // HELLO's one O is matched at the end, so the O before it is out.
    expect(mark('motto', 'hello')).toBe('....S')
    expect(mark('robot', 'hello')).toBe('.L...')
  })

  test('answers with doubled letters', () => {
    expect(mark('lemon', 'jelly')).toBe('LS...')
    expect(mark('lulls', 'jelly')).toBe('..SS.')
    expect(mark('llama', 'jelly')).toBe('LL...')
    expect(mark('allay', 'jelly')).toBe('.LS.S')
    expect(mark('belly', 'jelly')).toBe('.SSSS')
    expect(mark('jolly', 'jelly')).toBe('S.SSS')
    expect(mark('merry', 'jelly')).toBe('.S..S')
  })

  test('three of a letter against answers with one, two and three', () => {
    expect(mark('eerie', 'agree')).toBe('L.S.S')
    expect(mark('emcee', 'geese')).toBe('L..LS')
    expect(mark('geese', 'eerie')).toBe('.SL.S')
    expect(mark('eeeee', 'geese')).toBe('.SS.S')
  })

  test('anagrams and swapped letters', () => {
    expect(mark('night', 'thing')).toBe('LLLLL')
    expect(mark('ascot', 'coast')).toBe('LLLLS')
    expect(mark('stare', 'tears')).toBe('LLSSL')
    expect(mark('alter', 'later')).toBe('LLSSS')
  })

  test('agrees with a counting definition on 20,000 random pairs of dictionary words', () => {
    const words: string[] = []
    for (let i = 0; i < DICTIONARY_WORDS.length; i += 5) words.push(DICTIONARY_WORDS.slice(i, i + 5))
    let seed = 12345
    const next = () => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff
      return seed
    }
    for (let n = 0; n < 20_000; n++) {
      const guess = words[next() % words.length]!
      const answer = words[next() % words.length]!
      const marks = markGuess(guess, answer)
      for (let i = 0; i < 5; i++) expect(marks[i] === 'set').toBe(guess[i] === answer[i])
      for (const letter of new Set(guess)) {
        const inGuess = [...guess].filter((c) => c === letter).length
        const inAnswer = [...answer].filter((c) => c === letter).length
        const shown = [...guess].filter((c, i) => c === letter && marks[i] !== 'out').length
        expect(shown).toBe(Math.min(inGuess, inAnswer))
        // Loose marks go to the leftmost copies that are not set.
        let loose = [...guess].filter((c, i) => c === letter && marks[i] === 'loose').length
        for (let i = 0; i < 5; i++) {
          if (guess[i] !== letter || marks[i] === 'set') continue
          expect(marks[i]).toBe(loose > 0 ? 'loose' : 'out')
          if (loose > 0) loose--
        }
      }
    }
  })
})

describe('hard mode', () => {
  const rows = (answer: string, ...words: string[]) => words.map((word) => ({ word, marks: markGuess(word, answer) }))

  test('a set letter must stay in its place', () => {
    const earlier = rows('spark', 'stone')
    expect(hardModeProblem('crane', earlier)).toBe('1st letter must be S')
    expect(hardModeProblem('shark', earlier)).toBeNull()
  })

  test('a loose letter must be used somewhere', () => {
    const earlier = rows('spark', 'crane')
    expect(hardModeProblem('shake', earlier)).toBe('Use the R')
    expect(hardModeProblem('blitz', earlier)).toBe('3rd letter must be A')
    expect(hardModeProblem('chart', earlier)).toBeNull()
  })

  test('a letter shown twice must be used twice', () => {
    const set = rows('jelly', 'lulls')
    expect(hardModeProblem('jello', set)).toBeNull()
    expect(hardModeProblem('bells', set)).toBeNull()
    expect(hardModeProblem('helps', set)).toBe('4th letter must be L')
    const loose = rows('jelly', 'llama')
    expect(hardModeProblem('liner', loose)).toBe('Use L 2 times')
    expect(hardModeProblem('lolly', loose)).toBeNull()
  })

  test('the hints of every earlier guess count, and out letters may be reused', () => {
    expect(hardModeProblem('ghost', rows('quilt', 'ghost'))).toBeNull()
    const two = rows('spark', 'crane', 'stair')
    expect(hardModeProblem('shard', two)).toBeNull()
    expect(hardModeProblem('sharp', two)).toBeNull()
    expect(hardModeProblem('swarm', two)).toBeNull()
    expect(hardModeProblem('chard', two)).toBe('1st letter must be S')
  })
})

describe('keyboard states', () => {
  test('each letter shows the best thing known about it', () => {
    const loose = letterStates([{ word: 'llama', marks: markGuess('llama', 'jelly') }])
    expect(loose.l).toBe('loose')
    expect(loose.a).toBe('out')
    const states = letterStates([
      { word: 'llama', marks: markGuess('llama', 'jelly') },
      { word: 'belly', marks: markGuess('belly', 'jelly') },
      { word: 'lulls', marks: markGuess('lulls', 'jelly') },
    ])
    expect(states.l).toBe('set')
    expect(states.u).toBe('out')
    expect(states.e).toBe('set')
    expect(states.b).toBe('out')
    expect(states.y).toBe('set')
  })
})
