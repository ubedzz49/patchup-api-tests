import { beforeAll, describe, expect, it } from "vitest";
import { BASE, call, fails, login, phone } from "../helpers/client.js";
import { activeCase, adminToken, family, getCase, SCREEN_OK, verifiedExpert, type Who } from "../helpers/flow.js";

// v4 reach: "Call me instead" and "Explain Patch Up first" requests, the admin call queue, the
// intake call following the caller into their case, and WhatsApp next to SMS
const inbox = (ph: string) => call<{ items: { template: string; body: string; channel: string }[] }>(`/public/dev-sms?phone=${ph}`).then((r) => r.items);
const pub = (path: string, body?: unknown) => call(`/public${path}`, { token: null, ...(body !== undefined ? { body } : {}) });

describe("P4 reach", () => {
  let admin: string;
  let psy: Who, sch: Who;
  beforeAll(async () => {
    admin = await adminToken();
    psy = await verifiedExpert("psychologist", "QA Reach Psy", 200, admin);
    sch = await verifiedExpert("scholar", "QA Reach Scholar", 200, admin);
  });

  it("explain call: pick a free slot, get an SMS, and nobody else can take that slot", async () => {
    const slots = (await pub("/callbacks/slots") as any).slots as string[];
    expect(slots.length).toBeGreaterThan(10);
    // choose a slot a test run is unlikely to have used, from the far end of the list
    const slot = slots[slots.length - 1 - Math.floor(Math.random() * 10)];
    const ph = phone();
    await pub("/callbacks", { kind: "explain", name: "Farah Khan", phone: ph, language: "ur", slotAt: slot });
    // asked from the Urdu site, so the confirmation comes in Urdu (v6)
    expect((await inbox(ph)).some((m) => m.template === "explain_booked" && /10 منٹ کی مفت/.test(m.body))).toBe(true);
    expect((await fails(pub("/callbacks", { kind: "explain", name: "Someone Else", phone: phone(), slotAt: slot }))).body.error).toBe("slot_taken");
    expect(((await pub("/callbacks/slots")) as any).slots).not.toContain(slot);
    expect((await fails(pub("/callbacks", { kind: "explain", name: "Odd Time", phone: phone(), slotAt: "2026-12-30T05:40:00.000Z" }))).body.error).toBe("invalid_slot");
  });

  it("call me instead: two open requests per phone at most; only admins see the queue", async () => {
    const ph = phone();
    await pub("/callbacks", { kind: "intake", name: "Rehana Begum", phone: ph, bestTime: "after Maghrib", note: "My sons haven't spoken since the shop was divided." });
    expect((await inbox(ph)).some((m) => m.template === "callback_requested" && /after Maghrib/.test(m.body))).toBe(true);
    await pub("/callbacks", { kind: "intake", name: "Rehana Begum", phone: ph });
    expect((await fails(pub("/callbacks", { kind: "intake", name: "Rehana Begum", phone: ph }))).body.error).toBe("already_requested");
    const u = await family("QA Not Admin");
    expect((await fails(call("/admin/callbacks", { token: u.token }))).status).toBe(403);
    const q = (await call<any>("/admin/callbacks", { token: admin })).callbacks;
    expect(q.filter((c: any) => c.phone === ph)).toHaveLength(2);
  });

  it("the intake call's notes and recording follow the caller into their case", async () => {
    const ph = phone();
    const { id } = await pub("/callbacks", { kind: "intake", name: "Nasreen Ansari", phone: ph }) as any;
    await call(`/admin/callbacks/${id}`, { token: admin, body: { status: "no_answer" } });
    expect((await inbox(ph)).some((m) => m.template === "callback_missed")).toBe(true);
    const note = "Nasreen's two sons stopped speaking after their father's shop was split. Both still visit her separately. She wants Eid together.";
    await call(`/admin/callbacks/${id}`, { token: admin, body: { status: "done", note } });
    const u = await call<{ key: string; uploadUrl: string }>(`/admin/callbacks/${id}/recording-url`, { token: admin, body: { contentType: "audio/webm" } });
    const put = await fetch(new URL(BASE).origin + u.uploadUrl, { method: "PUT", headers: { "content-type": "audio/webm" }, body: Buffer.alloc(2048, 1) });
    expect(put.ok).toBe(true);
    await call(`/admin/callbacks/${id}/recording`, { token: admin, body: { key: u.key } });
    expect((await fails(call(`/admin/callbacks/${id}/recording`, { token: admin, body: { key: "intake-calls/someone-else/x.webm" } }))).body.error).toBe("invalid_key");

    // she signs up and registers the case herself
    const me = await login(ph);
    await call("/users/me", { method: "PATCH", token: me.token, body: { name: "Nasreen Ansari", religion: "islam", language: "hi" } });
    const { id: caseId } = await call<any>("/cases", { token: me.token, body: {
      screening: SCREEN_OK, ownerIsParty: true, category: "family_business", subType: "partnership", title: "My sons and the shop", description: "My two sons stopped speaking after their father's shop was split between them.",
      parties: [{ name: "Nasreen Ansari", relation: "Mother", phone: "0000000000" }, { name: "Arif Ansari", relation: "Son", phone: phone() }],
      wantsScholar: true, psychologistId: psy.id, scholarIds: [sch.id], shareRecordings: false, acceptTerms: true } });
    const seen = await getCase(psy, caseId);
    expect(seen.intakeCall.note).toBe(note);
    expect(seen.intakeCall.recordingUrl).toMatch(/intake-calls/);
    const q = (await call<any>("/admin/callbacks?status=all", { token: admin })).callbacks.find((c: any) => c.id === id);
    expect(q.caseCode).toMatch(/^PU-/);
    // a second case doesn't take the same call again
    const c2 = await activeCase(me, psy, sch);
    expect((await c2.view()).intakeCall).toBeNull();
  });

  it("WhatsApp: account holders and family members opt in, and get every message on both", async () => {
    const u = await family("QA WhatsApp");
    expect((await call<any>("/whatsapp", { token: u.token })).on).toBe(false);
    await call("/whatsapp", { method: "PUT", token: u.token, body: { on: true } });
    const c = await activeCase(u, psy, sch);
    const s = (await c.view()).sittings.find((x: any) => x.kind === "one_on_one" && x.expertIds.includes(sch.id));
    const at = new Date(Date.now() + 2 * 86_400_000).toISOString();
    await call(`/cases/${c.id}/sittings/${s.id}/options`, { token: u.token, body: { times: [at] } });
    const opt = (await c.view()).sittings.find((x: any) => x.id === s.id).options[0];
    await call(`/cases/${c.id}/sittings/${s.id}/picks`, { token: sch.token, body: { optionIds: [opt.id] } });
    await call(`/cases/${c.id}/sittings/${s.id}/confirm`, { token: u.token, body: { optionId: opt.id } });
    const mine = (await inbox(u.phone)).filter((m) => m.template === "sitting_scheduled");
    expect(mine.map((m) => m.channel).sort()).toEqual(["sms", "whatsapp"]);

    // the other person opts in from their SMS link
    const token = (await inbox(c.otherPhone)).find((m) => m.template === "case_active")!.body.match(/\/p\/(\S+)/)![1];
    expect((await pub(`/party/${token}/whatsapp`) as any).on).toBe(false);
    await call(`/public/party/${token}/whatsapp`, { method: "PUT", token: null, body: { on: true } });
    await call(`/cases/${c.id}/board`, { token: psy.token, body: { kind: "homework", body: "Send one photo from childhood to your brother.", partyId: (await c.view()).parties.find((p: any) => !p.isOwner).id } });
    expect((await inbox(c.otherPhone)).filter((m) => m.template === "homework").map((m) => m.channel).sort()).toEqual(["sms", "whatsapp"]);
    // and can turn it off again
    await call(`/public/party/${token}/whatsapp`, { method: "PUT", token: null, body: { on: false } });
    expect((await pub(`/party/${token}/whatsapp`) as any).on).toBe(false);
  });
});
