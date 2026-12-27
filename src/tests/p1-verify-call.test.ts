import { beforeAll, describe, expect, it } from "vitest";
import { adminToken, call, devSms, fails, holdVerifyCall, internal, login, phone } from "../helpers/client.js";

// every new expert has a 5-minute call with our team before approval. Five misses deny the
// profile; a call the admin misses never counts against the expert
async function pendingExpert(role: "psychologist" | "scholar" = "scholar") {
  const e = await login(phone(), role);
  await call("/users/me", { method: "PATCH", token: e.token, body: { name: "QA Call Expert", religion: "islam", language: "hi" } });
  await call("/experts/me", {
    method: "PUT",
    token: e.token,
    body: { headline: "QA expert profile", bio: "A test expert used by the automated suite only.", yearsExperience: 5, languages: ["hi"], categories: ["siblings"], qualification: "QA qualification", ratePaise: 300, religion: "islam" },
  });
  return e;
}
const now = (offsetMin = 0) => new Date(Date.now() + offsetMin * 60_000 - 20_000).toISOString();
const summary = (e: { token: string }) => call<any>("/experts/me", { token: e.token }).then((r) => r.verifyCall);

describe("P1 expert verification call", () => {
  let admin: string;
  let e: Awaited<ReturnType<typeof pendingExpert>>;
  beforeAll(async () => {
    admin = await adminToken();
    e = await pendingExpert();
  });

  it("can't approve before the call; booking tells the expert by SMS and on the dashboard", async () => {
    expect((await fails(call(`/admin/experts/${e.id}/verify`, { token: admin, body: { approve: true } }))).body.error).toBe("call_needed");
    const q = await call<any>("/admin/verify-calls", { token: admin });
    expect(q.queue.find((x: any) => x.expertId === e.id)).toMatchObject({ call: null, held: false, attemptsLeft: 5 });
    const { call: c } = await call<any>(`/admin/experts/${e.id}/verify-calls`, { token: admin, body: { scheduledAt: now(60) } });
    expect((await summary(e)).next.id).toBe(c.id);
    expect((await devSms(e.phone)).some((m) => m.template === "verify_call" && /5-minute verification call/.test(m.body))).toBe(true);
    // one open call at a time; joining too early is refused
    expect((await fails(call(`/admin/experts/${e.id}/verify-calls`, { token: admin, body: { scheduledAt: now(120) } }))).body.error).toBe("call_open");
    expect((await fails(call(`/verify-calls/${c.id}/join`, { token: e.token, body: {} }))).body.error).toBe("not_open");
    expect((await fails(call(`/admin/verify-calls/${c.id}/result`, { token: admin, body: { result: "expert_no_show" } }))).body.error).toBe("not_allowed");
    // the admin cancels (couldn't make it): no strike
    await call(`/admin/verify-calls/${c.id}/result`, { token: admin, body: { result: "admin_no_show" } });
    expect(await summary(e)).toMatchObject({ next: null, noShows: 0, attemptsLeft: 5 });
  });

  it("another expert can't join this expert's call", async () => {
    const { call: c } = await call<any>(`/admin/experts/${e.id}/verify-calls`, { token: admin, body: { scheduledAt: now() } });
    const other = await pendingExpert();
    expect((await fails(call(`/verify-calls/${c.id}/join`, { token: other.token, body: {} }))).status).toBe(404);
    const t = await call<any>(`/verify-calls/${c.id}/join`, { token: e.token, body: {} });
    expect(t.room).toBe(`verify-${c.id}`);
    expect(t.token).toBeTruthy();
    // the expert joined, so they can't be marked as missing
    expect((await fails(call(`/admin/verify-calls/${c.id}/result`, { token: admin, body: { result: "expert_no_show" } }))).body.error).toBe("not_allowed");
    await call(`/admin/verify-calls/${c.id}/result`, { token: admin, body: { result: "admin_no_show" } });
  });

  it("calls nobody settled are resolved after 30 minutes, never blaming the expert for a missing admin", async () => {
    // admin never joined: cancelled, no strike
    const a = (await call<any>(`/admin/experts/${e.id}/verify-calls`, { token: admin, body: { scheduledAt: now() } })).call;
    await internal(`/internal/verify-calls/${a.id}/time`, { scheduledAt: now(-31) });
    await internal("/internal/verify-calls/sweep");
    expect((await summary(e)).history.find((h: any) => h.id === a.id)).toMatchObject({ status: "admin_no_show", resolvedBy: "auto" });
    expect((await summary(e)).noShows).toBe(0);
    // admin joined, expert didn't: one strike
    const b = (await call<any>(`/admin/experts/${e.id}/verify-calls`, { token: admin, body: { scheduledAt: now() } })).call;
    await call(`/verify-calls/${b.id}/join`, { token: admin, body: {} });
    await internal(`/internal/verify-calls/${b.id}/time`, { scheduledAt: now(-31) });
    await internal("/internal/verify-calls/sweep");
    expect(await summary(e)).toMatchObject({ noShows: 1, attemptsLeft: 4 });
  });

  it("the fifth miss denies the profile", async () => {
    for (let i = 2; i <= 5; i++) {
      const c = (await call<any>(`/admin/experts/${e.id}/verify-calls`, { token: admin, body: { scheduledAt: now() } })).call;
      const r = await call<any>(`/admin/verify-calls/${c.id}/result`, { token: admin, body: { result: "expert_no_show" } });
      expect(r.denied).toBe(i === 5);
    }
    const me = await call<any>("/experts/me", { token: e.token });
    expect(me.expert.verification).toBe("rejected");
    expect(me.expert.rejectionReason).toMatch(/Missed 5 verification calls/);
    expect(me.verifyCall.attemptsLeft).toBe(0);
    expect((await fails(call(`/admin/experts/${e.id}/verify-calls`, { token: admin, body: { scheduledAt: now() } }))).body.error).toBe("not_pending");
  });

  it("a held call unlocks approval", async () => {
    const p = await pendingExpert("psychologist");
    await holdVerifyCall(p, admin);
    await call(`/admin/experts/${p.id}/verify`, { token: admin, body: { approve: true } });
    expect((await call<any>("/experts/me", { token: p.token })).expert.verification).toBe("approved");
  });
});
