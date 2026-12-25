// Wordbuff's brand in one place: the name, the words for each mark, the share glyphs, the
// praise lines and both palettes. Change this file (plus <title> in index.html and
// public/favicon.svg) to rebrand the game.

import type { Mark } from './shared/marks'

export const BRAND = {
  name: 'Wordbuff',
  /** The lockup: tiles spelling the name, each with a mark. */
  lockup: [
    ['W', 'set'],
    ['O', 'set'],
    ['R', 'set'],
    ['D', 'set'],
    ['B', 'loose'],
    ['U', 'loose'],
    ['F', 'loose'],
    ['F', 'loose'],
  ] as Array<[string, Mark]>,
  tagline: 'One word a day. Six tries. Same word for everyone.',
  /** What each mark is called in the rules. */
  marks: {
    set: { name: 'Set', rule: 'right letter, right spot' },
    loose: { name: 'Loose', rule: 'in the word, another spot' },
    out: { name: 'Out', rule: 'not in the word' },
  } satisfies Record<Mark, { name: string; rule: string }>,
  /** One glyph per mark for the shared grid. No letters ever go in it. */
  glyphs: { set: '◆', loose: '◈', out: '◇' } satisfies Record<Mark, string>,
  /** Shown on a solve in 1, 2, ... 6 guesses. */
  praise: ['Unreal', 'Brilliant', 'Sharp', 'Polished', 'Steady', 'Phew'],
  palette: {
    light: {
      bg: '#f6f3ee',
      surface: '#ffffff',
      raised: '#eee9e2',
      ring: '#e0d9cf',
      text: '#1d1a24',
      muted: '#655f70',
      faint: '#8f8999',
      brand: '#5b34e6',
      brandLedge: '#3f20b0',
      brandInk: '#ffffff',
      set: '#5b34e6',
      setLedge: '#3c1fa8',
      setInk: '#ffffff',
      loose: '#ff9b55',
      looseStripe: '#ffb987',
      looseLedge: '#d47128',
      looseInk: '#341400',
      out: '#e6e1ea',
      outInk: '#8a8494',
      tileBg: '#ffffff',
      tileRing: '#ddd5cc',
      tileRingFull: '#8c849c',
      key: '#e8e2da',
      keyLedge: '#cfc7bb',
      keyInk: '#1d1a24',
    },
    dark: {
      bg: '#14121b',
      surface: '#1d1a27',
      raised: '#262232',
      ring: '#302b3f',
      text: '#f2eff7',
      muted: '#aba4b8',
      faint: '#7f788d',
      brand: '#7b5cff',
      brandLedge: '#5434d8',
      brandInk: '#ffffff',
      set: '#7250ff',
      setLedge: '#4a2bcf',
      setInk: '#ffffff',
      loose: '#ff9d5c',
      looseStripe: '#ffb98a',
      looseLedge: '#c0662a',
      looseInk: '#2c1100',
      out: '#2b2836',
      outInk: '#7c7689',
      tileBg: '#1d1a27',
      tileRing: '#363047',
      tileRingFull: '#7d7592',
      key: '#2d2939',
      keyLedge: '#1c1926',
      keyInk: '#f2eff7',
    },
  },
}

export type Palette = typeof BRAND.palette.light

const kebab = (key: string) => key.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)
const vars = (palette: Palette) =>
  Object.entries(palette)
    .map(([key, value]) => `--${kebab(key)}: ${value};`)
    .join(' ')

/** The palettes as CSS: light by default, dark by system setting or by choice. */
export function paletteCss(): string {
  const { light, dark } = BRAND.palette
  return [
    `:root { ${vars(light)} color-scheme: light; }`,
    `:root[data-theme='dark'] { ${vars(dark)} color-scheme: dark; }`,
    `@media (prefers-color-scheme: dark) { :root:not([data-theme='light']) { ${vars(dark)} color-scheme: dark; } }`,
  ].join('\n')
}
