// The shared result: a grid of glyphs (never letters), the puzzle number and the link.

import { BRAND } from '../brand'
import { MAX_GUESSES, type Mark } from '../shared/marks'

export function shareText(input: {
  day: number
  rows: ReadonlyArray<{ marks: readonly Mark[] }>
  won: boolean
  hard: boolean
  url: string
}): string {
  const score = input.won ? `${input.rows.length}/${MAX_GUESSES}` : `X/${MAX_GUESSES}`
  const head = `${BRAND.name} No. ${input.day} · ${score}${input.hard ? ' · hard' : ''}`
  const grid = input.rows.map((row) => row.marks.map((mark) => BRAND.glyphs[mark]).join('')).join('\n')
  return `${head}\n${grid}\n${input.url}`
}

/** "1:05", "12:40", "1:02:03". */
export function clockTime(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000))
  const hours = Math.floor(total / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  const seconds = total % 60
  const pad = (n: number) => String(n).padStart(2, '0')
  return hours ? `${hours}:${pad(minutes)}:${pad(seconds)}` : `${minutes}:${pad(seconds)}`
}

/** "05:12:33" until the next word. */
export function countdown(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000))
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${pad(Math.floor(total / 3600))}:${pad(Math.floor((total % 3600) / 60))}:${pad(total % 60)}`
}
