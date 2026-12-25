// Runs the Worker request handler on Vercel Functions: same routes and rules, with a libSQL
// (Turso) database instead of Cloudflare D1 and Vercel's forwarded IP header for rate limits.

import { createLibsqlD1 } from './d1-libsql'
import { handleWorkerRequest, type WorkerEnv } from './index'

interface VercelEnv {
  APP_ORIGIN?: string
  TURSO_DATABASE_URL?: string
  TURSO_AUTH_TOKEN?: string
  VERCEL_PROJECT_PRODUCTION_URL?: string
  [key: string]: string | undefined
}

let cached: { url: string; token: string; db: D1Database } | null = null

function databaseFromEnv(env: VercelEnv): D1Database | undefined {
  const url = env.TURSO_DATABASE_URL?.trim()
  if (!url) return undefined
  const token = env.TURSO_AUTH_TOKEN?.trim() ?? ''
  if (!cached || cached.url !== url || cached.token !== token) {
    cached = { url, token, db: createLibsqlD1({ url, authToken: token || undefined }) }
  }
  return cached.db
}

/** The site's own origin. Vercel preview hosts (`*.vercel.app`) are trusted like loopback. */
function originFor(request: Request, env: VercelEnv): string | undefined {
  const configured = env.APP_ORIGIN?.trim()
  if (configured) return configured
  const production = env.VERCEL_PROJECT_PRODUCTION_URL?.trim()
  if (production) return `https://${production}`
  const url = new URL(request.url)
  return url.hostname.endsWith('.vercel.app') ? url.origin : undefined
}

interface NodeRequest {
  method?: string
  url?: string
  headers: Record<string, string | string[] | undefined>
  [Symbol.asyncIterator]?: () => AsyncIterator<Uint8Array | string>
}

interface NodeResponse {
  statusCode: number
  setHeader(name: string, value: string): void
  end(body?: Uint8Array): void
}

/** Vercel's Node.js runtime passes a Node request and response. Build a Web Request from them. */
async function webRequestFromNode(req: NodeRequest): Promise<Request> {
  const headers = new Headers()
  for (const [name, value] of Object.entries(req.headers ?? {})) {
    if (value === undefined) continue
    headers.set(name, Array.isArray(value) ? value.join(', ') : value)
  }
  const host = req.headers?.['x-forwarded-host'] ?? req.headers?.host ?? 'localhost'
  const protoHeader = req.headers?.['x-forwarded-proto'] ?? 'https'
  const proto = (Array.isArray(protoHeader) ? protoHeader[0] : String(protoHeader).split(',')[0]!.trim()) === 'http' ? 'http' : 'https'
  const hostName = Array.isArray(host) ? host[0] : String(host).split(',')[0]!.trim()
  const url = `${proto}://${hostName}${req.url ?? '/'}`
  let body: Uint8Array | undefined
  const method = (req.method ?? 'GET').toUpperCase()
  if (method !== 'GET' && method !== 'HEAD' && req[Symbol.asyncIterator]) {
    const chunks: Uint8Array[] = []
    for await (const chunk of req as AsyncIterable<Uint8Array | string>) {
      chunks.push(typeof chunk === 'string' ? new TextEncoder().encode(chunk) : chunk)
    }
    if (chunks.length) {
      const total = chunks.reduce((sum, chunk) => sum + chunk.length, 0)
      body = new Uint8Array(total)
      let offset = 0
      for (const chunk of chunks) {
        body.set(chunk, offset)
        offset += chunk.length
      }
    }
  }
  return new Request(url, {
    method,
    headers,
    body: body ? new Uint8Array(body) : undefined,
  })
}

/** Entry for Vercel Functions: Node request/response, or a Web Request when given one. */
export async function handleVercelNodeRequest(
  input: NodeRequest | Request,
  response?: NodeResponse,
  env: VercelEnv = process.env,
): Promise<Response | void> {
  if (response) {
    const result = await handleVercelRequest(await webRequestFromNode(input as NodeRequest), env)
    response.statusCode = result.status
    result.headers.forEach((value, name) => response.setHeader(name, value))
    const body = new Uint8Array(await result.arrayBuffer())
    response.end(body)
    return
  }
  return handleVercelRequest(input as Request, env)
}

export function handleVercelRequest(request: Request, env: VercelEnv = process.env): Promise<Response> {
  const headers = new Headers(request.headers)
  if (!headers.has('CF-Connecting-IP')) {
    const forwarded = headers.get('x-forwarded-for')?.split(',')[0]?.trim()
    const real = headers.get('x-real-ip')?.trim()
    const address = forwarded || real
    if (address) headers.set('CF-Connecting-IP', address)
  }
  const adapted = new Request(request, { headers })
  const workerEnv: WorkerEnv = {
    APP_ORIGIN: originFor(request, env),
    DB: databaseFromEnv(env),
  }
  return handleWorkerRequest(adapted, workerEnv)
}
