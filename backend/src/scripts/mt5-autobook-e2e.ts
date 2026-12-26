/**
 * A new student's MT5 call booked by itself (students/mt5Timetable.ts autoBookMt5), on a scratch database:
 *   - the first free 10-minute slot from 15 minutes on, 10:00–19:00 Dubai: before 10:00 → 10:00; mid-day → the next
 *     slot on the grid; the desk person free first, then the other, then the next slot;
 *   - after hours on a Saturday → Monday 10:00 (Sunday off);
 *   - not booked: a student with an MT5 account, or with a call booked already;
 *   - the desk person and the CS are both told.
 * Run: MONGO_URI=mongodb://127.0.0.1:<port> MONGO_DB=commission_mt5_autobook_e2e bun --no-env-file src/scripts/mt5-autobook-e2e.ts
 */
import { ObjectId } from "mongodb";

const uri = process.env.MONGO_URI ?? "", dbName = process.env.MONGO_DB ?? "";
if (!/^mongodb:\/\/127\.0\.0\.1:\d+\/?$/.test(uri) || !/e2e/.test(dbName)) { console.error(`Refusing: ${uri} / ${dbName}`); process.exit(1); }
const { connectDb, db } = await import("../db");
await connectDb();
const d = db();
await d.dropDatabase();
const { autoBookMt5 } = await import("../students/mt5Timetable");
let pass = 0, fail = 0;
const check = (label: string, ok: boolean, detail = "") => { if (ok) { pass++; console.log(`  ✓ ${label}`); } else { fail++; console.log(`  ✗ ${label}${detail ? ` — ${detail}` : ""}`); } };
const j = (v: unknown) => JSON.stringify(v).slice(0, 400);

const user = (full_name: string, app_role: string, created_date: string) => ({ _id: new ObjectId(), full_name, email: `${full_name.toLowerCase().replace(/\W/g, "")}@example.test`, app_role, status: "active", created_date });
const deskA = user("Desk A", "mt5_desk", "2026-01-01T00:00:00Z"), deskB = user("Desk B", "mt5_desk", "2026-01-02T00:00:00Z"), cs = user("CS One", "cs", "2026-01-03T00:00:00Z");
await d.collection("users").insertMany([deskA, deskB, cs]);
const student = async (name: string) => {
  const _id = new ObjectId();
  await d.collection("students").insertOne({ _id, full_name: name, student_code: `STU-${name}`, phone: 971500000000, primary_mentor_id: String(cs._id), primary_mentor_name: cs.full_name, status: "ACTIVE" });
  return String(_id);
};
// Dubai time on a day — a Monday and a Saturday a couple of weeks ahead, so nothing is in the past.
const dubai = (day: string, hhmm: string) => Date.parse(`${day}T${hhmm}:00.000Z`) - 4 * 3_600_000;
const base = new Date(Date.now() + 14 * 86_400_000);
const monday = new Date(base.getTime() + ((8 - base.getUTCDay()) % 7) * 86_400_000).toISOString().slice(0, 10);
const day = (from: string, n: number) => new Date(Date.parse(`${from}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const saturday = day(monday, 5), nextMonday = day(monday, 7);
const iso = (ms: number) => new Date(ms).toISOString();

const a = await student("A"), b = await student("B"), c = await student("C");
const rA = await autoBookMt5(a, "Sales CRM", dubai(monday, "09:00"));
const rB = await autoBookMt5(b, "Sales CRM", dubai(monday, "09:00"));
const rC = await autoBookMt5(c, "Sales CRM", dubai(monday, "09:00"));
check("before 10:00 → 10:00 with the first desk person", rA.booked?.at === iso(dubai(monday, "10:00")), j(rA));
check("the next one at 10:00 too, with the other desk person", rB.booked?.at === iso(dubai(monday, "10:00")) && rB.booked?.desk !== rA.booked?.desk, j([rA, rB]));
check("both busy at 10:00 → 10:10", rC.booked?.at === iso(dubai(monday, "10:10")), j(rC));

const m = await student("Mid");
const rM = await autoBookMt5(m, "Draw CRM", dubai(monday, "12:03"));
check("12:03 → 12:20 (15 minutes on, on the 10-minute grid)", rM.booked?.at === iso(dubai(monday, "12:20")), j(rM));

const late = await student("Late");
const rL = await autoBookMt5(late, "Remote CRM", dubai(saturday, "18:55"));
check("Saturday 18:55 → Monday 10:00 (Sunday off)", rL.booked?.at === iso(dubai(nextMonday, "10:00")), j(rL));

const withMt5 = await student("HasMt5");
await d.collection("mt5_accounts").insertOne({ student_id: withMt5, mt5_login: "900001" });
const rX = await autoBookMt5(withMt5, "Sales CRM", dubai(monday, "09:00"));
check("a student with an MT5 account: not booked", !rX.booked && rX.skipped === "has an MT5 account", j(rX));
const rAgain = await autoBookMt5(a, "Sales CRM", dubai(monday, "09:00"));
check("a call booked already: not booked again", !rAgain.booked && (await d.collection("mt5_calls").countDocuments({ student_id: a })) === 1, j(rAgain));

const call: any = await d.collection("mt5_calls").findOne({ student_id: a });
check("a normal booked call, the note says it was automatic, the phone as text", call?.status === "booked" && /booked automatically/.test(call?.note) && call?.phone === "971500000000", j(call));
const told = async (id: unknown) => d.collection("notifications").countDocuments({ user_id: String(id), type: "mt5_call_booked" });
check("the desk people are told", (await told(deskA._id)) + (await told(deskB._id)) === 5, j([await told(deskA._id), await told(deskB._id)]));
check("the CS is told of each", (await told(cs._id)) === 5, String(await told(cs._id)));

await d.dropDatabase();
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
