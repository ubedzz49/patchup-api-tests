// building blocks for case journeys: verified experts, a case, scheduling, payment, a held sitting
import { adminToken, BASE, call, holdVerifyCall, login, phone } from "./client.js";
import { attend } from "./livekit.js";

export const SCREEN_OK = { physicalHarm: false, threatsOrFear: false, dowryOrAbuse: false, selfHarm: false, courtOrPolice: false };
export type Who = Awaited<ReturnType<typeof login>>;

export async function verifiedExpert(role: "psychologist" | "scholar", name: string, ratePaise: number, admin: string): Promise<Who> {
  const e = await login(phone(), role);
  await call("/users/me", { method: "PATCH", token: e.token, body: { name, religion: role === "scholar" ? "islam" : "unsaid", language: "hi" } });
  await call("/experts/me", {
    method: "PUT",
    token: e.token,
    body: { headline: "QA expert profile", bio: "A test expert used by the automated suite only.", yearsExperience: 5, languages: ["hi"], categories: ["siblings"], qualification: "QA qualification", ratePaise, ...(role === "scholar" ? { religion: "islam" } : {}) },
  });
  await holdVerifyCall(e, admin);
  await call(`/admin/experts/${e.id}/verify`, { token: admin, body: { approve: true } });
  return e;
}

export async function family(name = "QA Family") {
  const u = await login(phone());
  await call("/users/me", { method: "PATCH", token: u.token, body: { name, religion: "islam", language: "hi" } });
  return u;
}

export async function activeCase(user: Who, psy: Who, sch: Who | null, opts: { otherPhone?: string; shareRecordings?: boolean } = {}) {
  const otherPhone = opts.otherPhone ?? phone();
  const { id } = await call<{ id: string }>("/cases", {
    token: user.token,
    body: {
      screening: SCREEN_OK, ownerIsParty: true, category: "siblings", subType: "brothers", title: "QA case", description: "An automated test case about two brothers and a house.",
      parties: [{ name: "QA Owner", relation: "Self", phone: "0000000000", religion: "islam" }, { name: "QA Other", relation: "Brother", phone: otherPhone, religion: "islam" }],
      wantsScholar: !!sch, psychologistId: psy.id, scholarIds: sch ? [sch.id] : [], shareRecordings: opts.shareRecordings ?? false, acceptTerms: true,
    },
  });
  for (const e of [psy, sch].filter(Boolean) as Who[]) await call(`/cases/${id}/respond`, { token: e.token, body: { accept: true } });
  return { id, otherPhone, view: () => getCase(user, id) };
}

export const getCase = (who: Who, id: string) => call<{ case: any }>(`/cases/${id}`, { token: who.token }).then((r) => r.case);

export async function scheduleAndPay(user: Who, experts: Who[], caseId: string, s: any) {
  const at = new Date(Date.now() + 3 * 60_000).toISOString();
  await call(`/cases/${caseId}/sittings/${s.id}/options`, { token: user.token, body: { times: [at] } });
  const opt = (await getCase(user, caseId)).sittings.find((x: any) => x.id === s.id).options[0];
  for (const e of experts.filter((x) => s.expertIds.includes(x.id))) await call(`/cases/${caseId}/sittings/${s.id}/picks`, { token: e.token, body: { optionIds: [opt.id] } });
  await call(`/cases/${caseId}/sittings/${s.id}/confirm`, { token: user.token, body: { optionId: opt.id } });
  if (!s.billable) return 0;
  const co = await call<{ payment: any; free: boolean }>("/payments/checkout", { token: user.token, body: { sittingId: s.id } });
  if (co.free) return 0;
  await call(`/payments/${co.payment.id}/confirm`, { token: user.token, body: { method: "upi" } });
  return co.payment.amountPaise as number;
}

// opens the room through the API, replays attendance, and ends it as the expert
export async function holdSitting(caseId: string, s: any, expert: Who, identities: string[], minutes: number) {
  const t = await call<{ room: string }>(`/cases/${caseId}/sittings/${s.id}/join`, { token: expert.token, body: {} });
  const start = Date.now() - (minutes + 1) * 60_000;
  for (const who of identities) await attend(t.room, who, start, minutes);
  await call(`/cases/${caseId}/sittings/${s.id}/end`, { token: expert.token, body: {} });
}

// uses up an expert's three free cases so later cases are paid
export async function burnFreeCases(psy: Who, sch: Who | null) {
  const u = await family("QA Burner");
  for (let i = 0; i < 3; i++) {
    const c = await activeCase(u, psy, sch);
    await call(`/cases/${c.id}/close`, { token: u.token, body: { outcome: "party_no_show" } });
  }
}

export async function internal<T = any>(url: string, body: unknown): Promise<T> {
  const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json", "x-internal-token": process.env.INTERNAL_SERVICE_TOKEN ?? "" }, body: JSON.stringify(body) });
  if (!res.ok) throw new Error(`${res.status} ${url}: ${await res.text()}`);
  return res.json() as Promise<T>;
}

export { adminToken, BASE };
