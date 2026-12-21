/**
 * Calls with numbers that aren't students' (students/calls.ts, 2026-12-16): kept when one of our staff made or took
 * them, never between extensions or on an extension of nobody / of a Sales account; student calls read as before; the
 * Calls page shows them (not_student) with a "Students only" filter, its access by who took the call; the CS report
 * leaves them out. Scratch database only:
 *   MONGO_URI=mongodb://127.0.0.1:27099 MONGO_DB=calls_ns_e2e bun --no-env-file src/scripts/calls-non-student-e2e.ts
 */
import { MongoClient, ObjectId } from "mongodb";

const uri = process.env.MONGO_URI ?? "", dbName = process.env.MONGO_DB ?? "";
if (!/^mongodb:\/\/127\.0\.0\.1:\d+\/?$/.test(uri) || !/e2e/.test(dbName)) { console.error("Refusing to run"); process.exit(1); }
let pass = 0, fail = 0;
function check(label: string, ok: boolean, detail = "") {
  if (ok) { pass++; console.log(`  \x1b[32m✓\x1b[0m ${label}`); } else { fail++; console.log(`  \x1b[31m✗ ${label}${detail ? ` — ${detail}` : ""}\x1b[0m`); }
}
const client = await new MongoClient(uri).connect();
const db = client.db(dbName);
await db.dropDatabase();

const { parseCall, isStaffExtension, phoneKey, phoneKeys, studentsByPhone } = await import("../students/calls");

// ── reading rows ──
const users = new Map<string, any[]>([
  ["431", [{ _id: "u1", full_name: "Anagha", app_role: "cs" }]],
  ["111", [{ _id: "u9", full_name: "Sales Person", app_role: "sales" }]],
]);
const isStaff = (ext: string) => isStaffExtension(users, ext);
const STUDENT = "971501112233", OTHER = "971509998877";
const studentKeys = new Set([phoneKey(STUDENT)]);
const isStudent = (k: string) => studentKeys.has(k);
let id = 0;
const call = (srcDn: string, srcCid: string, dstDn: string, dstCid: string, answered = true) => [{
  MainCallHistoryId: `h${++id}`, Indent: 1, StartTime: "2026-12-15T10:00:00Z", Answered: answered, TalkingDuration: answered ? "PT1M" : "PT0S",
  RingingDuration: "PT5S", SourceDn: srcDn, SourceCallerId: srcCid, SourceDisplayName: srcDn, DestinationDn: dstDn, DestinationCallerId: dstCid, DestinationDisplayName: dstDn,
}];

const outOther = parseCall(call("431", "431", OTHER, OTHER), isStudent, isStaff);
check("staff calls another number: kept, out, not a student", !!outOther && outOther.not_student && outOther.direction === "out" && outOther.extension === "431" && outOther.number === OTHER, JSON.stringify(outOther));
const inOther = parseCall(call(OTHER, OTHER, "431", "431"), isStudent, isStaff);
check("another number calls staff: kept, in", !!inOther && inOther.not_student && inOther.direction === "in" && inOther.extension === "431");
const missed = parseCall(call(OTHER, OTHER, "431", "431", false), isStudent, isStaff);
check("…missed one too", !!missed && missed.status === "missed");
check("on an extension of nobody: not kept", parseCall(call("499", "499", OTHER, OTHER), isStudent, isStaff) === null);
check("on a Sales account's extension: not kept", parseCall(call("111", "111", OTHER, OTHER), isStudent, isStaff) === null);
check("between two extensions: not kept", parseCall(call("431", "431", "404", "404"), isStudent, isStaff) === null);
check("without isStaff (as before): not kept", parseCall(call("431", "431", OTHER, OTHER), isStudent) === null);
const stu = parseCall(call("499", "499", STUDENT, STUDENT), isStudent, isStaff);
check("a student call on any extension: kept as before, a student", !!stu && !stu.not_student && stu.number_key === phoneKey(STUDENT) && stu.direction === "out");
const stuIn = parseCall(call(STUDENT, STUDENT, "431", "431"), isStudent, isStaff);
check("…incoming student call", !!stuIn && !stuIn.not_student && stuIn.direction === "in");
// Through a trunk, as 3CX really sends them: the outside end has the trunk's DN (10001), its number only as caller ID.
const trunkOut = parseCall(call("431", "431", "10001", OTHER), isStudent, isStaff);
check("staff calls another number through a trunk: kept, out", !!trunkOut && trunkOut.not_student && trunkOut.direction === "out" && trunkOut.extension === "431" && trunkOut.number === OTHER, JSON.stringify(trunkOut));
const trunkIn = parseCall(call("10003", `+${OTHER}`, "431", ""), isStudent, isStaff);
check("another number calls in through a trunk: kept, in", !!trunkIn && trunkIn.not_student && trunkIn.direction === "in" && trunkIn.extension === "431", JSON.stringify(trunkIn));
check("trunk to an extension of nobody: not kept", parseCall(call("10001", OTHER, "499", ""), isStudent, isStaff) === null);
const trunkStu = parseCall(call("431", "431", "10001", STUDENT), isStudent, isStaff);
check("a student through a trunk: still a student", !!trunkStu && !trunkStu.not_student && trunkStu.extension === "431");
check("two numbers in one box: both", ["501112233", "509998877"].every((k) => phoneKeys("+971 50 111 2233 / 971509998877").includes(k)));
check("one number: just it", phoneKeys("+971 50-111-2233").join() === "501112233");

// ── the Calls page ──
const u = (name: string, app_role: string, extra: any = {}) => ({ _id: new ObjectId(), full_name: name, email: `${name.replace(/\W/g, "").toLowerCase()}@e2e.test`, app_role, status: "active", ...extra });
const admin = u("Admin", "super_admin"), cs1 = u("CS One", "cs", { extension: "431" }), cs2 = u("CS Two", "cs", { extension: "427" });
await db.collection("users").insertMany([admin, cs1, cs2] as any[]);
const s1 = { _id: new ObjectId(), full_name: "Stu", student_code: "STU-1", phone: STUDENT, primary_mentor_id: String(cs1._id), status: "ACTIVE" };
await db.collection("students").insertOne(s1 as any);
const at = new Date(Date.now() - 3_600_000).toISOString();
const doc = (key: string, by: any, extra: any) => ({ key, started_at: at, direction: "out", status: "answered", answered: true, talk_seconds: 60, extension: by.extension, user_id: String(by._id), user_name: by.full_name, ...extra });
await db.collection("student_calls").insertMany([
  doc("a", cs1, { student_id: String(s1._id), student_name: "Stu", student_code: "STU-1", number: STUDENT, not_student: false }),
  doc("b", cs1, { student_id: "", student_name: "", student_code: "", number: OTHER, not_student: true }),
  doc("c", cs2, { student_id: "", student_name: "", student_code: "", number: OTHER, not_student: true }),
  doc("d", cs1, { student_id: String(s1._id), student_name: "Stu", student_code: "STU-1", number: STUDENT }), // stored before the change
] as any[]);

const { connectDb, closeDb } = await import("../db");
const { getCalls } = await import("../functions/studentCalls");
await connectDb();
const two = { _id: new ObjectId(), full_name: "Two Numbers", student_code: "STU-2", phone: `0507776655 / ${STUDENT}`, primary_mentor_id: String(cs1._id), status: "ACTIVE" };
await db.collection("students").insertOne(two as any);
const map = await studentsByPhone();
check("a first number in the box finds its student", map.get("507776655")?.student_code === "STU-2");
check("…a number already someone's stays theirs", map.get(phoneKey(STUDENT))?.student_code === "STU-1", map.get(phoneKey(STUDENT))?.student_code);
const as = (x: any): any => ({ id: String(x._id), email: x.email, full_name: x.full_name, app_role: x.app_role });
const list = async (who: any, body: any) => (await (await getCalls(new Request("http://x/", { method: "POST", body: JSON.stringify(body) }), as(who))).json()) as any;
let r = await list(admin, { range: "7" });
check("admin: every call, 4", r.total === 4 && r.calls.length === 4, String(r.total));
check("…the non-student ones marked", r.calls.filter((c: any) => c.not_student).length === 2);
r = await list(admin, { range: "7", studentsOnly: true });
check("Students only: the 2 with the student (old one without the flag too)", r.total === 2 && r.calls.every((c: any) => !c.not_student), String(r.total));
r = await list(cs1, { range: "7" });
check("a CS: only calls they took — 3, incl. their non-student one", r.total === 3 && r.calls.every((c: any) => c.user_id === String(cs1._id)), String(r.total));
r = await list(cs2, { range: "7" });
check("the other CS: only their own non-student call", r.total === 1 && r.calls[0].not_student === true);
await closeDb();

// ── the CS report leaves them out ──
const src = await Bun.file(new URL("../portal/csReport.ts", import.meta.url)).text();
const callsQuery = src.slice(src.indexOf('col("student_calls").find('), src.indexOf('col("student_calls").find(') + 200);
check("CS report reads calls with not_student: { $ne: true }", callsQuery.includes("not_student: { $ne: true }"), callsQuery);

await client.close();
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
