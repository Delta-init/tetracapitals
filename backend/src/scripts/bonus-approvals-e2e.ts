/**
 * The MT5 Bonus Approvals page's list (functions/bonusApprovals.ts), end to end against the API:
 *   - what is pending for a broker admin: sales-close bonuses, and bonus requests once finance approved them — not
 *     the ones finance still has (only counted), nor deposits; this month's approved and rejected ones;
 *   - each row carries the student's CS, their welcome, the course and where the bonus came from;
 *   - approving and rejecting through the same update the page uses: off pending, onto approved / rejected;
 *   - who may see it: broker admins and Super Admins only; and the sidebar's count, for them alone.
 * Run through ./test-bonus-approvals.sh (throwaway mongod, the API — no .env). Scratch database only.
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
async function call(method: string, path: string, body?: unknown, token?: string): Promise<{ status: number; body: any }> {
  const r = await fetch(`${API}${path}`, {
    method,
    headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  return { status: r.status, body: await r.json().catch(() => ({})) };
}
async function login(email: string): Promise<string> {
  const r = await fetch(`${API}/api/auth/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email, password: "Password123!" }) });
  const token = ((await r.json().catch(() => ({}))) as any).token;
  if (!token) throw new Error(`could not sign in as ${email}: ${r.status}`);
  return token;
}

const client = new MongoClient(uri);
await client.connect();
const db = client.db(dbName);
for (const c of await db.listCollections().toArray()) if (c.name !== "commission_roles") await db.collection(c.name).deleteMany({});

step("Setting up");
const hash = await bcrypt.hash("Password123!", 10);
const now = new Date().toISOString();
const person = (full_name: string, email: string, app_role: string) => ({
  _id: new ObjectId(), email, full_name, app_role, password_hash: hash, commission_rate: 4, status: "active", created_date: now, updated_date: now,
});
const admin = person("Super Admin", "admin@e2e-bonus.test", "super_admin");
const broker = person("Broker Admin", "broker@e2e-bonus.test", "broker_admin");
const financeAdmin = person("Finance Admin", "finance@e2e-bonus.test", "finance_admin");
const cs = person("Cee Ess", "cs@e2e-bonus.test", "junior_mentor");
await db.collection("users").insertMany([admin, broker, financeAdmin, cs] as any[]);
const s1 = { _id: new ObjectId(), student_code: "STU-0001", full_name: "Student One", primary_mentor_id: String(cs._id), primary_mentor_name: cs.full_name, team_name: "Team Asha", status: "ACTIVE", onboarded: true, onboarded_at: now, created_date: now };
const s2 = { _id: new ObjectId(), student_code: "STU-0002", full_name: "Student Two", primary_mentor_id: String(cs._id), primary_mentor_name: cs.full_name, status: "ACTIVE", created_date: now };
await db.collection("students").insertMany([s1, s2] as any[]);
const lastMonth = new Date(Date.now() - 40 * 86_400_000).toISOString();
const tx = (s: any, extra: Record<string, unknown>) => ({
  _id: new ObjectId(), type: "BONUS", status: "PENDING", student_id: String(s._id), student_name: s.full_name, student_code: s.student_code,
  primary_mentor_id: String(cs._id), primary_mentor_name: cs.full_name, amount_currency: "USD", amount_original: 500, amount_usd: 500,
  mt5_login: "7001001", requested_by_name: cs.full_name, requested_at: now, created_date: now, updated_date: now, tags: [], ...extra,
});
const salesClose = tx(s1, { bonus_credit: "sales_close", sales_close: { invoice_id: "inv-1", invoice_number: "IN-0001", course: "COURSE 1 (WITH CREDIT)" } });
const financeApproved = tx(s2, { amount_usd: 1000, finance_approval: { state: "decided", decision: "approved" }, tags: ["Bonus Product"] });
const withFinance = tx(s2, { finance_approval: { state: "sent" } });
const neverWentToFinance = tx(s2, {});
const approvedNow = tx(s1, { status: "APPROVED", approved_at: now, approved_by_name: broker.full_name, transaction_id: "TX-1" });
const rejectedNow = tx(s1, { status: "REJECTED", approved_at: now, approved_by_name: broker.full_name, rejection_reason: "Wrong account" });
const approvedLastMonth = tx(s1, { status: "APPROVED", approved_at: lastMonth });
const deposit = tx(s1, { type: "DEPOSIT" });
await db.collection("funding_transactions").insertMany([salesClose, financeApproved, withFinance, neverWentToFinance, approvedNow, rejectedNow, approvedLastMonth, deposit] as any[]);
const tAdmin = await login(admin.email), tBroker = await login(broker.email), tFinance = await login(financeAdmin.email), tCs = await login(cs.email);
const list = (token: string) => call("POST", "/api/functions/getBonusApprovals", {}, token);
const ids = (rows: any[] | undefined) => (rows ?? []).map((r) => r.id).sort().join(",");

step("Case 1 — what a broker admin is asked to decide");
let r = await list(tBroker);
check("the list answers", r.status === 200, JSON.stringify(r.body).slice(0, 200));
check("pending: the sales-close bonus, the one finance approved, one that never went to finance — and the deposit (MT5 Approvals, 2026-10-12)",
  ids(r.body.pending) === [salesClose, financeApproved, neverWentToFinance, deposit].map((t) => String(t._id)).sort().join(","), ids(r.body.pending));
check("…not the one finance still has — that one is only counted", !r.body.pending.some((t: any) => t.id === String(withFinance._id)) && r.body.counts?.with_finance === 1);
check("…the deposit says so: type DEPOSIT, a request", r.body.pending.find((t: any) => t.id === String(deposit._id))?.type === "DEPOSIT" && r.body.pending.find((t: any) => t.id === String(deposit._id))?.source === "request");
check("…each type counted", r.body.counts?.by_type?.DEPOSIT?.pending === 1 && r.body.counts?.by_type?.BONUS?.pending === 3 && r.body.counts?.by_type?.WITHDRAWAL?.pending === 0, JSON.stringify(r.body.counts?.by_type));
check("this month's approved and rejected; last month's not", ids(r.body.approved) === String(approvedNow._id) && ids(r.body.rejected) === String(rejectedNow._id));
const sc = r.body.pending.find((t: any) => t.id === String(salesClose._id));
check("a row: where it came from, its course, the student's CS and welcome", sc?.source === "sales_close" && sc?.course === "COURSE 1 (WITH CREDIT)"
  && sc?.student?.cs === cs.full_name && sc?.student?.onboarded === true && sc?.student?.team === "Team Asha", JSON.stringify(sc));
check("…a bonus request reads as one", r.body.pending.find((t: any) => t.id === String(financeApproved._id))?.source === "request");
check("counts", r.body.counts?.pending === 4 && r.body.counts?.approved === 1 && r.body.counts?.rejected === 1, JSON.stringify(r.body.counts));

step("Case 1 — deciding, as the page does");
r = await call("PATCH", `/api/entities/FundingTransaction/${salesClose._id}`, { status: "APPROVED", transaction_id: "TX-SC-1", approved_by_name: broker.full_name, approved_at: new Date().toISOString() }, tBroker);
check("the broker admin approves the sales-close bonus", r.status === 200, JSON.stringify(r.body));
r = await call("PATCH", `/api/entities/FundingTransaction/${financeApproved._id}`, { status: "REJECTED", rejection_reason: "Receipt unreadable", approved_by_name: broker.full_name, approved_at: new Date().toISOString() }, tBroker);
check("…and rejects the bonus request", r.status === 200, JSON.stringify(r.body));
r = await list(tBroker);
check("off pending, onto approved and rejected, newest first", !r.body.pending.some((t: any) => t.id === String(salesClose._id))
  && r.body.approved[0]?.id === String(salesClose._id) && r.body.rejected[0]?.id === String(financeApproved._id) && r.body.rejected[0]?.rejection_reason === "Receipt unreadable",
  JSON.stringify({ a: r.body.approved?.map((t: any) => t.id), rj: r.body.rejected?.map((t: any) => t.id) }));
r = await call("PATCH", `/api/entities/FundingTransaction/${withFinance._id}`, { status: "APPROVED" }, tBroker);
check("Case 3 — one finance still has can't be decided here: 409", r.status === 409, `${r.status}`);

step("Case 4 — who may see it");
r = await list(tAdmin);
check("a Super Admin may", r.status === 200 && r.body.counts?.pending === 2, JSON.stringify(r.body.counts));
r = await list(tFinance);
check("a finance admin may not: 403", r.status === 403, `${r.status}`);
r = await list(tCs);
check("a CS may not: 403", r.status === 403);
r = await call("POST", "/api/functions/getBonusApprovals", {});
check("no token: 401", r.status === 401);
r = await call("PATCH", `/api/entities/FundingTransaction/${neverWentToFinance._id}`, { status: "APPROVED" }, tFinance);
check("a finance admin can't decide a bonus either: 403", r.status === 403, `${r.status}`);

step("The sidebar's count");
r = await call("POST", "/api/functions/getNavCounts", {}, tBroker);
check("a broker admin: what waits for them — the bonus and the deposit", r.status === 200 && r.body.bonus_approvals_pending === 2, JSON.stringify(r.body));
r = await call("POST", "/api/functions/getNavCounts", {}, tCs);
check("a CS: none", r.status === 200 && r.body.bonus_approvals_pending === 0);

step("A deposit asked for needs its receipt (2026-10-12)");
{
  const base = { type: "DEPOSIT", status: "PENDING", student_id: String(s1._id), student_name: s1.full_name, amount_usd: 100, amount_original: 100, amount_currency: "USD", mt5_login: "7001009" };
  r = await call("POST", "/api/entities/FundingTransaction", base, tCs);
  check("a deposit with no receipt: refused", r.status === 400 && /receipt/i.test(JSON.stringify(r.body)), JSON.stringify(r.body));
  r = await call("POST", "/api/entities/FundingTransaction", { ...base, payments: [{ method: "Cash", amount: 60, receipt_url: "https://files.test/a.pdf" }, { method: "Card", amount: 40, receipt_url: "" }] }, tCs);
  check("…paid in two, one without its receipt: refused", r.status === 400, `${r.status}`);
  r = await call("POST", "/api/entities/FundingTransaction", { ...base, screenshot_url: "https://files.test/a.pdf" }, tCs);
  check("…with its receipt: taken", r.status === 200 || r.status === 201, `${r.status} ${JSON.stringify(r.body).slice(0, 120)}`);
  r = await call("POST", "/api/entities/FundingTransaction", { ...base, type: "WITHDRAWAL" }, tCs);
  check("a withdrawal without one: still taken", r.status === 200 || r.status === 201, `${r.status} ${JSON.stringify(r.body).slice(0, 120)}`);
  if (r.body?.id) await db.collection("funding_transactions").deleteMany({ student_id: String(s1._id), mt5_login: "7001009" });
  await db.collection("funding_transactions").deleteMany({ mt5_login: "7001009" });
}

step("A date range (2026-10-12)");
r = await call("POST", "/api/functions/getBonusApprovals", { from: "2000-01-01" }, tBroker);
check("from long ago: last month's approved one too", r.body.approved?.some((t: any) => t.id === String(approvedLastMonth._id)), JSON.stringify(r.body.counts));
r = await call("POST", "/api/functions/getBonusApprovals", { from: "2000-01-01", to: "2000-12-31" }, tBroker);
check("a range with nothing decided in it: none, pending ones still listed", r.body.approved?.length === 0 && r.body.rejected?.length === 0 && r.body.pending?.length > 0);

step("Sent back to the CS to correct (2026-10-12)");
await db.collection("students").updateOne({ _id: s1._id }, { $set: { email: "wrong@e2e-bonus.test" } });
r = await list(tBroker);
check("each row shows the student's email", r.body.pending.find((t: any) => t.id === String(deposit._id))?.student?.email === "wrong@e2e-bonus.test");
r = await call("POST", "/api/functions/sendFundingBack", { id: String(deposit._id), fields: ["email", "mt5"], note: "MT5 is under another email" }, tCs);
check("a CS can't send one back: 403", r.status === 403, `${r.status}`);
r = await call("POST", "/api/functions/sendFundingBack", { id: String(deposit._id), fields: [] }, tBroker);
check("nothing said wrong: refused", r.status === 400);
r = await call("POST", "/api/functions/sendFundingBack", { id: String(withFinance._id), fields: ["email"] }, tBroker);
check("one finance still has: refused", r.status === 409, `${r.status}`);
r = await call("POST", "/api/functions/sendFundingBack", { id: String(deposit._id), fields: ["email", "mt5"], note: "MT5 is under another email" }, tBroker);
check("a broker admin sends the deposit back: still PENDING, marked", r.status === 200 && (await db.collection("funding_transactions").findOne({ _id: deposit._id }))?.status === "PENDING", JSON.stringify(r.body));
r = await list(tBroker);
check("…off their list, on Sent back", !r.body.pending.some((t: any) => t.id === String(deposit._id)) && r.body.returned?.[0]?.id === String(deposit._id) && r.body.counts?.returned === 1);
r = await call("POST", "/api/functions/getNavCounts", {}, tBroker);
check("…their count goes down", r.body.bonus_approvals_pending === 1, JSON.stringify(r.body));
r = await call("POST", "/api/functions/getNavCounts", {}, tCs);
check("…the CS's goes up, and they're told", r.body.funding_sent_back === 1 && (await db.collection("notifications").countDocuments({ user_id: String(cs._id), type: "funding_returned" })) === 1, JSON.stringify(r.body));
r = await call("POST", "/api/functions/sendFundingBack", { id: String(deposit._id), fields: ["email"] }, tBroker);
check("sent back twice: refused", r.status === 409);
r = await call("POST", "/api/functions/correctFundingRequest", { id: String(deposit._id), email: "not-an-email", mt5Login: "7002002" }, tCs);
check("a bad email: refused", r.status === 400);
r = await call("POST", "/api/functions/correctFundingRequest", { id: String(deposit._id), email: "right@e2e-bonus.test", mt5Login: "7002002", note: "Fixed both" }, tCs);
const fixed: any = await db.collection("funding_transactions").findOne({ _id: deposit._id });
check("the CS corrects it: the student's email and the request's MT5", r.status === 200 && (await db.collection("students").findOne({ _id: s1._id }))?.email === "right@e2e-bonus.test"
  && fixed.mt5_login === "7002002" && !fixed.returned && fixed.corrected?.by_name === cs.full_name && fixed.corrections?.length === 2, JSON.stringify(r.body));
check("…not sent to finance again", !fixed.finance_approval);
r = await list(tBroker);
check("…straight back on MT5 Approvals, first, marked corrected", r.body.pending[0]?.id === String(deposit._id) && r.body.pending[0]?.corrected?.changed?.length === 2 && r.body.counts?.returned === 0, JSON.stringify(r.body.pending.map((t: any) => t.id)));
check("…the approvers told", (await db.collection("notifications").countDocuments({ user_id: String(broker._id), type: "funding_corrected" })) === 1);
check("…the history has both steps", (await db.collection("student_history").countDocuments({ student_id: String(s1._id), type: "funding_returned" })) === 2);
r = await call("POST", "/api/functions/correctFundingRequest", { id: String(deposit._id), note: "again" }, tCs);
check("correcting one not sent back: refused", r.status === 409);

step("Raised by the MT5 Desk for a CS's student, and sent back");
// The CS's Funding Requests page lists it by the student's CS on the request (frontend MyFundingRequests.jsx).
const byDesk = tx(s2, { bonus_credit: "sales_close", sales_close: { invoice_id: "inv-9", invoice_number: "IN-0009", course: "COURSE 9" }, requested_by_id: "desk-1", requested_by_name: "Desk Person", initiating_mentor_id: "desk-1", initiating_mentor_name: "Desk Person" });
await db.collection("funding_transactions").insertOne(byDesk as any);
const countOf = async () => (await call("POST", "/api/functions/getNavCounts", {}, tCs)).body.funding_sent_back;
const was = await countOf();
r = await call("POST", "/api/functions/sendFundingBack", { id: String(byDesk._id), fields: ["mt5"], note: "Another account" }, tBroker);
check("sent back: counted for the student's CS, and they're told", r.status === 200 && (await countOf()) === was + 1
  && (await db.collection("notifications").countDocuments({ user_id: String(cs._id), type: "funding_returned", title: /Student Two/ })) === 1, JSON.stringify(r.body));
r = await call("GET", "/api/entities/FundingTransaction?limit=100000&skip=0", undefined, tCs);
const seen = (Array.isArray(r.body) ? r.body : r.body.data ?? r.body.items ?? []).find((t: any) => t.id === String(byDesk._id));
check("…it reaches their page, with whose it is and who raised it", seen?.primary_mentor_id === String(cs._id) && !!seen?.returned?.at && seen?.requested_by_name === "Desk Person", String(r.status));
r = await call("POST", "/api/functions/correctFundingRequest", { id: String(byDesk._id), mt5Login: "7009009", note: "Right one" }, tCs);
check("…and the CS may correct it: off their count", r.status === 200 && (await countOf()) === was, JSON.stringify(r.body));

console.log(`\n${pass}/${pass + fail} checks passed`);
await client.close();
process.exit(fail ? 1 : 0);
