import { createHmac, randomBytes, scrypt as scryptCallback, timingSafeEqual } from 'node:crypto'

const DEFAULT_N = 16384
const DEFAULT_R = 8
const DEFAULT_P = 1
const KEY_LENGTH = 32

export type GatewaySession = {
  username: string
  key: string
  scopeRef: string
  expiresAt: string
  // Per-account session generation for server-side revocation. Tokens minted
  // before this claim existed carry no field and are treated as version 1 by
  // the validators until they expire naturally.
  sessionVersion?: number
}

function base64url(value: Buffer | string): string {
  return Buffer.from(value).toString('base64url')
}

function decodeBase64url(value: string): Buffer {
  return Buffer.from(value, 'base64url')
}

async function derivePasswordKey(input: {
  password: string
  salt: string
  n: number
  r: number
  p: number
}): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scryptCallback(
      input.password,
      input.salt,
      KEY_LENGTH,
      {
        N: input.n,
        r: input.r,
        p: input.p,
        maxmem: 64 * 1024 * 1024,
      },
      (error, derivedKey) => {
        if (error) {
          reject(error)
          return
        }
        resolve(derivedKey)
      },
    )
  })
}

export async function hashGatewayPassword(
  password: string,
  options: { salt?: string } = {},
): Promise<string> {
  if (!password) {
    throw new Error('MatOS gateway password must not be empty')
  }
  const salt = options.salt ?? randomBytes(16).toString('base64url')
  const key = await derivePasswordKey({
    password,
    salt,
    n: DEFAULT_N,
    r: DEFAULT_R,
    p: DEFAULT_P,
  })
  return [
    'matos-scrypt',
    String(DEFAULT_N),
    String(DEFAULT_R),
    String(DEFAULT_P),
    base64url(salt),
    base64url(key),
  ].join('$')
}

let burnedVerifications = 0

// Login for an unknown principal historically returned before any scrypt
// work, while a known principal always paid the full KDF cost; the latency
// difference was a user-enumeration oracle. Burning one derivation with the
// default parameters makes the unknown-principal path cost approximately the
// same as a real password verification. The derived key is discarded; the
// salt is a fixed non-account constant so no credential material is involved.
export async function burnGatewayPasswordVerification(password: string): Promise<void> {
  burnedVerifications += 1
  await derivePasswordKey({
    password,
    salt: 'matos-gateway-unknown-principal-timing-equalizer',
    n: DEFAULT_N,
    r: DEFAULT_R,
    p: DEFAULT_P,
  }).catch(() => undefined)
}

export const __gatewayAuthTimingTestHooks = {
  burnedVerificationCount: (): number => burnedVerifications,
}

export async function verifyGatewayPassword(password: string, passwordHash: string): Promise<boolean> {
  const [scheme, rawN, rawR, rawP, encodedSalt, encodedHash] = passwordHash.split('$')
  if (scheme !== 'matos-scrypt' || !rawN || !rawR || !rawP || !encodedSalt || !encodedHash) {
    return false
  }
  const expected = decodeBase64url(encodedHash)
  const actual = await derivePasswordKey({
    password,
    salt: decodeBase64url(encodedSalt).toString('utf8'),
    n: Number(rawN),
    r: Number(rawR),
    p: Number(rawP),
  })
  return expected.length === actual.length && timingSafeEqual(expected, actual)
}

function signSessionPayload(payload: string, secret: string): string {
  return createHmac('sha256', secret).update(payload).digest('base64url')
}

export function createGatewaySession(session: GatewaySession, secret: string): string {
  if (secret.length < 24) {
    throw new Error('MatOS gateway session secret must be at least 24 characters')
  }
  const payload = base64url(JSON.stringify(session))
  return `${payload}.${signSessionPayload(payload, secret)}`
}

export function verifyGatewaySession(
  token: string | undefined,
  secret: string,
  now = new Date(),
): GatewaySession | undefined {
  if (!token || !token.includes('.')) {
    return undefined
  }
  const [payload, signature] = token.split('.', 2)
  if (!payload || !signature) {
    return undefined
  }
  const expected = signSessionPayload(payload, secret)
  const actualBuffer = Buffer.from(signature)
  const expectedBuffer = Buffer.from(expected)
  if (actualBuffer.length !== expectedBuffer.length || !timingSafeEqual(actualBuffer, expectedBuffer)) {
    return undefined
  }
  try {
    const parsed = JSON.parse(decodeBase64url(payload).toString('utf8')) as GatewaySession
    if (
      !parsed.username ||
      !parsed.scopeRef ||
      !parsed.expiresAt ||
      Date.parse(parsed.expiresAt) <= now.getTime()
    ) {
      return undefined
    }
    return parsed
  } catch {
    return undefined
  }
}
