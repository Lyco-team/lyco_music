// The issuer binds each code to the native callback and the billing server's PKCE verifier.
// Keep the music link in the existing Durable Object. Never select a user by display name.
export async function nativeExchange(request, env, findReference, exchange = fetch) {
  const reply = (body, status = 200) =>
    Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } })
  const opaque = /^[A-Za-z0-9_-]{43}$/
  if (request.method !== 'POST' || !request.headers.get('content-type')?.startsWith('application/json')
    || !(Number(request.headers.get('content-length')) <= 1024)) return reply({}, 400)
  const data = await request.json().catch(() => null)
  if (!opaque.test(data?.code) || !opaque.test(data?.code_verifier)) return reply({}, 400)
  try {
    const res = await exchange('https://moji.lilyco42.top/api/lilyco/token', {
      method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(6000),
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({client_id:'music_native', code:data.code, code_verifier:data.code_verifier}),
    })
    if (!res.ok) return reply({}, res.status >= 500 ? 503 : 401)
    const {id} = await res.json()
    if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id)) return reply({}, 401)
    const ref = await findReference(id)
    if (ref === null) return reply({id, member:null})
    const parts = /^([1-9][0-9]{0,18})\.([a-f0-9]{64})$/.exec(ref)
    if (!parts || !(env.LM_ACCOUNT_LINK_SECRET?.length >= 32)) return reply({}, 503)
    const enc = new TextEncoder()
    const key = await crypto.subtle.importKey('raw', enc.encode(env.LM_ACCOUNT_LINK_SECRET),
      {name:'HMAC',hash:'SHA-256'},false,['verify'])
    const sig = Uint8Array.from(parts[2].match(/../g), v => parseInt(v,16))
    if (!await crypto.subtle.verify('HMAC',key,sig,enc.encode('music-account-v1:'+parts[1]))) return reply({},503)
    return reply({id,member:parts[1]})
  } catch { return reply({},503) }
}
