import './style.css'

import { BRAND, paletteCss } from '../brand'
import { dayDate } from '../shared/day'
import { MAX_GUESSES, WORD_LENGTH, letterStates, type Mark } from '../shared/marks'
import { ApiError, createApi, type Clock, type Crowd, type Game, type Row, type StateResponse, type Standings, type Stats } from './api'
import { h, icon, replace } from './dom'
import { GameBridge } from './sdk'
import { clockTime, countdown, shareText } from './share'

// ---------------------------------------------------------------------------------------------
// Settings, theme and palette

type Theme = 'auto' | 'light' | 'dark'
interface Settings {
  hard: boolean
  theme: Theme
}

const SETTINGS_KEY = 'wordbuff_settings'
const SEEN_HELP_KEY = 'wordbuff_seen_help'

function readSettings(): Settings {
  try {
    const raw = JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? '{}') as Partial<Settings>
    return { hard: raw.hard === true, theme: raw.theme === 'light' || raw.theme === 'dark' ? raw.theme : 'auto' }
  } catch {
    return { hard: false, theme: 'auto' }
  }
}

function saveSettings() {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings))
  } catch {
    // Storage blocked: the choice lasts this visit.
  }
}

const settings = readSettings()
const paletteStyle = document.createElement('style')
paletteStyle.textContent = paletteCss()
document.head.prepend(paletteStyle)

function applyTheme() {
  const root = document.documentElement
  if (settings.theme === 'auto') delete root.dataset.theme
  else root.dataset.theme = settings.theme
  const dark = settings.theme === 'dark' || (settings.theme === 'auto' && matchMedia('(prefers-color-scheme: dark)').matches)
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', dark ? BRAND.palette.dark.bg : BRAND.palette.light.bg)
}
applyTheme()
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', applyTheme)

const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches
const coarsePointer = () => matchMedia('(pointer: coarse)').matches

// ---------------------------------------------------------------------------------------------
// State

const bridge = new GameBridge()
const api = createApi(bridge)

const byId = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T
const homeEl = byId('home')
const playEl = byId('play')
const sheet = byId<HTMLDialogElement>('sheet')
const toastEl = byId('toast')

/** Today's state, for the home screen. */
let today: StateResponse | null = null
/** The game on the play screen (today's or an archive day) and, once over, its standings. */
let current: { game: Game; standings: Standings | null } | null = null
let typed = ''
let busy = false
let revealing = false
/** Enter pressed while the last row was still revealing: submit as soon as it settles. */
let pendingEnter = false
/** The Worker's clock minus this one, so countdowns follow the Worker. */
let offset = 0
let view: 'home' | 'play' = 'home'
let reloadingDay = false

const serverNow = () => Date.now() + offset
const syncClock = (clock: Clock) => {
  offset = clock.now - Date.now()
}

const dateLabel = (date: string, long = true) =>
  new Date(`${date}T00:00:00Z`).toLocaleDateString(undefined, {
    timeZone: 'UTC',
    ...(long ? { weekday: 'long', day: 'numeric', month: 'long' } : { day: 'numeric', month: 'short' }),
  })

// ---------------------------------------------------------------------------------------------
// Toast

let toastTimer: ReturnType<typeof setTimeout> | null = null
function toast(message: string, ms = 1800) {
  toastEl.textContent = message
  toastEl.classList.add('show')
  if (toastTimer) clearTimeout(toastTimer)
  toastTimer = setTimeout(() => toastEl.classList.remove('show'), ms)
}

function problem(error: unknown) {
  toast(error instanceof ApiError ? error.message : 'Something went wrong. Try again.', 2600)
}

// ---------------------------------------------------------------------------------------------
// Pieces shared by the screens

function lockup(size: 'big' | 'small' = 'big') {
  return h(
    'h1',
    { class: `lockup ${size}`, 'aria-label': BRAND.name },
    ...BRAND.lockup.map(([letter, mark], i) =>
      h('span', { class: 'tile lockup-tile', dataset: { mark, glyph: BRAND.glyphs[mark] }, style: `--i:${i}`, 'aria-hidden': 'true' }, letter),
    ),
  )
}

function iconButton(name: string, label: string, onClick: () => void) {
  return h('button', { class: 'icon-btn', type: 'button', 'aria-label': label, title: label, onclick: onClick }, icon(name))
}

/** Rows of glyph squares, no letters: how a finished or ongoing day looks from afar. */
function miniGrid(rows: ReadonlyArray<{ marks: readonly Mark[] }>, slots = 0) {
  const lines = rows.map((row) =>
    h('div', { class: 'mini-row' }, ...row.marks.map((mark) => h('span', { class: 'mini', dataset: { mark } }))),
  )
  for (let i = rows.length; i < slots; i++) {
    lines.push(h('div', { class: 'mini-row' }, ...Array.from({ length: WORD_LENGTH }, () => h('span', { class: 'mini' }))))
  }
  return h('div', { class: 'mini-grid', 'aria-hidden': 'true' }, ...lines)
}

function statTiles(stats: Stats) {
  const rate = stats.played ? Math.round((stats.wins / stats.played) * 100) : 0
  const tile = (value: string | number, label: string) =>
    h('div', { class: 'stat' }, h('span', { class: 'stat-value' }, String(value)), h('span', { class: 'stat-label' }, label))
  return h('div', { class: 'stats' }, tile(stats.played, 'Played'), tile(`${rate}%`, 'Solved'), tile(stats.streak, 'Streak'), tile(stats.best, 'Best'))
}

const handleLabel = (handle: string, verified: boolean) =>
  h('span', { class: 'who' }, h('span', { class: 'who-name' }, handle), verified ? h('span', { class: 'verified', title: 'Signed in with Freebuff' }, icon('badge', 14)) : null)

function boardsCard(standings: Standings, day: number, isToday: boolean) {
  const card = h('section', { class: 'card boards', 'aria-label': 'Leaderboards' })
  const body = h('div', { class: 'board-body' })
  let tab: 'day' | 'streaks' = 'day'
  const tabs = h('div', { class: 'tabs', role: 'tablist' })
  const draw = () => {
    replace(
      tabs,
      h('button', { class: 'tab', role: 'tab', type: 'button', 'aria-selected': String(tab === 'day'), onclick: () => ((tab = 'day'), draw()) }, isToday ? 'Today' : `No. ${day}`),
      h('button', { class: 'tab', role: 'tab', type: 'button', 'aria-selected': String(tab === 'streaks'), onclick: () => ((tab = 'streaks'), draw()) }, 'Streaks'),
    )
    if (tab === 'day') {
      const { board } = standings
      const rows = board.entries.map((entry) =>
        h(
          'li',
          { class: `board-row${entry.me ? ' me' : ''}` },
          h('span', { class: 'rank' }, entry.rank),
          handleLabel(entry.handle, entry.verified),
          h('span', { class: 'val' }, h('b', {}, `${entry.guesses}/${MAX_GUESSES}`), h('small', {}, clockTime(entry.ms))),
        ),
      )
      const mine =
        board.me && !board.entries.some((entry) => entry.me)
          ? h('p', { class: 'board-me' }, `You: #${board.me.rank} of ${board.solvers} · ${board.me.guesses}/${MAX_GUESSES} in ${clockTime(board.me.ms)}`)
          : board.me
            ? h('p', { class: 'board-me' }, `You: #${board.me.rank} of ${board.solvers}`)
            : null
      replace(
        body,
        rows.length
          ? h('ol', { class: 'board' }, ...rows)
          : h('p', { class: 'empty' }, isToday ? `Nobody has solved No. ${day} yet. Be the first.` : `Nobody solved No. ${day} on the day.`),
        mine,
        h('p', { class: 'board-note' }, 'Fewest guesses, then fastest. Only plays on the day rank.'),
      )
    } else {
      const { streaks } = standings
      const rows = streaks.entries.map((entry) =>
        h(
          'li',
          { class: `board-row${entry.me ? ' me' : ''}` },
          h('span', { class: 'rank' }, entry.rank),
          handleLabel(entry.handle, entry.verified),
          h('span', { class: 'val' }, h('b', {}, entry.streak), h('small', {}, entry.streak === 1 ? 'day' : 'days')),
        ),
      )
      replace(
        body,
        rows.length ? h('ol', { class: 'board' }, ...rows) : h('p', { class: 'empty' }, 'No streaks running yet. Solve today to start one.'),
        streaks.me && !streaks.entries.some((entry) => entry.me) ? h('p', { class: 'board-me' }, `You: #${streaks.me.rank} with ${streaks.me.streak}`) : null,
        h('p', { class: 'board-note' }, 'Days solved in a row, on the day.'),
      )
    }
  }
  draw()
  card.append(tabs, body)
  return card
}

function countdownLine(prefix = 'Next word in') {
  return h('p', { class: 'countdown' }, icon('clock', 16), h('span', {}, `${prefix} `), h('b', { dataset: { countdown: '' } }, today ? countdown(today.nextAt - serverNow()) : '--:--:--'))
}

// ---------------------------------------------------------------------------------------------
// Home

function renderHome() {
  view = 'home'
  playEl.hidden = true
  homeEl.hidden = false
  byId('boot').hidden = true
  if (!today) return
  const { game, stats } = today
  const over = game.status === 'won' || game.status === 'lost'
  const started = game.rows.length > 0

  const hero = h('section', { class: 'card hero' })
  hero.append(h('p', { class: 'eyebrow' }, `No. ${game.day} · ${dateLabel(game.date)}`))
  if (over) {
    hero.append(
      h('div', { class: 'hero-row' }, miniGrid(game.rows), h(
        'div',
        { class: 'hero-copy' },
        h('p', { class: 'hero-title' }, game.status === 'won' ? `${BRAND.praise[game.rows.length - 1] ?? 'Solved'}!` : 'Not today'),
        h(
          'p',
          { class: 'hero-sub' },
          game.status === 'won' ? `Solved in ${game.rows.length}/${MAX_GUESSES} · ${clockTime(game.ms ?? 0)}` : `The word was ${game.answer?.toUpperCase() ?? ''}`,
        ),
        today.board.me ? h('p', { class: 'hero-sub' }, `#${today.board.me.rank} of ${today.board.solvers} today`) : null,
      )),
      h(
        'div',
        { class: 'hero-actions' },
        h('button', { class: 'btn primary', type: 'button', onclick: () => share(game) }, icon('share', 18), 'Share'),
        h('button', { class: 'btn', type: 'button', onclick: () => openResults(game, today) }, 'Results'),
      ),
      countdownLine(),
    )
  } else {
    hero.append(
      h('div', { class: 'hero-row' }, miniGrid(game.rows, MAX_GUESSES), h(
        'div',
        { class: 'hero-copy' },
        h('p', { class: 'hero-title' }, started ? 'Keep going' : 'Today’s word is ready'),
        h('p', { class: 'hero-sub' }, started ? `${game.rows.length} of ${MAX_GUESSES} tries used` : `${MAX_GUESSES} tries. Same word for everyone.`),
      )),
      h(
        'div',
        { class: 'hero-actions' },
        h('button', { class: 'btn primary tall', type: 'button', id: 'play-today', onclick: () => openGame(game.day) }, started ? 'Carry on' : `Play No. ${game.day}`),
      ),
      countdownLine('New word in'),
    )
  }

  const who = h(
    'p',
    { class: 'whoami' },
    today.me.verified ? 'Playing as ' : 'Playing as guest ',
    h('b', {}, today.me.handle),
    today.me.verified ? ' on Freebuff' : null,
    today.me.verified ? null : h('button', { class: 'link', type: 'button', onclick: openSettings }, 'Rename'),
  )

  replace(
    homeEl,
    h(
      'header',
      { class: 'home-top' },
      lockup('big'),
      h('div', { class: 'top-actions' }, iconButton('help', 'How to play', openHelp), iconButton('settings', 'Settings', openSettings)),
    ),
    h(
      'div',
      { class: 'home-grid' },
      h(
        'div',
        { class: 'home-main' },
        hero,
        h('section', { class: 'card stats-card', 'aria-label': 'Your stats' }, h('h2', {}, 'Your stats'), statTiles(stats)),
        h('button', { class: 'btn wide archive-btn', type: 'button', onclick: openArchive }, icon('calendar', 18), 'Past puzzles'),
        who,
      ),
      h('div', { class: 'home-side' }, boardsCard(today, game.day, true)),
    ),
  )
}

function renderPrelaunch(opensAt: number) {
  byId('boot').hidden = true
  homeEl.hidden = false
  replace(
    homeEl,
    h('header', { class: 'home-top' }, lockup('big')),
    h(
      'section',
      { class: 'card hero' },
      h('p', { class: 'hero-title' }, 'The first word is almost here'),
      h('p', { class: 'countdown' }, icon('clock', 16), 'Opens in ', h('b', { dataset: { countdown: '', target: String(opensAt) } }, countdown(opensAt - serverNow()))),
    ),
  )
}

// ---------------------------------------------------------------------------------------------
// Play

const KEY_ROWS = ['qwertyuiop', 'asdfghjkl', '+zxcvbnm-']

async function openGame(day: number) {
  if (busy || !today) return
  busy = true
  try {
    const state = day === today.today ? today : await api.state(day)
    syncClock(state)
    let game = state.game
    if (game.status === 'new') {
      const opened = await api.start(day)
      game = opened.game
    }
    const over = game.status === 'won' || game.status === 'lost'
    current = { game, standings: over ? state : null }
    typed = ''
    pendingEnter = false
    renderPlay()
    if (over) setTimeout(() => current && openResults(current.game, current.standings), 350)
  } catch (error) {
    problem(error)
  } finally {
    busy = false
  }
}

function renderPlay() {
  if (!current || !today) return
  view = 'play'
  homeEl.hidden = true
  playEl.hidden = false
  const { game } = current
  const archive = game.day !== today.today
  const hard = game.rows.length ? game.hard : settings.hard
  const over = game.status === 'won' || game.status === 'lost'

  const keyboard = h(
    'div',
    { class: 'keyboard', role: 'group', 'aria-label': 'Keyboard' },
    ...KEY_ROWS.map((row) =>
      h(
        'div',
        { class: 'krow' },
        ...[...row].map((key) => {
          if (key === '+') return h('button', { class: 'key wide', type: 'button', dataset: { key: 'enter' }, onclick: () => press('enter') }, 'Enter')
          if (key === '-') return h('button', { class: 'key wide', type: 'button', dataset: { key: 'back' }, 'aria-label': 'Delete', onclick: () => press('back') }, icon('backspace', 22))
          return h('button', { class: 'key', type: 'button', dataset: { key }, onclick: () => press(key) }, key)
        }),
      ),
    ),
  )

  replace(
    playEl,
    h(
      'header',
      { class: 'play-top' },
      iconButton('back', 'Home', goHome),
      h(
        'div',
        { class: 'play-title' },
        h('b', {}, `No. ${game.day}`),
        h('small', {}, dateLabel(game.date, false)),
        archive ? h('span', { class: 'badge' }, 'Archive') : null,
        hard ? h('span', { class: 'badge solid' }, 'Hard') : null,
      ),
      over
        ? h('button', { class: 'btn small', type: 'button', onclick: () => current && openResults(current.game, current.standings) }, 'Results')
        : iconButton('help', 'How to play', openHelp),
    ),
    archive ? h('p', { class: 'archive-note' }, 'Archive play: it won’t rank or count toward streaks.') : null,
    h('div', { class: 'grid-wrap' }, h('div', { class: 'grid', id: 'grid', role: 'grid', 'aria-label': 'Guesses' })),
    keyboard,
  )
  drawGrid()
  drawKeys()
}

function tile(letter: string, mark?: Mark, index = 0) {
  const props: Record<string, unknown> = { class: 'tile', role: 'gridcell', style: `--i:${index}` }
  if (mark) {
    props.dataset = { mark, glyph: BRAND.glyphs[mark] }
    props['aria-label'] = `${letter.toUpperCase()}, ${BRAND.marks[mark].name.toLowerCase()}`
  } else if (letter) props.dataset = { state: 'typed' }
  return h('span', props, letter)
}

function drawGrid(reveal = -1) {
  if (!current) return
  const grid = byId('grid')
  if (!grid) return
  const { game } = current
  const rows: HTMLElement[] = game.rows.map((row: Row, r) =>
    h('div', { class: `row${r === reveal ? ' reveal' : ''}`, role: 'row' }, ...[...row.word].map((letter, i) => tile(letter, row.marks[i], i))),
  )
  const over = game.status === 'won' || game.status === 'lost'
  if (!over && rows.length < MAX_GUESSES) {
    rows.push(h('div', { class: 'row current', role: 'row', id: 'current-row' }, ...Array.from({ length: WORD_LENGTH }, (_, i) => tile(typed[i] ?? '', undefined, i))))
  }
  while (rows.length < MAX_GUESSES) rows.push(h('div', { class: 'row', role: 'row' }, ...Array.from({ length: WORD_LENGTH }, () => tile(''))))
  replace(grid, ...rows)
}

/** Updates only the current row, so typing stays live while the last row reveals. */
function drawTyped() {
  const row = byId('current-row')
  if (!row) return
  Array.from(row.children).forEach((cell, i) => {
    const el = cell as HTMLElement
    const letter = typed[i] ?? ''
    el.textContent = letter
    if (letter) el.dataset.state = 'typed'
    else delete el.dataset.state
  })
}

function drawKeys() {
  if (!current) return
  const states = letterStates(current.game.rows)
  for (const key of playEl.querySelectorAll<HTMLButtonElement>('.key[data-key]')) {
    const letter = key.dataset.key!
    const mark = states[letter]
    if (mark) {
      key.dataset.mark = mark
      key.dataset.glyph = BRAND.glyphs[mark]
    } else {
      delete key.dataset.mark
      delete key.dataset.glyph
    }
  }
}

function shakeRow() {
  const row = byId('current-row')
  if (!row) return
  row.classList.remove('shake')
  void row.offsetWidth
  row.classList.add('shake')
}

function press(key: string) {
  if (!current || view !== 'play' || sheet.open) return
  // A request is in flight (not the reveal): ignore input until it answers.
  if (busy && !revealing) return
  const over = current.game.status === 'won' || current.game.status === 'lost'
  if (over) return
  if (key === 'enter') {
    if (revealing) {
      // The reveal is only visual: keep the press and submit when it ends.
      if (typed.length === WORD_LENGTH) pendingEnter = true
      else {
        shakeRow()
        toast('Not enough letters')
      }
      return
    }
    return void submit()
  }
  if (key === 'back') {
    typed = typed.slice(0, -1)
  } else if (/^[a-z]$/.test(key) && typed.length < WORD_LENGTH) {
    typed += key
  } else {
    return
  }
  if (revealing) drawTyped()
  else drawGrid()
  if (key !== 'back') {
    const cell = byId('current-row')?.children[typed.length - 1] as HTMLElement | undefined
    if (cell) {
      cell.classList.remove('pop')
      void cell.offsetWidth
      cell.classList.add('pop')
    }
  }
}

async function submit() {
  if (!current || !today) return
  if (typed.length < WORD_LENGTH) {
    shakeRow()
    toast('Not enough letters')
    return
  }
  busy = true
  const game = current.game
  const hard = game.rows.length ? game.hard : settings.hard
  try {
    const res = await api.guess(game.day, typed, hard)
    syncClock(res)
    current = { game: res.game, standings: res.stats ? (res as Standings) : current.standings }
    typed = ''
    revealing = true
    drawGrid(res.game.rows.length - 1)
    const settle = reducedMotion() ? 0 : 90 * (WORD_LENGTH - 1) + 320
    await new Promise((resolve) => setTimeout(resolve, settle))
    revealing = false
    drawKeys()
    if (today && res.game.day === today.today) {
      today = { ...today, game: res.game, ...(res.stats ? (res as Standings) : {}) }
    }
    const over = res.game.status === 'won' || res.game.status === 'lost'
    if (over) {
      bridge.reportResult(res.game.day, res.game.status === 'won' ? res.game.rows.length : null)
      if (res.game.status === 'won') {
        toast(`${BRAND.praise[res.game.rows.length - 1] ?? 'Solved'}!`, 1600)
      } else {
        toast(res.game.answer?.toUpperCase() ?? '', 2400)
      }
      renderPlay()
      if (res.game.status === 'won') byId('grid').children[res.game.rows.length - 1]?.classList.add('win')
      setTimeout(() => current && openResults(current.game, current.standings), reducedMotion() ? 300 : 1500)
    }
  } catch (error) {
    if (error instanceof ApiError && (error.code === 'not-a-word' || error.code === 'hard')) {
      shakeRow()
      toast(error.message)
    } else if (error instanceof ApiError && (error.code === 'over' || error.code === 'stale')) {
      toast(error.message, 2400)
      await openGameFresh(game.day)
    } else {
      problem(error)
    }
  } finally {
    busy = false
    revealing = false
    const queued = pendingEnter
    pendingEnter = false
    const over = !current || current.game.status === 'won' || current.game.status === 'lost'
    if (queued && !over && typed.length === WORD_LENGTH) void submit()
  }
}

async function openGameFresh(day: number) {
  try {
    const state = await api.state(day)
    if (today && day === today.today) today = state
    const over = state.game.status === 'won' || state.game.status === 'lost'
    current = { game: state.game, standings: over ? state : null }
    typed = ''
    pendingEnter = false
    renderPlay()
  } catch (error) {
    problem(error)
  }
}

function goHome() {
  if (sheet.open) sheet.close()
  current = null
  typed = ''
  pendingEnter = false
  renderHome()
  void loadToday()
}

document.addEventListener('keydown', (event) => {
  if (view !== 'play' || sheet.open || event.metaKey || event.ctrlKey || event.altKey) return
  if (event.key === 'Enter') {
    event.preventDefault()
    if (!event.repeat) press('enter')
  } else if (event.key === 'Backspace') {
    event.preventDefault()
    press('back')
  } else if (/^[a-zA-Z]$/.test(event.key)) {
    press(event.key.toLowerCase())
  }
})

// ---------------------------------------------------------------------------------------------
// Sheets

function openSheet(title: string, body: Node, className = '') {
  replace(
    sheet,
    h(
      'div',
      { class: `sheet-inner ${className}`, tabindex: '-1', autofocus: true },
      h('header', { class: 'sheet-top' }, h('h2', {}, title), iconButton('close', 'Close', () => sheet.close())),
      h('div', { class: 'sheet-body' }, body),
    ),
  )
  if (!sheet.open) sheet.showModal()
  sheet.scrollTop = 0
}

sheet.addEventListener('click', (event) => {
  if (event.target === sheet) sheet.close()
})

function distBars(dist: number[], highlight: number | null, total: number) {
  const max = Math.max(1, ...dist)
  return h(
    'ol',
    { class: 'dist' },
    ...dist.map((n, i) =>
      h(
        'li',
        { class: `bar${highlight === i + 1 ? ' mine' : ''}` },
        h('span', { class: 'bar-label' }, i + 1),
        h(
          'span',
          { class: 'bar-track' },
          h('span', { class: 'bar-fill', style: `--w:${Math.max(4, (n / max) * 100)}%` }, h('span', { class: 'bar-n' }, total ? `${Math.round((n / total) * 100)}%` : '0')),
        ),
      ),
    ),
  )
}

function crowdBlock(crowd: Crowd, game: Game) {
  const rate = crowd.players ? Math.round((crowd.solved / crowd.players) * 100) : 0
  const mine = game.status === 'won' && game.counted ? game.rows.length : null
  return h(
    'section',
    { class: 'crowd' },
    h('h3', {}, game.counted || !today || game.day === today.today ? 'Everyone today' : 'Everyone on the day'),
    crowd.players
      ? h('p', { class: 'crowd-line' }, h('b', {}, `${rate}%`), ` solved · ${crowd.players} ${crowd.players === 1 ? 'player' : 'players'}`)
      : h('p', { class: 'crowd-line' }, 'Nobody played this one on the day.'),
    crowd.solved ? distBars(crowd.dist, mine, crowd.solved) : null,
    crowd.openers.length
      ? h(
          'p',
          { class: 'openers' },
          'Top first guesses: ',
          ...crowd.openers.flatMap((opener, i) => [i ? ' · ' : '', h('b', {}, opener.word.toUpperCase()), ` ${Math.round(opener.share * 100)}%`]),
        )
      : null,
  )
}

function openResults(game: Game, standings: Standings | null) {
  const won = game.status === 'won'
  const archive = !game.counted
  const body = h('div', { class: 'results' })
  body.append(
    h('p', { class: 'results-title' }, won ? `${BRAND.praise[game.rows.length - 1] ?? 'Solved'}!` : 'So close'),
    h(
      'div',
      { class: 'answer', 'aria-label': `The word was ${game.answer ?? ''}` },
      ...[...(game.answer ?? '')].map((letter, i) => tile(letter, won ? 'set' : undefined, i)),
    ),
    h(
      'p',
      { class: 'result-line' },
      won ? `${game.rows.length}/${MAX_GUESSES}` : `X/${MAX_GUESSES}`,
      game.ms ? ` · ${clockTime(game.ms)}` : '',
      game.hard ? ' · hard' : '',
      archive ? ' · archive, unranked' : standings?.board.me ? ` · #${standings.board.me.rank} of ${standings.board.solvers}` : '',
    ),
    h('div', { class: 'share-row' }, miniGrid(game.rows), h('button', { class: 'btn primary tall', type: 'button', onclick: () => share(game) }, icon('share', 18), 'Share')),
  )
  if (standings?.crowd) body.append(crowdBlock(standings.crowd, game))
  if (standings) body.append(h('section', { class: 'mine' }, h('h3', {}, 'Your stats'), statTiles(standings.stats)))
  body.append(countdownLine())
  openSheet(`No. ${game.day}`, body, 'results-sheet')
}

function openHelp() {
  const example = (word: string, at: number, mark: Mark) =>
    h(
      'div',
      { class: 'example' },
      h('div', { class: 'row' }, ...[...word].map((letter, i) => (i === at ? tile(letter, mark, i) : tile(letter, undefined, i)))),
      h('p', {}, h('span', { class: 'glyph', dataset: { mark } }, BRAND.glyphs[mark]), h('b', {}, ` ${BRAND.marks[mark].name}: `), BRAND.marks[mark].rule),
    )
  openSheet(
    'How to play',
    h(
      'div',
      { class: 'help' },
      h('p', { class: 'lead' }, `Find the hidden ${WORD_LENGTH}-letter word in ${MAX_GUESSES} tries. Each guess must be a real word.`),
      example('plume', 0, 'set'),
      example('chirp', 2, 'loose'),
      example('waltz', 4, 'out'),
      h('p', {}, 'Shapes mark every letter as well as colour: a solid diamond is set, stripes and a dotted diamond are loose.'),
      h('p', {}, 'One word a day, the same for everyone, new at 00:00 UTC. Solve it on the day to rank: fewest guesses first, then fastest.'),
      h('button', { class: 'btn primary wide', type: 'button', onclick: () => sheet.close() }, 'Got it'),
    ),
    'help-sheet',
  )
  try {
    localStorage.setItem(SEEN_HELP_KEY, '1')
  } catch {
    // Fine.
  }
}

function openSettings() {
  const midGame = current && current.game.rows.length > 0 && current.game.status === 'playing'
  const hardSwitch = h(
    'button',
    {
      class: 'switch',
      type: 'button',
      role: 'switch',
      'aria-checked': String(settings.hard),
      'aria-label': 'Hard mode',
      onclick: () => {
        settings.hard = !settings.hard
        saveSettings()
        hardSwitch.setAttribute('aria-checked', String(settings.hard))
        if (view === 'play') renderPlay()
      },
    },
    h('span', { class: 'knob' }),
  )
  const themes: Theme[] = ['auto', 'light', 'dark']
  const seg = h('div', { class: 'seg', role: 'radiogroup', 'aria-label': 'Theme' })
  const drawSeg = () =>
    replace(
      seg,
      ...themes.map((theme) =>
        h(
          'button',
          {
            type: 'button',
            role: 'radio',
            'aria-checked': String(settings.theme === theme),
            onclick: () => {
              settings.theme = theme
              saveSettings()
              applyTheme()
              drawSeg()
            },
          },
          theme === 'auto' ? 'Auto' : theme === 'light' ? 'Light' : 'Dark',
        ),
      ),
    )
  drawSeg()

  const nameRow = bridge.player.authenticated
    ? h('div', { class: 'set-row' }, h('div', {}, h('b', {}, 'Name'), h('p', {}, 'Your Freebuff handle')), handleLabel(bridge.player.handle, true))
    : (() => {
        const input = h('input', { class: 'field', value: bridge.player.handle, maxlength: '20', autocomplete: 'off', spellcheck: 'false', 'aria-label': 'Your name' }) as HTMLInputElement
        const form = h(
          'form',
          {
            class: 'name-form',
            onsubmit: async (event: Event) => {
              event.preventDefault()
              if (await bridge.rename(input.value)) {
                toast('Name saved')
                await loadToday()
              } else {
                toast('Use 2 to 20 letters, digits, dots, dashes or underscores', 2600)
              }
            },
          },
          input,
          h('button', { class: 'btn', type: 'submit' }, 'Save'),
        )
        return h('div', { class: 'set-row stack' }, h('div', {}, h('b', {}, 'Name'), h('p', {}, 'Shown on the boards. Sign in on Freebuff to use your handle.')), form)
      })()

  openSheet(
    'Settings',
    h(
      'div',
      { class: 'settings' },
      h(
        'div',
        { class: 'set-row' },
        h('div', {}, h('b', {}, 'Hard mode'), h('p', {}, midGame ? 'Takes effect from your next puzzle.' : 'Every revealed hint must be used in later guesses.')),
        hardSwitch,
      ),
      h('div', { class: 'set-row' }, h('div', {}, h('b', {}, 'Theme')), seg),
      nameRow,
    ),
    'settings-sheet',
  )
}

async function openArchive() {
  if (!today) return
  try {
    const archive = await api.archive()
    syncClock(archive)
    const cells: HTMLElement[] = []
    for (let day = archive.today; day >= 1; day--) {
      const result = archive.days[String(day)]
      const date = dayDate(day)
      const status = result?.status ?? 'new'
      const mark: Mark | undefined = status === 'won' ? 'set' : status === 'lost' ? 'out' : status === 'playing' ? 'loose' : undefined
      cells.push(
        h(
          'button',
          {
            class: 'day-cell',
            type: 'button',
            dataset: { status },
            onclick: () => {
              sheet.close()
              void openGame(day)
            },
          },
          h('span', { class: 'day-no' }, day === archive.today ? 'Today' : `No. ${day}`),
          h('span', { class: 'day-date' }, dateLabel(date, false)),
          h(
            'span',
            { class: 'day-status' },
            mark ? h('span', { class: 'glyph', dataset: { mark } }, BRAND.glyphs[mark]) : null,
            status === 'won' ? `${result?.guesses}/${MAX_GUESSES}` : status === 'lost' ? `X/${MAX_GUESSES}` : status === 'playing' ? 'Unfinished' : 'Play',
          ),
        ),
      )
    }
    openSheet('Past puzzles', h('div', {}, h('p', { class: 'lead' }, 'Play any day you missed. Archive plays don’t rank.'), h('div', { class: 'archive-grid' }, ...cells)), 'archive-sheet')
  } catch (error) {
    problem(error)
  }
}

// ---------------------------------------------------------------------------------------------
// Share

async function share(game: Game) {
  const text = shareText({ day: game.day, rows: game.rows, won: game.status === 'won', hard: game.hard, url: bridge.shareUrl() })
  if (coarsePointer() && typeof navigator.share === 'function') {
    try {
      await navigator.share({ text })
      return
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') return
      // Not allowed here (Community's frame): copy instead.
    }
  }
  toast((await bridge.copy(text)) ? 'Copied. Paste it anywhere.' : 'Could not copy', 2000)
}

// ---------------------------------------------------------------------------------------------
// Loading and the clock

async function loadToday(retry = true): Promise<void> {
  try {
    const state = await api.state()
    syncClock(state)
    today = state
    if (view === 'home') renderHome()
  } catch (error) {
    if (error instanceof ApiError && error.status === 425) {
      offset = Number(error.body.now ?? Date.now()) - Date.now()
      renderPrelaunch(Number(error.body.opensAt))
      return
    }
    // No session, or it lapsed: get a fresh one and try once more.
    if (retry && error instanceof ApiError && error.status === 401 && (await bridge.reconnect())) {
      return loadToday(false)
    }
    if (!today) renderOffline()
    else problem(error)
  }
}

function renderOffline() {
  byId('boot').hidden = true
  homeEl.hidden = false
  replace(
    homeEl,
    h('header', { class: 'home-top' }, lockup('big')),
    h(
      'section',
      { class: 'card hero' },
      h('p', { class: 'hero-title' }, 'Can’t reach Wordbuff'),
      h('p', { class: 'hero-sub' }, 'Check your connection and try again.'),
      h('div', { class: 'hero-actions' }, h('button', { class: 'btn primary tall', type: 'button', onclick: () => loadToday() }, 'Try again')),
    ),
  )
}

setInterval(() => {
  for (const el of document.querySelectorAll<HTMLElement>('[data-countdown]')) {
    const target = Number(el.dataset.target ?? today?.nextAt ?? 0)
    el.textContent = countdown(target - serverNow())
  }
  // A new day: fetch it once (the Worker decides when it has turned).
  const target = today?.nextAt
  if (target && serverNow() >= target && !reloadingDay) {
    reloadingDay = true
    void loadToday().finally(() => {
      reloadingDay = false
      if (view === 'home') toast('A new word is out')
    })
  }
}, 1000)

async function boot() {
  bridge.onIdentityChanged = () => {
    void loadToday()
    if (current) void openGameFresh(current.game.day)
  }
  await bridge.init()
  await loadToday()
  let seen = false
  try {
    seen = localStorage.getItem(SEEN_HELP_KEY) === '1'
  } catch {
    seen = false
  }
  if (!seen && today) openHelp()
}

void boot()
