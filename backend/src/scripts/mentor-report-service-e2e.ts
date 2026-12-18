/**
 * GET /api/v1/service/mentor-report and /mentor-reviews (portal/service.ts → functions/mentorReport.ts and
 * instructorReviews.ts) — Root's Reports → Mentors tab (2026-10-24) — end to end:
 *
 *   Case 1  happy path   every mentor, as a Super Admin sees them: the LMS's figures day by day, matched by address,
 *                        an LMS-only instructor too, and the commission credited in the dates (pool shares included)
 *   Case 2  reviews      one mentor's reviews, the dates and page handed to the LMS
 *   Case 3  errors       bad dates, no instructor, the LMS down (commission still shows), the LMS refusing reviews
 *   Case 4  permission   no secret, a wrong one
 *   Case 5  one office   ?location=: that location's mentors only — report, details and reviews — and said back
 *
 * Run through ./test-mentor-report-service.sh (throwaway mongod, the API, a fake LMS — no .env). Scratch database only.
 */
import { MongoClient, ObjectId } from "mongodb";

const uri = process.env.MONGO_URI ?? "", dbName = process.env.MONGO_DB ?? "";
if (!/^mongodb:\/\/127\.0\.0\.1:\d+\/?$/.test(uri) || !/e2e/.test(dbName)) { console.error(`Refusing: ${uri} / ${dbName}`); process.exit(1); }
const API = `http://127.0.0.1:${process.env.E2E_API_PORT}`;
const SECRET = process.env.ROOT_ERP_SECRET ?? "", LMS_SECRET = process.env.LMS_SERVICE_SECRET ?? "";

let pass = 0, fail = 0;
const check = (label: string, ok: boolean, detail = "") => { ok ? pass++ : fail++; console.log(`  ${ok ? "\x1b[32m✓" : "\x1b[31m✗"} ${label}\x1b[0m${ok ? "" : ` — ${detail}`}`); };
const same = (label: string, got: unknown, want: unknown) => check(label, JSON.stringify(got) === JSON.stringify(want), `got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);
const step = (s: string) => console.log(`\n\x1b[1m${s}\x1b[0m`);
async function get(path: string, secret: string | null = SECRET) {
  const r = await fetch(`${API}/api/v1/service${path}`, { headers: secret ? { "x-portal-secret": secret } : {} });
  return { status: r.status, body: (await r.json().catch(() => ({}))) as any };
}

const FROM = "2026-10-20", TO = "2026-10-22";
const P = `?from=${FROM}&to=${TO}`;
const at = (day: string, hh = "10") => new Date(`${day}T${hh}:00:00+04:00`).toISOString();

const client = new MongoClient(uri);
await client.connect();
const db = client.db(dbName);
await db.dropDatabase();

const person = (full_name: string, email: string, app_role: string, extra: Record<string, unknown> = {}) =>
  ({ _id: new ObjectId(), email, full_name, app_role, status: "active", ...extra });
const chief = person("Chief Ann", "ann@e2e.test", "chief_mentor");
const junior = person("Junior Ben", "Ben@E2E.test", "junior_mentor");
const gone = person("Gone Gil", "gil@e2e.test", "senior_mentor", { status: "inactive" });
const cs = person("Cee Cs", "cee@e2e.test", "cs");
// A Bangalore team (2026-12-16): its chief's team_location, and a junior under her. Ann's team has none set: Dubai.
const bea = person("Chief Bea", "bea@e2e.test", "chief_mentor", { team_location: "bangalore", team_name: "Bangalore Team" });
const bo = person("Junior Bo", "bo@e2e.test", "junior_mentor", { up_head_id: String(bea._id) });
await db.collection("users").insertMany([chief, junior, gone, cs] as any[]);
const id = (u: any) => String(u._id);
await db.collection("commission_credits").insertMany([
  // A meeting mentor's own (the 2%, 2026-11-09): counted apart for Root's mentor KPIs too.
  { recipient_id: id(chief), commission_usd: 40, requested_at: at("2026-10-21"), position: "Meeting mentor" },
  { recipient_id: id(chief), commission_usd: 12.5, requested_at: at("2026-10-21", "23") },  // 23:00 Dubai: still the 21st
  { recipient_id: id(junior), commission_usd: 7, created_date: at("2026-10-22"), requested_at: null }, // a pool share, no request date
  { recipient_id: id(chief), commission_usd: 100, requested_at: at("2026-10-19") },           // before the dates
  { recipient_id: id(cs), commission_usd: 99, requested_at: at("2026-10-21") },               // not a mentor
] as any[]);

/* Ann's CS Portal meetings (2026-11-09, Root's mentor KPIs): Sara paid through a course payment linked to the meeting
   and approved (AED 4,000); Omar's link is still pending; a cancelled meeting with Lina counts for nothing. */
const sara = { _id: new ObjectId(), full_name: "Sara Student", email: "sara@e2e.test", student_code: "S1" };
const omar = { _id: new ObjectId(), full_name: "Omar Student", email: "omar@e2e.test", student_code: "S2" };
const lina = { _id: new ObjectId(), full_name: "Lina Student", email: "lina@e2e.test", student_code: "S3" };
await db.collection("students").insertMany([sara, omar, lina] as any[]);
await db.collection("funding_transactions").insertMany([
  { type: "BONUS", status: "APPROVED", student_id: String(sara._id), course_payment: { product: "DWT", paid_today_aed: 4000 }, meeting_link: { meeting_id: "m1" }, approved_at: at("2026-10-21", "15"), requested_at: at("2026-10-21", "12") },
  { type: "BONUS", status: "PENDING", student_id: String(omar._id), course_payment: { product: "MBT", paid_today_aed: 2250 }, meeting_link: { meeting_id: "m2" }, requested_at: at("2026-10-21", "16") },
] as any[]);
const meeting = (id: string, day: string, who: any, status: string) => ({
  id, startsAt: at(day), endsAt: at(day, "11"), title: "Course pitch", category: "course_pitch", status,
  mentor: { name: "Ann (LMS)", email: "ann@e2e.test" }, attendees: [{ name: who.full_name, email: who.email }], bookedByEmail: "cee@e2e.test",
  outcome: status === "done" ? { stage: "interested", filledAt: at(day, "12") } : null,
});

/* The LMS: the mentors' report (Ann on two days, an instructor who isn't in the portal) and Ann's reviews. */
const ANN_LMS = "a".repeat(24), BEA_LMS = "e".repeat(24);
let lmsDown = false, withBea = false, leaky = false;
const asked: string[] = [];
const lms = Bun.serve({
  port: Number(process.env.E2E_FAKE_LMS_PORT),
  fetch(req) {
    const url = new URL(req.url);
    asked.push(url.pathname + url.search);
    if (req.headers.get("x-portal-secret") !== LMS_SECRET) return Response.json({ success: false, message: "Bad secret" }, { status: 401 });
    if (lmsDown) return Response.json({ success: false, message: "The LMS is having a moment" }, { status: 503 });
    if (url.pathname === "/api/v1/service/mentor-report") {
      const only = url.searchParams.get("emails")?.split(",") ?? null;
      const cut = (list: any[]) => (only ? list.filter((m) => only.includes(String(m.email).toLowerCase())) : list);
      return Response.json({ success: true, data: { mentors: cut([
        { instructorId: ANN_LMS, email: "ANN@e2e.test", name: "Ann (LMS)",
          total: { classes: 3, held: 2, classesCancelled: 1, bookings: 9, bookingsCancelled: 1, attended: 7, missed: 1, meetings: 2, meetingsCancelled: 1, reviews: 2, lowRatings: 1, avgRating: 3.5, ratingCounts: { 5: 1, 2: 1 } },
          days: [{ day: "2026-10-22", classes: 1, held: 1, bookings: 4 }, { day: "2026-10-20", classes: 2, held: 1, classesCancelled: 1, bookings: 5 }] },
        { instructorId: "b".repeat(24), email: "lms-only@e2e.test", name: "Only LMS", total: { classes: 1, held: 1, bookings: 2 }, days: [{ day: "2026-10-21", classes: 1, held: 1, bookings: 2 }] },
        ...(withBea ? [{ instructorId: BEA_LMS, email: "bea@e2e.test", name: "Bea (LMS)", total: { classes: 4, held: 4, bookings: 6 }, days: [{ day: "2026-10-21", classes: 4, held: 4, bookings: 6 }] }] : []),
        // An LMS that does not cut by address would send this one whatever was asked.
        ...(leaky ? [{ instructorId: "f".repeat(24), email: "leak@e2e.test", name: "Leaked", total: { classes: 9, held: 9 }, days: [] }] : []),
      ]).concat(leaky && only ? [{ instructorId: ANN_LMS, email: "ann@e2e.test", name: "Ann (LMS)", total: { classes: 3, held: 2 }, days: [] }] : []), students: { booked: 5, attended: 4 } } });
    }
    if (url.pathname === "/api/v1/service/meeting-outcomes/meetings") {
      return Response.json({ success: true, data: { meetings: [meeting("m1", "2026-10-21", sara, "done"), meeting("m2", "2026-10-21", omar, "waiting"), meeting("m3", "2026-10-22", lina, "cancelled")] } });
    }
    if (url.pathname === "/api/v1/service/mentor-report/details") {
      return Response.json({ success: true, data: { kind: url.searchParams.get("kind"), total: 1, rows: [{ id: "c1", title: "Gold", mentor: "Ann (LMS)", booked: 3 }] } });
    }
    if (url.pathname === `/api/v1/service/instructor-reviews/${ANN_LMS}` || url.pathname === `/api/v1/service/instructor-reviews/${BEA_LMS}`) {
      return Response.json({ success: true, data: { reviews: [{ _id: "r1", rating: 5, comment: "Great", studentId: { name: "Sara" }, liveClassId: { title: "Gold" }, createdAt: at("2026-10-21") }],
        total: 1, page: Number(url.searchParams.get("page")), perPage: 50 } });
    }
    return Response.json({ success: false, message: "Route GET " + url.pathname + " not found" }, { status: 404 });
  },
});

step("Case 4 — permission");
same("no secret: 401", (await get(`/mentor-report${P}`, null)).status, 401);
same("a wrong secret: 401", (await get(`/mentor-report${P}`, "nope")).status, 401);
same("…and for reviews", (await get(`/mentor-reviews?instructorId=${ANN_LMS}`, "nope")).status, 401);

step("Case 1 — every mentor");
let r = await get(`/mentor-report${P}`);
const d = r.body?.data ?? {};
const row = (email: string) => (d.mentors ?? []).find((m: any) => String(m.email).toLowerCase() === email);
check("answers, everyone (as a Super Admin), the LMS available", r.status === 200 && d.everyone === true && d.lms?.available === true && d.from === FROM && d.to === TO, JSON.stringify(r.body).slice(0, 300));
same("the mentors: Ann, Ben and the LMS-only instructor — not Gil (inactive), not the CS", (d.mentors ?? []).map((m: any) => m.name).sort(), ["Chief Ann", "Junior Ben", "Only LMS"]);
const ann = row("ann@e2e.test");
check("Ann matched to the LMS by address (case aside), its figures and id", ann?.in_lms === true && ann?.lms_id === ANN_LMS && ann?.total?.held === 2 && ann?.total?.bookings === 9 && ann?.total?.avgRating === 3.5, JSON.stringify(ann));
same("Ann's commission in the dates: 40 + 12.50 (not the 19th's 100)", ann?.total?.commission_usd, 52.5);
same("…on her days: the 22nd and 20th from the LMS, the 21st from the commission", (ann?.days ?? []).map((x: any) => [x.day, x.held, x.commission_usd]), [["2026-10-22", 1, 0], ["2026-10-21", 0, 52.5], ["2026-10-20", 1, 0]]);
const ben = row("ben@e2e.test");
check("Ben: no LMS activity, a pool share of 7 on the 22nd", ben?.in_lms === false && ben?.total?.commission_usd === 7 && ben?.days?.[0]?.day === "2026-10-22", JSON.stringify(ben));
check("the LMS-only instructor is there, without commission", row("lms-only@e2e.test")?.in_lms === true && row("lms-only@e2e.test")?.total?.commission_usd === 0);
check("the LMS was asked for everyone (no address list), with the dates", asked.some((a) => a === `/api/v1/service/mentor-report?from=${FROM}&to=${TO}`), asked.join(" | "));
check("most classes held first", d.mentors?.[0]?.name === "Chief Ann");
check("Root's mentor KPIs: Ann met 2 students (the cancelled meeting aside), 1 paid through a linked, approved payment — AED 4,000",
  ann?.total?.meetingStudents === 2 && ann?.total?.paidMeetingStudents === 1 && ann?.total?.verifiedCollectionsAed === 4000, JSON.stringify(ann?.total));
check("…and her own meeting-mentor commission apart: 40 of the 52.50", ann?.total?.meetingMentorCommissionUsd === 40 && ann?.total?.commission_usd === 52.5, JSON.stringify(ann?.total));
check("…Ben met nobody: 0, not missing", ben?.total?.meetingStudents === 0 && ben?.total?.verifiedCollectionsAed === 0, JSON.stringify(ben?.total));

step("Case 2 — a mentor's reviews");
r = await get(`/mentor-reviews?instructorId=${ANN_LMS}&from=${FROM}&to=${TO}&page=2`);
check("her reviews, as the LMS gave them", r.status === 200 && r.body?.data?.reviews?.[0]?.comment === "Great" && r.body?.data?.total === 1, JSON.stringify(r.body).slice(0, 300));
check("…the LMS asked for page 2, 50 a page, in the dates", asked.some((a) => a.startsWith(`/api/v1/service/instructor-reviews/${ANN_LMS}?`) && a.includes("page=2") && a.includes("per_page=50") && a.includes(`from=${FROM}`) && a.includes(`to=${TO}`)), asked.join(" | "));

step("Case 3 — errors");
same("dates missing: 400", (await get(`/mentor-report?from=${FROM}`)).status, 400);
same("dates upside down: 400", (await get(`/mentor-report?from=${TO}&to=${FROM}`)).status, 400);
same("not a date: 400", (await get(`/mentor-report?from=20-10-2026&to=${TO}`)).status, 400);

// What is behind each number (2026-10-27).
check("the report carries the team's different students, as the LMS counted them", d.students?.booked === 5 && d.students?.attended === 4, JSON.stringify(d.students));
r = await get(`/mentor-report/details?kind=classes&from=${FROM}&to=${TO}`);
check("details: the LMS's rows for the kind", r.status === 200 && r.body?.data?.kind === "classes" && r.body.data.rows?.[0]?.title === "Gold" && r.body.data.total === 1, JSON.stringify(r.body).slice(0, 300));
check("…the LMS asked for that kind and the dates, everyone (no address list)", asked.some((a) => a === `/api/v1/service/mentor-report/details?kind=classes&from=${FROM}&to=${TO}`), asked.slice(-3).join(" | "));
r = await get(`/mentor-report/details?kind=missed&from=${FROM}&to=${TO}&mentorId=${id(chief)}`);
check("one mentor by their portal id: the LMS asked by their address", r.status === 200 && asked.some((a) => a.startsWith("/api/v1/service/mentor-report/details?kind=missed") && a.includes("emails=ann%40e2e.test")), asked.slice(-2).join(" | "));
r = await get(`/mentor-report/details?kind=bookings&from=${FROM}&to=${TO}&mentorId=${ANN_LMS}&programId=${"c".repeat(24)}`);
check("…by their LMS id, one Program: both handed on", asked.some((a) => a.includes("kind=bookings") && a.includes(`instructorId=${ANN_LMS}`) && a.includes(`programId=${"c".repeat(24)}`)), asked.slice(-2).join(" | "));
r = await get(`/mentor-report/details?kind=commission&from=${FROM}&to=${TO}`);
const usdOf = (x: any) => (x?.body?.data?.rows ?? []).map((c: any) => c.usd).sort((a: number, b: number) => a - b).join();
check("commission: each credit in the dates — Ann's 12.5 and 40, Ben's pool share 7; not before, not the CS's", r.status === 200 && usdOf(r) === "7,12.5,40", JSON.stringify(r.body).slice(0, 300));
check("…each with whose it is", (r.body?.data?.rows ?? []).some((c: any) => c.mentor === "Junior Ben" && c.usd === 7));
r = await get(`/mentor-report/details?kind=commission&from=${FROM}&to=${TO}&mentorId=${id(chief)}`);
check("commission, Ann's only: 12.5 and 40", usdOf(r) === "12.5,40", JSON.stringify(r.body).slice(0, 300));
same("details: a kind that isn't one: 400", (await get(`/mentor-report/details?kind=everything&from=${FROM}&to=${TO}`)).status, 400);
same("details: a bad mentor id: 400", (await get(`/mentor-report/details?kind=classes&from=${FROM}&to=${TO}&mentorId=nope`)).status, 400);
same("details: no dates: 400", (await get(`/mentor-report/details?kind=classes`)).status, 400);
same("details: no secret: 401", (await get(`/mentor-report/details?kind=classes&from=${FROM}&to=${TO}`, null)).status, 401);
same("reviews without an instructor: 400", (await get(`/mentor-reviews`)).status, 400);
step("Case 5 — one office's mentors (?location)");
check("nobody asked for: the answer names no location", d.location === null);
await db.collection("users").insertMany([bea, bo] as any[]);
await db.collection("commission_credits").insertOne({ recipient_id: id(bo), commission_usd: 9, requested_at: at("2026-10-21") } as any);
withBea = true;
await new Promise((ok) => setTimeout(ok, 16_000)); // the teams are kept for 15 seconds
r = await get(`/mentor-report${P}&location=bangalore`);
const bl = r.body?.data ?? {};
check("Bangalore: said back, and not everyone", r.status === 200 && bl.location === "bangalore" && bl.everyone === false, JSON.stringify(r.body).slice(0, 300));
same("…its mentors only: Bea and Bo — not Ann, Ben or the LMS-only instructor", (bl.mentors ?? []).map((m: any) => m.name).sort(), ["Chief Bea", "Junior Bo"]);
check("…Bea's LMS figures, Bo's commission", (bl.mentors ?? []).find((m: any) => m.name === "Chief Bea")?.total?.held === 4 && (bl.mentors ?? []).find((m: any) => m.name === "Junior Bo")?.total?.commission_usd === 9);
check("…the LMS asked by their addresses", asked.some((a) => a.startsWith("/api/v1/service/mentor-report?") && a.includes("emails=") && a.includes("bea%40e2e.test") && a.includes("bo%40e2e.test") && !a.includes("ann%40")), asked.slice(-2).join(" | "));
r = await get(`/mentor-report${P}&location=dubai`);
same("Dubai: Ann and Ben (no location set is Dubai), not Bea or Bo", (r.body?.data?.mentors ?? []).map((m: any) => m.name).sort(), ["Chief Ann", "Junior Ben"]);
leaky = true;
r = await get(`/mentor-report${P}&location=bangalore`);
same("an LMS that sends others anyway: they are left out", (r.body?.data?.mentors ?? []).map((m: any) => m.name).sort(), ["Chief Bea", "Junior Bo"]);
leaky = false;
r = await get(`/mentor-report${P}`);
same("nobody asked for, now: all five and the LMS-only one, as before", (r.body?.data?.mentors ?? []).length, 5);
same("a location that isn't one: 400", (await get(`/mentor-report${P}&location=mars`)).status, 400);
r = await get(`/mentor-report/details?kind=commission&from=${FROM}&to=${TO}&location=bangalore`);
check("details, Bangalore: Bo's 9 only, and said back", usdOf(r) === "9" && r.body?.data?.location === "bangalore", JSON.stringify(r.body).slice(0, 300));
r = await get(`/mentor-report/details?kind=commission&from=${FROM}&to=${TO}&location=bangalore&mentorId=${id(chief)}`);
check("…asked for Ann by her portal id: nothing", r.status === 200 && r.body?.data?.total === 0 && r.body?.data?.rows?.length === 0, JSON.stringify(r.body).slice(0, 200));
let n = asked.length;
r = await get(`/mentor-report/details?kind=classes&from=${FROM}&to=${TO}&location=bangalore&mentorId=${ANN_LMS}`);
check("…asked for Ann by her LMS id: nothing, and the LMS is not asked for her rows", r.body?.data?.total === 0 && !asked.slice(n).some((a) => a.includes("/mentor-report/details")), asked.slice(n).join(" | "));
r = await get(`/mentor-report/details?kind=classes&from=${FROM}&to=${TO}&location=bangalore&mentorId=${BEA_LMS}`);
check("…asked for Bea by her LMS id: her rows", r.body?.data?.total === 1 && r.body?.data?.location === "bangalore" && asked.some((a) => a.includes("/mentor-report/details") && a.includes(`instructorId=${BEA_LMS}`)), JSON.stringify(r.body).slice(0, 200));
r = await get(`/mentor-report/details?kind=classes&from=${FROM}&to=${TO}&location=bangalore`);
check("…every Bangalore mentor's: the LMS asked by their addresses", r.status === 200 && asked.at(-1)!.includes("emails=") && asked.at(-1)!.includes("bea%40e2e.test") && !asked.at(-1)!.includes("ann%40"), asked.at(-1));
r = await get(`/mentor-reviews?instructorId=${BEA_LMS}&from=${FROM}&to=${TO}&location=bangalore`);
check("reviews, Bangalore: Bea's, said back", r.status === 200 && r.body?.data?.location === "bangalore" && r.body?.data?.total === 1, JSON.stringify(r.body).slice(0, 200));
n = asked.length;
r = await get(`/mentor-reviews?instructorId=${ANN_LMS}&from=${FROM}&to=${TO}&location=bangalore`);
check("…Ann's asked as Bangalore: not found, and her reviews are not asked of the LMS", r.status === 404 && !asked.slice(n).some((a) => a.includes("/instructor-reviews/")), `${r.status} ${asked.slice(n).join(" | ")}`);
r = await get(`/mentor-reviews?instructorId=${ANN_LMS}&from=${FROM}&to=${TO}`);
check("…and with no location: hers, as before, naming none", r.status === 200 && r.body?.data?.total === 1 && !("location" in (r.body?.data ?? {})));

lmsDown = true;
r = await get(`/mentor-reviews?instructorId=${BEA_LMS}&location=bangalore`);
check("reviews for an office with the LMS down: nothing shown that could not be checked", r.status === 404, `${r.status}`);
r = await get(`/mentor-report${P}`);
check("the LMS down: still answers, says so, commission still shows", r.status === 200 && r.body?.data?.lms?.available === false && !!r.body?.data?.lms?.message
  && (r.body?.data?.mentors ?? []).find((m: any) => m.name === "Chief Ann")?.total?.commission_usd === 52.5, JSON.stringify(r.body?.data?.lms));
r = await get(`/mentor-report/details?kind=classes&from=${FROM}&to=${TO}`);
check("details with the LMS down: answers, says so", r.status === 200 && r.body?.data?.lms?.available === false && !!r.body.data.lms.message && r.body.data.rows.length === 0, JSON.stringify(r.body));
r = await get(`/mentor-reviews?instructorId=${ANN_LMS}`);
check("reviews with the LMS down: 502 and why", r.status === 502 && typeof r.body?.error?.message === "string" && r.body.error.message.length > 0, JSON.stringify(r.body));

lms.stop(true);
await client.close();
console.log(`\n${pass}/${pass + fail} passed`);
process.exit(fail ? 1 : 0);
