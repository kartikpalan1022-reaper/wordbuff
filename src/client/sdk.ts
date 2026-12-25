// The fb-game-v1 bridge to Freebuff Community (common/src/community/game-bridge.ts in the
// Freebuff repo), cut down from the studio games' SDK to what a daily word game needs:
//
// - Inside Community, a signed-in player arrives as a signed token in `fb:init`. The Worker
//   verifies it and the player plays as their Freebuff handle (`fb:<sub>`).
// - Anyone else plays as a lasting guest: a generated handle and a session token kept in this
//   browser, resumed on every visit, so streaks and history stay theirs.
// - A guest who signs in later hands their guest token over once, and the Worker moves the
//   guest's days onto the account. A sign-in that arrives after the game has started as a guest
//   switches it over then.

export const FB_GAME_PROTOCOL = 'fb-game-v1'
export const GAME_ID = 'wordbuff'
export const GAME_VERSION = '1.0.0'

export interface Player {
  playerId: string | null
  handle: string
  authenticated: boolean
}

interface StoredSession {
  token: string
  playerId: string
  expiresAt: number
}

const SESSION_KEY = 'wordbuff_session'
const HANDLE_KEY = 'wordbuff_handle'
const PARAM_VALUE = /^[A-Za-z0-9_-]{1,64}$/

const ADJECTIVES = ['brisk', 'bold', 'calm', 'clever', 'cosy', 'eager', 'fond', 'glad', 'keen', 'lucky', 'merry', 'nimble', 'plucky', 'quick', 'quiet', 'snappy', 'spry', 'sunny', 'witty', 'wise']
const NOUNS = ['quill', 'vowel', 'comma', 'glyph', 'sonnet', 'riddle', 'rhyme', 'scroll', 'letter', 'inkpot', 'verse', 'fable', 'cipher', 'serif', 'tilde', 'umlaut']

/** A handle for a new guest, like `witty_vowel_42`. Never "guest". */
export function makeGuestHandle(random = Math.random): string {
  const pick = <T>(list: T[]) => list[Math.floor(random() * list.length)]!
  return `${pick(ADJECTIVES)}_${pick(NOUNS)}_${10 + Math.floor(random() * 90)}`
}

const storage = {
  get(key: string): string | null {
    try {
      return window.localStorage.getItem(key)
    } catch {
      return null
    }
  },
  set(key: string, value: string) {
    try {
      window.localStorage.setItem(key, value)
    } catch {
      // Storage can be blocked in a third-party frame; the session then lasts this visit.
    }
  },
  remove(key: string) {
    try {
      window.localStorage.removeItem(key)
    } catch {
      // Nothing stored.
    }
  },
}

export function isTrustedHostOrigin(origin: string): boolean {
  try {
    const url = new URL(origin)
    if (url.protocol === 'https:') return url.hostname === 'freebuff.com' || url.hostname.endsWith('.freebuff.com')
    if (url.protocol === 'http:') return url.hostname === 'localhost' || url.hostname === '127.0.0.1'
    return false
  } catch {
    return false
  }
}

export class GameBridge {
  readonly inIframe = typeof window !== 'undefined' && window.parent !== window
  player: Player
  communityUrl: string | null = null
  private sessionToken: string | null = null
  private bridgeToken: string | null = null
  private hostOrigin: string | null = null
  private initResolve: ((token: string | null) => void) | null = null
  private started = false
  private settled = false
  private switching: Promise<void> | null = null
  /** Called when a Freebuff sign-in replaces the guest the game started as. */
  onIdentityChanged: (() => void) | null = null

  constructor() {
    const fromHash = this.readHash()
    this.bridgeToken = fromHash.fbAuth
    if (fromHash.post) this.communityUrl = `https://freebuff.com/community/p/${fromHash.post}`
    const handle = storage.get(HANDLE_KEY) || makeGuestHandle()
    storage.set(HANDLE_KEY, handle)
    this.player = { playerId: null, handle, authenticated: false }
  }

  /** Reads a pop-out's #fb_auth and #post, then strips them from the address at once. */
  private readHash(): { fbAuth: string | null; post: string | null } {
    if (typeof window === 'undefined' || !window.location.hash) return { fbAuth: null, post: null }
    const params = new URLSearchParams(window.location.hash.slice(1))
    const fbAuth = params.get('fb_auth')
    const postRaw = params.get('post')
    const post = postRaw && PARAM_VALUE.test(postRaw) ? postRaw : null
    if (fbAuth !== null || postRaw !== null) {
      params.delete('fb_auth')
      params.delete('post')
      params.delete('fs')
      const rest = params.toString()
      try {
        window.history.replaceState(null, '', window.location.pathname + window.location.search + (rest ? `#${rest}` : ''))
      } catch {
        // Restricted history.
      }
    }
    return { fbAuth, post }
  }

  authHeader(): Record<string, string> {
    return this.sessionToken ? { Authorization: `Bearer ${this.sessionToken}` } : {}
  }

  /** The address a share should point at: the Community post when inside it, else this site. */
  shareUrl(): string {
    return this.communityUrl ?? `${window.location.origin}/`
  }

  async init(): Promise<Player> {
    if (this.started) return this.player
    this.started = true
    window.addEventListener('message', this.onMessage)
    if (this.inIframe) {
      const waited = new Promise<string | null>((resolve) => {
        this.initResolve = resolve
      })
      try {
        window.parent.postMessage(
          { protocol: FB_GAME_PROTOCOL, type: 'fb:ready', gameId: GAME_ID, version: GAME_VERSION, capabilities: ['scores'] },
          '*',
        )
      } catch {
        // No parent to tell.
      }
      // Never hold the game back for Community: 600 ms, then play as a guest.
      const token = await Promise.race([waited, new Promise<null>((resolve) => setTimeout(() => resolve(null), 600))])
      this.initResolve = null
      if (token) this.bridgeToken = token
    }
    if (this.bridgeToken && (await this.exchange(this.bridgeToken))) {
      this.settled = true
      return this.player
    }
    await this.exchange(null)
    this.settled = true
    return this.player
  }

  private onMessage = (event: MessageEvent) => {
    if (!isTrustedHostOrigin(event.origin)) return
    const data = event.data as Record<string, unknown> | null
    if (!data || typeof data !== 'object' || data.protocol !== FB_GAME_PROTOCOL) return
    this.hostOrigin = event.origin
    if (data.type === 'fb:init') {
      if (typeof data.communityUrl === 'string') this.communityUrl = data.communityUrl
      const p = (data.player ?? {}) as Record<string, unknown>
      // Signed out, Community sends the placeholder handle "guest": keep this device's own.
      const token = p.authenticated === true && typeof p.token === 'string' ? p.token : null
      if (this.initResolve) {
        this.initResolve(token)
        this.initResolve = null
      } else if (token && !this.player.authenticated) {
        // The sign-in came after the game started as a guest: switch over now.
        this.bridgeToken = token
        if (this.settled) void this.switchToAccount(token)
      }
    }
  }

  private async switchToAccount(token: string) {
    if (this.switching) return this.switching
    this.switching = (async () => {
      if (await this.exchange(token)) this.onIdentityChanged?.()
    })().finally(() => {
      this.switching = null
    })
    return this.switching
  }

  private storedGuest(): StoredSession | null {
    const raw = storage.get(SESSION_KEY)
    if (!raw) return null
    try {
      const parsed = JSON.parse(raw) as StoredSession
      return typeof parsed.token === 'string' && parsed.expiresAt > Date.now() + 60_000 ? parsed : null
    } catch {
      return null
    }
  }

  /**
   * Swaps a Freebuff sign-in token (or nothing, for a guest) for this site's session. A guest
   * coming back resumes their stored session; a guest signing in hands it over to be merged.
   */
  private async exchange(bridgeToken: string | null, handle = this.player.handle): Promise<boolean> {
    // This browser's guest: the stored session, or the one in memory when storage is blocked.
    const guestToken = this.storedGuest()?.token ?? (this.player.authenticated ? null : this.sessionToken)
    const resume = !bridgeToken && guestToken
    try {
      const res = await fetch('/api/session', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(resume ? { Authorization: `Bearer ${guestToken}` } : {}) },
        body: JSON.stringify({
          bridgeToken: bridgeToken ?? undefined,
          resume: resume ? true : undefined,
          guestToken: bridgeToken && guestToken ? guestToken : undefined,
          handle,
        }),
      })
      if (!res.ok) return false
      const data = (await res.json()) as {
        playerId: string
        handle: string
        authenticated: boolean
        token: string
        expiresAt: number
      }
      this.sessionToken = data.token
      this.player = { playerId: data.playerId, handle: data.handle, authenticated: Boolean(data.authenticated) }
      if (data.authenticated) {
        // The guest now lives on in the account; signed out later, this browser starts fresh.
        storage.remove(SESSION_KEY)
      } else {
        storage.set(HANDLE_KEY, data.handle)
        storage.set(
          SESSION_KEY,
          JSON.stringify({ token: data.token, playerId: data.playerId, expiresAt: data.expiresAt } satisfies StoredSession),
        )
      }
      return true
    } catch {
      return false
    }
  }

  /** Gets a fresh session after the Worker refused the current one (or none was made). */
  reconnect(): Promise<boolean> {
    return this.exchange(this.player.authenticated ? this.bridgeToken : null)
  }

  /** Renames a guest (Freebuff players keep their Freebuff handle). */
  async rename(name: string): Promise<boolean> {
    if (this.player.authenticated) return false
    const clean = name.replace(/[^A-Za-z0-9_.-]/g, '').slice(0, 20)
    if (clean.length < 2 || clean.toLowerCase() === 'guest') return false
    return this.exchange(null, clean)
  }

  /** Copies text, inside Community's frame too (it allows clipboard-write). */
  async copy(text: string): Promise<boolean> {
    try {
      await navigator.clipboard.writeText(text)
      return true
    } catch {
      try {
        const area = document.createElement('textarea')
        area.value = text
        area.setAttribute('readonly', '')
        area.style.position = 'fixed'
        area.style.opacity = '0'
        document.body.appendChild(area)
        area.select()
        const ok = document.execCommand('copy')
        area.remove()
        return ok
      } catch {
        return false
      }
    }
  }

  /** Lets Community know a day was finished (it may show it; the boards live in the Worker). */
  reportResult(day: number, guesses: number | null) {
    if (!this.inIframe) return
    try {
      window.parent.postMessage(
        {
          protocol: FB_GAME_PROTOCOL,
          type: 'fb:report-progress',
          level: `day-${day}`,
          completed: guesses !== null,
        },
        this.hostOrigin ?? '*',
      )
    } catch {
      // Ignore.
    }
  }
}
