import { beforeAll, describe, expect, it } from "vitest";
import { call } from "../helpers/client.js";
import { activeCase, adminToken, family, getCase, holdSitting, scheduleAndPay, verifiedExpert, type Who } from "../helpers/flow.js";

// v8: while a family picks a panel, every expert carries their record in the family's kind of case,
// and the profile lists the record for every kind of case they've taken
describe("P8 expert records by type of case", () => {
  let psy: Who, sch: Who;
  beforeAll(async () => {
    const admin = await adminToken();
    psy = await verifiedExpert("psychologist", "QA Category Psy", 200, admin);
    sch = await verifiedExpert("scholar", "QA Category Scholar", 200, admin);
    // one siblings case mended, one still open
    const u = await family("QA Category Family");
    const done = await activeCase(u, psy, sch);
    const joint = (await getCase(u, done.id)).sittings.find((s: any) => s.kind === "joint");
    await scheduleAndPay(u, [psy, sch], done.id, joint);
    const c = await getCase(u, done.id);
    await holdSitting(done.id, joint, psy, [`expert:${psy.id}`, `expert:${sch.id}`, `party:${c.myPartyId}`], 40);
    await call(`/cases/${done.id}/close`, { token: u.token, body: { outcome: "resolved" } });
    await activeCase(u, psy, sch);
  }, 120_000);

  it("the list carries each expert's record in the family's kind of case", async () => {
    const u = await family("QA Category Browser");
    const { experts } = await call<any>("/experts?role=psychologist&focus=siblings", { token: u.token });
    const me = experts.find((e: any) => e.id === psy.id);
    expect(me.focus).toEqual({ category: "siblings", taken: 2, closed: 1, resolved: 1, partly: 0, successRate: 100 });
    // a kind of case they haven't taken: zeros, not missing
    const other = (await call<any>("/experts?role=psychologist&focus=property", { token: u.token })).experts.find((e: any) => e.id === psy.id);
    expect(other.focus).toMatchObject({ category: "property", taken: 0, closed: 0, successRate: null });
    // without focus the list is unchanged
    expect((await call<any>("/experts?role=psychologist", { token: u.token })).experts.find((e: any) => e.id === psy.id).focus).toBeUndefined();
    // junk focus is ignored, never put into SQL
    const junk = await call<any>("/experts?role=psychologist&focus=x'%3Bdrop", { token: u.token });
    expect(junk.experts.every((e: any) => e.focus === undefined)).toBe(true);
  });

  it("an expert with a record in the family's kind of case sorts ahead of one without", async () => {
    const u = await family("QA Category Sorter");
    const { experts } = await call<any>("/experts?role=scholar&focus=siblings", { token: u.token });
    const firstWithout = experts.findIndex((e: any) => e.focus.closed === 0);
    const mine = experts.findIndex((e: any) => e.id === sch.id);
    expect(mine).toBeGreaterThanOrEqual(0);
    if (firstWithout >= 0) expect(mine).toBeLessThan(firstWithout);
  });

  it("the profile lists the record for every kind of case", async () => {
    const u = await family("QA Category Profile");
    const r = await call<any>(`/experts/${sch.id}`, { token: u.token });
    expect(r.byCategory).toEqual([expect.objectContaining({ category: "siblings", taken: 2, closed: 1, resolved: 1 })]);
  });
});
