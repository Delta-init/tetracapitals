/**
 * GET /api/v1/service/mt5-desk and /mt5-desk/:userId (portal/mt5Desk.ts) end to end, against a real API process: calls
 * are booked, finished and corrected through the app's own functions, then read back with the portal secret.
 *
 *   Case 1  happy path   each person's booked / MT5 in / sent back / corrected / approvals; the activity, newest first
 *   Case 2  edge         the period; overdue, today, later; a replaced booking; an admin finishing a desk call; somebody
 *                        who left the desk; nobody else listed
 *   Case 3  errors       bad dates, somebody not on the desk, nobody
 *   Case 4  permission   no secret, a wrong one; no phone or MT5 email in any answer
 *
 * Run through ./test-mt5-desk-overview.sh (throwaway mongod, the API — no .env). Scratch database only.
 */
import bcrypt from "bcryptjs";
import { MongoClient, ObjectId } from "mongodb";

const uri = process.env.MONGO_URI ?? "", dbName = process.env.MONGO_DB ?? "";
if (!/^mongodb:\/\/127\.0\.0\.1:\d+\/?$/.test(uri) || !/e2e/.test(dbName)) {
  console.error(`Refusing to run: needs a scratch e2e database on 127.0.0.1, got ${uri} / ${dbName}`);
  process.exit(1);
}
const API = `http://127.0.0.1:${process.env.E2E_API_PORT}`;
let pass = 0, fail = 0;
const check = (label: string, ok: boolean, detail: unknown = "") => {
  if (ok) { pass++; console.log(`  \x1b[32m✓\x1b[0m ${label}`); }
  else { fail++; console.log(`  \x1b[31m✗ ${label} — ${JSON.stringify(detail)?.slice(0, 500)}\x1b[0m`); }
};
const step = (s: string) => console.log(`\n\x1b[1m${s}\x1b[0m`);
const answers: string[] = [];
async function ask(path: string, secret: string | null = process.env.ROOT_ERP_SECRET!): Promise<{ status: number; body: any }> {
  const r = await fetch(`${API}/api/v1/service${path}`, { headers: secret ? { "x-portal-secret": secret } : {} });
  const t = await r.text(); answers.push(t);
  return { status: r.status, body: JSON.parse(t) };
}
const client = new MongoClient(uri);
await client.connect();
const db = client.db(dbName);
for (const c of await db.listCollections().toArray()) if (c.name !== "commission_roles") await db.collection(c.name).deleteMany({});

const hash = await bcrypt.hash("Password123!", 4), now = new Date().toISOString();
const person = (full_name: string, app_role: string, extra: Record<string, unknown> = {}) => ({
  _id: new ObjectId(), email: `${full_name.toLowerCase().replace(/ /g, ".")}@e2e-desk.test`, full_name, app_role, password_hash: hash, status: "active", created_date: now, updated_date: now, ...extra,
});
const admin = person("Super Admin", "super_admin"), cs = person("Cee Ess", "cs"), desk = person("Desk One", "mt5_desk"), combo = person("Broker Desk", "broker_mt5_desk");
const gone = person("Desk Gone", "mt5_desk", { status: "inactive" }), moved = person("Moved On", "cs"), broker = person("Only Broker", "broker_admin");
await db.collection("users").insertMany([admin, cs, desk, combo, gone, moved, broker] as any[]);
const students = [1, 2, 3, 4, 5, 6].map((n) => ({
  _id: new ObjectId(), student_code: `STU-${n}`, full_name: `Student ${n}`, email: `s${n}@e2e-desk.test`, phone: `+97150000000${n}`,
  primary_mentor_id: String(cs._id), primary_mentor_name: cs.full_name, status: "ACTIVE", onboarded: true, onboarded_at: now, created_date: now,
}));
await db.collection("students").insertMany(students as any[]);
const login = async (u: { email: string }) => ((await (await fetch(`${API}/api/auth/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: u.email, password: "Password123!" }) })).json()) as any).token as string;
const [tAdmin, tCs, tDesk, tCombo] = await Promise.all([admin, cs, desk, combo].map(login));
const fn = async (name: string, token: string, body: unknown): Promise<any> => {
  const r = await fetch(`${API}/api/functions/${name}`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify(body) });
  const j: any = await r.json();
  if (r.status !== 200) throw new Error(`${name}: ${r.status} ${JSON.stringify(j)}`);
  return j;
};
const book = async (n: number, who: { _id: ObjectId }, mins: number) =>
  (await fn("bookMt5Call", tCs, { studentId: String(students[n - 1]!._id), at: new Date(Date.now() + mins * 60_000).toISOString(), deskId: String(who._id), note: "after 6" })).call.id as string;
const fee = (id: string, usd: number) => ({ invoice_id: id, invoice_number: id.toUpperCase(), course: "Forex Mastery", currency: "AED", total_minor: 550_000, paid_minor: 550_000, balance_minor: 0, status: "paid", bonus_given: true, bonus_minor: usd * 100, bonus_currency: "USD" });
const daysAgo = (d: number) => new Date(Date.now() - d * 86_400_000).toISOString();

const c1 = await book(1, desk, 1);
await fn("saveMt5CallOutcome", tDesk, { callId: c1, outcome: "collected", login: "81234567", server: "Broker-Live 2", email: "secret.mt5@e2e-desk.test", note: "phone app" });
await db.collection("students").updateOne({ _id: students[0]!._id }, { $set: { course_fees: [fee("inv-a", 500), fee("inv-b", 1000)] } });
await fn("raiseMt5CallBonus", tDesk, { callId: c1, bonus: [{ invoiceId: "inv-a", amount: 500 }] });
await fn("raiseMt5CallBonus", tDesk, { callId: c1, bonus: [{ invoiceId: "inv-b", amount: 300 }] });
await db.collection("funding_transactions").updateOne({ "sales_close.invoice_id": "inv-a" }, { $set: { status: "REJECTED", rejection_reason: "Wrong login" } });
await fn("editMt5CallOutcome", tDesk, { callId: c1, login: "81234568", email: "other.mt5@e2e-desk.test" });
await fn("saveMt5CallOutcome", tDesk, { callId: await book(2, desk, 1), outcome: "no_answer", note: "rang twice" });
await book(3, desk, 5);            // replaced by the next
await book(3, desk, 3 * 1440);     // later
await book(4, desk, -2);           // overdue
await fn("saveMt5CallOutcome", tAdmin, { callId: await book(5, desk, 1), outcome: "not_ready" }); // an admin finished it
await fn("saveMt5CallOutcome", tCombo, { callId: await book(6, combo, 1), outcome: "wrong_number" });
const funding = (extra: Record<string, unknown>) => ({ type: "BONUS", status: "APPROVED", student_id: String(students[0]!._id), student_name: "Student 1", mt5_login: "81234568", amount_usd: 500, approved_by_id: String(combo._id), approved_at: now, ...extra });
await db.collection("funding_transactions").insertMany([
  funding({}), funding({ status: "REJECTED", rejection_reason: "Wrong login" }), funding({ approved_at: daysAgo(40) }), funding({ status: "PENDING" }), funding({ approved_by_id: String(broker._id) }),
  // Raised as a CS, not on the desk; and one raised on the desk before the period.
  funding({ status: "PENDING", approved_by_id: null, bonus_credit: "sales_close", sales_close: { invoice_id: "x1" }, notes: "Sales-close bonus credit", requested_by_id: String(desk._id), requested_at: now }),
  funding({ approved_by_id: null, bonus_credit: "sales_close", sales_close: { invoice_id: "x2" }, notes: "Raised by Desk One on the MT5 Desk.", requested_by_id: String(desk._id), requested_at: daysAgo(40), amount_usd: 100 }),
] as any[]);
await db.collection("credit_requests").insertMany([
  { status: "credited", student_name: "Student 2", amount_usd: 250, decided: { at: now, by_id: String(combo._id) } },
  { status: "credited", funding_tx_id: "x", student_name: "Student 1", amount_usd: 500, decided: { at: now, by_id: String(combo._id) } },
] as any[]);
await db.collection("mt5_calls").insertMany([
  { student_name: "Old", desk_id: String(moved._id), status: "collected", mt5_login: "7000", done_by_id: String(moved._id), done_at: daysAgo(40), created_date: daysAgo(41), call_at: daysAgo(40) },
] as any[]);

step("Case 1 — happy path");
const q = `?from=${daysAgo(1)}&to=${new Date(Date.now() + 60_000).toISOString()}`;
let r = await ask(`/mt5-desk${q}`);
const row = (name: string) => r.body.data.rows.find((x: any) => x.name === name);
let d = row("Desk One");
check("Desk One: 1 MT5 in, 1 sent back (no answer), 1 corrected", r.status === 200 && d.collected === 1 && d.sentBack === 1 && d.done === 2 && d.reasons.no_answer === 1 && d.corrections === 1, d);
d = row("Broker Desk");
check("Broker Desk: their call, 2 approved (the linked request once), 1 rejected", d.broker && d.reasons.wrong_number === 1 && d.approved === 2 && d.rejected === 1, d);
let one = await ask(`/mt5-desk/${desk._id}${q}`);
let a = one.body.data.activity;
check("the activity, newest first: sent back, corrected, the two bonuses, MT5 in", a.map((x: any) => x.kind).join() === "sent_back,corrected,bonus,bonus,collected" && one.body.data.activityTotal === 5, a);
check("bonus requests raised on the desk: 2 for $800, one pending, one rejected — not one raised as a CS, nor an older one", JSON.stringify(d.bonus) === '{"raised":0,"usd":0,"pending":0,"approved":0,"rejected":0}'
  && JSON.stringify(row("Desk One").bonus) === '{"raised":2,"usd":800,"pending":1,"approved":0,"rejected":1}', row("Desk One").bonus);
check("…each with its amount, course and MT5 (a pending one follows the corrected login), what was typed over, and where it stands", a[2].detail === "$300 · Forex Mastery · MT5 81234568" && a[2].note === "Amount typed; $1,000 was promised" && a[2].status === "pending"
  && a[3].detail === "$500 · Forex Mastery · MT5 81234567" && a[3].note === "Wrong login" && a[3].status === "rejected", a);
check("…with what was done", a[0].detail === "No answer" && a[0].note === "rang twice" && a[1].detail === "MT5 login 81234567 → 81234568 · MT5 email" && a[4].detail === "MT5 81234568 · Broker-Live 2" && a[4].cs === "Cee Ess", a);
one = await ask(`/mt5-desk/${combo._id}${q}`);
check("a broker's activity has the approvals and why one was rejected", one.body.data.activity.some((x: any) => x.kind === "rejected" && x.note === "Wrong login" && x.detail === "Bonus $500 · MT5 81234568"), one.body.data.activity);

step("Case 2 — edge");
d = row("Desk One");
check("booked with them 5, not the replaced one; open today 1, overdue 1, later 1", d.booked === 5 && d.openToday === 1 && d.overdue === 1 && d.upcoming === 1, d);
check("a call an admin finished isn't the desk's work", d.reasons.not_ready === 0, d);
check("no admin, CS or plain broker admin listed", r.body.data.rows.map((x: any) => x.name).join() === "Broker Desk,Desk One,Desk Gone,Moved On", r.body.data.rows.map((x: any) => x.name));
check("who left the desk or is switched off: not active", !row("Desk Gone").active && !row("Moved On").active && d.active);
check("before the period: not counted, but still their last activity", row("Moved On").collected === 0 && !!row("Moved On").lastActivityAt, row("Moved On"));
r = await ask("/mt5-desk");
check("all time counts them", row("Moved On").collected === 1 && row("Broker Desk").approved === 3 && row("Desk One").bonus.raised === 3 && row("Desk One").bonus.usd === 900, r.body.data.rows);
r = await ask(`/mt5-desk?to=${daysAgo(30)}`);
check("a period gone by: nothing done in it by Desk One, open calls still as of now", row("Desk One").done === 0 && row("Desk One").overdue === 1 && row("Broker Desk").approved === 1, row("Desk One"));
one = await ask(`/mt5-desk/${desk._id}`);
check("their open calls, soonest first, with who booked", one.body.data.open.length === 2 && one.body.data.open[0].overdue && one.body.data.open[0].bookedBy === "Cee Ess" && !one.body.data.open[1].overdue, one.body.data.open);

step("Case 3 — errors");
check("a bad date, from after to: 400", (await ask("/mt5-desk?from=x")).status === 400 && (await ask(`/mt5-desk?from=${now}&to=${daysAgo(2)}`)).status === 400);
check("a CS, nobody: 404", (await ask(`/mt5-desk/${cs._id}`)).status === 404 && (await ask(`/mt5-desk/${new ObjectId()}`)).status === 404);
check("the CS overview still answers", (await ask("/cs-overview")).status === 200 && (await ask(`/cs-overview/${cs._id}`)).status === 200);

step("Case 4 — permission");
check("no student's phone or MT5 email in any MT5 Desk answer", !answers.some((t) => /97150000000|secret\.mt5|other\.mt5/.test(t)));
check("no secret, a wrong one: 401", (await ask("/mt5-desk", null)).status === 401 && (await ask("/mt5-desk", "nope")).status === 401);

console.log(`\n${pass} passed, ${fail} failed`);
await client.close();
process.exit(fail ? 1 : 0);
