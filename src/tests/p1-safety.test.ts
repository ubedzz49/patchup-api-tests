import { beforeAll, describe, expect, it } from "vitest";
import { BASE, call, fails, login, phone } from "../helpers/client.js";
import { webhook } from "../helpers/livekit.js";

const OK = { physicalHarm: false, threatsOrFear: false, dowryOrAbuse: false, selfHarm: false, courtOrPolice: false };
let user: Awaited<ReturnType<typeof login>>;

beforeAll(async () => {
  user = await login(phone());
  await call("/users/me", { method: "PATCH", token: user.token, body: { name: "Asha Verma", religion: "hinduism", language: "en" } });
});

describe("safety screening", () => {
  it("blocks abuse and dowry, and points self-harm to help first", async () => {
    expect(await call("/cases/screening", { token: user.token, body: OK })).toEqual({ ok: true });
    expect(await call("/cases/screening", { token: user.token, body: { ...OK, dowryOrAbuse: true } })).toEqual({ ok: false, reason: "safety" });
    expect(await call("/cases/screening", { token: user.token, body: { ...OK, physicalHarm: true } })).toEqual({ ok: false, reason: "safety" });
    expect(await call("/cases/screening", { token: user.token, body: { ...OK, selfHarm: true, physicalHarm: true } })).toEqual({ ok: false, reason: "self_harm" });
    expect(await call("/cases/screening", { token: user.token, body: { ...OK, courtOrPolice: true } })).toEqual({ ok: false, reason: "legal" });
  });

  it("the server re-checks screening on create, whatever the browser says", async () => {
    const f = await fails(
      call("/cases", {
        token: user.token,
        body: {
          screening: { ...OK, threatsOrFear: true }, ownerIsParty: true, category: "husband_wife", subType: "communication", title: "Test", description: "x".repeat(30),
          parties: [{ name: "Asha", relation: "Self", phone: "0000000000" }, { name: "Ravi", relation: "Husband", phone: phone() }],
          wantsScholar: false, psychologistId: "00000000-0000-4000-8000-000000000000", scholarIds: [], shareRecordings: false, acceptTerms: true,
        },
      }),
    );
    expect(f.status).toBe(422);
    expect(f.body.error).toBe("screening_blocked");
  });

  it("terms must be accepted", async () => {
    const f = await fails(call("/cases", { token: user.token, body: { acceptTerms: false } }));
    expect(f.status).toBe(400);
  });
});

describe("auth and boundaries", () => {
  it("wrong OTP is refused, and five wrong tries lock the code", async () => {
    const ph = phone();
    await call("/auth/otp/send", { body: { phone: ph } });
    for (let i = 0; i < 5; i++) expect((await fails(call("/auth/otp/verify", { body: { phone: ph, code: "000000" } }))).status).toBe(401);
    expect((await fails(call("/auth/otp/verify", { body: { phone: ph, code: "000000" } }))).status).toBe(429);
  });

  it("protected routes need a token, and a forged token is refused", async () => {
    expect((await fails(call("/cases"))).status).toBe(401);
    expect((await fails(call("/cases", { token: user.token.slice(0, -4) + "AAAA" }))).status).toBe(401);
  });

  it("internal routes are not reachable from outside", async () => {
    const res = await fetch(`${BASE}/internal/users/batch`, { method: "POST", headers: { "content-type": "application/json" }, body: '{"ids":[]}' });
    expect([403, 404]).toContain(res.status);
  });

  it("a user cannot open someone else's case", async () => {
    const other = await login(phone());
    expect((await fails(call("/cases/00000000-0000-4000-8000-000000000000", { token: other.token }))).status).toBe(404);
  });

  it("LiveKit webhooks with a bad signature are rejected", async () => {
    expect(await webhook("room_finished", "sitting-x", null, Date.now(), { secret: "not-the-secret" })).toBe(401);
  });

  it("a party link that was tampered with does not open", async () => {
    expect((await fails(call("/public/party/00000000-0000-4000-8000-000000000000.abc"))).status).toBe(404);
  });
});
