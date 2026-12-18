/**
 * GET /api/v1/service/meetings-closed (portal/service.ts → functions/meetingsClosed.ts), Root's meetings report
 * (2026-12-04), on made-up people in a throwaway mongod with a stand-in LMS:
 *   - every CS Portal student meeting in the days, one row per student of ours (an outsider's meeting: student null);
 *   - converted as Meetings done says: approved and linked to the meeting; or not linked, naming the meeting's mentor,
 *     after it. A pending linked payment is the meeting's payment but not converted;
 *   - unbooked: course payments in the days naming a "Meeting Conducted By" mentor and no meeting — not one linked to a
 *     meeting (even outside the days), not one marked "no meeting", not one that is a row's payment, not one outside
 *     the days;
 *   - refused without the secret, without days, over 400 days.
 * Run through ./test-meetings-closed-service.sh. Refuses anything but a scratch database on 127.0.0.1.
 */
import { MongoClient, ObjectId } from "mongodb";

const uri = process.env.MONGO_URI ?? "", dbName = process.env.MONGO_DB ?? "";
if (!/^mongodb:\/\/127\.0\.0\.1:\d+\/?$/.test(uri) || !/e2e/.test(dbName)) { console.error(`Refusing: ${uri} / ${dbName}`); process.exit(1); }
const API = `http://127.0.0.1:${process.env.E2E_API_PORT}`;
const SECRET = process.env.ROOT_ERP_SECRET ?? "";
let pass = 0, fail = 0;
const check = (label: string, ok: boolean, detail = "") => { ok ? pass++ : fail++; console.log(`  ${ok ? "\x1b[32m✓" : "\x1b[31m✗"} ${label}\x1b[0m${ok ? "" : ` — ${detail}`}`); };
const show = (v: unknown) => String(JSON.stringify(v)).slice(0, 700);
const step = (s: string) => console.log(`\n\x1b[1m${s}\x1b[0m`);
async function get(path: string, secret: string | null = SECRET) {
  const r = await fetch(`${API}/api/v1/service${path}`, { headers: secret ? { "x-portal-secret": secret } : {} });
  return { status: r.status, body: (await r.json().catch(() => ({}))) as any };
}
const at = (day: string, hh = "10") => new Date(`${day}T${hh}:00:00+04:00`).toISOString();

// The stand-in LMS: CS Portal's student meetings (askOutcome) in November.
const meeting = (id: string, mentor: { name: string; email: string }, day: string, attendees: { name: string; email: string }[], stage: string | null) => ({
  id, title: "Course pitch", category: "course_pitch", startsAt: at(day), endsAt: at(day, "11"), durationMins: 60, inPerson: false, location: "",
  attendees, bookedByEmail: "cee@e2e.test", mentor, status: stage ? "done" : "waiting", cancelledAt: null, cancelReason: "",
  outcome: stage ? { stage, remark: "ok", concern: "price", filledAt: at(day, "12"), filledByName: mentor.name } : null,
});
const ANN = { name: "Mentor Ann", email: "ANN@e2e.test" }, BEN = { name: "Mentor Ben", email: "ben@e2e.test" };
const lms = Bun.serve({
  port: Number(process.env.E2E_LMS_PORT),
  fetch(req) {
    const url = new URL(req.url);
    if (url.pathname.endsWith("/meeting-outcomes/meetings")) {
      return Response.json({ success: true, data: { meetings: [
        meeting("m-sara", ANN, "2026-11-03", [{ name: "Sara", email: "sara@e2e.test" }], "interested"),
        meeting("m-omar", ANN, "2026-11-04", [{ name: "Omar", email: "Omar@E2E.test" }], "interested"),
        meeting("m-lina", BEN, "2026-11-05", [{ name: "Lina", email: "lina@e2e.test" }], "follow_up"),
        meeting("m-out", ANN, "2026-11-06", [{ name: "Walk-in", email: "walkin@elsewhere.test" }], null),
      ] } });
    }
    return Response.json({ success: false, message: "no" }, { status: 404 });
  },
});

const client = await new MongoClient(uri).connect();
const db = client.db(dbName);
for (const c of await db.listCollections().toArray()) await db.collection(c.name).deleteMany({});
const person = (full_name: string, email: string, app_role: string) => ({ _id: new ObjectId(), full_name, email, app_role, status: "active" });
const ann = person("Mentor Ann", "ann@e2e.test", "senior_mentor"), ben = person("Mentor Ben", "ben@e2e.test", "junior_mentor"), cee = person("Cee Cs", "cee@e2e.test", "cs");
await db.collection("users").insertMany([ann, ben, cee] as any[]);
const student = (full_name: string, email: string, code: string) => ({ _id: new ObjectId(), full_name, email, student_code: code, primary_mentor_name: "Cee Cs", primary_mentor_id: String(cee._id), team_name: "Team A" });
const sara = student("Sara Student", "sara@e2e.test", "S1"), omar = student("Omar Student", "omar@e2e.test", "S2"), lina = student("Lina Student", "lina@e2e.test", "S3"), zed = student("Zed Student", "zed@e2e.test", "S4");
await db.collection("students").insertMany([sara, omar, lina, zed] as any[]);
const tx = async (s: any, requested_at: string, extra: Record<string, unknown> = {}) => {
  const _id = new ObjectId();
  await db.collection("funding_transactions").insertOne({ _id, type: "BONUS", status: "APPROVED", student_id: String(s._id), requested_at, approved_at: requested_at, requested_by_name: "Cee Cs",
    course_payment: { product: "MSNR", paid_today_aed: 4000 }, ...extra } as any);
  return String(_id);
};
const tSara = await tx(sara, at("2026-11-07"), { meeting_link: { meeting_id: "m-sara" }, meeting_mentor_id: String(ann._id), meeting_mentor_name: "Mentor Ann" });
const tOmar = await tx(omar, at("2026-11-08"), { meeting_mentor_id: String(ann._id), meeting_mentor_name: "Mentor Ann", course_payment: { product: "DSLP PRO", paid_today_aed: 11000 } });
const tLina = await tx(lina, at("2026-11-09"), { status: "PENDING", approved_at: null, meeting_link: { meeting_id: "m-lina" }, meeting_mentor_id: String(ben._id), meeting_mentor_name: "Mentor Ben" });
const tZed = await tx(zed, at("2026-11-10"), { meeting_mentor_id: String(ben._id), meeting_mentor_name: "Mentor Ben", course_payment: { product: "DGMP", paid_today_aed: 25000 } });
await tx(zed, at("2026-11-11"), { meeting_mentor_none: true, meeting_mentor_name: "" });                                         // "no meeting"
await tx(zed, at("2026-11-12"), { meeting_link: { meeting_id: "m-october" }, meeting_mentor_id: String(ben._id), meeting_mentor_name: "Mentor Ben" }); // a meeting outside the days
await tx(zed, at("2026-12-02"), { meeting_mentor_id: String(ben._id), meeting_mentor_name: "Mentor Ben" });                     // outside the days
await tx(zed, at("2026-11-13"), { meeting_mentor_id: String(ben._id), meeting_mentor_name: "Mentor Ben", status: "REJECTED" });  // rejected
await tx(zed, at("2026-11-14"), { meeting_mentor_id: String(ben._id), meeting_mentor_name: "Mentor Ben", bonus_credit: "course_upgrade" }); // a bonus credit, not a payment

step("November");
const r = await get("/meetings-closed?from=2026-11-01&to=2026-11-30");
check("200", r.status === 200 && r.body.success === true, show(r.body));
const d = r.body.data ?? {};
const row = (id: string) => (d.rows ?? []).find((x: any) => x.meeting_id === id);
check("a row per meeting with a student of ours, and the outsider's with none", (d.rows ?? []).length === 4 && row("m-out")?.student === null, show(d.rows?.map((x: any) => [x.meeting_id, x.student?.code])));
check("Sara: linked and approved = converted, the payment linked", row("m-sara")?.converted === true && row("m-sara")?.payment?.id === tSara && row("m-sara")?.payment?.linked === true && row("m-sara")?.payment?.aed === 4000, show(row("m-sara")));
check("Omar: not linked, names Ann, after the meeting = converted", row("m-omar")?.converted === true && row("m-omar")?.payment?.id === tOmar && row("m-omar")?.payment?.linked === false && row("m-omar")?.payment?.product === "DSLP PRO", show(row("m-omar")));
check("Lina: linked but pending = her payment, not converted", row("m-lina")?.converted === false && row("m-lina")?.payment?.id === tLina && row("m-lina")?.payment?.status === "pending", show(row("m-lina")));
check("the mentor (address in lower case), the booker, the student's CS and team, the stage", row("m-sara")?.mentor?.email === "ann@e2e.test" && row("m-sara")?.booked_by === "cee@e2e.test" && row("m-sara")?.student?.cs === "Cee Cs" && row("m-sara")?.student?.team === "Team A" && row("m-sara")?.stage === "interested", show(row("m-sara")));
check("unbooked: only Zed's DGMP (not 'no meeting', not linked elsewhere, not outside the days, not rejected, not a bonus credit, not a row's payment)", (d.unbooked ?? []).length === 1 && d.unbooked[0].id === tZed, show(d.unbooked));
const u = d.unbooked?.[0];
check("unbooked: the mentor with their address, the student, the money", u?.mentor?.name === "Mentor Ben" && u?.mentor?.email === "ben@e2e.test" && u?.student?.code === "S4" && u?.aed === 25000 && u?.product === "DGMP" && u?.status === "approved" && u?.requested_by === "Cee Cs", show(u));
check("counts", JSON.stringify(d.counts) === JSON.stringify({ meetings: 4, converted: 2, unbooked: 1 }), show(d.counts));

step("Refused");
check("no secret", (await get("/meetings-closed?from=2026-11-01&to=2026-11-30", null)).status === 401);
check("wrong secret", (await get("/meetings-closed?from=2026-11-01&to=2026-11-30", "nope")).status === 401);
check("no days", (await get("/meetings-closed")).status === 400);
check("the wrong way round", (await get("/meetings-closed?from=2026-11-30&to=2026-11-01")).status === 400);
check("over 400 days", (await get("/meetings-closed?from=2025-01-01&to=2026-11-30")).status === 400);

lms.stop(true);
await client.close();
console.log(`\n${pass}/${pass + fail} passed`);
process.exit(fail ? 1 : 0);
