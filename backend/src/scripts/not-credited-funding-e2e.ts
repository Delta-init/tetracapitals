/**
 * A bonus credited from a "Bonus not credited?" request that named no bonus request (functions/creditRequests.ts,
 * students/creditedBonus.ts), end to end against the API: it shows in the student's Funding tab; the sales-close bonus
 * it is — waiting, or not raised yet — is approved with it, never left to be credited again; a later course's bonus,
 * and any other bonus request, are left alone.
 * Run through ./test-not-credited-funding.sh (throwaway mongod, the API — no .env). Scratch database only.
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
const before = new Date(Date.now() - 5 * 86_400_000).toISOString();
const later = new Date(Date.now() + 5 * 86_400_000).toISOString();
const person = (full_name: string, email: string, app_role: string) => ({
  _id: new ObjectId(), email, full_name, app_role, password_hash: hash, commission_rate: 4, status: "active", created_date: now, updated_date: now,
});
const broker = person("Broker Admin", "broker@e2e-nc.test", "broker_admin");
const cs = person("Cee Ess", "cs@e2e-nc.test", "cs");
const other = person("Other Cs", "other@e2e-nc.test", "cs");
await db.collection("users").insertMany([broker, cs, other] as any[]);
await db.collection("commission_roles").deleteMany({ role_key: "cs" });
await db.collection("commission_roles").insertOne({ name: "CS", role_key: "cs", data_scope: "own", active: true, page_permissions: ["Students"] });
const fee = (n: number, usd: number, extra: Record<string, unknown> = {}) => ({
  invoice_id: `inv-${n}`, invoice_number: `IN-000${n}`, course: `COURSE ${n}`, currency: "AED", fee_minor: 225_000, paid_minor: 225_000, balance_minor: 0,
  status: "paid", bonus_given: true, bonus_minor: usd * 100, bonus_currency: "USD", recorded_at: before, ...extra,
});
let n = 0;
const student = async (fees: any[]) => {
  n++;
  const s = { _id: new ObjectId(), student_code: `STU-000${n}`, full_name: `Student ${n}`, email: `s${n}@e2e-nc.test`, primary_mentor_id: String(cs._id), primary_mentor_name: cs.full_name, status: "ACTIVE", course_fees: fees, created_date: before };
  await db.collection("students").insertOne(s as any);
  return { ...s, id: String(s._id), mt5: `70010${10 + n}` };
};
const pending = async (s: any, extra: Record<string, unknown> = {}) => {
  const t = { _id: new ObjectId(), type: "BONUS", status: "PENDING", bonus_credit: "sales_close", sales_close: { invoice_id: "inv-1", invoice_number: "IN-0001", course: "COURSE 1" },
    student_id: s.id, student_name: s.full_name, student_code: s.student_code, primary_mentor_id: String(cs._id), primary_mentor_name: cs.full_name,
    amount_currency: "USD", amount_original: 500, amount_usd: 500, mt5_login: s.mt5, requested_at: now, created_date: now, updated_date: now, tags: [], ...extra };
  await db.collection("funding_transactions").insertOne(t as any);
  return t;
};
const tBroker = await login(broker.email), tCs = await login(cs.email), tOther = await login(other.email);
const f = (name: string, body: unknown, token: string) => call("POST", `/api/functions/${name}`, body, token);
const credit = async (s: any, amount: number, action = "credited", txn = "MB-1") => {
  const a = await f("raiseCreditRequest", { studentId: s.id, mt5Login: s.mt5, amount, currency: "USD", note: "please add" }, tCs);
  return f("decideCreditRequest", { id: a.body.id, action, transactionId: txn, note: "credited last week" }, tBroker);
};
const txs = (s: any) => db.collection("funding_transactions").find({ student_id: s.id }).toArray() as Promise<any[]>;
const rows = async (s: any, token = tCs) => (await f("getStudentCreditedBonuses", { studentId: s.id }, token));

step("No bonus on record: the credit is a row in Funding");
const a = await student([]);
let r = await credit(a, 500, "credited", "MB-10");
check("credited", r.status === 200 && !r.body.linked, JSON.stringify(r.body));
r = await rows(a);
check("shown approved, with its amount, MT5 and transaction", r.body.rows?.length === 1 && r.body.rows[0].status === "APPROVED" && r.body.rows[0].amount_usd === 500 && r.body.rows[0].mt5_login === a.mt5 && r.body.rows[0].transaction_id === "MB-10", JSON.stringify(r.body));
check("no funding request is made up", (await txs(a)).length === 0);
check("a CS who sees only their own students doesn't see it", (await rows(a, tOther)).status === 403);

step("Its sales-close bonus is waiting: approved with it");
const b = await student([fee(1, 500)]);
await pending(b);
r = await credit(b, 500, "credited", "MB-20");
let t = await txs(b);
check("the waiting request is approved, with the transaction", r.body.linked === "approved" && t.length === 1 && t[0].status === "APPROVED" && t[0].transaction_id === "MB-20", JSON.stringify([r.body, t]));
check("one row in Funding, not two", (await rows(b)).body.rows?.length === 0);
r = await f("getBonusApprovals", {}, tBroker);
check("nothing left to credit again", r.status === 200 && Array.isArray(r.body.pending) && !r.body.pending.some((x: any) => x.student_id === b.id), String(r.status));

step("Not raised yet: on record as credited");
const c = await student([fee(1, 500)]);
r = await credit(c, 500, "credited", "MB-30");
t = await txs(c);
check("the promised bonus is there, approved, its invoice's", r.body.linked === "approved" && t.length === 1 && t[0].status === "APPROVED" && t[0].sales_close?.invoice_id === "inv-1" && t[0].transaction_id === "MB-30", JSON.stringify([r.body, t]));
check("…raised by the CS who asked", t[0]?.requested_by_name === cs.full_name);
r = await f("sendSalesBonusCredit", { studentId: c.id, mt5Login: c.mt5, receipts: {} }, tCs);
check("raising it again: refused", r.status === 409 && (await txs(c)).length === 1, JSON.stringify(r.body));

step("The course owed when it was credited; paid later");
const d = await student([fee(1, 500, { paid_minor: 50_000, balance_minor: 175_000, status: "partial" })]);
r = await credit(d, 500, "credited", "MB-40");
check("held: nothing raised, a row in Funding", (await txs(d)).length === 0 && (await rows(d)).body.rows?.length === 1);
await db.collection("students").updateOne({ _id: d._id }, { $set: { course_fees: [fee(1, 500, { receipt_url: "https://example.test/r.png" })] } });
r = await f("sendSalesBonusCredit", { studentId: d.id, mt5Login: d.mt5 }, tCs);
t = await txs(d);
check("raised after the full payment: approved at once, as credited already", t.length === 1 && t[0].status === "APPROVED" && !!t[0].already_credited && t[0].transaction_id === "MB-40", JSON.stringify([r.body, t]));
check("…and once in Funding", (await rows(d)).body.rows?.length === 0);

step("What it leaves alone");
const e = await student([]);
await credit(e, 500, "credited", "MB-50");
await db.collection("students").updateOne({ _id: e._id }, { $set: { course_fees: [fee(1, 500, { recorded_at: later, receipt_url: "https://example.test/r.png" })] } });
await f("sendSalesBonusCredit", { studentId: e.id, mt5Login: e.mt5 }, tCs);
t = await txs(e);
check("a course sold after the credit: its bonus waits as usual", t.length === 1 && t[0].status === "PENDING", JSON.stringify(t));
const g = await student([fee(1, 500)]);
await pending(g, { amount_usd: 1000, amount_original: 1000 });
await credit(g, 500);
check("another amount: still waiting", (await txs(g))[0].status === "PENDING");
const h = await student([]);
await pending(h, { bonus_credit: "", sales_close: null, finance_approval: { state: "decided", decision: "approved" } });
await credit(h, 500);
check("a CS's own bonus request (commission on it): still waiting", (await txs(h))[0].status === "PENDING");
const i = await student([fee(1, 500)]);
await pending(i);
r = await f("raiseCreditRequest", { studentId: i.id, mt5Login: i.mt5, amount: 500, currency: "USD", note: "please add" }, tCs);
await f("decideCreditRequest", { id: r.body.id, action: "rejected", reason: "not due" }, tBroker);
check("turned down: the bonus request is untouched, nothing in Funding", (await txs(i))[0].status === "PENDING" && (await rows(i)).body.rows?.length === 0);
const j = await student([fee(1, 500), fee(2, 500)]);
await pending(j); await pending(j, { sales_close: { invoice_id: "inv-2", invoice_number: "IN-0002", course: "COURSE 2" } });
await credit(j, 500);
check("two of that amount waiting on the same MT5: neither is guessed", (await txs(j)).every((x) => x.status === "PENDING"));

console.log(`\n${pass}/${pass + fail} checks passed`);
await client.close();
process.exit(fail ? 1 : 0);
