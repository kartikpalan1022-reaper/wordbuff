// Signs fb-game-v1 tokens with a throwaway key, the way Community's signer does, for tests.
import {
  FREEBUFF_GAME_TOKEN_ISSUER,
  FREEBUFF_GAME_TOKEN_TYP,
  type JwkSet,
  type PublicRsaJwk,
} from '../../src/worker/verify-game-token'

const toB64Url = (bytes: Uint8Array) => {
  let s = ''
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]!)
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}
const json = (value: unknown) => toB64Url(new TextEncoder().encode(JSON.stringify(value)))

export async function createTestSigner(): Promise<{
  jwks: JwkSet
  sign: (claims: { aud: string; sub: string; handle: string; name?: string; nowMs: number }) => Promise<string>
}> {
  const pair = (await crypto.subtle.generateKey(
    {
      name: 'RSASSA-PKCS1-v1_5',
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: 'SHA-256',
    },
    true,
    ['sign', 'verify'],
  )) as CryptoKeyPair
  const pub = (await crypto.subtle.exportKey('jwk', pair.publicKey)) as PublicRsaJwk
  const jwks: JwkSet = { keys: [{ kty: 'RSA', kid: 'test-k1', use: 'sig', alg: 'RS256', n: pub.n, e: pub.e }] }
  return {
    jwks,
    async sign({ aud, sub, handle, name, nowMs }) {
      const nowSec = Math.floor(nowMs / 1000)
      const head = json({ alg: 'RS256', typ: FREEBUFF_GAME_TOKEN_TYP, kid: 'test-k1' })
      const body = json({
        iss: FREEBUFF_GAME_TOKEN_ISSUER,
        aud,
        sub,
        postId: '01a24d7f-ddf7-7180-979a-878ee00fd5f1',
        handle,
        name,
        iat: nowSec - 10,
        exp: nowSec + 890,
      })
      const input = new TextEncoder().encode(`${head}.${body}`)
      const buf = new Uint8Array(new ArrayBuffer(input.byteLength))
      buf.set(input)
      const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', pair.privateKey, buf)
      return `${head}.${body}.${toB64Url(new Uint8Array(sig))}`
    },
  }
}
