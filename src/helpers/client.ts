import crypto from "node:crypto";

// runs inside the compose network: the API through Caddy (same path as the browser) and the
// meeting-service directly for LiveKit webhooks, which never pass through the gateway
export const BASE = process.env.API_BASE ?? "http://caddy/api";
export const MEETING = process.env.MEETING_URL ?? "http://meeting-service:4003";

export class ApiFail extends Error {
  constructor(public status: number, public body: any, path: string) {
    super(`${status} ${path}: ${JSON.stringify(body)}`);
  }
}

export async function call<T = any>(path: string, opts: { method?: string; body?: unknown; token?: string | null } = {}): Promise<T> {
  const headers: Record<string, string> = {};
  if (opts.body !== undefined) headers["content-type"] = "application/json";
  if (opts.token) headers.authorization = `Bearer ${opts.token}`;
  const res = await fetch(BASE + path, { method: opts.method ?? (opts.body !== undefined ? "POST" : "GET"), headers, body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined });
  const text = await res.text();
  const data = text ? JSON.parse(text) : {};
  if (!res.ok) throw new ApiFail(res.status, data, path);
  return data as T;
}

// resolves to the failure so a test can assert on status + error code
export async function fails(p: Promise<unknown>): Promise<ApiFail> {
  try {
    await p;
  } catch (e) {
    if (e instanceof ApiFail) return e;
    throw e;
  }
  throw new Error("expected the call to fail");
}

// a fresh, valid Indian mobile per call so reruns never hit the OTP rate limit
export function phone(): string {
  return "9" + String(crypto.randomInt(100_000_000, 999_999_999));
}

export async function login(ph: string, role: "user" | "psychologist" | "scholar" = "user") {
  const s = await call<{ devCode: string }>("/auth/otp/send", { body: { phone: ph } });
  const v = await call<{ token: string; user: { id: string } }>("/auth/otp/verify", { body: { phone: ph, code: s.devCode, role } });
  return { token: v.token, id: v.user.id, phone: ph };
}

export async function adminToken() {
  const username = process.env.ADMIN_USERNAME;
  const password = process.env.ADMIN_PASSWORD;
  if (!username || !password) throw new Error("ADMIN_USERNAME / ADMIN_PASSWORD must be set");
  return (await call<{ token: string }>("/auth/admin/login", { body: { username, password } })).token;
}

export async function devSms(ph: string): Promise<{ template: string; body: string }[]> {
  return (await call<{ items: { template: string; body: string }[] }>(`/public/dev-sms?phone=${ph}`)).items;
}

// identity-service directly, for internal hooks (sweeps, test time travel); never via the gateway
export const IDENTITY = process.env.IDENTITY_URL ?? "http://identity-service:4000";
export async function internal<T = any>(path: string, body: unknown = {}): Promise<T> {
  const res = await fetch(IDENTITY + path, { method: "POST", headers: { "content-type": "application/json", "x-internal-token": process.env.INTERNAL_SERVICE_TOKEN ?? "" }, body: JSON.stringify(body) });
  const text = await res.text();
  if (!res.ok) throw new ApiFail(res.status, text ? JSON.parse(text) : {}, path);
  return (text ? JSON.parse(text) : {}) as T;
}

// the 5-minute verification call every new expert needs before approval: book it for now,
// both sides join, the admin marks it held
export async function holdVerifyCall(expert: { id: string; token: string }, admin: string) {
  const { call: c } = await call<{ call: { id: string } }>(`/admin/experts/${expert.id}/verify-calls`, { token: admin, body: { scheduledAt: new Date(Date.now() - 20_000).toISOString() } });
  await call(`/verify-calls/${c.id}/join`, { token: admin, body: {} });
  await call(`/verify-calls/${c.id}/join`, { token: expert.token, body: {} });
  await call(`/admin/verify-calls/${c.id}/result`, { token: admin, body: { result: "held" } });
  return c.id;
}
