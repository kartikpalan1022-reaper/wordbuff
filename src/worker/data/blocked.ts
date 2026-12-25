// Words that are never an answer and never accepted as a guess: profanity, sexual slang and
// slurs. They are stored in ROT13 so this file is not a page of them; `isBlocked` decodes.
// `bun run words` drops them from the dictionary and `bun run test` checks they stay out.

const ENCODED = [
  'ovgpu', 'shpxf', 'shpxl', 'fuvgf', 'chffl', 'qvpxf', 'cevpx', 'obbof', 'gvggl', 'juber',
  'fyhgf', 'fxnax', 'ubeal', 'cbeab', 'qvyqb', 'gjngf', 'jnaxf', 'jnaxl', 'nefrf', 'nffrf',
  'obare', 'phagf', 'phagl', 'dhrrs', 'avttn', 'avten', 'arteb', 'pbbaf', 'fcvpf', 'fcvpx',
  'xvxrf', 'tbbxf', 'puvax', 'ubaxl', 'tlccb', 'tlcfl', 'qlxrf', 'sntbg', 'snttl', 'ubzbf',
  'gneqf', 'fcnmm', 'cnxvf', 'xenhg', 'qntbf', 'fdhnj', 'vawha', 'wrjrq', 'ulzvr', 'qnexl',
  'fnzob',
]

export const rot13 = (word: string) =>
  word.replace(/[a-z]/g, (c) => String.fromCharCode(((c.charCodeAt(0) - 97 + 13) % 26) + 97))

export const BLOCKED: ReadonlySet<string> = new Set(ENCODED.map(rot13))

export const isBlocked = (word: string) => BLOCKED.has(word.toLowerCase())
