// Private service binding only. Resolves both legacy OAuth subject UUIDs and
// direct shared `.lilyco42.top` `lilyco_session` cookies in O(1) without R2 scans.
const prefix = 'resource-account/v1/subject/'
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/
const enc = new TextEncoder()

async function digestB64Url(text) {
  const bytes = await crypto.subtle.digest('SHA-256', enc.encode(text))
  return btoa(String.fromCharCode(...new Uint8Array(bytes))).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')
}

async function digestHex(text) {
  const bytes = await crypto.subtle.digest('SHA-256', enc.encode(text))
  return [...new Uint8Array(bytes)].map(b => b.toString(16).padStart(2, '0')).join('')
}

export const keyFor = async id => prefix + await digestB64Url('owner:' + id)

async function owner(env, subject, hint) {
  if (Number.isSafeInteger(hint) && hint > 0) {
    const mapping = await env.ISSUER.get(await keyFor(hint))
    if (await mapping?.text() === subject) return hint
  }
  let cursor, target
  do {
    const page = await env.ISSUER.list({ prefix, cursor, limit: 100 })
    for (let i = 0; i < page.objects.length && !target; i += 5) {
      const matches = await Promise.all(page.objects.slice(i, i + 5).map(async ({ key }) => {
        const record = await env.ISSUER.get(key)
        return await record?.text() === subject ? key : null
      }))
      target = matches.find(Boolean)
    }
    cursor = page.truncated ? page.cursor : undefined
  } while (!target && cursor)
  if (!target) return null
  let after = 0
  for (;;) {
    const { results } = await env.ACCOUNT.prepare('SELECT id FROM users WHERE id > ? ORDER BY id LIMIT 512').bind(after).all()
    for (const { id } of results) {
      if (await keyFor(id) === target) return id
      after = id
    }
    if (results.length < 512) return null
  }
}

async function ensureSubjectForOwner(env, id) {
  const key = await keyFor(id)
  const existing = await env.ISSUER.get(key)
  const existingText = (await existing?.text())?.trim() || ''
  if (uuid.test(existingText)) return existingText
  const next = crypto.randomUUID()
  await env.ISSUER.put(key, next)
  return next
}

async function loadIdentityByOwnerId(env, id, now = Math.floor(Date.now() / 1000)) {
  const row = await env.ACCOUNT.prepare(`
    SELECT u.username, u.enabled, e.product, e.tier, e.created_at + e.duration_days * 86400 AS expiry
    FROM users u LEFT JOIN ecosystem_orders e ON u.id = e.user_id
      AND (
        (e.product IN ('music_annual','music_monthly') AND e.tier = 'active')
        OR (e.product = 'music' AND e.tier IN ('monthly','annual','active'))
      )
      AND e.duration_days > 0 AND e.created_at <= ?
    WHERE u.id = ? ORDER BY expiry DESC LIMIT 1`).bind(now, id).first()
  if (!row || row.enabled !== 1) return { disabled: true }
  const planId = (row.product === 'music_annual' || row.tier === 'annual')
    ? 'music_annual'
    : row.product ? 'music_monthly' : null
  const plan = planId ? { id: planId, expires_at: new Date(row.expiry * 1000).toISOString() } : null
  return { owner: id, username: row.username, linked: !!plan, plan, active: !!plan && row.expiry > now }
}

export async function resolve(env, subject, hint, now = Math.floor(Date.now() / 1000)) {
  if (!uuid.test(subject)) return null
  const id = await owner(env, subject, hint)
  if (!id) return null
  return loadIdentityByOwnerId(env, id, now)
}

export async function resolveFromSessionTokens(env, tokens, now = Math.floor(Date.now() / 1000)) {
  if (!Array.isArray(tokens) || !tokens.length) return null
  for (const raw of tokens) {
    const token = String(raw || '').trim()
    if (!token || token.length > 4096) continue

    let ownerId = 0
    if (!token.startsWith('ls2.')) {
      try {
        const digest = await digestHex(token)
        const row = await env.ACCOUNT.prepare(
          'SELECT user_id FROM account_sessions WHERE digest = ?1 AND expires_at > ?2 LIMIT 1',
        ).bind(digest, now).first()
        if (row?.user_id) ownerId = Number(row.user_id)
      } catch {
        /* fall through to ACCOUNT_WORKER */
      }
    }

    if (!ownerId && env.ACCOUNT_WORKER && typeof env.ACCOUNT_WORKER.fetch === 'function') {
      try {
        const resp = await env.ACCOUNT_WORKER.fetch(
          new Request('https://lilyco42.top/api/v1/account/session', {
            method: 'GET',
            headers: { Accept: 'application/json', Authorization: 'Bearer ' + token },
          }),
        )
        if (resp.ok) {
          const data = await resp.json()
          const uid = Number(data?.user?.id)
          if (data?.ok && Number.isSafeInteger(uid) && uid > 0) ownerId = uid
        }
      } catch {
        /* continue to next token */
      }
    }

    if (ownerId > 0) {
      const [subject, identity] = await Promise.all([
        ensureSubjectForOwner(env, ownerId),
        loadIdentityByOwnerId(env, ownerId, now),
      ])
      if (!identity || identity.disabled) return null
      return { subject, ...identity }
    }
  }
  return null
}

export default {
  async fetch(request, env) {
    if (request.method !== 'POST') return new Response(null, { status: 405 })
    const url = new URL(request.url)
    const body = await request.json().catch(() => ({}))
    if (url.pathname === '/session') {
      return Response.json(await resolveFromSessionTokens(env, body?.tokens), {
        headers: { 'Cache-Control': 'no-store' },
      })
    }
    return Response.json(await resolve(env, body?.subject, body?.hint), {
      headers: { 'Cache-Control': 'no-store' },
    })
  },
}
