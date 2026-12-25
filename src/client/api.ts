// The Worker's API as the browser sees it. Every answer it holds stays there until a player's
// day is over.

import type { Mark } from '../shared/marks'
import type { GameBridge } from './sdk'

export interface Row {
  word: string
  marks: Mark[]
}

export type Status = 'new' | 'playing' | 'won' | 'lost'

export interface Game {
  day: number
  date: string
  rows: Row[]
  status: Status
  hard: boolean
  counted: boolean
  answer?: string
  ms?: number
}

export interface Stats {
  played: number
  wins: number
  streak: number
  best: number
  dist: number[]
}

export interface Board {
  day: number
  entries: Array<{ rank: number; handle: string; verified: boolean; guesses: number; ms: number; me: boolean }>
  me: { rank: number; guesses: number; ms: number } | null
  solvers: number
}

export interface Streaks {
  entries: Array<{ rank: number; handle: string; verified: boolean; streak: number; me: boolean }>
  me: { rank: number; streak: number } | null
}

export interface Crowd {
  players: number
  solved: number
  dist: number[]
  openers: Array<{ word: string; share: number }>
}

export interface Clock {
  now: number
  today: number
  nextAt: number
}

export interface Standings {
  stats: Stats
  board: Board
  streaks: Streaks
  crowd: Crowd | null
}

export interface StateResponse extends Clock, Standings {
  me: { handle: string; verified: boolean }
  game: Game
}

export interface GuessResponse extends Clock, Partial<Standings> {
  row: Row
  game: Game
}

export interface ArchiveResponse extends Clock {
  days: Record<string, { status: Status; guesses?: number; counted?: boolean }>
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly body: Record<string, unknown> = {},
  ) {
    super(message)
  }
}

export function createApi(bridge: GameBridge) {
  async function call<T>(path: string, body?: unknown): Promise<T> {
    let res: Response
    try {
      res = await fetch(path, {
        method: body === undefined ? 'GET' : 'POST',
        headers: { ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...bridge.authHeader() },
        body: body === undefined ? undefined : JSON.stringify(body),
      })
    } catch {
      throw new ApiError(0, 'offline', 'Can’t reach Wordbuff. Check your connection.')
    }
    const data = (await res.json().catch(() => ({}))) as Record<string, unknown>
    if (!res.ok) {
      throw new ApiError(res.status, String(data.code ?? 'error'), String(data.error ?? 'Something went wrong.'), data)
    }
    return data as T
  }

  return {
    state: (day?: number) => call<StateResponse>(`/api/state${day ? `?day=${day}` : ''}`),
    start: (day: number) => call<Clock & { game: Game }>('/api/start', { day }),
    guess: (day: number, word: string, hard: boolean) => call<GuessResponse>('/api/guess', { day, word, hard }),
    archive: () => call<ArchiveResponse>('/api/archive'),
  }
}

export type Api = ReturnType<typeof createApi>
