// Runs the real Worker against a real SQLite database and a throwaway signing key, with a clock
// the test moves.
import { dayStartsAt } from '../../src/shared/day'
import { handleWorkerRequest, type WorkerEnv } from '../../src/worker/index'
import { createTestSigner } from './bridge-token'
import { createSqliteD1 } from './sqlite-d1'

export const ORIGIN = 'https://wordbuff.freebuff.site'

export async function harness() {
  const signer = await createTestSigner()
  const env: WorkerEnv = { APP_ORIGIN: ORIGIN, DB: createSqliteD1() }
  const clock = { now: dayStartsAt(1) + 9 * 3_600_000 }
  let address = 0

  const call = async (
    path: string,
    init: { token?: string; body?: unknown; headers?: Record<string, string> } = {},
  ): Promise<{ status: number; json: any }> => {
    const headers: Record<string, string> = { Origin: ORIGIN, ...init.headers }
    if (init.body !== undefined) headers['Content-Type'] = 'application/json'
    if (init.token) headers.Authorization = `Bearer ${init.token}`
    const res = await handleWorkerRequest(
      new Request(`${ORIGIN}${path}`, {
        method: init.body !== undefined ? 'POST' : 'GET',
        headers,
        body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
      }),
      env,
      { nowMs: () => clock.now, jwks: signer.jwks },
    )
    return { status: res.status, json: await res.json() }
  }

  /** A new guest, each from its own address so the session limit does not mix them up. */
  const guest = async (handle: string) => {
    address += 1
    const res = await call('/api/session', { body: { handle }, headers: { 'CF-Connecting-IP': `10.0.0.${address}` } })
    if (res.status !== 200) throw new Error(`session ${res.status}`)
    return res.json.token as string
  }

  const signIn = async (sub: string, handle: string, guestToken?: string) => {
    const bridgeToken = await signer.sign({ aud: ORIGIN, sub, handle, name: 'Someone Real', nowMs: clock.now })
    return call('/api/session', { body: { bridgeToken, guestToken, handle: 'typed_name' } })
  }

  const guess = (token: string, word: string, day?: number, hard?: boolean) =>
    call('/api/guess', { token, body: { word, day, hard } })

  const state = (token: string, day?: number) => call(`/api/state${day ? `?day=${day}` : ''}`, { token })

  /** Plays words in order, the clock moving `stepMs` before each. */
  const play = async (token: string, words: string[], day?: number, stepMs = 10_000) => {
    let last: { status: number; json: any } = { status: 0, json: null }
    for (const word of words) {
      clock.now += stepMs
      last = await guess(token, word, day)
    }
    return last
  }

  const toDay = (day: number, hour = 9) => {
    clock.now = dayStartsAt(day) + hour * 3_600_000
  }

  return { env, clock, call, guest, signIn, guess, state, play, toDay, signer }
}
