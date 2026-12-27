import { beforeAll, describe, expect, it } from "vitest";
import { call, devSms, fails } from "../helpers/client.js";
import { activeCase, adminToken, family, getCase, internal, scheduleAndPay, verifiedExpert, type Who } from "../helpers/flow.js";

// day 30 without an outcome (Ubed 12-27): waiting only on silent experts closes as "expired" with a
// refund; waiting on the family pauses the case for our team, who call, extend once by 15 days,
// or close with or without a refund. Nobody reached for 7 days closes with no refund
const CASE = "http://case-service:4001";
const PAYMENT = "http://payment-service:4002";
const DAY = 86_400_000;
const iso = (offsetMs: number) => new Date(Date.now() + offsetMs).toISOString();
const runDeadlines = () => internal<{ alerts: number; closed: number; stalled: number; forfeited: number }>(`${CASE}/internal/deadlines/run`, {});
const clock = (id: string, body: { deadlineAt?: string; stalledAt?: string }) => internal(`${CASE}/internal/cases/${id}/clock`, body);

describe("P2 day-30 rules", () => {
  let admin: string;
  let psy: Who, sch: Who;
  beforeAll(async () => {
    admin = await adminToken();
    psy = await verifiedExpert("psychologist", "QA Stall Psy", 200, admin);
    sch = await verifiedExpert("scholar", "QA Stall Scholar", 200, admin);
  });

  it("reminds the family 7 days before the end, once", async () => {
    const u = await family("QA Reminder");
    const c = await activeCase(u, psy, sch);
    await clock(c.id, { deadlineAt: iso(6.5 * DAY) });
    await runDeadlines();
    await runDeadlines();
    const sms = (await devSms(u.phone)).filter((m) => m.template === "deadline_alert");
    expect(sms).toHaveLength(1);
    expect(sms[0].body).toMatch(/7 days left/);
  });

  it("only a silent expert holding it up: closes as expired with a refund, and the expert gets a no-show", async () => {
    // a psychologist-only case: the family proposes a time for every sitting, the psychologist never picks
    const u = await family("QA Silent Panel");
    const c = await activeCase(u, psy, null);
    for (const s of (await c.view()).sittings) {
      await call(`/cases/${c.id}/sittings/${s.id}/options`, { token: u.token, body: { times: [iso(2 * DAY)] } });
    }
    const before = (await call<any>(`/experts/${psy.id}`, { token: u.token })).expert.stats.noShows;
    await clock(c.id, { deadlineAt: iso(-60_000) });
    await runDeadlines();
    expect(await getCase(u, c.id)).toMatchObject({ status: "closed", outcome: "expired", forfeited: false });
    expect((await devSms(u.phone)).some((m) => m.template === "case_expired" && /refunded/.test(m.body))).toBe(true);
    expect((await call<any>(`/experts/${psy.id}`, { token: u.token })).expert.stats.noShows).toBe(before + 1);
  });

  it("waiting on the family: pauses, tells them, and shows up in our follow-up queue", async () => {
    const u = await family("QA Quiet Family");
    const c = await activeCase(u, psy, sch);
    await clock(c.id, { deadlineAt: iso(-60_000) });
    await runDeadlines();
    expect((await getCase(u, c.id)).status).toBe("stalled");
    expect((await devSms(u.phone)).some((m) => m.template === "case_stalled")).toBe(true);
    // a paused case takes no new times
    const s = (await c.view()).sittings[0];
    expect((await fails(call(`/cases/${c.id}/sittings/${s.id}/options`, { token: u.token, body: { times: [iso(DAY)] } }))).body.error).toBe("case_not_active");
    const q = await call<any>("/admin/cases/stalled", { token: admin });
    const row = q.cases.find((x: any) => x.id === c.id);
    expect(row).toMatchObject({ canExtend: true, reached: false, owner: { name: "QA Quiet Family" } });
    expect(row.autoCloseAt).toBeTruthy();
  });

  it("our team extends once by 15 days; a second extension is refused", async () => {
    const u = await family("QA Extend");
    const c = await activeCase(u, psy, sch);
    await clock(c.id, { deadlineAt: iso(-60_000) });
    await runDeadlines();
    await call(`/admin/cases/${c.id}/contacts`, { token: admin, body: { reached: true, note: "Spoke to the family: exams this month, want to continue." } });
    await call(`/admin/cases/${c.id}/extend`, { token: admin, body: {} });
    const v = await getCase(u, c.id);
    expect(v.status).toBe("active");
    const left = new Date(v.deadlineAt).getTime() - Date.now();
    expect(left).toBeGreaterThan(14.9 * DAY);
    expect(left).toBeLessThan(15.1 * DAY);
    expect((await devSms(u.phone)).some((m) => m.template === "case_extended")).toBe(true);
    // runs out again: stalls again, and this time can't be extended
    await clock(c.id, { deadlineAt: iso(-60_000) });
    await runDeadlines();
    expect((await fails(call(`/admin/cases/${c.id}/extend`, { token: admin, body: {} }))).body.error).toBe("already_extended");
    // reaching the family stops the automatic forfeit: our team decides, here with a refund
    await clock(c.id, { stalledAt: iso(-8 * DAY) });
    await runDeadlines();
    expect((await getCase(u, c.id)).status).toBe("stalled");
    await call(`/admin/cases/${c.id}/stall-close`, { token: admin, body: { refund: true, note: "Family settled it at home." } });
    expect(await getCase(u, c.id)).toMatchObject({ status: "closed", outcome: "expired", forfeited: false });
  });

  it("nobody reached for 7 days: closes with no refund", async () => {
    const u = await family("QA Never Picks Up");
    const c = await activeCase(u, psy, sch);
    await clock(c.id, { deadlineAt: iso(-60_000) });
    await runDeadlines();
    await call(`/admin/cases/${c.id}/contacts`, { token: admin, body: { reached: false, note: "No answer." } });
    await clock(c.id, { stalledAt: iso(-6 * DAY) });
    await runDeadlines();
    expect((await getCase(u, c.id)).status).toBe("stalled");
    await clock(c.id, { stalledAt: iso(-7 * DAY - 60_000) });
    const r = await runDeadlines();
    expect(r.forfeited).toBeGreaterThanOrEqual(1);
    expect(await getCase(u, c.id)).toMatchObject({ status: "closed", outcome: "expired", forfeited: true });
    expect((await devSms(u.phone)).some((m) => m.template === "case_expired" && /couldn't reach you for a week.*aren't refunded/.test(m.body))).toBe(true);
  });

  it("a forfeit keeps the unheld paid sitting for Patch Up instead of refunding it", async () => {
    const u = await family("QA Forfeit Money");
    const c = await activeCase(u, psy, sch);
    const s = (await c.view()).sittings[1];
    const amount = await scheduleAndPay(u, [psy, sch], c.id, s);
    const revenueBefore = (await call<any>("/admin/revenue/summary", { token: admin })).platformPaise;
    await internal(`${PAYMENT}/internal/cases/close`, { caseId: c.id, forfeit: "platform" });
    const p = (await call<any>("/admin/payments", { token: admin })).payments.find((x: any) => x.sitting_id === s.id);
    expect(p).toMatchObject({ status: "settled", refunded_paise: 0 });
    const revenueAfter = (await call<any>("/admin/revenue/summary", { token: admin })).platformPaise;
    expect(revenueAfter - revenueBefore).toBe(amount);
  });

  it("only our team sees the follow-up queue", async () => {
    const u = await family("QA Nosy");
    expect((await fails(call("/admin/cases/stalled", { token: u.token }))).status).toBe(403);
  });
});
