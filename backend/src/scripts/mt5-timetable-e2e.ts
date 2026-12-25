/**
 * The Needs-a-call students on the MT5 Desk's day (students/mt5Timetable.ts), on a scratch database:
 *   - who: needs-a-call students (sales-close bonus given, not raised, course paid) with no MT5 call booked, the longest
 *     waiting first; not one already booked, not one whose bonus was raised, not one held for its payment;
 *   - the timetable: a slot every N minutes from the start, both desk people in turn, the break left free, nobody two
 *     calls at once — a desk person's own booked call keeps its slot theirs; who doesn't fit the day is said;
 *   - booked: normal MT5 calls, one message per desk person; planned again, nothing twice;
 *   - only admins and CS Managers (a CS Manager their own CSs' students); a bad day or time refused.
 * Run: MONGO_URI=mongodb://127.0.0.1:<port> MONGO_DB=commission_mt5_timetable_e2e bun --no-env-file src/scripts/mt5-timetable-e2e.ts
 */
import { ObjectId } from "mongodb";

const uri = process.env.MONGO_URI ?? "", dbName = process.env.MONGO_DB ?? "";
if (!/^mongodb:\/\/127\.0\.0\.1:\d+\/?$/.test(uri) || !/e2e/.test(dbName)) { console.error(`Refusing: ${uri} / ${dbName}`); process.exit(1); }
const { connectDb, db } = await import("../db");
await connectDb();
const d = db();
await d.dropDatabase();
const { planNeedsCallTimetable, bookNeedsCallTimetable } = await import("../students/mt5Timetable");
let pass = 0, fail = 0;
const check = (label: string, ok: boolean, detail = "") => { if (ok) { pass++; console.log(`  ✓ ${label}`); } else { fail++; console.log(`  ✗ ${label}${detail ? ` — ${detail}` : ""}`); } };
const j = (v: unknown) => JSON.stringify(v).slice(0, 500);

const now = new Date().toISOString();
const user = (full_name: string, app_role: string, extra: Record<string, unknown> = {}) => ({ _id: new ObjectId(), full_name, email: `${full_name.toLowerCase().replace(/\W/g, "")}@e2e.test`, app_role, status: "active", created_date: now, ...extra });
const deskA = user("Desk A", "mt5_desk", { created_date: "2026-01-01T00:00:00Z" }), deskB = user("Desk B", "mt5_desk", { created_date: "2026-01-02T00:00:00Z" });
const cs1 = user("CS One", "cs"), cs2 = user("CS Two", "cs"), admin = user("Admin", "super_admin");
await d.collection("users").insertMany([deskA, deskB, cs1, cs2, admin]);

let n = 0;
const fee = (o: Record<string, unknown> = {}) => ({ invoice_id: `inv-${++n}`, invoice_number: `IN-${n}`, course: "MBT", currency: "AED", fee_minor: 1000000, paid_minor: 1000000, balance_minor: 0, status: "paid", bonus_given: true, bonus_minor: 50000, bonus_currency: "USD", ...o });
const student = (name: string, cs: any, days: number, o: Record<string, unknown> = {}) => {
  const at = new Date(Date.now() - days * 86_400_000).toISOString();
  return { _id: new ObjectId(), full_name: name, student_code: `STU-${name}`, primary_mentor_id: String(cs._id), primary_mentor_name: cs.full_name, status: "ACTIVE", created_date: at, course_fees: [fee({ recorded_at: at })], ...o };
};
const students = [
  student("S1", cs1, 30), student("S2", cs1, 20), student("S3", cs2, 10), student("S4", cs1, 5), student("S5", cs2, 2),
];
const booked = student("Booked", cs1, 40);
const raised = student("Raised", cs1, 50);
const held = student("Held", cs1, 60, { course_fees: [fee({ status: "partial", balance_minor: 900000, paid_minor: 100000 })] });
const notOne = student("NotStudent", cs1, 70, { not_student: true });
await d.collection("students").insertMany([...students, booked, raised, held, notOne]);
await d.collection("funding_transactions").insertOne({ type: "BONUS", status: "PENDING", bonus_credit: "sales_close", student_id: String(raised._id), sales_close: { invoice_id: raised.course_fees[0]!.invoice_id }, amount_usd: 500, requested_at: now });
await d.collection("mt5_calls").insertOne({ student_id: String(booked._id), status: "booked", desk_id: String(deskA._id), desk_name: "Desk A", call_at: new Date(Date.now() + 86_400_000).toISOString(), created_date: now });

const day = new Date(Date.now() + 4 * 3_600_000 + 2 * 86_400_000).toISOString().slice(0, 10);   // the day after tomorrow, Dubai
const at = (hhmm: string) => new Date(Date.parse(`${day}T${hhmm}:00.000Z`) - 4 * 3_600_000).toISOString();
// Desk A already has a call at 10:10 that day (another student's).
await d.collection("mt5_calls").insertOne({ student_id: "other", status: "booked", desk_id: String(deskA._id), desk_name: "Desk A", call_at: at("10:10"), created_date: now });
const asAdmin = { id: String(admin._id), email: admin.email, full_name: admin.full_name, app_role: "super_admin" };
const ask = { day, start: "10:00", end: "10:40", minutes: 10, breakFrom: "10:20", breakTo: "10:30" };

const plan = await planNeedsCallTimetable(asAdmin, ask);
const rows = plan.slots.map((s) => [new Date(s.at).toISOString(), s.desk_name, s.student_name]);
check("who: the 5 needs-a-call students in order, longest waiting first — not booked, raised, held or not-a-student ones",
  plan.slots.map((s) => s.student_name).concat(plan.left.map((l) => l.student_name)).join() === "S1,S2,S3,S4,S5", j({ rows, left: plan.left }));
check("10:00: both desk people", rows[0]?.[0] === at("10:00") && rows[0]?.[1] === "Desk A" && rows[1]?.[0] === at("10:00") && rows[1]?.[1] === "Desk B", j(rows));
check("10:10: only Desk B — Desk A has a call then", rows[2]?.[0] === at("10:10") && rows[2]?.[1] === "Desk B" && !rows.some((r) => r[0] === at("10:10") && r[1] === "Desk A"), j(rows));
check("10:20–10:30 left free for the break", !rows.some((r) => r[0] === at("10:20")), j(rows));
check("10:30: both again; then the day is over", rows[3]?.[0] === at("10:30") && rows[4]?.[0] === at("10:30") && rows.length === 5, j(rows));
check("nobody two calls at once", new Set(rows.map((r) => `${r[0]}|${r[1]}`)).size === rows.length);
check("the already-booked student is counted, not planned", plan.already_booked === 1, j(plan.already_booked));
const short = await planNeedsCallTimetable(asAdmin, { ...ask, end: "10:20", breakFrom: undefined, breakTo: undefined });
check("a shorter day: who doesn't fit is said", short.slots.length === 3 && short.left.map((l) => l.student_name).join() === "S4,S5", j({ s: short.slots.length, left: short.left }));

const asCs = { id: String(cs1._id), email: cs1.email, full_name: cs1.full_name, app_role: "cs" };
check("a CS may not", await planNeedsCallTimetable(asCs, ask).then(() => false, (e) => /admins and CS Managers/.test(e.message)));
check("a bad time refused", await planNeedsCallTimetable(asAdmin, { ...ask, end: "09:00" }).then(() => false, (e) => /after the start/.test(e.message)));

const r = await bookNeedsCallTimetable(asAdmin, ask);
const calls = await d.collection("mt5_calls").find({ status: "booked", student_id: { $in: students.map((s) => String(s._id)) } }).toArray();
check("booked: 5 normal MT5 calls, with their desk person and time", r.booked === 5 && calls.length === 5 && calls.every((c: any) => c.note?.includes("Needs a call")), j({ r, calls: calls.map((c: any) => [c.student_name, c.desk_name, c.call_at]) }));
const msgs = await d.collection("notifications").find({ type: "mt5_call_booked" }).toArray();
check("one message per desk person", msgs.length === 2, j(msgs.map((m: any) => [m.user_id ?? m.recipient_id, m.title])));
const again = await planNeedsCallTimetable(asAdmin, ask);
check("planned again: nobody left to book", again.slots.length === 0 && again.already_booked === 6, j({ s: again.slots.length, b: again.already_booked }));

console.log(`\n${pass}/${pass + fail} checks passed`);
await d.dropDatabase();
process.exit(fail ? 1 : 0);
