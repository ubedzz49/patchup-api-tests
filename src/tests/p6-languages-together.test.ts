import { beforeAll, describe, expect, it } from "vitest";
import { call, devSms, fails, phone } from "../helpers/client.js";
import { adminToken, family, getCase, holdSitting, SCREEN_OK, scheduleAndPay, verifiedExpert, type Who } from "../helpers/flow.js";

// v6: the family builds its own panel (psychologist, scholar, or both), a case runs in the language
// its registering person uses the app in, and profiles show who an expert has resolved cases with
describe("P6 flexible panels, case language, resolved together", () => {
  let admin: string;
  let psy: Who, sch: Who;
  beforeAll(async () => {
    admin = await adminToken();
    psy = await verifiedExpert("psychologist", "QA Together Psy", 200, admin);
    sch = await verifiedExpert("scholar", "QA Together Scholar", 200, admin);
  });

  async function register(owner: Who, panel: { psy?: Who | null; scholars?: Who[] }, extra: Record<string, unknown> = {}) {
    const other = phone();
    const r = await call<{ id: string }>("/cases", { token: owner.token, body: {
      screening: SCREEN_OK, ownerIsParty: true, category: "siblings", subType: "brothers", title: "QA panel", description: "An automated test case about two brothers who stopped talking.",
      parties: [{ name: "QA Owner", relation: "Self", phone: "0000000000", religion: "islam" }, { name: "QA Brother", relation: "Brother", phone: other, religion: "islam" }],
      wantsScholar: !!panel.scholars?.length, psychologistId: panel.psy?.id ?? null, scholarIds: (panel.scholars ?? []).map((s) => s.id), shareRecordings: false, acceptTerms: true, ...extra } });
    for (const e of [panel.psy, ...(panel.scholars ?? [])].filter(Boolean) as Who[]) await call(`/cases/${r.id}/respond`, { token: e.token, body: { accept: true } });
    return { id: r.id, other };
  }

  it("a panel needs at least one expert", async () => {
    const u = await family("QA No Panel");
    const e = await fails(register(u, { psy: null, scholars: [] }));
    expect(e.status).toBe(400);
    expect(e.body.error).toBe("expert_required");
  });

  it("with only a scholar: 30-minute one-on-ones, no panel prep, check-ins with the scholar", async () => {
    const u = await family("QA Scholar Only");
    const { id } = await register(u, { psy: null, scholars: [sch] });
    const c = await getCase(u, id);
    expect(c.status).toBe("active");
    expect(c.experts.map((e: any) => e.kind)).toEqual(["scholar"]);
    expect(c.sittings.some((s: any) => s.kind === "huddle")).toBe(false);
    expect(c.sittings.filter((s: any) => s.kind === "one_on_one").map((s: any) => s.minutes)).toEqual([30, 30]);
    expect(c.sittings.find((s: any) => s.kind === "check_in").label).toMatch(/check-in with QA Together Scholar \(scholar\)/);
  });

  it("with only a psychologist there is no panel prep either; with both, three preps", async () => {
    const u = await family("QA Psy Only");
    const solo = await getCase(u, (await register(u, { psy, scholars: [] })).id);
    expect(solo.sittings.some((s: any) => s.kind === "huddle")).toBe(false);
    const both = await getCase(u, (await register(u, { psy, scholars: [sch] })).id);
    expect(both.sittings.filter((s: any) => s.kind === "huddle")).toHaveLength(3);
  });

  it("the case runs in the registering person's app language: the family's SMS arrive in it", async () => {
    const u = await family("QA Tamil Owner");
    const { id, other } = await register(u, { psy, scholars: [] }, { preferredLanguage: "ta" });
    const c = await getCase(u, id);
    expect(c.preferredLanguage).toBe("ta");
    expect(c.parties.every((p: any) => p.language === "ta")).toBe(true);
    const sms = await devSms(other);
    const invite = sms.find((m) => m.template === "case_active")!;
    expect(invite.body).toMatch(/உரையாடலை/);
    expect(invite.body).toMatch(/\/p\//);
    // the expert's own SMS stays in English
    expect((await devSms(psy.phone)).some((m) => /new case invitation/.test(m.body))).toBe(true);
    // a language the site doesn't speak falls back to English
    const en = await register(u, { psy, scholars: [] }, { preferredLanguage: "bn" });
    expect((await getCase(u, en.id)).preferredLanguage).toBe("en");
  });

  it("resolved together: finished cases only, numbers only, ranked", async () => {
    const p2 = await verifiedExpert("psychologist", "QA Pair Psy", 200, admin);
    const s2 = await verifiedExpert("scholar", "QA Pair Scholar", 200, admin);
    const u = await family("QA Pair Family");
    // nothing finished yet: nothing to show
    expect((await call<any>(`/public/together/${s2.id}`)).top).toEqual({ psychologists: [], scholars: [] });

    const { id } = await register(u, { psy: p2, scholars: [s2] });
    // an open case doesn't count
    expect((await call<any>(`/public/together/${s2.id}`)).partners).toEqual([]);
    const joint = (await getCase(u, id)).sittings.find((s: any) => s.kind === "joint");
    await scheduleAndPay(u, [p2, s2], id, joint);
    const c = await getCase(u, id);
    await holdSitting(id, joint, p2, [`expert:${p2.id}`, `expert:${s2.id}`, `party:${c.myPartyId}`], 40);
    await call(`/cases/${id}/close`, { token: u.token, body: { outcome: "resolved" } });

    const r = await call<any>(`/public/together/${s2.id}`);
    expect(r.partners).toEqual([{ id: p2.id, name: "QA Pair Psy", kind: "psychologist", cases: 1, mended: 1 }]);
    expect(r.top.psychologists.map((x: any) => x.id)).toEqual([p2.id]);
    expect(r.top.scholars).toEqual([]);
    expect(JSON.stringify(r)).not.toMatch(/QA panel|Brother|siblings/);
    // the other side of the pair sees it too
    expect((await call<any>(`/public/together/${p2.id}`)).top.scholars[0]).toMatchObject({ id: s2.id, cases: 1, mended: 1 });
    // a case closed because someone never joined doesn't count
    const ns = await register(u, { psy: p2, scholars: [s2] });
    await call(`/cases/${ns.id}/close`, { token: u.token, body: { outcome: "party_no_show" } });
    expect((await call<any>(`/public/together/${s2.id}`)).partners[0]).toMatchObject({ cases: 1, mended: 1 });
  });
});
