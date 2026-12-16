// Studio may read the linked membership status. Subscription credentials never leave Music.
export async function musicDirectory(request, env, lookup) {
  const reply = (data, status = 200) =>
    Response.json(data, {
      status,
      headers: { "Cache-Control": "private, no-store" },
    });
  const key = env.LILYCO_MUSIC_DIRECTORY_KEY?.trim();
  const sig = request.headers.get("X-Lilyco-Signature") || "";
  const size = Number(request.headers.get("content-length"));
  if (
    request.method !== "POST" ||
    !(size > 0 && size <= 1024) ||
    !key ||
    key.length < 32 ||
    !/^[\w-]{43}$/.test(sig)
  )
    return reply({ ok: false }, 404);
  const raw = await request.arrayBuffer();
  const hmac = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(key),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["verify"],
  );
  const signature = Uint8Array.from(
    atob(sig.replace(/-/g, "+").replace(/_/g, "/") + "="),
    (v) => v.charCodeAt(0),
  );
  if (!(await crypto.subtle.verify("HMAC", hmac, signature, raw)))
    return reply({ ok: false }, 404);
  const { subject, kind, time } = JSON.parse(new TextDecoder().decode(raw));
  if (
    kind !== "lookup" ||
    !Number.isSafeInteger(time) ||
    Math.abs(Date.now() / 1000 - time) > 60 ||
    !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(subject)
  )
    return reply({ ok: false }, 400);
  const identity = await lookup(subject);
  if (
    !identity ||
    (identity.linked &&
      !identity.username &&
      !identity.plan &&
      !identity.active)
  )
    return reply({ ok: false }, 503);
  return reply({
    ok: true,
    linked: identity.linked === true,
    active: identity.active === true,
    plan: typeof identity.plan === "string" ? identity.plan.slice(0, 64) : null,
  });
}
