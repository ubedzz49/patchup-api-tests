import crypto from "node:crypto";
import { MEETING } from "./client.js";

// LiveKit signs webhooks with a JWT (iss = api key) whose sha256 claim is the body hash.
// Tests use this to replay join/leave with chosen times, so a 60 minute sitting runs in a second
export function signWebhook(body: string, key: string, secret: string): string {
  const b64 = (x: string) => Buffer.from(x).toString("base64url");
  const now = Math.floor(Date.now() / 1000);
  const head = b64(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const claims = b64(JSON.stringify({ iss: key, nbf: now - 30, exp: now + 600, sha256: crypto.createHash("sha256").update(body).digest("base64") }));
  const sig = crypto.createHmac("sha256", secret).update(`${head}.${claims}`).digest("base64url");
  return `${head}.${claims}.${sig}`;
}

export async function webhook(event: "participant_joined" | "participant_left" | "room_finished", room: string, identity: string | null, atMs: number, opts: { secret?: string } = {}) {
  const key = process.env.LIVEKIT_API_KEY!;
  const secret = opts.secret ?? process.env.LIVEKIT_API_SECRET!;
  const body = JSON.stringify({
    id: `EV_${crypto.randomBytes(6).toString("hex")}`,
    event,
    room: { name: room },
    ...(identity ? { participant: { identity, sid: `PA_${crypto.randomBytes(4).toString("hex")}` } } : {}),
    createdAt: String(Math.floor(atMs / 1000)),
  });
  const res = await fetch(`${MEETING}/webhooks/livekit`, { method: "POST", headers: { "content-type": "application/webhook+json", authorization: signWebhook(body, key, secret) }, body });
  return res.status;
}

// someone was in the room from `fromMs` for `minutes`
export async function attend(room: string, identity: string, fromMs: number, minutes: number) {
  await webhook("participant_joined", room, identity, fromMs);
  await webhook("participant_left", room, identity, fromMs + minutes * 60_000);
}
