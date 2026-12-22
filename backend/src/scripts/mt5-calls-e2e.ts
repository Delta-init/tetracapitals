/**
 * MT5 calls (students/mt5Calls.ts) end to end, against a real API process:
 *
 *   - the MT5 Desk role is made at startup; the CS's "Needs MT5" lists their onboarded students with no MT5 account;
 *   - the CS books a call with a desk person; booking again replaces it; the desk sees only their own calls;
 *   - "Got the account" keeps the MT5 login as the student's (with server + email), the student leaves Needs MT5;
 *     "No answer" sends it back to the CS; a done call can't be done twice;
 *   - refusals: past time, no desk person, a non-desk person, a bad login, another student's login;
 *   - permission: no token, another CS, the desk booking, the desk on any other function or entity write.
 *   - reminders: 15 minutes before and at the time, each once.
 *
 * Run through ./test-mt5-calls.sh (throwaway mongod, the API — no .env). Refuses anything but a scratch database.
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
type Res = { status: number; body: any };
async function call(method: string, path: string, token: string | null, body?: unknown): Promise<Res> {
  const r = await fetch(`${API}${path}`, {
    method,
    headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  return { status: r.status, body: await r.json().catch(() => ({})) };
}
const fn = (name: string, token: string | null, body: unknown = {}) => call("POST", `/api/functions/${name}`, token, body);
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
const role: any = await db.collection("commission_roles").findOne({ role_key: "mt5_desk" });
check("the MT5 Desk role was made at startup: My MT5 calls only, locked down", role?.name === "MT5 Desk" && role?.data_scope === "closed" && JSON.stringify(role?.page_permissions) === '["Mt5Calls"]', JSON.stringify(role));
const hash = await bcrypt.hash("Password123!", 10);
const now = new Date().toISOString();
const person = (full_name: string, email: string, app_role: string, extra: Record<string, unknown> = {}) => ({
  _id: new ObjectId(), email, full_name, app_role, password_hash: hash, commission_rate: 4, status: "active", created_date: now, updated_date: now, ...extra,
});
const admin = person("Super Admin", "admin@e2e-mt5c.test", "super_admin");
const cs = person("Cee Ess", "cs@e2e-mt5c.test", "cs");
const cs2 = person("Other Cs", "cs2@e2e-mt5c.test", "cs");
const desk = person("Desk One", "desk1@e2e-mt5c.test", "mt5_desk");
const desk2 = person("Desk Two", "desk2@e2e-mt5c.test", "mt5_desk");
const gone = person("Desk Gone", "desk3@e2e-mt5c.test", "mt5_desk", { status: "inactive" });
await db.collection("users").insertMany([admin, cs, cs2, desk, desk2, gone] as any[]);
const daysAgo = (d: number) => new Date(Date.now() - d * 86_400_000).toISOString();
const student = (n: number, extra: Record<string, unknown> = {}) => ({
  _id: new ObjectId(), student_code: `STU-${String(n).padStart(4, "0")}`, full_name: `Student ${n}`, email: `student${n}@e2e-mt5c.test`,
  phone: `+9715000000${n}`, primary_mentor_id: String(cs._id), primary_mentor_name: cs.full_name, status: "ACTIVE",
  onboarded: true, onboarded_at: daysAgo(2), created_date: daysAgo(3), ...extra,
});
const s1 = student(1);                                    // needs MT5
const s2 = student(2);                                    // already has MT5
const s3 = student(3, { onboarded: false, onboarded_at: null }); // not onboarded
const s4 = student(4, { onboarded_at: daysAgo(60) });     // onboarded long ago
const s5 = student(5, { primary_mentor_id: String(cs2._id), primary_mentor_name: cs2.full_name }); // another CS's
const s6 = student(6);                                    // for the send-back path
await db.collection("students").insertMany([s1, s2, s3, s4, s5, s6] as any[]);
await db.collection("mt5_accounts").insertOne({ student_id: String(s2._id), mt5_login: "70000001", is_primary: true, created_date: now } as any);

const [tAdmin, tCs, tCs2, tDesk, tDesk2] = await Promise.all([admin, cs, cs2, desk, desk2].map((u) => login(u.email)));
const inMin = (m: number) => new Date(Date.now() + m * 60_000).toISOString();

step("Case 1 — happy path");
let r = await fn("getMt5Needs", tCs, { days: 30 });
const needIds = (r.body?.students ?? []).map((s: any) => s.id);
check("Needs MT5: the CS's onboarded students without MT5, last 30 days", r.status === 200 && needIds.includes(String(s1._id)) && needIds.includes(String(s6._id)) && needIds.length === 2, JSON.stringify(needIds));
r = await fn("listMt5Desk", tCs);
check("desk picker lists the active desk people only", r.status === 200 && r.body.people.length === 2 && !r.body.people.some((p: any) => p.name === "Desk Gone"), JSON.stringify(r.body));
r = await fn("bookMt5Call", tCs, { studentId: String(s1._id), at: inMin(120), deskId: String(desk._id), note: "after 6" });
const firstId = r.body?.call?.id;
check("CS books a call with Desk One", r.status === 200 && r.body.call.desk_name === "Desk One" && r.body.call.status === "booked" && r.body.call.phone === s1.phone, `${r.status} ${JSON.stringify(r.body)}`);
r = await fn("bookMt5Call", tCs, { studentId: String(s1._id), at: inMin(10), deskId: String(desk._id) });
const callId = r.body?.call?.id;
const replaced: any = await db.collection("mt5_calls").findOne({ _id: new ObjectId(firstId) });
check("booking again replaces the open one", r.status === 200 && replaced?.status === "replaced" && (await db.collection("mt5_calls").countDocuments({ student_id: String(s1._id), status: "booked" })) === 1);
const bell0 = await db.collection("notifications").countDocuments({ user_id: String(desk._id) }).catch(() => -1);
r = await fn("listMt5Calls", tDesk, { tab: "today" });
check("Desk One sees the call today, with the phone", r.status === 200 && r.body.desk === true && r.body.calls.length === 1 && r.body.calls[0].id === callId && r.body.calls[0].phone === s1.phone, JSON.stringify(r.body).slice(0, 300));
r = await fn("listMt5Calls", tDesk2, { tab: "today" });
check("Desk Two doesn't see Desk One's call", r.status === 200 && r.body.calls.length === 0);
r = await fn("saveMt5CallOutcome", tDesk, { callId, outcome: "collected", login: "8123 4567", server: "Broker-Live 2", email: "S1.MT5@e2e-mt5c.test", note: "phone app" });
const acc: any = await db.collection("mt5_accounts").findOne({ student_id: String(s1._id) });
const s1now: any = await db.collection("students").findOne({ _id: s1._id });
check("Got the account: MT5 kept as the student's primary, with server and email", r.status === 200 && r.body.call.status === "collected" && acc?.mt5_login === "81234567" && acc?.is_primary === true && acc?.server === "Broker-Live 2" && acc?.mt5_email === "s1.mt5@e2e-mt5c.test" && acc?.source === "mt5_desk", `${r.status} ${JSON.stringify(r.body)} ${JSON.stringify(acc)}`);
check("…and the student's MT5 email filled in", s1now?.mt5_email === "s1.mt5@e2e-mt5c.test");
r = await fn("getMt5Needs", tCs, { days: 30 });
check("…and the student leaves Needs MT5", !(r.body?.students ?? []).some((s: any) => s.id === String(s1._id)));
r = await fn("getStudentMt5Calls", tCs, { studentId: String(s1._id) });
check("the student page shows the done call", r.status === 200 && r.body.calls[0]?.status === "collected" && r.body.calls[0]?.mt5_login === "81234567");
r = await fn("bookMt5Call", tCs, { studentId: String(s6._id), at: inMin(30), deskId: String(desk2._id) });
const c6 = r.body?.call?.id;
r = await fn("saveMt5CallOutcome", tDesk2, { callId: c6, outcome: "no_answer", note: "rang twice" });
check("No answer: sent back to the CS with why", r.status === 200 && r.body.call.status === "sent_back" && r.body.call.reason === "no_answer");
r = await fn("getMt5Needs", tCs, { days: 30 });
const s6row = (r.body?.students ?? []).find((s: any) => s.id === String(s6._id));
check("…and shows on Needs MT5 as sent back, to book again", s6row?.call?.status === "sent_back" && s6row?.call?.outcome_note === "rang twice");
r = await fn("listMt5Calls", tCs, { tab: "done" });
check("the CS's Booked calls → Done lists both", r.status === 200 && r.body.calls.length === 2 && r.body.counts.collected_today === 1 && r.body.counts.sent_back_today === 1, JSON.stringify(r.body.counts));
const bells = await db.collection("notifications").find({ type: { $in: ["mt5_call_booked", "mt5_call_collected", "mt5_call_sent_back"] } }).toArray().catch(() => []);
check("the bell: desk told of bookings, CS told of the outcomes", bells.some((b: any) => b.type === "mt5_call_booked") && bells.some((b: any) => b.type === "mt5_call_collected") && bells.some((b: any) => b.type === "mt5_call_sent_back"), `${bells.length} bells (before ${bell0})`);

step("Case 2 — edge");
r = await fn("getMt5Needs", tCs, { days: 0 });
check("every onboarded: the one onboarded 60 days ago shows too", (r.body?.students ?? []).some((s: any) => s.id === String(s4._id)));
r = await fn("getMt5Needs", tCs, { days: 7 });
check("not onboarded and already-MT5 students never show", !(r.body?.students ?? []).some((s: any) => [String(s2._id), String(s3._id)].includes(s.id)));
r = await fn("bookMt5Call", tCs, { studentId: String(s4._id), at: new Date(Date.now() - 2 * 60_000).toISOString(), deskId: String(desk._id) });
check("two minutes ago (inside the grace) is still a booking, and shows as overdue", r.status === 200);
r = await fn("listMt5Calls", tDesk, { tab: "today" });
check("…counted overdue for the desk", r.body?.counts?.overdue === 1, JSON.stringify(r.body?.counts));
r = await fn("listMt5Calls", tDesk, { tab: "upcoming" });
check("upcoming is empty for Desk One", r.status === 200 && r.body.calls.length === 0);
r = await fn("getMt5Needs", tCs, { days: 12345 });
check("an odd days value falls back to 30", r.status === 200);

step("Case 3 — errors");
r = await fn("bookMt5Call", tCs, { studentId: String(s6._id), at: daysAgo(1), deskId: String(desk._id) });
check("a time gone by: 400", r.status === 400, `${r.status} ${r.body?.error}`);
r = await fn("bookMt5Call", tCs, { studentId: String(s6._id), at: "soon", deskId: String(desk._id) });
check("not a time: 400", r.status === 400);
r = await fn("bookMt5Call", tCs, { studentId: String(s6._id), at: inMin(60), deskId: String(cs2._id) });
check("someone not on the desk: 400", r.status === 400, r.body?.error);
r = await fn("bookMt5Call", tCs, { studentId: String(s6._id), at: inMin(60), deskId: String(gone._id) });
check("an inactive desk person: 400", r.status === 400);
r = await fn("bookMt5Call", tCs, { studentId: String(new ObjectId()), at: inMin(60), deskId: String(desk._id) });
check("a student who isn't there: 404", r.status === 404);
r = await fn("bookMt5Call", tCs, { studentId: String(s6._id), at: inMin(60), deskId: String(desk._id) });
const c6b = r.body?.call?.id;
r = await fn("saveMt5CallOutcome", tDesk, { callId: c6b, outcome: "collected", login: "12ab", server: "X" });
check("a login that isn't 4–15 digits: 400", r.status === 400, r.body?.error);
r = await fn("saveMt5CallOutcome", tDesk, { callId: c6b, outcome: "collected", login: "123456" });
check("no server: 400", r.status === 400);
r = await fn("saveMt5CallOutcome", tDesk, { callId: c6b, outcome: "collected", login: "70000001", server: "X" });
check("another student's login: 409, nothing kept", r.status === 409 && !(await db.collection("mt5_accounts").findOne({ student_id: String(s6._id) })), r.body?.error);
r = await fn("saveMt5CallOutcome", tDesk, { callId: c6b, outcome: "maybe" });
check("an unknown outcome: 400", r.status === 400);
r = await fn("saveMt5CallOutcome", tDesk, { callId: callId, outcome: "no_answer" });
check("a call already done: 409", r.status === 409);

step("Case 4 — permission");
r = await fn("listMt5Calls", null, {});
check("no token: 401", r.status === 401);
r = await fn("bookMt5Call", tCs2, { studentId: String(s6._id), at: inMin(60), deskId: String(desk._id) });
check("another CS can't book this CS's student: 403", r.status === 403);
r = await fn("getMt5Needs", tCs2, { days: 0 });
check("another CS's Needs MT5 has only their own student", (r.body?.students ?? []).length === 1 && r.body.students[0].id === String(s5._id));
r = await fn("bookMt5Call", tDesk, { studentId: String(s6._id), at: inMin(60), deskId: String(desk._id) });
check("the desk can't book: 403", r.status === 403);
r = await fn("saveMt5CallOutcome", tDesk2, { callId: c6b, outcome: "no_answer" });
check("a call booked with someone else: 403", r.status === 403);
r = await fn("getMt5Needs", tDesk, { days: 0 });
check("the desk's Needs MT5 is empty", r.status === 200 && r.body.students.length === 0);
r = await fn("createReferralRequest", tDesk, {});
check("the desk can't call other functions that change things: 403", r.status === 403);
r = await call("POST", "/api/entities/Student", tDesk, { full_name: "Sneaky", email: "x@e2e-mt5c.test" });
check("the desk can't write students: 403", r.status === 403, String(r.status));
r = await call("GET", "/api/entities/Student?limit=50", tDesk);
check("the desk reads no students", r.status === 200 && Array.isArray(r.body) ? r.body.length === 0 : r.status === 403, `${r.status} ${JSON.stringify(r.body).slice(0, 120)}`);
r = await fn("getStudentMt5Calls", tDesk2, { studentId: String(s1._id) });
check("the student page's calls: the desk sees only their own", r.status === 200 && r.body.calls.length === 0);
r = await fn("saveMt5CallOutcome", tAdmin, { callId: c6b, outcome: "not_ready" });
check("an admin may say how a call went", r.status === 200 && r.body.call.reason === "not_ready");

step("Reminders");
process.env.MONGO_URI = uri; process.env.MONGO_DB = dbName;
const { connectDb } = await import("../db");
await connectDb();
const { mt5CallReminderTick } = await import("../students/mt5Calls");
await db.collection("mt5_calls").deleteMany({ status: "booked" });
r = await fn("bookMt5Call", tCs, { studentId: String(s6._id), at: inMin(12), deskId: String(desk._id) });
const atMs = Date.parse(r.body.call.call_at);
let n = await mt5CallReminderTick(atMs - 12 * 60_000);
check("12 minutes before: one reminder", n === 1);
n = await mt5CallReminderTick(atMs - 11 * 60_000);
check("…not twice", n === 0);
n = await mt5CallReminderTick(atMs + 60_000);
check("at the time: one more", n === 1);
n = await mt5CallReminderTick(atMs + 2 * 60 * 60_000);
check("two hours late: none", n === 0);

step("The bonus request, raised by the MT5 Desk");
const fee = (inv: string, extra: Record<string, unknown> = {}) => ({
  invoice_id: inv, invoice_number: `IN-${inv}`, course: "MARKET BREAK-OUT TRADING PROGRAM", currency: "AED",
  fee_minor: 550_000, paid_minor: 550_000, balance_minor: 0, status: "paid",
  bonus_given: true, bonus_minor: 50_000, bonus_currency: "USD", ...extra,
});
const s7 = student(7, { course_fees: [fee("inv-7")] });                                                                   // paid in full, $500
const s8 = student(8, { course_fees: [fee("inv-8", { paid_minor: 275_000, balance_minor: 275_000, status: "partial", bonus_minor: 100_000 })] }); // part paid, $1,000
const s9 = student(9, { course_fees: [fee("inv-9", { paid_minor: 100_000, balance_minor: 450_000, status: "partial" })] }); // under AED 2,000 paid
const s10 = student(10, { course_fees: [fee("inv-10")] });
await db.collection("students").insertMany([s7, s8, s9, s10] as any[]);
const book = async (s: any) => (await fn("bookMt5Call", tCs, { studentId: String(s._id), at: inMin(20), deskId: String(desk._id) })).body?.call?.id;
const creditsOf = (s: any) => db.collection("funding_transactions").find({ student_id: String(s._id), bonus_credit: "sales_close" }).toArray();

const c7 = await book(s7);
r = await fn("getMt5CallBonus", tDesk, { callId: c7 });
check("the desk sees the bonus finance / the sales CRM sent: $500 to raise", r.status === 200 && r.body.waiting.length === 1 && r.body.waiting[0].promised === 500 && r.body.waiting[0].now === 500 && r.body.waiting[0].currency === "USD" && r.body.waiting[0].half === false, JSON.stringify(r.body));
r = await fn("getMt5CallBonus", tDesk2, { callId: c7 });
check("…not another desk person's call", r.status === 403);
r = await fn("getMt5CallBonus", tCs, { callId: c7 });
check("…and not the CS through here", r.status === 403);
r = await fn("raiseMt5CallBonus", tDesk, { callId: c7, bonus: [{ invoiceId: "inv-7", amount: 500 }] });
check("no bonus before the MT5 account is in", r.status === 409, `${r.status} ${JSON.stringify(r.body)}`);
r = await fn("saveMt5CallOutcome", tDesk, { callId: c7, outcome: "collected", login: "81230007", server: "Broker-Live 2", bonus: [{ invoiceId: "inv-7", amount: 0 }] });
check("an amount of 0 is refused before anything is saved", r.status === 400 && (await db.collection("mt5_calls").findOne({ _id: new ObjectId(c7) }))?.status === "booked", `${r.status} ${JSON.stringify(r.body)}`);
r = await fn("saveMt5CallOutcome", tDesk, { callId: c7, outcome: "collected", login: "81230007", server: "Broker-Live 2", bonus: [{ invoiceId: "inv-7", amount: 500 }] });
let cr: any[] = await creditsOf(s7);
check("Got the account + bonus: one request raised with it", r.status === 200 && r.body.call.status === "collected" && r.body.bonus_raised === 1 && cr.length === 1, `${r.status} ${JSON.stringify(r.body)}`);
check("…the request the CS's Send makes: pending, a credit only, $500 in that MT5, by the desk person", cr[0]?.type === "BONUS" && cr[0]?.status === "PENDING" && cr[0]?.amount_usd === 500 && cr[0]?.mt5_login === "81230007" && cr[0]?.requested_by_name === "Desk One" && cr[0]?.primary_mentor_id === String(cs._id) && !cr[0]?.amount_typed && !cr[0]?.bonus_part && /MT5 Desk/.test(cr[0]?.notes ?? ""), JSON.stringify(cr[0]));
r = await fn("raiseMt5CallBonus", tDesk, { callId: c7, bonus: [{ invoiceId: "inv-7", amount: 500 }] });
check("once per invoice: a second raise is refused", r.status === 409 && (await creditsOf(s7)).length === 1, `${r.status}`);
r = await fn("getSalesBonusToSend", tCs, { studentId: String(s7._id) });
check("…and nothing is left for the CS's Bonus pending badge", r.status === 200 && r.body.bonuses.length === 0);
const bonusBell = await db.collection("notifications").find({ type: "mt5_call_bonus_raised" }).toArray().catch(() => []);
const hist = await db.collection("student_history").findOne({ student_id: String(s7._id), type: "bonus_sent" });
check("the CS is told, and the student's history says the MT5 Desk sent it", bonusBell.length === 1 && /MT5 Desk/.test(String((hist as any)?.text ?? "")), `${bonusBell.length} ${JSON.stringify(hist)}`);

const c8 = await book(s8);
r = await fn("saveMt5CallOutcome", tDesk, { callId: c8, outcome: "collected", login: "81230008", server: "Broker-Live 2" });
check("the account without the bonus: nothing raised", r.status === 200 && r.body.bonus_raised === undefined && (await creditsOf(s8)).length === 0);
r = await fn("listMt5Calls", tDesk, { tab: "done" });
const row8 = r.body.calls.find((c: any) => c.id === c8), row7 = r.body.calls.find((c: any) => c.id === c7);
check("the desk's done list says whose bonus is still to raise", row8?.bonus_to_raise === 1 && row7?.bonus_to_raise === 0, JSON.stringify([row7?.bonus_to_raise, row8?.bonus_to_raise]));
r = await fn("getMt5CallBonus", tDesk, { callId: c8 });
check("part paid: half of the $1,000 now", r.body.waiting?.[0]?.half === true && r.body.waiting[0].now === 500 && r.body.waiting[0].promised === 1000, JSON.stringify(r.body));
r = await fn("raiseMt5CallBonus", tDesk, { callId: c8, bonus: [{ invoiceId: "inv-8", amount: 300 }] });
cr = await creditsOf(s8);
check("the desk types $300: raised as typed, the first half, and it says so", r.status === 200 && r.body.raised === 1 && cr.length === 1 && cr[0].amount_usd === 300 && cr[0].bonus_part === "first_half" && cr[0].amount_typed?.promised === 1000 && cr[0].amount_typed?.own === 500 && cr[0].amount_typed?.by_name === "Desk One" && /Amount typed by Desk One: \$300/.test(cr[0].notes), JSON.stringify(cr[0]));
const { settleSalesBonusHalves } = await import("../functions/studentFollowups");
await db.collection("students").updateOne({ _id: s8._id }, { $set: { "course_fees.0.paid_minor": 550_000, "course_fees.0.balance_minor": 0, "course_fees.0.status": "paid" } });
await settleSalesBonusHalves(await db.collection("students").findOne({ _id: s8._id }));
cr = await creditsOf(s8);
check("paid in full while pending: the typed amount stays as typed", cr.length === 1 && cr[0].amount_usd === 300 && cr[0].bonus_part === "first_half", JSON.stringify(cr.map((c) => [c.amount_usd, c.bonus_part])));
await db.collection("funding_transactions").updateOne({ _id: cr[0]._id }, { $set: { status: "APPROVED" } });
await settleSalesBonusHalves(await db.collection("students").findOne({ _id: s8._id }));
cr = await creditsOf(s8);
const rest = cr.find((c) => c.bonus_part === "rest");
check("once approved: the rest is what is left of the bonus, $700", cr.length === 2 && rest?.amount_usd === 700 && rest?.mt5_login === "81230008", JSON.stringify(cr.map((c) => [c.amount_usd, c.bonus_part])));

const c9 = await book(s9);
r = await fn("getMt5CallBonus", tDesk, { callId: c9 });
check("under AED 2,000 paid: the bonus waits, nothing to raise", r.body.waiting.length === 0 && r.body.held.length === 1, JSON.stringify(r.body));
r = await fn("saveMt5CallOutcome", tDesk, { callId: c9, outcome: "collected", login: "81230009", server: "Broker-Live 2", bonus: [{ invoiceId: "inv-9", amount: 500 }] });
check("…asked anyway: the account is kept, the bonus refused with why", r.status === 200 && r.body.call.status === "collected" && r.body.bonus_raised === 0 && /still owed/.test(r.body.bonus_error ?? "") && (await creditsOf(s9)).length === 0, JSON.stringify(r.body));

const c10 = await book(s10);
await fn("saveMt5CallOutcome", tDesk, { callId: c10, outcome: "collected", login: "81230010", server: "Broker-Live 2" });
r = await fn("raiseMt5CallBonus", tDesk2, { callId: c10, bonus: [{ invoiceId: "inv-10", amount: 500 }] });
check("another desk person can't raise it", r.status === 403);
r = await fn("raiseMt5CallBonus", tDesk, { callId: c10, bonus: [{ invoiceId: "inv-7", amount: 500 }] });
check("another student's invoice is refused", r.status === 409);
r = await fn("raiseMt5CallBonus", tDesk, { callId: c10, bonus: [{ invoiceId: "inv-10", amount: 1_000_000 }] });
check("a slip of a figure is refused", r.status === 400);
r = await fn("raiseMt5CallBonus", tAdmin, { callId: c10, bonus: [{ invoiceId: "inv-10", amount: 750 }] });
cr = await creditsOf(s10);
check("an admin may raise it too — above the bonus, kept as typed", r.status === 200 && cr.length === 1 && cr[0].amount_usd === 750 && cr[0].amount_typed?.promised === 500 && !cr[0].bonus_part, JSON.stringify(cr[0]));
r = await fn("sendSalesBonusCredit", tDesk, { studentId: String(s10._id), mt5Login: "81230010" });
check("the desk still can't use the CS's own Send", r.status === 403);

console.log(`\n${pass} passed, ${fail} failed`);
await client.close();
process.exit(fail ? 1 : 0);
