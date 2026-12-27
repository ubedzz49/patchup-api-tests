import { beforeAll, describe, expect, it } from "vitest";
import { call, devSms, fails, login, phone } from "../helpers/client.js";
import { activeCase, adminToken, burnFreeCases, family, getCase, holdSitting, internal, scheduleAndPay, verifiedExpert, type Who } from "../helpers/flow.js";
import { attend } from "../helpers/livekit.js";

// v2 trust and safety: bans that bite at once, rating cards, reports both ways, stopping a sitting
// for safety, conduct closure with no refund and a transcript by SMS, recording access and retention
let admin: string;
let psy: Who;
let sch: Who;

beforeAll(async () => {
  admin = await adminToken();
  psy = await verifiedExpert("psychologist", "QA Trust Psychologist", 1000, admin);
  sch = await verifiedExpert("scholar", "QA Trust Scholar", 500, admin);
  await burnFreeCases(psy, sch);
});

describe("a ban takes effect within seconds", () => {
  it("refuses a live token after suspension and accepts it again after restore", async () => {
    const u = await login(phone());
    await call("/users/me", { token: u.token });
    await call(`/admin/users/${u.id}/status`, { token: admin, body: { status: "suspended" } });
    let status = 0;
    for (let i = 0; i < 25 && status !== 403; i++) {
      status = await call("/users/me", { token: u.token }).then(() => 200, (e) => e.status);
      if (status !== 403) await new Promise((r) => setTimeout(r, 1000));
    }
    expect(status).toBe(403);
    expect((await fails(call("/cases", { token: u.token }))).body.error).toBe("account_blocked");
    await call(`/admin/users/${u.id}/status`, { token: admin, body: { status: "active" } });
    for (let i = 0; i < 25 && status !== 200; i++) {
      status = await call("/users/me", { token: u.token }).then(() => 200, (e) => e.status);
      if (status !== 200) await new Promise((r) => setTimeout(r, 1000));
    }
    expect(status).toBe(200);
  }, 70_000);
});

describe("rating cards and reports", () => {
  let user: Who;
  let caseId: string;

  beforeAll(async () => {
    user = await family();
    const c = await activeCase(user, psy, sch);
    caseId = c.id;
    await call(`/cases/${caseId}/close`, { token: user.token, body: { outcome: "party_no_show" } });
  });

  it("rates each expert once; low stars need a 'what went wrong' that becomes a report", async () => {
    await call(`/cases/${caseId}/ratings`, { token: user.token, body: { expertId: psy.id, stars: 5, comment: "Patient and kind" } });
    expect((await fails(call(`/cases/${caseId}/ratings`, { token: user.token, body: { expertId: psy.id, stars: 4 } }))).body.error).toBe("already_rated");
    expect((await fails(call(`/cases/${caseId}/ratings`, { token: user.token, body: { expertId: sch.id, stars: 2 } }))).body.error).toBe("problem_required");
    const r = await call<{ reportId: string }>(`/cases/${caseId}/ratings`, { token: user.token, body: { expertId: sch.id, stars: 2, problem: { reason: "biased", details: "He kept taking my brother's side." } } });
    expect(r.reportId).toBeTruthy();
    const mine = await call<{ ratings: any[] }>(`/cases/${caseId}/ratings`, { token: user.token });
    expect(mine.ratings).toHaveLength(2);
  });

  it("the expert profile shows the average", async () => {
    const e = await call<{ expert: any }>(`/experts/${psy.id}`, { token: user.token });
    expect(e.expert.rating).toEqual({ average: 5, count: 1 });
  });

  it("the low rating sits in the admin queue with its source", async () => {
    const q = await call<{ reports: any[] }>("/admin/reports?status=open", { token: admin });
    const rep = q.reports.find((x) => x.caseId === caseId);
    expect(rep.source).toBe("rating");
    expect(rep.against.name).toContain("QA Trust Scholar");
  });

  it("only the family rates, and only once closed", async () => {
    expect((await fails(call(`/cases/${caseId}/ratings`, { token: psy.token, body: { expertId: sch.id, stars: 5 } }))).status).toBe(403);
    const open = await activeCase(user, psy, sch);
    expect((await fails(call(`/cases/${open.id}/ratings`, { token: user.token, body: { expertId: psy.id, stars: 5 } }))).body.error).toBe("not_closed");
  });
});

describe("conduct: stop a sitting, confirm the report, close with no refund", () => {
  let user: Who;
  let c: Awaited<ReturnType<typeof activeCase>>;
  let reportId: string;

  beforeAll(async () => {
    user = await family("QA Conduct Family");
    c = await activeCase(user, psy, sch, { shareRecordings: false });
  });

  it("an expert stops a live sitting for safety; it settles normally and a report opens", async () => {
    const v = await c.view();
    const s = v.sittings[0];
    await scheduleAndPay(user, [psy, sch], c.id, s);
    const t = await call<{ room: string }>(`/cases/${c.id}/sittings/${s.id}/join`, { token: sch.token, body: {} });
    const start = Date.now() - 6 * 60_000;
    await attend(t.room, `expert:${sch.id}`, start, 5);
    await attend(t.room, `party:${v.myPartyId}`, start, 5);
    const r = await call<{ reportId: string }>(`/cases/${c.id}/sittings/${s.id}/stop`, { token: sch.token, body: { reason: "abuse", details: "He shouted insults and would not stop." } });
    expect(r.reportId).toBeTruthy();
    reportId = r.reportId;
    const after = (await c.view()).sittings[0];
    expect(after.status).toBe("completed");
    expect(after.actualMinutes).toBe(5);
  });

  it("a second open report about the same person is refused", async () => {
    expect((await fails(call(`/cases/${c.id}/reports`, { token: sch.token, body: { reason: "abuse", details: "Same behaviour again in chat." } }))).body.error).toBe("report_open");
  });

  it("admin sees the evidence (chat and sittings)", async () => {
    const d = await call<any>(`/admin/reports/${reportId}`, { token: admin });
    expect(d.sittings.find((s: any) => s.stopped_reason === "abuse")).toBeTruthy();
    expect(d.messages.some((m: any) => /stopped early/.test(m.body))).toBe(true);
  });

  it("confirming it closes the case: paid sittings not refunded, transcript to every party", async () => {
    const v = await c.view();
    const next = v.sittings.find((s: any) => s.kind === "one_on_one" && s.partyIds[0] === v.parties[0].id && s.label.endsWith("(psychologist)"));
    const amount = await scheduleAndPay(user, [psy, sch], c.id, next);
    expect(amount).toBe(15_000);
    const res = await call<{ caseClosed: boolean }>(`/admin/reports/${reportId}/resolve`, { token: admin, body: { decision: "confirm", note: "Recording and chat show repeated abuse." } });
    expect(res.caseClosed).toBe(true);
    const closed = await c.view();
    expect(closed.status).toBe("closed");
    expect(closed.outcome).toBe("violation");
    const pays = await call<{ payments: any[] }>(`/payments?caseId=${c.id}`, { token: user.token });
    const p = pays.payments.find((x) => x.sittingId === next.id);
    expect(p.refundedPaise).toBe(0);
    expect(p.status).toBe("settled");
    const sms = await devSms(c.otherPhone);
    const link = sms.find((m) => m.template === "conduct_closed")?.body.match(/\/t\/(\S+)/)?.[1];
    expect(link).toBeTruthy();
    const t = await call<any>(`/public/transcript/${link}`);
    expect(t.messages.some((m: any) => /conduct terms were broken/.test(m.body))).toBe(true);
    expect((await fails(call(`/public/transcript/${link!.slice(0, -3)}abc`))).status).toBe(404);
  });

  it("the violation does not count against the panel's success record", async () => {
    const e = await call<{ expert: any }>(`/experts/${psy.id}`, { token: user.token });
    // three burned no-show cases + the closed rating case count; the violation case does not
    expect(e.expert.stats.closed).toBe(e.expert.stats.casesTaken - 2);
  });

  it("payouts carry the expert's name for the admin", async () => {
    const p = await call<{ payouts: any[] }>("/admin/payouts", { token: admin });
    expect(p.payouts.find((x) => x.case_id === c.id && x.expert_id === psy.id).expert_name).toBe("QA Trust Psychologist");
  });
});

describe("recordings access and retention", () => {
  it("the family sees recordings only if they chose to share; the panel always", async () => {
    const user = await family();
    const hidden = await activeCase(user, psy, null, { shareRecordings: false });
    expect((await call<any>(`/cases/${hidden.id}/recordings`, { token: user.token })).shared).toBe(false);
    expect((await call<any>(`/cases/${hidden.id}/recordings`, { token: psy.token })).shared).toBe(true);
    const shared = await activeCase(user, psy, null, { shareRecordings: true });
    expect((await call<any>(`/cases/${shared.id}/recordings`, { token: user.token })).shared).toBe(true);
  });

  it("retention purges closed cases after the last meeting, but holds any case with an open report", async () => {
    const user = await family();
    const plain = await activeCase(user, psy, null);
    await call(`/cases/${plain.id}/close`, { token: user.token, body: { outcome: "party_no_show" } });
    const held = await activeCase(user, psy, null);
    await call(`/cases/${held.id}/reports`, { token: user.token, body: { expertId: psy.id, reason: "unprofessional", details: "Joined late and seemed distracted." } });
    await call(`/cases/${held.id}/close`, { token: user.token, body: { outcome: "party_no_show" } });
    const r = await internal<{ purged: string[] }>("http://case-service:4001/internal/retention/run", { graceMinutes: 0 });
    expect(r.purged).toContain(plain.id);
    expect(r.purged).not.toContain(held.id);
    expect((await call<any>(`/cases/${plain.id}/recordings`, { token: psy.token })).purgedAt).toBeTruthy();
  });
});
