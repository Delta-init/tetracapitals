/**
 * Broker Admin + MT5 Desk (broker_mt5_desk, 2026-12-16) end to end, against a real API process:
 *
 *   - signs in as a broker admin (app_role broker_admin, role_key broker_mt5_desk) and does what one does: MT5
 *     Approvals, its location's bonuses only, the sidebar count, Personnel's user list;
 *   - is on the MT5 Desk: listed to book, a CS books a call with them, they see it as theirs and collect the account;
 *   - is found where broker admins are looked up: who decides a location's bonus, who verifies a sales-close bonus;
 *   - the MT5 Desk role alone still can't open MT5 Approvals.
 *
 * Run through ./test-broker-mt5-desk.sh (throwaway mongod, the API — no .env). Refuses anything but a scratch database.
 */
import bcrypt from "bcryptjs";
import { MongoClient, ObjectId } from "mongodb";

const uri = process.env.MONGO_URI ?? "";
const dbName = process.env.MONGO_DB ?? "";
if (!/^mongodb:\/\/127\.0\.0\.1:\d+\/?$/.test(uri) || !/e2e/.test(dbName)) {
  console.error(`Refusing to run: needs a scratch e2e database on 127.0.0.1, got ${uri} / ${dbName}`);
  process.exit(1);
}
const API = `http://127.0.0.1:${process.env.E2E_API_PORT}`;

let pass = 0, fail = 0;
function check(label: string, ok: boolean, detail = "") {
  if (ok) { pass++; console.log(`  \x1b[32m✓\x1b[0m ${label}`); }
  else { fail++; console.log(`  \x1b[31m✗ ${label}${detail ? ` — ${detail}` : ""}\x1b[0m`); }
}
const step = (s: string) => console.log(`\n\x1b[1m${s}\x1b[0m`);
const show = (r: { status: number; body: any }) => `${r.status} ${JSON.stringify(r.body).slice(0, 300)}`;
async function call(method: string, path: string, token: string | null, body?: unknown) {
  const r = await fetch(`${API}${path}`, {
    method,
    headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  return { status: r.status, body: (await r.json().catch(() => ({}))) as any };
}
const fn = (name: string, token: string | null, body: unknown = {}) => call("POST", `/api/functions/${name}`, token, body);
async function login(email: string): Promise<string> {
  const r = await call("POST", "/api/auth/login", null, { email, password: "Password123!" });
  if (!r.body?.token) throw new Error(`could not sign in as ${email}: ${r.status}`);
  return r.body.token;
}

const client = new MongoClient(uri);
await client.connect();
const db = client.db(dbName);
for (const c of await db.listCollections().toArray()) if (c.name !== "commission_roles") await db.collection(c.name).deleteMany({});

step("Setting up: a Dubai and a Bangalore team; a broker admin for Dubai, Broker Admin + MT5 Desk for Bangalore");
const hash = await bcrypt.hash("Password123!", 10);
const now = new Date().toISOString();
const person = (full_name: string, app_role: string, extra: Record<string, unknown> = {}) => ({
  _id: new ObjectId(), email: `${full_name.toLowerCase().replace(/\s+/g, ".")}@e2e-bmd.test`, full_name, app_role,
  password_hash: hash, status: "active", commission_rate: 4, created_date: now, updated_date: now, ...extra,
});
const admin = person("Super Admin", "super_admin");
const brokerDxb = person("Broker Dubai", "broker_admin");
const combo = person("Broker Desk", "broker_mt5_desk", { team_location: "bangalore" });
const desk = person("Desk Only", "mt5_desk");
const leadDxb = person("Lead Dubai", "chief_mentor", { team_name: "Team Dubai" });
const leadBlr = person("Lead Blr", "chief_mentor", { team_name: "Banglore Team", team_location: "bangalore" });
const csDxb = person("Cs Dubai", "cs", { up_head_id: String(leadDxb._id), up_head_name: "Lead Dubai" });
const csBlr = person("Cs Blr", "cs", { up_head_id: String(leadBlr._id), up_head_name: "Lead Blr" });
await db.collection("users").insertMany([admin, brokerDxb, combo, desk, leadDxb, leadBlr, csDxb, csBlr] as any[]);
const studentOf = (n: number, cs: any, lead: any, extra: Record<string, unknown> = {}) => ({
  _id: new ObjectId(), student_code: `STU-${9000 + n}`, full_name: `Student ${n}`, email: `s${n}@e2e-bmd.test`, phone: `+9715000090${n}`,
  student_level: "LEVEL_1", status: "ACTIVE", primary_mentor_id: String(cs._id), primary_mentor_name: cs.full_name,
  team_id: String(lead._id), team_name: lead.team_name, onboarded: true, onboarded_at: now, created_date: now, ...extra,
});
const dina = studentOf(1, csDxb, leadDxb);
const vijay = studentOf(2, csBlr, leadBlr);
const newOne = studentOf(3, csBlr, leadBlr); // onboarded, no MT5 yet
await db.collection("students").insertMany([dina, vijay, newOne] as any[]);
await db.collection("mt5_accounts").insertMany([dina, vijay].map((s, i) => ({ _id: new ObjectId(), student_id: String(s._id), mt5_login: `93300${i}`, is_primary: true, platform: "MT5", created_date: now })) as any[]);
// Sales-close bonus credits: never go to finance, so they wait for a broker admin straight away.
const bonus = (s: any) => ({
  _id: new ObjectId(), type: "BONUS", status: "PENDING", bonus_credit: true, student_id: String(s._id), student_name: s.full_name, student_code: s.student_code,
  amount_usd: 500, amount_aed: 1835, amount_original: 500, amount_currency: "USD", mt5_login: s === dina ? "933000" : "933001",
  primary_mentor_id: s.primary_mentor_id, primary_mentor_name: s.primary_mentor_name, requested_at: now, created_date: now, updated_date: now,
});
const bDxb = bonus(dina), bBlr = bonus(vijay);
await db.collection("funding_transactions").insertMany([bDxb, bBlr] as any[]);

const [tAdmin, tDxb, tCombo, tDesk, tCsBlr] = await Promise.all([admin, brokerDxb, combo, desk, csBlr].map((u) => login(u.email)));
check("everyone signs in", [tAdmin, tDxb, tCombo, tDesk, tCsBlr].every(Boolean));

step("Signs in as a broker admin, keeping its own role");
let r = await call("GET", "/api/auth/me", tCombo);
check("me: app_role broker_admin, role_key broker_mt5_desk", r.body?.app_role === "broker_admin" && r.body?.role_key === "broker_mt5_desk", show(r));
const stored: any = await db.collection("users").findOne({ _id: combo._id });
check("the stored role is unchanged", stored?.app_role === "broker_mt5_desk");
r = await call("GET", "/api/auth/me", tDxb);
check("a plain broker admin has no role_key", r.body?.app_role === "broker_admin" && r.body?.role_key === undefined, show(r));

step("Does what a broker admin does — for its own location");
const listed = async (t: string) => ((await fn("getBonusApprovals", t)).body?.pending ?? []).map((x: any) => String(x.id));
const [lCombo, lDxb, lAdmin] = [await listed(tCombo), await listed(tDxb), await listed(tAdmin)];
check("MT5 Approvals: Bangalore's bonus, not Dubai's", lCombo.includes(String(bBlr._id)) && !lCombo.includes(String(bDxb._id)), JSON.stringify(lCombo));
check("the Dubai broker admin: Dubai's, not Bangalore's (Bangalore now has its own)", lDxb.includes(String(bDxb._id)) && !lDxb.includes(String(bBlr._id)), JSON.stringify(lDxb));
check("a Super Admin: both", lAdmin.includes(String(bDxb._id)) && lAdmin.includes(String(bBlr._id)), JSON.stringify(lAdmin));
r = await fn("getNavCounts", tCombo);
check("sidebar count: 1", r.body?.bonus_approvals_pending === 1, show(r));
r = await call("PATCH", `/api/entities/FundingTransaction/${bDxb._id}`, tCombo, { status: "APPROVED", approved_by_name: "Broker Desk", transaction_id: "MB-1" });
check("can't approve a Dubai bonus", r.status === 403, show(r));
r = await call("PATCH", `/api/entities/FundingTransaction/${bBlr._id}`, tCombo, { status: "APPROVED", approved_by_name: "Broker Desk", transaction_id: "MB-2" });
check("approves its Bangalore bonus", r.status === 200 && r.body?.status === "APPROVED", show(r));
r = await fn("getAllUsers", tCombo);
check("reads Personnel's user list, as a broker admin", r.status === 200 && Array.isArray(r.body?.users), show(r));
r = await fn("getBonusApprovals", tDesk);
check("the MT5 Desk role alone can't open MT5 Approvals", r.status === 403, show(r));

step("Found where broker admins are looked up");
process.env.MONGO_URI = uri; process.env.MONGO_DB = dbName;
const { connectDb, closeDb } = await import("../db");
await connectDb();
const { bonusDeciderIds, uncoveredLocations } = await import("../finance/bonusLocation");
const { bonusVerifiers } = await import("../students/bonusVerifyAlerts");
check("Bangalore counts as covered by a broker admin", !(await uncoveredLocations()).includes("bangalore"));
const blrDeciders = await bonusDeciderIds("bangalore");
check("told of a Bangalore bonus: them and the Super Admin, not the Dubai broker admin", blrDeciders.includes(String(combo._id)) && blrDeciders.includes(String(admin._id)) && !blrDeciders.includes(String(brokerDxb._id)), JSON.stringify(blrDeciders));
check("not told of a Dubai one", !(await bonusDeciderIds("dubai")).includes(String(combo._id)));
check("verifies sales-close bonuses like a broker admin", (await bonusVerifiers()).includes(String(combo._id)));
await closeDb();

step("Is on the MT5 Desk");
r = await fn("listMt5Desk", tCsBlr);
const people = (r.body?.people ?? []).map((p: any) => p.id);
check("the CS can book them, and the MT5 Desk person", people.includes(String(combo._id)) && people.includes(String(desk._id)), show(r));
r = await fn("bookMt5Call", tCsBlr, { studentId: String(newOne._id), at: new Date(Date.now() + 60 * 60_000).toISOString(), deskId: String(combo._id) });
const callId = String(r.body?.call?.id ?? r.body?.id ?? "");
check("a CS books a call with them", r.status === 200 && !!callId, show(r));
r = await fn("listMt5Calls", tCombo, { tab: "today" });
check("they see it as the desk — their own calls", r.status === 200 && r.body?.desk === true && (r.body?.calls ?? []).some((c: any) => c.id === callId), show(r));
r = await fn("listMt5Calls", tDesk, { tab: "today" });
check("the other desk person doesn't", r.status === 200 && !(r.body?.calls ?? []).some((c: any) => c.id === callId), show(r));
r = await fn("saveMt5CallOutcome", tCombo, { callId, outcome: "collected", login: "9334455", server: "Live", email: "s3.mt5@e2e-bmd.test" });
check("they collect the account", r.status === 200, show(r));
const kept: any = await db.collection("mt5_accounts").findOne({ student_id: String(newOne._id) });
check("the MT5 login is kept as the student's", kept?.mt5_login === "9334455", JSON.stringify(kept));

await client.close();
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
