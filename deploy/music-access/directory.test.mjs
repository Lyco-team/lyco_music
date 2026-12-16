import assert from "node:assert/strict";
import { randomBytes, createHmac, randomUUID } from "node:crypto";
import { musicDirectory } from "./directory.mjs";
const key = randomBytes(32).toString("hex"),
  subject = randomUUID();
const call = async (kind, time, signingKey = key) => {
  const body = JSON.stringify({ subject, kind, time });
  const req = new Request("https://music.lilyco42.top/api/studio/account", {
    method: "POST",
    body,
    headers: {
      "content-length": String(body.length),
      "X-Lilyco-Signature": createHmac("sha256", signingKey)
        .update(body)
        .digest("base64url"),
    },
  });
  return musicDirectory(req, { LILYCO_MUSIC_DIRECTORY_KEY: key }, async (s) => {
    assert.equal(s, subject);
    return {
      linked: true,
      active: true,
      username: "private",
      plan: "annual",
      reference: "private",
    };
  });
};
const now = Math.floor(Date.now() / 1000);
assert.equal((await call("lookup", now, "wrong")).status, 404);
assert.equal((await call("lookup", now - 70)).status, 400);
assert.equal((await call("mutate", now)).status, 400);
assert.deepEqual(await (await call("lookup", now)).json(), {
  ok: true,
  linked: true,
  active: true,
  plan: "annual",
});
console.log("Music directory tests passed");
