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
      bg: '#eef4f0',
      surface: '#ffffff',
      raised: '#e4ede7',
      ring: '#cfded5',
      text: '#10201b',
      muted: '#526c63',
      faint: '#82988f',
      brand: '#0d8a6c',
      brandLedge: '#075d48',
      brandInk: '#ffffff',
      set: '#0d8a6c',
      setLedge: '#075d48',
      setInk: '#ffffff',
      loose: '#f7a53a',
      looseStripe: '#fcc678',
      looseLedge: '#c07614',
      looseInk: '#321900',
      out: '#dde7e2',
      outInk: '#798d86',
      tileBg: '#ffffff',
      tileRing: '#cddbd3',
      tileRingFull: '#7a9189',
      key: '#dfe9e3',
      keyLedge: '#c0d1c8',
      keyInk: '#10201b',
    },
    dark: {
      bg: '#0c1614',
      surface: '#14231f',
      raised: '#1d302b',
      ring: '#2a403a',
      text: '#ebf5f1',
      muted: '#9cb6ae',
      faint: '#6d8780',
      brand: '#25c19c',
      brandLedge: '#137c63',
      brandInk: '#04231b',
      set: '#1b9e80',
      setLedge: '#0c6450',
      setInk: '#ffffff',
      loose: '#f5a742',
      looseStripe: '#fbc47a',
      looseLedge: '#b96c16',
      looseInk: '#2c1400',
      out: '#233631',
      outInk: '#7c938c',
      tileBg: '#14231f',
      tileRing: '#2e433d',
      tileRingFull: '#7d958d',
      key: '#223630',
      keyLedge: '#13231f',
      keyInk: '#ebf5f1',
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
