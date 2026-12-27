import { beforeAll, describe, expect, it } from "vitest";
import { adminToken, BASE, call, devSms, fails, holdVerifyCall, login, phone } from "../helpers/client.js";
import { attend } from "../helpers/livekit.js";

// P1: one family's whole journey with real services. Experts sign up and get verified, the first
// three cases are free for them, the fourth is paid: scheduling, payment, attendance, refunds,
// the 10% no-join rule, early close, payouts and case-based stats.
const SCREEN_OK = { physicalHarm: false, threatsOrFear: false, dowryOrAbuse: false, selfHarm: false, courtOrPolice: false };
const PSY_RATE = 1000; // ₹10/min
const SCH_RATE = 500; // ₹5/min

let admin: string;
let psy: Awaited<ReturnType<typeof login>>;
let sch: Awaited<ReturnType<typeof login>>;
let user: Awaited<ReturnType<typeof login>>;
const otherPhone = phone();

async function makeExpert(role: "psychologist" | "scholar", name: string, rate: number) {
  const e = await login(phone(), role);
  await call("/users/me", { method: "PATCH", token: e.token, body: { name, religion: role === "scholar" ? "islam" : "unsaid", language: "hi", gender: "female" } });
  await call("/experts/me", {
    method: "PUT",
    token: e.token,
    body: {
      headline: role === "scholar" ? "Family harmony through faith" : "Family therapist, 12 years",
      bio: "I help families listen to each other again, calmly and with respect.",
      yearsExperience: 12,
      languages: ["hi", "en"],
      categories: ["siblings", "property"],
      qualification: role === "scholar" ? "Alimiyat, Darul Uloom" : "M.Phil Clinical Psychology, RCI A12345",
      ratePaise: rate,
      ...(role === "scholar" ? { religion: "islam" } : {}),
    },
    });
  const doc = await call<{ uploadUrl: string }>("/experts/me/documents", { token: e.token, body: { kind: role === "scholar" ? "religious_qualification" : "rci_licence", fileName: "licence.pdf", contentType: "application/pdf" } });
  // the browser PUTs to the same-origin presigned path through Caddy
  const put = await fetch(new URL(BASE).origin + doc.uploadUrl, { method: "PUT", headers: { "content-type": "application/pdf" }, body: "%PDF-1.4 licence" });
  expect(put.status).toBe(200);
  return e;
}

async function newCase(title: string) {
  const r = await call<{ id: string }>("/cases", {
    token: user.token,
    body: {
      screening: SCREEN_OK,
      ownerIsParty: true,
      category: "siblings",
      subType: "brothers",
      title,
      description: "My brother and I stopped talking after our father's house was divided. We want to fix it.",
      preferredLanguage: "hi",
      parties: [
        { name: "Imran", relation: "Self", phone: "0000000000", religion: "islam" },
        { name: "Salman", relation: "Brother", phone: otherPhone, religion: "islam" },
      ],
      wantsScholar: true,
      psychologistId: psy.id,
      scholarIds: [sch.id],
      shareRecordings: false,
      acceptTerms: true,
    },
  });
  return r.id;
}

const getCase = (id: string, token = user.token) => call<{ case: any }>(`/cases/${id}`, { token }).then((r) => r.case);

async function acceptAll(id: string) {
  await call(`/cases/${id}/respond`, { token: psy.token, body: { accept: true } });
  await call(`/cases/${id}/respond`, { token: sch.token, body: { accept: true } });
  return getCase(id);
}

// proposes one time 3 minutes out, every expert in the sitting picks it, the user confirms
async function schedule(caseId: string, s: any) {
  const at = new Date(Date.now() + 3 * 60_000).toISOString();
  await call(`/cases/${caseId}/sittings/${s.id}/options`, { token: user.token, body: { times: [at] } });
  const opt = (await getCase(caseId)).sittings.find((x: any) => x.id === s.id).options[0];
  for (const e of [psy, sch].filter((x) => s.expertIds.includes(x.id))) {
    await call(`/cases/${caseId}/sittings/${s.id}/picks`, { token: e.token, body: { optionIds: [opt.id] } });
  }
  return call<{ status: string }>(`/cases/${caseId}/sittings/${s.id}/confirm`, { token: user.token, body: { optionId: opt.id } });
}

async function pay(sittingId: string) {
  const co = await call<{ payment: any; free: boolean }>("/payments/checkout", { token: user.token, body: { sittingId } });
  if (co.free) return { free: true, amount: 0 };
  const pd = await call<{ payment: any }>(`/payments/${co.payment.id}/confirm`, { token: user.token, body: { method: "upi" } });
  return { free: false, amount: pd.payment.amountPaise ?? co.payment.amountPaise };
}

beforeAll(async () => {
  admin = await adminToken();
  psy = await makeExpert("psychologist", "QA Psychologist", PSY_RATE);
  sch = await makeExpert("scholar", "QA Scholar", SCH_RATE);
  user = await login(phone(), "user");
  await call("/users/me", { method: "PATCH", token: user.token, body: { name: "Imran Shaikh", religion: "islam", language: "hi", gender: "male" } });
});

describe("expert verification", () => {
  it("keeps unverified experts out of the directory", async () => {
    const list = await call<{ experts: any[] }>("/experts?role=psychologist", { token: user.token });
    expect(list.experts.some((e) => e.id === psy.id)).toBe(false);
  });

  it("refuses a case naming an unverified expert", async () => {
    const f = await fails(newCase("Too early"));
    expect(f.body.error).toBe("invalid_psychologist");
  });

  it("admin sees the queue with the uploaded document, rejects without reason fails, approves", async () => {
    const q = await call<{ experts: any[] }>("/admin/experts?status=pending", { token: admin });
    expect(q.experts.map((e) => e.id)).toEqual(expect.arrayContaining([psy.id, sch.id]));
    const d = await call<{ documents: any[] }>(`/admin/experts/${psy.id}`, { token: admin });
    expect(d.documents[0].kind).toBe("rci_licence");
    const file = await fetch(new URL(BASE).origin + d.documents[0].url);
    expect(file.status).toBe(200);
    expect(await file.text()).toBe("%PDF-1.4 licence");
    const f = await fails(call(`/admin/experts/${psy.id}/verify`, { token: admin, body: { approve: false } }));
    expect(f.body.error).toBe("reason_required");
    // approval needs the verification call first
    expect((await fails(call(`/admin/experts/${psy.id}/verify`, { token: admin, body: { approve: true } }))).body.error).toBe("call_needed");
    for (const e of [psy, sch]) {
      await holdVerifyCall(e, admin);
      await call(`/admin/experts/${e.id}/verify`, { token: admin, body: { approve: true } });
    }
    const sms = await devSms(psy.phone);
    expect(sms.some((m) => m.template === "expert_verified")).toBe(true);
  });

  it("lists verified experts with filters", async () => {
    const list = await call<{ experts: any[] }>("/experts?role=scholar&religion=islam&category=siblings", { token: user.token });
    const me = list.experts.find((e) => e.id === sch.id);
    expect(me).toBeTruthy();
    expect(me.ratePaise).toBe(SCH_RATE);
    expect(me.freeCasesLeft).toBe(3);
  });

  it("non-admins cannot reach admin routes", async () => {
    const f = await fails(call("/admin/experts", { token: user.token }));
    expect(f.status).toBe(403);
  });
});

describe("first three cases are free for each expert", () => {
  const ids: string[] = [];

  it("case 1: invitation, acceptance, plan of 14 sittings, SMS link to the other party", async () => {
    const id = await newCase("Brothers and the house");
    ids.push(id);
    let c = await getCase(id);
    expect(c.status).toBe("awaiting_panel");
    // a short unique code and a warm name from the first names, never the dispute topic
    expect(c.code).toMatch(/^PU-[2-9A-HJKMNP-TV-Z]{6}$/);
    expect(c.displayName).toContain("Imran & Salman");
    expect(c.displayName).toBe("Imran & Salman: Mending What Matters");
    // the owner party's phone comes from their account, not the form
    expect(c.parties[0].phone).toBe(user.phone);
    // experts can read the invite but not chat before accepting
    expect((await fails(call(`/cases/${id}/messages`, { token: psy.token }))).status).toBe(403);
    c = await acceptAll(id);
    expect(c.status).toBe("active");
    expect(c.sittings).toHaveLength(14);
    // sittings are named after the people, never "Party A/B"
    const labels = c.sittings.map((x: any) => x.label);
    expect(labels).toContain("Imran & Salman, together: Listening");
    expect(labels).toContain("Salman's check-in with the panel");
    expect(labels.some((l: string) => /^Imran's call with .+ \(scholar\)$/.test(l))).toBe(true);
    expect(labels.join("|")).not.toMatch(/Party [AB]/);
    expect(c.experts.every((e: any) => e.isFree)).toBe(true);
    const billed = c.sittings.filter((s: any) => s.billable).reduce((n: number, s: any) => n + s.minutes, 0);
    expect(billed).toBe(300);
    const sms = await devSms(otherPhone);
    const link = sms.find((m) => m.template === "case_active")?.body.match(/\/p\/(\S+)/)?.[1];
    expect(link).toBeTruthy();
    const party = await call<any>(`/public/party/${link}`);
    expect(party.party.name).toBe("Salman");
    expect(party.case.registeredBy).toBe("Imran Shaikh");
  });

  it("a free sitting needs no payment and settles to zero", async () => {
    const c = await getCase(ids[0]);
    const s = c.sittings[0];
    expect((await schedule(ids[0], s)).status).toBe("scheduled");
    expect(await pay(s.id)).toEqual({ free: true, amount: 0 });
    const after = (await getCase(ids[0])).sittings[0];
    expect(after.status).toBe("paid");
    const t = await call<{ room: string; token: string; serverUrl: string }>(`/cases/${ids[0]}/sittings/${s.id}/join`, { token: sch.token, body: {} });
    expect(t.token.split(".")).toHaveLength(3);
    expect(t.serverUrl).toBe("/livekit");
    const start = Date.now() - 14 * 60_000;
    await attend(t.room, `expert:${sch.id}`, start, 13);
    await attend(t.room, `party:${c.myPartyId}`, start, 13);
    await call(`/cases/${ids[0]}/sittings/${s.id}/end`, { token: sch.token, body: {} });
    const done = (await getCase(ids[0])).sittings[0];
    expect(done.status).toBe("completed");
    expect(done.actualMinutes).toBe(13);
  });

  it("cases 2 and 3 use up the free cases; the user can close for no-show any time", async () => {
    for (const t of ["Second family matter", "Third family matter"]) {
      const id = await newCase(t);
      ids.push(id);
      await acceptAll(id);
    }
    for (const id of ids) await call(`/cases/${id}/close`, { token: user.token, body: { outcome: "party_no_show" } });
    const e = await call<{ expert: any }>(`/experts/${psy.id}`, { token: user.token });
    expect(e.expert.freeCasesLeft).toBe(0);
    expect(e.expert.stats.casesTaken).toBe(3);
  });
});

describe("paid case: money end to end", () => {
  let id: string;
  let c: any;
  const before: Record<string, number> = {};

  beforeAll(async () => {
    const r = await call<any>("/admin/revenue/summary", { token: admin });
    Object.assign(before, { collected: r.collectedPaise, refunded: r.refundedPaise, platform: r.platformPaise, experts: r.expertsPaise });
    id = await newCase("Fourth: the paid one");
    c = await acceptAll(id);
  });

  it("experts are no longer free", () => {
    expect(c.experts.every((e: any) => !e.isFree)).toBe(true);
  });

  it("cannot pay before a time is confirmed, cannot join before paying", async () => {
    const s = c.sittings[0];
    expect((await fails(call("/payments/checkout", { token: user.token, body: { sittingId: s.id } }))).body.error).toBe("not_payable");
    await schedule(id, s);
    expect((await fails(call(`/cases/${id}/sittings/${s.id}/join`, { token: sch.token, body: {} }))).body.error).toBe("not_paid");
  });

  it("confirm needs every expert's pick", async () => {
    const s = c.sittings.find((x: any) => x.kind === "check_in");
    const at = new Date(Date.now() + 5 * 60_000).toISOString();
    await call(`/cases/${id}/sittings/${s.id}/options`, { token: user.token, body: { times: [at] } });
    const opt = (await getCase(id)).sittings.find((x: any) => x.id === s.id).options[0];
    await call(`/cases/${id}/sittings/${s.id}/picks`, { token: psy.token, body: { optionIds: [opt.id] } });
    const f = await fails(call(`/cases/${id}/sittings/${s.id}/confirm`, { token: user.token, body: { optionId: opt.id } }));
    expect(f.body.error).toBe("not_all_experts_picked");
  });

  it("sitting 1 (scholar, 15 min): 11 minutes held, 4 refunded, 20% fee from the expert", async () => {
    const s = c.sittings[0];
    const p = await pay(s.id);
    expect(p.amount).toBe(SCH_RATE * 15);
    const t = await call<{ room: string }>(`/cases/${id}/sittings/${s.id}/join`, { token: sch.token, body: {} });
    const start = Date.now() - 12 * 60_000;
    await attend(t.room, `expert:${sch.id}`, start, 11);
    await attend(t.room, `party:${c.myPartyId}`, start, 11);
    await call(`/cases/${id}/sittings/${s.id}/end`, { token: sch.token, body: {} });
    const pays = await call<{ payments: any[] }>(`/payments?caseId=${id}`, { token: user.token });
    const pay1 = pays.payments.find((x) => x.sittingId === s.id);
    expect(pay1.refundedPaise).toBe(SCH_RATE * 4);
    expect(pay1.status).toBe("settled");
  });

  it("other party never joins (sitting 3): 90% back, 8% to the expert, 2% to Patch Up", async () => {
    const s = c.sittings.find((x: any) => x.label.startsWith("Salman's call with") && x.label.endsWith("(scholar)"));
    await schedule(id, s);
    const p = await pay(s.id);
    const t = await call<{ room: string }>(`/cases/${id}/sittings/${s.id}/join`, { token: sch.token, body: {} });
    await attend(t.room, `expert:${sch.id}`, Date.now() - 16 * 60_000, 15);
    await call(`/cases/${id}/sittings/${s.id}/end`, { token: sch.token, body: {} });
    const after = (await getCase(id)).sittings.find((x: any) => x.id === s.id);
    expect(after.noJoin).toBe(true);
    const pays = await call<{ payments: any[] }>(`/payments?caseId=${id}`, { token: user.token });
    expect(pays.payments.find((x) => x.sittingId === s.id).refundedPaise).toBe(p.amount * 0.9);
  });

  it("the other party joins a sitting from their SMS link without an account", async () => {
    const huddle = c.sittings.find((x: any) => x.kind === "huddle");
    // huddles are not billed: confirmed straight to paid
    expect((await schedule(id, huddle)).status).toBe("paid");
    const joint = c.sittings.find((x: any) => x.kind === "joint");
    await schedule(id, joint);
    const sms = await devSms(otherPhone);
    const token = sms.find((m) => m.template === "sitting_scheduled")?.body.match(/\/p\/(\S+)/)?.[1];
    expect(token).toBeTruthy();
    expect((await fails(call(`/public/party/${token}/sittings/${joint.id}/join`, { body: {} }))).body.error).toBe("not_paid");
    // a forged token is refused
    expect((await fails(call(`/public/party/${token!.slice(0, -2)}xx`))).status).toBe(404);
  });

  it("joint session 1 (60 min, both experts): 45 min held, closing early refunds everything unused", async () => {
    const joint = c.sittings.find((x: any) => x.kind === "joint");
    const p = await pay(joint.id);
    expect(p.amount).toBe((PSY_RATE + SCH_RATE) * 60);
    const other = c.parties.find((x: any) => !x.isOwner);
    const sms = await devSms(otherPhone);
    const token = sms.find((m) => m.template === "sitting_scheduled")!.body.match(/\/p\/(\S+)/)![1];
    const t = await call<{ room: string }>(`/public/party/${token}/sittings/${joint.id}/join`, { body: {} });
    const start = Date.now() - 46 * 60_000;
    for (const who of [`expert:${psy.id}`, `expert:${sch.id}`, `party:${c.myPartyId}`, `party:${other.id}`]) await attend(t.room, who, start, 45);
    await call(`/cases/${id}/sittings/${joint.id}/end`, { token: psy.token, body: {} });
    expect((await getCase(id)).jointsCompleted).toBe(1);

    await call(`/cases/${id}/messages`, { token: user.token, body: { body: "Thank you, we talked properly after years." } });
    await call(`/cases/${id}/close`, { token: user.token, body: { outcome: "resolved", note: "We are talking again" } });
    const closed = await getCase(id);
    expect(closed.status).toBe("closed");
    expect(closed.sittings.filter((s: any) => ["planned", "proposing", "scheduled", "paid"].includes(s.status))).toHaveLength(0);
  });

  it("books balance: collected = refunds + platform + expert earnings", async () => {
    const r = await call<any>("/admin/revenue/summary", { token: admin });
    const d = { collected: r.collectedPaise - before.collected, refunded: r.refundedPaise - before.refunded, platform: r.platformPaise - before.platform, experts: r.expertsPaise - before.experts };
    // 7500 + 7500 + 90000 charged
    expect(d.collected).toBe(105_000);
    // 2000 unused + 6750 no-join + 22500 unused joint minutes
    expect(d.refunded).toBe(31_250);
    // 1100 + 150 + 9000 + 4500
    expect(d.platform).toBe(14_750);
    expect(d.experts).toBe(59_000);
    expect(d.collected).toBe(d.refunded + d.platform + d.experts);
  });

  it("payouts are released per expert on close and admin can mark them paid", async () => {
    const s = await call<any>("/payouts/me", { token: sch.token });
    const p = await call<any>("/payouts/me", { token: psy.token });
    expect(s.payouts.find((x: any) => x.case_id === id).amount_paise).toBe(4400 + 600 + 18000);
    expect(p.payouts.find((x: any) => x.case_id === id).amount_paise).toBe(36000);
    const payout = p.payouts.find((x: any) => x.case_id === id);
    await call(`/admin/payouts/${payout.id}/mark-paid`, { token: admin, body: {} });
    expect((await fails(call(`/admin/payouts/${payout.id}/mark-paid`, { token: admin, body: {} }))).status).toBe(409);
  });

  it("stats count cases, not minutes, with per-category records", async () => {
    const e = await call<{ expert: any; byCategory?: any[] }>(`/experts/${psy.id}`, { token: user.token });
    expect(e.expert.stats.casesTaken).toBe(4);
    expect(e.expert.stats.resolved).toBe(1);
    const sib = (e.byCategory ?? (e as any).expert.byCategory)?.find((x: any) => x.category === "siblings");
    expect(sib).toBeTruthy();
  });

  it("a closed case takes no more chat", async () => {
    expect((await fails(call(`/cases/${id}/messages`, { token: user.token, body: { body: "hello" } }))).body.error).toBe("case_closed");
  });
});
