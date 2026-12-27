import { beforeAll, describe, expect, it } from "vitest";
import { call, fails, MEETING, phone } from "../helpers/client.js";
import { adminToken, family, getCase, internal, SCREEN_OK, verifiedExpert, type Who } from "../helpers/flow.js";

// v5 scale: group cases (up to four people), expert hours and suggested times, AI notes for the
// panel, eleven sitting languages, and admin analytics
const IST = 330 * 60_000;
const ist = (iso: string) => {
  const d = new Date(new Date(iso).getTime() + IST);
  return { date: d.toISOString().slice(0, 10), weekday: d.getUTCDay(), minute: d.getUTCHours() * 60 + d.getUTCMinutes() };
};

describe("P5 scale", () => {
  let admin: string;
  let psy: Who, sch: Who;
  beforeAll(async () => {
    admin = await adminToken();
    psy = await verifiedExpert("psychologist", "QA Scale Psy", 200, admin);
    sch = await verifiedExpert("scholar", "QA Scale Scholar", 200, admin);
  });

  async function groupCase(owner: Who, people: number, category = "property") {
    const names = ["Imran Sheikh", "Salman Sheikh", "Ayesha Sheikh", "Farhan Sheikh", "Zoya Sheikh"].slice(0, people);
    const { id } = await call<{ id: string }>("/cases", { token: owner.token, body: {
      screening: SCREEN_OK, ownerIsParty: true, category, subType: category === "property" ? "ancestral_house" : "brothers", title: "Abbu's house", description: "Four siblings can't agree what to do with our late father's house in Lucknow.",
      parties: names.map((name, i) => ({ name, relation: i ? "Sibling" : "Me", phone: i ? phone() : "0000000000", religion: "islam", language: ["hi", "ur", "ta", "bn", "en"][i] })),
      wantsScholar: true, psychologistId: psy.id, scholarIds: [sch.id], shareRecordings: false, acceptTerms: true } });
    for (const e of [psy, sch]) await call(`/cases/${id}/respond`, { token: e.token, body: { accept: true } });
    return id;
  }

  it("a case can hold four people: everyone gets one-on-ones and check-ins, family sittings run 90 minutes", async () => {
    const u = await family("Imran Sheikh");
    const id = await groupCase(u, 4);
    const c = await getCase(u, id);
    expect(c.displayName).toBe("Imran, Salman, Ayesha & Farhan: Mending What Matters");
    // everyone in a case shares its language (v6): the registering person's app language
    expect(new Set(c.parties.map((p: any) => p.language))).toEqual(new Set([c.preferredLanguage]));
    expect(c.sittings.filter((s: any) => s.kind === "one_on_one")).toHaveLength(8);
    expect(c.sittings.filter((s: any) => s.kind === "check_in")).toHaveLength(8);
    const joints = c.sittings.filter((s: any) => s.kind === "joint");
    expect(joints.map((s: any) => s.minutes)).toEqual([90, 90, 90]);
    expect(joints[0].partyIds).toHaveLength(4);
    expect((await fails(groupCase(u, 5))).status).toBe(400);
  });

  it("experts set weekly hours in India time, and families get times when the whole panel is free", async () => {
    // a fresh pair so no other test's hours or bookings get in the way
    const p = await verifiedExpert("psychologist", "QA Hours Psy", 200, admin);
    const s = await verifiedExpert("scholar", "QA Hours Scholar", 200, admin);
    expect((await call<any>("/experts/me/availability", { token: p.token })).isSet).toBe(false);
    expect((await fails(call("/experts/me/availability", { method: "PUT", token: p.token, body: { weekly: { "1": [[1080, 1090]] }, away: [] } }))).body.error).toBe("invalid_hours");
    const evenings = Object.fromEntries(["0", "1", "2", "3", "4", "5", "6"].map((d) => [d, [[1080, 1260]]]));
    const tomorrow = ist(new Date(Date.now() + 86_400_000).toISOString()).date;
    await call("/experts/me/availability", { method: "PUT", token: p.token, body: { weekly: evenings, away: [tomorrow] } });
    expect(await call<any>("/experts/me/availability", { token: p.token })).toMatchObject({ isSet: true, away: [tomorrow] });

    const u = await family("QA Hours Family");
    const { id } = await call<{ id: string }>("/cases", { token: u.token, body: {
      screening: SCREEN_OK, ownerIsParty: true, category: "siblings", subType: "brothers", title: "QA hours", description: "An automated test case for suggested sitting times.",
      parties: [{ name: "QA Owner", relation: "Self", phone: "0000000000", religion: "islam" }, { name: "QA Other", relation: "Brother", phone: phone(), religion: "islam" }],
      wantsScholar: true, psychologistId: p.id, scholarIds: [s.id], shareRecordings: false, acceptTerms: true } });
    for (const e of [p, s]) await call(`/cases/${id}/respond`, { token: e.token, body: { accept: true } });
    const c = await getCase(u, id);
    const joint = c.sittings.find((x: any) => x.kind === "joint");
    const r = await call<{ slots: string[]; unset: string[] }>(`/cases/${id}/sittings/${joint.id}/suggestions`, { token: u.token });
    expect(r.unset).toEqual(["QA Hours Scholar"]);
    expect(r.slots.length).toBeGreaterThan(3);
    for (const slot of r.slots) {
      const t = ist(slot);
      expect(t.minute).toBeGreaterThanOrEqual(1080);
      expect(t.minute + joint.minutes).toBeLessThanOrEqual(1260);
      expect(t.date).not.toBe(tomorrow);
      expect(new Date(slot).getTime()).toBeLessThan(new Date(c.deadlineAt).getTime());
    }
    // at most two a day
    const days = r.slots.map((x) => ist(x).date);
    for (const d of new Set(days)) expect(days.filter((x) => x === d).length).toBeLessThanOrEqual(2);
    // the panel doesn't see the family's planning tool
    expect((await fails(call(`/cases/${id}/sittings/${joint.id}/suggestions`, { token: p.token }))).status).toBe(403);
    // a family member can't set expert hours
    expect((await fails(call("/experts/me/availability", { token: u.token }))).status).toBe(403);
  });

  it("AI notes are for the panel only, and the run hook answers", async () => {
    const u = await family("QA AI Family");
    const id = await groupCase(u, 2, "siblings");
    const r = await call<{ enabled: boolean; notes: unknown[] }>(`/cases/${id}/ai-notes`, { token: psy.token });
    expect(r.enabled).toBe(true);
    expect(r.notes).toEqual([]);
    expect((await fails(call(`/cases/${id}/ai-notes`, { token: u.token }))).status).toBe(404);
    const c = await getCase(u, id);
    const ran = await internal<{ enabled: boolean; ran: Record<string, string> }>(`${MEETING}/internal/ai-notes/run`, { sittingId: c.sittings[0].id });
    expect(ran).toEqual({ enabled: true, ran: {} });
  });

  it("sittings in eleven languages", async () => {
    const u = await family("QA Tamil");
    await call("/users/me", { method: "PATCH", token: u.token, body: { language: "ta" } });
    expect((await call<any>("/users/me", { token: u.token })).user.language).toBe("ta");
    expect((await fails(call("/users/me", { method: "PATCH", token: u.token, body: { language: "xx" } }))).status).toBe(400);
  });

  it("admin analytics count cases by kind, how far they got and what they earned", async () => {
    const a = await call<any>("/admin/analytics", { token: admin });
    expect(a.totals.registered).toBeGreaterThan(0);
    expect(a.totals.groupCases).toBeGreaterThan(0);
    expect(a.funnel.map((f: any) => f.step)).toEqual(["registered", "panel_ready", "first_call", "family_sitting", "mended"]);
    for (let i = 1; i < a.funnel.length; i++) expect(a.funnel[i].cases).toBeLessThanOrEqual(a.funnel[i - 1].cases);
    expect(Object.keys(a.dropOff)).toEqual(["before_panel", "before_first_call", "before_family_sitting", "after_family_sitting"]);
    const property = a.byCategory.find((c: any) => c.category === "property");
    expect(property.registered).toBeGreaterThan(0);
    expect(a.languages.length).toBeGreaterThan(0);
    expect(a.languages[0].cases).toBeGreaterThan(0);
    const m = await call<any>("/admin/revenue/monthly", { token: admin });
    expect(Array.isArray(m.months)).toBe(true);
    const u = await family("QA Not Admin");
    expect((await fails(call("/admin/analytics", { token: u.token }))).status).toBe(403);
  });
});
