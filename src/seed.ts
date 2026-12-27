// demo data for the local build: verified experts of every faith on fixed phones (sign in with
// the dev OTP), so the directory, wizard and demo have real people to show. Safe to rerun.
import { adminToken, call, login, holdVerifyCall } from "./helpers/client.js";

type Seed = { phone: string; role: "psychologist" | "scholar"; name: string; gender: string; religion?: string; rate: number; years: number; langs: string[]; cats: string[]; headline: string; qual: string; bio: string };

export const EXPERTS: Seed[] = [
  { phone: "9000000001", role: "psychologist", name: "Dr. Meera Kapoor", gender: "female", rate: 1000, years: 14, langs: ["hi", "en"], cats: ["siblings", "parent_child", "property", "in_laws", "husband_wife"], headline: "Family therapist who helps people feel heard", qual: "M.Phil Clinical Psychology, RCI licensed", bio: "For fourteen years I have sat with brothers who stopped speaking, parents and grown children, and couples who lost their way. I keep the room calm and fair, and make sure each person finishes what they need to say." },
  { phone: "9000000002", role: "psychologist", name: "Dr. Farhan Siddiqui", gender: "male", rate: 800, years: 9, langs: ["ur", "hi", "en"], cats: ["siblings", "money", "family_business", "friends", "relatives"], headline: "Counsellor for money and business rifts in families", qual: "M.A. Psychology, PG Diploma Family Counselling, RCI licensed", bio: "Money fights are rarely about money. I help families separate the numbers from the hurt underneath, so a fair agreement becomes possible without losing each other." },
  { phone: "9000000003", role: "psychologist", name: "Dr. Anjali Nair", gender: "female", rate: 1200, years: 18, langs: ["en", "hi"], cats: ["husband_wife", "in_laws", "parent_child", "beliefs"], headline: "Couples and in-law relationships, gently", qual: "Ph.D Counselling Psychology, RCI licensed", bio: "I work with couples and joint families living under one roof. My sessions are structured, warm and practical, with small steps you can try the same evening." },
  { phone: "9000000004", role: "scholar", religion: "islam", name: "Maulana Arif Qasmi", gender: "male", rate: 500, years: 20, langs: ["ur", "hi"], cats: ["siblings", "property", "husband_wife", "relatives", "money"], headline: "Silah rahmi: keeping family ties whole", qual: "Alimiyat and Ifta, Darul Uloom", bio: "The Qur'an asks us to make peace between brothers. I bring the guidance of our tradition on inheritance, rights and forgiveness, with patience for every side." },
  { phone: "9000000005", role: "scholar", religion: "hinduism", name: "Acharya Raghav Sharma", gender: "male", rate: 600, years: 22, langs: ["hi", "en"], cats: ["siblings", "parent_child", "property", "in_laws", "family_business"], headline: "Dharma in daily family life", qual: "Acharya in Vedanta, Sampurnanand Sanskrit University", bio: "Our scriptures speak again and again of duty, humility and the family as a sacred bond. I help people see their own story in that light and find a way back to each other." },
  { phone: "9000000006", role: "scholar", religion: "christianity", name: "Father Joseph D'Souza", gender: "male", rate: 500, years: 16, langs: ["en", "hi"], cats: ["husband_wife", "parent_child", "siblings", "neighbours"], headline: "Reconciliation and forgiveness, one step at a time", qual: "Licentiate in Theology, pastoral counselling", bio: "Forgiveness is not forgetting. It is choosing a new start. I walk with families through hard conversations with the Gospel's call to love and to make peace." },
  { phone: "9000000007", role: "scholar", religion: "sikhism", name: "Gyani Harpreet Singh", gender: "male", rate: 500, years: 12, langs: ["hi", "en"], cats: ["siblings", "property", "family_business", "relatives", "friends"], headline: "Seva, sangat and settling family matters", qual: "Gyani, Damdami Taksal; Gurmat studies", bio: "Gurbani teaches that no one is a stranger. I help families settle disputes over land, business and pride with humility, honesty and the spirit of seva." },
];

export const DEMO_USERS = [
  { phone: "9000000101", name: "Imran Shaikh", religion: "islam", language: "hi", gender: "male" },
  { phone: "9000000102", name: "Priya Mehta", religion: "hinduism", language: "en", gender: "female" },
];

// a one-page PDF so the admin has a real document to open
const PDF = Buffer.from(
  "%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj 2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj 3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 120]/Contents 4 0 R/Resources<</Font<</F1<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>>>>>>>endobj 4 0 obj<</Length 52>>stream\nBT /F1 14 Tf 20 60 Td (Patch Up demo certificate) Tj ET\nendstream endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n",
);

async function main() {
  const admin = await adminToken();
  const origin = new URL(process.env.API_BASE ?? "http://caddy/api").origin;
  for (const e of EXPERTS) {
    const s = await login(e.phone, e.role);
    await call("/users/me", { method: "PATCH", token: s.token, body: { name: e.name, religion: e.religion ?? "unsaid", language: e.langs[0], gender: e.gender } });
    const me = await call<{ expert: any; documents: any[]; verifyCall?: { held: boolean } }>("/experts/me", { token: s.token });
    await call("/experts/me", { method: "PUT", token: s.token, body: { headline: e.headline, bio: e.bio, yearsExperience: e.years, languages: e.langs, categories: e.cats, qualification: e.qual, ratePaise: e.rate, ...(e.religion ? { religion: e.religion } : {}) } });
    if (!me.documents.length) {
      const d = await call<{ uploadUrl: string }>("/experts/me/documents", { token: s.token, body: { kind: e.role === "scholar" ? "religious_qualification" : "rci_licence", fileName: "certificate.pdf", contentType: "application/pdf" } });
      const res = await fetch(d.uploadUrl.startsWith("http") ? d.uploadUrl : origin + d.uploadUrl, { method: "PUT", headers: { "content-type": "application/pdf" }, body: PDF });
      if (!res.ok) throw new Error(`upload failed ${res.status}`);
    }
    if (me.expert.verification !== "approved") {
      if (!me.verifyCall?.held) await holdVerifyCall(s, admin);
      await call(`/admin/experts/${s.id}/verify`, { token: admin, body: { approve: true } });
    }
    console.log(`expert  ${e.phone}  ${e.name}`);
  }
  for (const u of DEMO_USERS) {
    const s = await login(u.phone, "user");
    await call("/users/me", { method: "PATCH", token: s.token, body: { name: u.name, religion: u.religion, language: u.language, gender: u.gender } });
    console.log(`user    ${u.phone}  ${u.name}`);
  }
}

await main();
