import { beforeAll, describe, expect, it } from "vitest";
import { call, devSms, fails, phone } from "../helpers/client.js";
import { activeCase, adminToken, family, getCase, holdSitting, internal, SCREEN_OK, scheduleAndPay, verifiedExpert, type Who } from "../helpers/flow.js";

// v3 panel tools: private panel notes, the shared board, the understanding note, testimonials,
// the trusted mediator, moving a sitting and the 24 h / 1 h reminders
const CASE = "http://case-service:4001";
const H = 3_600_000;
const iso = (offsetMs: number) => new Date(Date.now() + offsetMs).toISOString();
const partyLink = async (ph: string) => (await devSms(ph)).find((m) => m.template === "case_active")!.body.match(/\/p\/(\S+)/)![1];
const pub = (path: string, body?: unknown) => call(`/public${path}`, { token: null, ...(body !== undefined ? { body } : {}) });

describe("P3 panel tools", () => {
  let admin: string;
  let psy: Who, sch: Who;
  beforeAll(async () => {
    admin = await adminToken();
    psy = await verifiedExpert("psychologist", "QA Panel Psy", 200, admin);
    sch = await verifiedExpert("scholar", "QA Panel Scholar", 200, admin);
  });

  // owner's first one-on-one with the scholar, held for 12 minutes
  async function heldOneOnOne(u: Who, c: { id: string; view: () => Promise<any> }) {
    const v = await c.view();
    const s = v.sittings.find((x: any) => x.kind === "one_on_one" && x.expertIds.includes(sch.id) && x.partyIds.includes(v.myPartyId));
    await scheduleAndPay(u, [psy, sch], c.id, s);
    await holdSitting(c.id, s, sch, [`expert:${sch.id}`, `party:${v.myPartyId}`], 12);
    return s;
  }
  async function heldJoint(u: Who, c: { id: string; view: () => Promise<any> }) {
    const v = await c.view();
    const s = v.sittings.find((x: any) => x.kind === "joint");
    await scheduleAndPay(u, [psy, sch], c.id, s);
    await holdSitting(c.id, s, psy, [`expert:${psy.id}`, `expert:${sch.id}`, ...v.parties.map((p: any) => `party:${p.id}`)], 50);
    return s;
  }

  it("panel notes: written after a sitting, read by the whole panel, never by the family", async () => {
    const u = await family("QA Notes");
    const c = await activeCase(u, psy, sch);
    const first = (await c.view()).sittings.find((x: any) => x.kind === "one_on_one" && x.expertIds.includes(sch.id));
    expect((await fails(call(`/cases/${c.id}/sittings/${first.id}/notes`, { method: "PUT", token: sch.token, body: { body: "too early" } }))).body.error).toBe("not_yet");
    const s = await heldOneOnOne(u, c);
    await call(`/cases/${c.id}/sittings/${s.id}/notes`, { method: "PUT", token: sch.token, body: { body: "He misses his brother more than he admits. Start the joint sitting with Eid memories." } });
    const notes = (await call<any>(`/cases/${c.id}/notes`, { token: psy.token })).notes;
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatchObject({ expertName: "QA Panel Scholar", sittingId: s.id });
    expect((await fails(call(`/cases/${c.id}/notes`, { token: u.token }))).status).toBe(404);
    // the psychologist wasn't in that one-on-one, so can't write on it
    expect((await fails(call(`/cases/${c.id}/sittings/${s.id}/notes`, { method: "PUT", token: psy.token, body: { body: "x" } }))).status).toBe(403);
  });

  it("the board: the panel writes, the family reads, each person ticks their own small steps", async () => {
    const u = await family("QA Board");
    const c = await activeCase(u, psy, sch);
    const v = await c.view();
    const other = v.parties.find((p: any) => !p.isOwner);
    await call(`/cases/${c.id}/board`, { token: psy.token, body: { kind: "agreed", body: "Both brothers will keep Abbu's room as it is." } });
    const { id: step } = await call<any>(`/cases/${c.id}/board`, { token: sch.token, body: { kind: "homework", body: "Write down three things you miss about Imran.", partyId: other.id } });
    expect((await devSms(c.otherPhone)).some((m) => m.template === "homework" && /three things/.test(m.body))).toBe(true);
    expect((await fails(call(`/cases/${c.id}/board`, { token: u.token, body: { kind: "agreed", body: "self-written" } }))).status).toBe(403);
    const board = (await call<any>(`/cases/${c.id}/board`, { token: u.token })).items;
    expect(board.map((i: any) => i.kind)).toEqual(["agreed", "homework"]);
    expect((await fails(call(`/cases/${c.id}/board/${step}/done`, { token: u.token, body: { done: true } }))).body.error).toBe("not_yours");
    const token = await partyLink(c.otherPhone);
    await pub(`/party/${token}/board/${step}/done`, { done: true });
    expect((await pub(`/party/${token}/board`) as any).items.find((i: any) => i.id === step).doneAt).toBeTruthy();
    // only the expert who wrote it can remove it
    expect((await fails(call(`/cases/${c.id}/board/${step}`, { method: "DELETE", token: psy.token }))).status).toBe(404);
    await call(`/cases/${c.id}/board/${step}`, { method: "DELETE", token: sch.token });
    expect((await call<any>(`/cases/${c.id}/board`, { token: u.token })).items).toHaveLength(1);
  });

  it("the understanding note: drafted by the panel, shared after a family sitting, acknowledged by everyone", async () => {
    const u = await family("QA Understanding");
    const c = await activeCase(u, psy, sch);
    const text = "Imran and Salman both want the house to stay in the family. They agreed to meet every Friday at Ammi's.";
    await call(`/cases/${c.id}/understanding`, { method: "PUT", token: psy.token, body: { body: text } });
    expect((await call<any>(`/cases/${c.id}/understanding`, { token: u.token })).note).toBeNull();
    expect((await fails(call(`/cases/${c.id}/understanding/publish`, { token: psy.token, body: {} }))).body.error).toBe("too_early");
    await heldJoint(u, c);
    await call(`/cases/${c.id}/understanding/publish`, { token: psy.token, body: {} });
    expect((await devSms(c.otherPhone)).some((m) => m.template === "understanding")).toBe(true);
    const seen = await call<any>(`/cases/${c.id}/understanding`, { token: u.token });
    expect(seen.note.body).toBe(text);
    expect(seen.acks.every((a: any) => a.ackedAt === null)).toBe(true);
    await call(`/cases/${c.id}/understanding/ack`, { token: u.token, body: {} });
    const token = await partyLink(c.otherPhone);
    await pub(`/party/${token}/understanding/ack`, {});
    const after = await pub(`/party/${token}/understanding`) as any;
    expect(after.acks.every((a: any) => a.ackedAt)).toBe(true);
    const chat = (await call<any>(`/cases/${c.id}/messages`, { token: u.token })).messages;
    expect(chat.some((m: any) => /Everyone has acknowledged/.test(m.body))).toBe(true);
    // changing the words takes it back to a draft; the family acknowledges the new version
    await call(`/cases/${c.id}/understanding`, { method: "PUT", token: psy.token, body: { body: text + " Salman will call first." } });
    expect((await call<any>(`/cases/${c.id}/understanding`, { token: u.token })).note).toBeNull();
  });

  it("testimonials: kind words go public without names, admin can hide them", async () => {
    const u = await family("QA Words");
    const c = await activeCase(u, psy, sch);
    await call(`/cases/${c.id}/close`, { token: u.token, body: { outcome: "party_no_show" } });
    const words = `She helped us listen again (${Date.now()})`;
    await call(`/cases/${c.id}/ratings`, { token: u.token, body: { expertId: psy.id, stars: 5, testimonial: words } });
    await call(`/cases/${c.id}/ratings`, { token: u.token, body: { expertId: sch.id, stars: 3, comment: "okay", testimonial: "Should not be public at all" } });
    const list = (await pub(`/testimonials?expertId=${psy.id}`) as any).testimonials;
    const t = list.find((x: any) => x.body === words);
    expect(t).toMatchObject({ stars: 5, expertName: "QA Panel Psy", category: "siblings" });
    expect(JSON.stringify(t)).not.toMatch(/QA Words/);
    expect((await pub(`/testimonials?expertId=${sch.id}`) as any).testimonials.some((x: any) => /Should not/.test(x.body))).toBe(false);
    await call(`/admin/testimonials/${t.id}/hide`, { token: admin, body: { hidden: true } });
    expect((await pub(`/testimonials?expertId=${psy.id}`) as any).testimonials.some((x: any) => x.id === t.id)).toBe(false);
    expect((await fails(call(`/admin/testimonials/${t.id}/hide`, { token: u.token, body: { hidden: false } }))).status).toBe(403);
  });

  it("the mediator: added by the family, welcomed by SMS, joins panel prep and family sittings only", async () => {
    const u = await family("QA Mediator");
    const other = phone();
    const body = (mediator: { name: string; phone: string }) => ({
      screening: SCREEN_OK, ownerIsParty: true, category: "siblings", subType: "brothers", title: "QA mediator case", description: "An automated test case with a trusted uncle sitting in.",
      parties: [{ name: "QA Owner", relation: "Self", phone: "0000000000", religion: "islam" }, { name: "QA Other", relation: "Brother", phone: other, religion: "islam" }],
      wantsScholar: true, psychologistId: psy.id, scholarIds: [sch.id], shareRecordings: false, acceptTerms: true, mediator,
    });
    expect((await fails(call("/cases", { token: u.token, body: body({ name: "Chacha", phone: other }) }))).body.error).toBe("invalid_mediator");
    const medPhone = phone();
    const { id } = await call<any>("/cases", { token: u.token, body: body({ name: "Chacha Rafiq", phone: medPhone }) });
    for (const e of [psy, sch]) await call(`/cases/${id}/respond`, { token: e.token, body: { accept: true } });
    const welcome = (await devSms(medPhone)).find((m) => m.template === "mediator_added");
    expect(welcome?.body).toMatch(/Rafiq|Chacha/);
    const token = welcome!.body.match(/\/m\/(\S+)/)![1];
    const view = await pub(`/mediator/${token}`) as any;
    expect(view.mediator.name).toBe("Chacha Rafiq");
    expect(new Set(view.sittings.map((s: any) => s.kind))).toEqual(new Set(["huddle", "joint"]));
    // confirming the first panel prep messages the mediator; they can join it
    const v = await getCase(u, id);
    const huddle = v.sittings.find((s: any) => s.kind === "huddle");
    await scheduleAndPay(u, [psy, sch], id, huddle);
    expect((await devSms(medPhone)).some((m) => m.template === "sitting_scheduled" && /mediator/.test(m.body))).toBe(true);
    const ticket = await pub(`/mediator/${token}/sittings/${huddle.id}/join`, {}) as any;
    expect(ticket.token).toBeTruthy();
    const oneOnOne = v.sittings.find((s: any) => s.kind === "one_on_one");
    expect((await fails(pub(`/mediator/${token}/sittings/${oneOnOne.id}/join`, {}))).body.error).toBe("not_for_mediator");
    // a new mediator retires the old link
    await call(`/cases/${id}/mediator`, { method: "PUT", token: u.token, body: { name: "Khala Nasreen", phone: phone() } });
    expect((await fails(pub(`/mediator/${token}`))).status).toBe(404);
    expect((await getCase(psy, id)).mediator).toEqual({ name: "Khala Nasreen" });
  });

  it("moving a sitting: allowed until 6 hours before, and a paid sitting stays paid", async () => {
    const u = await family("QA Move");
    const c = await activeCase(u, psy, sch);
    const s = (await c.view()).sittings.find((x: any) => x.kind === "one_on_one" && x.expertIds.includes(sch.id));
    await scheduleAndPay(u, [psy, sch], c.id, s);
    expect((await fails(call(`/cases/${c.id}/sittings/${s.id}/reschedule`, { token: u.token, body: { times: [iso(48 * H)] } }))).body.error).toBe("too_late");
    await internal(`${CASE}/internal/sittings/${s.id}/time`, { scheduledAt: iso(10 * H) });
    await call(`/cases/${c.id}/sittings/${s.id}/reschedule`, { token: u.token, body: { times: [iso(48 * H)] } });
    let now = (await c.view()).sittings.find((x: any) => x.id === s.id);
    expect(now).toMatchObject({ status: "proposing", wasPaid: true, scheduledAt: null });
    await call(`/cases/${c.id}/sittings/${s.id}/picks`, { token: sch.token, body: { optionIds: [now.options[0].id] } });
    const r = await call<any>(`/cases/${c.id}/sittings/${s.id}/confirm`, { token: u.token, body: { optionId: now.options[0].id } });
    expect(r.status).toBe("paid");
    now = (await c.view()).sittings.find((x: any) => x.id === s.id);
    expect(now.status).toBe("paid");
  });

  it("reminders: 24 hours and 1 hour before, once each", async () => {
    const u = await family("QA Remind");
    const c = await activeCase(u, psy, sch);
    const s = (await c.view()).sittings.find((x: any) => x.kind === "one_on_one" && x.expertIds.includes(sch.id));
    await scheduleAndPay(u, [psy, sch], c.id, s);
    await internal(`${CASE}/internal/sittings/${s.id}/time`, { scheduledAt: iso(20 * H) });
    await internal(`${CASE}/internal/reminders/run`, {});
    await internal(`${CASE}/internal/reminders/run`, {});
    expect((await devSms(u.phone)).filter((m) => m.template === "reminder_24h")).toHaveLength(1);
    expect((await devSms(sch.phone)).some((m) => m.template === "reminder_24h" && /tomorrow/.test(m.body))).toBe(true);
    await internal(`${CASE}/internal/sittings/${s.id}/time`, { scheduledAt: iso(40 * 60_000) });
    await internal(`${CASE}/internal/reminders/run`, {});
    expect((await devSms(u.phone)).filter((m) => m.template === "reminder_1h")).toHaveLength(1);
  });
});
