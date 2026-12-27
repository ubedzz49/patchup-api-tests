import { beforeAll, describe, expect, it } from "vitest";
import { call, devSms, fails, phone, login } from "../helpers/client.js";
import { activeCase, adminToken, burnFreeCases, family, getCase, holdSitting, verifiedExpert, type Who } from "../helpers/flow.js";

// v7: someone else can pay. A family shares a pay link with a relative (often abroad) who pays a
// sitting or pays ahead; gifts wait on a person's number; refunds always go back to whoever paid
describe("P7 someone else pays", () => {
  let admin: string;
  let psy: Who, sch: Who;
  beforeAll(async () => {
    admin = await adminToken();
    psy = await verifiedExpert("psychologist", "QA Sponsor Psy", 200, admin);
    sch = await verifiedExpert("scholar", "QA Sponsor Scholar", 200, admin);
    await burnFreeCases(psy, sch);
  }, 120_000);

  // books a sitting without paying; returns the status the confirm left it in
  async function book(user: Who, caseId: string, s: any) {
    const at = new Date(Date.now() + 3 * 60_000).toISOString();
    await call(`/cases/${caseId}/sittings/${s.id}/options`, { token: user.token, body: { times: [at] } });
    const opt = (await getCase(user, caseId)).sittings.find((x: any) => x.id === s.id).options[0];
    for (const e of [psy, sch].filter((x) => s.expertIds.includes(x.id))) await call(`/cases/${caseId}/sittings/${s.id}/picks`, { token: e.token, body: { optionIds: [opt.id] } });
    return (await call<{ status: string }>(`/cases/${caseId}/sittings/${s.id}/confirm`, { token: user.token, body: { optionId: opt.id } })).status;
  }
  const billable = (c: any) => c.sittings.filter((s: any) => s.billable);
  const tokenOf = (link: string) => link.split("/pay/")[1];

  it("the family adds a helper; an Indian number gets an SMS link, a number abroad just gets a link to share", async () => {
    const u = await family("QA Sana Owner");
    const c = await activeCase(u, psy, sch);
    const imran = phone();
    const r = await call<any>("/payments/sponsors", { token: u.token, body: { caseId: c.id, name: "Imran Bhai", phone: imran } });
    expect(r.sponsor.link).toMatch(/\/pay\/[A-Za-z0-9_-]{20,}$/);
    const sms = (await devSms(imran)).find((m) => m.template === "sponsor_ask")!;
    expect(sms.body).toContain(tokenOf(r.sponsor.link));
    const abroad = await call<any>("/payments/sponsors", { token: u.token, body: { caseId: c.id, name: "Zoya in Dubai", phone: "+971501234567" } });
    expect(abroad.sponsor.link).toMatch(/\/pay\//);
    const list = await call<any>(`/payments/sponsors?caseId=${c.id}`, { token: u.token });
    expect(list.sponsors.map((s: any) => s.name)).toEqual(["Imran Bhai", "Zoya in Dubai"]);
    // nobody else can see or add helpers on this case
    const stranger = await family("QA Stranger");
    expect((await fails(call(`/payments/sponsors?caseId=${c.id}`, { token: stranger.token }))).status).toBe(404);
    expect((await fails(call("/payments/sponsors", { token: stranger.token, body: { caseId: c.id, name: "Nope", phone: phone() } }))).status).toBe(404);
    // bad numbers are refused
    expect((await fails(call("/payments/sponsors", { token: u.token, body: { caseId: c.id, name: "Bad", phone: "12345" } }))).status).toBe(400);
  });

  it("the helper's page shows sittings and amounts only, and they can pay a booked sitting", async () => {
    const u = await family("QA Sana Owner");
    const c = await activeCase(u, psy, sch);
    const r = await call<any>("/payments/sponsors", { token: u.token, body: { caseId: c.id, name: "Imran Bhai", phone: phone() } });
    const token = tokenOf(r.sponsor.link);
    let page = await call<any>(`/public/pay/${token}`);
    expect(page.case.name).toMatch(/Mending What Matters/);
    expect(page.case.askedBy).toBe("QA");
    // never the story, the people, their numbers or the category
    expect(JSON.stringify(page)).not.toMatch(/automated test case|QA Other|0000000000|siblings|brothers/);
    expect(page.sittings.every((s: any) => s.payable === false)).toBe(true); // nothing booked yet
    expect(page.remainingPaise).toBeGreaterThan(0);

    const joint = billable(await getCase(u, c.id)).find((s: any) => s.kind === "joint");
    expect(await book(u, c.id, joint)).toBe("scheduled");
    page = await call<any>(`/public/pay/${token}`);
    const row = page.sittings.find((s: any) => s.id === joint.id);
    expect(row.payable).toBe(true);
    expect(row.amountPaise).toBeGreaterThan(0);
    const paid = await call<any>(`/public/pay/${token}/sittings/${joint.id}`, { body: { method: "card" } });
    expect(paid.payment).toMatchObject({ status: "paid", payerKind: "sponsor", payerName: "Imran Bhai", amountPaise: row.amountPaise });
    expect((await getCase(u, c.id)).sittings.find((s: any) => s.id === joint.id).status).toBe("paid");
    // the family sees who paid; paying twice is refused
    const pays = await call<any>(`/payments?caseId=${c.id}`, { token: u.token });
    expect(pays.payments[0]).toMatchObject({ payerName: "Imran Bhai", payerKind: "sponsor" });
    expect((await fails(call(`/public/pay/${token}/sittings/${joint.id}`, { body: { method: "upi" } }))).status).toBe(409);
    page = await call<any>(`/public/pay/${token}`);
    expect(page.sittings.find((s: any) => s.id === joint.id).paidBy).toBe("you");
    expect(page.paidByYouPaise).toBe(row.amountPaise);
    // unused minutes go back to the helper, not the family
    const cv = await getCase(u, c.id);
    await holdSitting(c.id, joint, psy, [`expert:${psy.id}`, `expert:${sch.id}`, `party:${cv.myPartyId}`], Math.floor(joint.minutes / 2));
    const after = (await call<any>(`/payments?caseId=${c.id}`, { token: u.token })).payments[0];
    expect(after.refundedPaise).toBeGreaterThan(0);
  });

  it("paying ahead pays booked sittings now, the next ones as they're booked, and the rest comes back on close", async () => {
    const u = await family("QA Ahead Owner");
    const c = await activeCase(u, psy, sch);
    const zoyaPhone = phone();
    const r = await call<any>("/payments/sponsors", { token: u.token, body: { caseId: c.id, name: "Zoya", phone: zoyaPhone } });
    const token = tokenOf(r.sponsor.link);
    const sittings = billable(await getCase(u, c.id));
    const first = sittings[0];
    expect(await book(u, c.id, first)).toBe("scheduled");

    const ahead = await call<any>(`/public/pay/${token}/ahead`, { body: { amountPaise: 1_000_000, method: "card" } });
    expect(ahead.paidNow).toBe(1);
    expect((await getCase(u, c.id)).sittings.find((s: any) => s.id === first.id).status).toBe("paid");
    // the next sitting is paid the moment it's booked
    expect(await book(u, c.id, sittings[1])).toBe("paid");
    const pays = (await call<any>(`/payments?caseId=${c.id}`, { token: u.token })).payments;
    expect(pays.every((p: any) => p.payerKind === "credit" && p.payerName === "Zoya")).toBe(true);
    const spent = pays.reduce((n: number, p: any) => n + p.amountPaise, 0);
    const page = await call<any>(`/public/pay/${token}`);
    expect(page.aheadLeftPaise).toBe(1_000_000 - spent);
    expect((await call<any>(`/payments/sponsors?caseId=${c.id}`, { token: u.token })).credit.casePaise).toBe(1_000_000 - spent);
    // the owner's checkout on a sitting that's already paid just shows that payment, no new charge
    const co = await call<any>("/payments/checkout", { token: u.token, body: { sittingId: first.id } });
    expect(co.payment).toMatchObject({ payerKind: "credit", status: "paid" });

    // close: unheld paid sittings return to the pot, then the whole pot returns to Zoya
    const close = await call<any>(`/cases/${c.id}/close`, { token: u.token, body: { outcome: "party_no_show" } });
    expect(close).toBeTruthy();
    const end = await call<any>(`/public/pay/${token}`);
    expect(end.case.status).toBe("closed");
    expect(end.aheadLeftPaise).toBe(0);
    expect(end.sittings.every((s: any) => !s.payable)).toBe(true);
    const sms = await devSms(zoyaPhone);
    expect(sms.some((m) => m.template === "sponsor_refund" && /10,000/.test(m.body))).toBe(true);
  });

  it("a revoked or made-up link stops working", async () => {
    const u = await family("QA Revoke Owner");
    const c = await activeCase(u, psy, sch);
    const r = await call<any>("/payments/sponsors", { token: u.token, body: { caseId: c.id, name: "Old Link", phone: phone() } });
    await call(`/payments/sponsors/${r.sponsor.id}`, { method: "DELETE", token: u.token });
    expect((await fails(call(`/public/pay/${tokenOf(r.sponsor.link)}`))).status).toBe(404);
    expect((await fails(call("/public/pay/not-a-real-token-at-all"))).status).toBe(404);
    // at most five helpers at a time
    for (let i = 0; i < 5; i++) await call("/payments/sponsors", { token: u.token, body: { caseId: c.id, name: `Helper ${i}`, phone: phone() } });
    expect((await fails(call("/payments/sponsors", { token: u.token, body: { caseId: c.id, name: "Sixth", phone: phone() } }))).status).toBe(409);
  });

  it("a gift waits on someone's number and pays their sittings when they start a case", async () => {
    const abbu = phone();
    const g = await call<any>("/public/gifts", { body: { giverName: "Imran from Toronto", giverPhone: "+14165550199", recipientName: "Abbu", recipientPhone: abbu, amountPaise: 500_000, message: "Talk to Bhaijaan once.", method: "card", language: "ur" } });
    expect(g.code).toMatch(/^[A-Z0-9]{8}$/i);
    expect(g.link).toContain(`/gift/${g.code}`);
    const sms = (await devSms(abbu)).find((m) => m.template === "gift_received")!;
    expect(sms.body).toContain(g.code);
    let card = await call<any>(`/public/gifts/${g.code}`);
    expect(card.gift).toMatchObject({ giverName: "Imran from Toronto", recipientName: "Abbu", availablePaise: 500_000, message: "Talk to Bhaijaan once." });
    expect(JSON.stringify(card)).not.toContain(abbu);

    // Abbu signs up with that number and starts a case: the gift pays the first booked sitting
    const u = await login(abbu);
    await call("/users/me", { method: "PATCH", token: u.token, body: { name: "Abbu QA", religion: "islam", language: "ur" } });
    const c = await activeCase(u, psy, sch);
    expect((await call<any>(`/payments/sponsors?caseId=${c.id}`, { token: u.token })).credit).toMatchObject({ giftPaise: 500_000, from: ["Imran from Toronto"] });
    const s = billable(await getCase(u, c.id))[0];
    expect(await book(u, c.id, s)).toBe("paid");
    const p = (await call<any>(`/payments?caseId=${c.id}`, { token: u.token })).payments[0];
    expect(p).toMatchObject({ payerKind: "credit", payerName: "Imran from Toronto" });
    card = await call<any>(`/public/gifts/${g.code}`);
    expect(card.gift.availablePaise).toBe(500_000 - p.amountPaise);
    // closing the case returns the unheld sitting to the gift, which stays Abbu's for later
    await call(`/cases/${c.id}/close`, { token: u.token, body: { outcome: "party_no_show" } });
    expect((await call<any>(`/public/gifts/${g.code}`)).gift.availablePaise).toBe(500_000);
  });

  it("gifts check their numbers and amounts", async () => {
    const base = { giverName: "QA Giver", recipientName: "QA Friend", amountPaise: 100_00, method: "upi" };
    expect((await fails(call("/public/gifts", { body: { ...base, recipientPhone: "+971501234567" } }))).status).toBe(400);
    expect((await fails(call("/public/gifts", { body: { ...base, recipientPhone: phone(), amountPaise: 50_00 } }))).status).toBe(400);
    expect((await fails(call("/public/gifts", { body: { ...base, recipientPhone: phone(), giverPhone: "abc" } }))).status).toBe(400);
    expect((await fails(call("/public/gifts/NOPE1234"))).status).toBe(404);
  });
});
