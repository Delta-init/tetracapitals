import { LmsError } from "../lib/lms";
import { COURSES, CSES, DAY, MENTORS, MIN, MODULES, STUDENTS, at, dayOf, idOf, rng, type DemoStudent, type Staff } from "./people";

/*
 * The demo's stand-in for the Delta LMS (demo/inside.ts): lib/lms.ts asks this instead of the network, so the
 * calendar, classes, programs, reviews, requests and tickets have something made up on them. It answers in the LMS's
 * own shapes and keeps what a visitor does — books, cancels, replies, approves — until the demo closes. It sends nothing.
 */
type Any = Record<string, any>;
type Init = { method?: string; body?: unknown; query?: Record<string, string | undefined> };

const LINK = "https://meet.cs-demo.example/";
const TITLES = ["Morning chart review", "Support and resistance", "Risk in practice", "Live market hour", "Reading trends", "Question hour", "Building your plan"];
const WORDS: Record<number, string[]> = {
  5: ["Clear and patient, I finally understood it.", "Best session so far.", "Great examples, thank you.", ""],
  4: ["Good class, a little fast at the end.", "Helpful, I would like more practice.", ""],
  3: ["Fine, but the sound dropped a few times."], 2: ["It started late and we had to rush."], 1: ["I could not follow this one."],
};
const academyOf = (m: Staff) => (m.location === "bangalore" ? "Bangalore" : "Dubai");
const person = (s: DemoStudent) => ({ name: s.name, email: s.email });
const lower = (v: unknown) => String(v ?? "").trim().toLowerCase();
const byEmail = new Map(STUDENTS.map((s) => [s.email, s]));
const onLms = STUDENTS.filter((s) => s.lms);
const now = () => Date.now();
const iso = (ms = now()) => new Date(ms).toISOString();
const dayIn = (when: string) => new Date(Date.parse(when) + 4 * 3600_000).toISOString().slice(0, 10);
const courseOf = (s: DemoStudent) => COURSES[s.course]!;
const no = (message: string): never => { throw new LmsError(message, 409); };

// ─── The made-up LMS, built once ──────────────────────────────────────────────

interface Booking { id: string; s: DemoStudent; bookedAt: string; status: "booked" | "attended" | "missed" | "cancelled"; late: number }
interface Class { id: string; title: string; mentor: Staff; course: Any; module: string; startsAt: string; durationMins: number; status: string; bookings: Booking[]; capacity: number }

function build() {
  const r = rng(97);
  let n = 0;
  const classes: Class[] = [], reviews: Any[] = [];
  MENTORS.forEach((mentor, mi) => {
    const theirs = onLms.filter((s) => s.cs.location === mentor.location);
    for (let ago = 99; ago >= -14; ago--) {
      if ((ago + mi) % 2) continue;
      const title = TITLES[(ago + 99 + mi) % TITLES.length]!, course = COURSES[(mi + ago + 99) % 5]!;
      // Today's, a few are going on now: who has not joined yet has a page of its own.
      const live = ago === 0 && mi % 4 === 0;
      const startsAt = live ? iso(now() - (12 + mi) * MIN) : at(ago, 10 + ((mi * 3 + ago + 99) % 9)), durationMins = 60;
      const past = Date.parse(startsAt) + durationMins * MIN < now(), begun = Date.parse(startsAt) < now();
      const cancelled = !live && r.chance(0.05);
      const id = idOf("10", ++n), bookings: Booking[] = [];
      for (let k = 0, at0 = r.int(0, theirs.length - 1), of = r.int(4, 8); k < of; k++) {
        const s = theirs[(at0 + k * 3) % theirs.length]!;
        if (bookings.some((b) => b.s === s)) continue;
        const roll = r.next();
        bookings.push({
          id: idOf("11", n * 10 + k), s, bookedAt: iso(Math.min(now() - 5 * MIN, Date.parse(startsAt) - r.int(1, 5) * DAY)), late: r.chance(0.2) ? r.int(3, 18) : 0,
          status: cancelled || roll > 0.93 ? "cancelled" : !begun ? "booked" : past ? (roll < 0.74 ? "attended" : "missed") : roll < 0.45 ? "attended" : "booked",
        });
      }
      classes.push({ id, title, mentor, course, module: MODULES[(ago + 99) % MODULES.length]!, startsAt, durationMins, bookings, capacity: 20, status: cancelled ? "cancelled" : past ? "completed" : begun ? "live" : "scheduled" });
      if (past && !cancelled) for (const b of bookings) if (b.status === "attended" && r.chance(0.35)) {
        const rating = r.pick([5, 5, 5, 5, 4, 4, 4, 3, 2, 1]);
        reviews.push({ id: idOf("12", reviews.length + 1), kind: r.chance(0.7) ? "mentor_rating" : "class_feedback", rating, comment: r.pick(WORDS[rating]!), classComment: "", s: b.s, mentor, cls: { id, title, startsAt }, course,
          createdAt: iso(Math.min(now(), Date.parse(startsAt) + 90 * MIN)) });
      }
    }
  });
  return { classes, reviews };
}

function buildMeetings(): Any[] {
  const r = rng(53), out: Any[] = [];
  const kinds = ["course_pitch", "course_pitch", "overview", "overall_assessment", "course_upgrade", "other"];
  MENTORS.forEach((mentor, mi) => {
    const theirs = onLms.filter((s) => s.cs.location === mentor.location && s.n % 33 !== 20);
    for (let ago = 98; ago >= -7; ago--) {
      if ((ago * 2 + mi) % 5 > 1) continue;
      const s = theirs[(mi * 7 + ago + 98) % theirs.length]!, category = r.pick(kinds), startsAt = at(ago, 11 + ((mi + ago + 98) % 8), 30);
      const over = Date.parse(startsAt) + 45 * MIN < now(), cancelled = r.chance(0.1), inPerson = r.chance(0.3);
      const filledAt = iso(Math.min(now() - MIN, Date.parse(startsAt) + 70 * MIN)), course = r.pick(COURSES).name;
      const stage = r.pick(["interested", "interested", "follow_up", "follow_up", "meeting_with", "revision", "not_interested"]);
      const other = MENTORS.filter((m) => m.location === mentor.location && m !== mentor)[0]!;
      const outcome = {
        stage, courseId: "", courseTitle: ["interested", "revision"].includes(stage) ? course : "", paymentDate: stage === "interested" ? dayOf(ago - r.int(2, 9)) : "", paymentMode: stage === "interested" ? r.pick(["Card", "Bank transfer", "Tabby"]) : "",
        paymentIntent: stage === "interested" ? r.pick(["full", "partial"]) : "", followUpKind: stage === "follow_up" ? r.pick(["cse_follow_up", "revision_needed"]) : "", followUpDate: stage === "follow_up" ? dayOf(ago - r.int(2, 10)) : "",
        withMentorName: ["meeting_with", "revision"].includes(stage) ? other.name : "", withMentorEmail: ["meeting_with", "revision"].includes(stage) ? other.email : "", moduleTitle: stage === "revision" ? r.pick(MODULES) : "",
        reason: stage === "not_interested" ? "The timing is not right for them" : "", concern: "", remark: r.pick(["Asked good questions, keen to start.", "Wants to talk it over at home first.", "Has traded a little before.", "Needs more practice on the basics."]),
        filledByName: mentor.name, filledByEmail: mentor.email, filledVia: "demo", filledAt,
        profile: { experience: r.pick(["beginner", "intermediate"]), years: r.int(0, 4), hadLosses: false, lossAmount: null, lossCurrency: "", lossHow: [], country: s.country, familyInDubai: r.chance(0.5), occupation: r.pick(["Engineer", "Teacher", "Shop owner", "Accountant"]) },
      };
      const waiting = over && ago < 6 && r.chance(0.35);
      out.push({
        id: idOf("13", out.length + 1), title: `${{ course_pitch: "Course talk", overview: "Overview", overall_assessment: "Assessment", course_upgrade: "Next course", other: "Catch-up" }[category]} with ${s.name}`, category, kind: "student",
        startsAt, durationMins: 45, inPerson, location: inPerson ? "Meeting room 2" : "", meetingUrl: inPerson ? "" : `${LINK}${out.length + 1}`, attendees: [person(s)], bookedByEmail: s.cs.email, mentor, notes: "", staff: [] as Staff[],
        cancelledAt: cancelled ? iso(Math.min(now(), Date.parse(startsAt)) - DAY) : null, cancelReason: cancelled ? "The student asked for another day" : "", outcome: over && !cancelled && !waiting ? outcome : null, recordingUrl: "",
      });
    }
  });
  return out;
}

const { classes, reviews } = build();
const meetings = buildMeetings();
const endOf = (m: Any) => Date.parse(m.startsAt) + m.durationMins * MIN;
const statusOf = (m: Any) => (m.cancelledAt ? "cancelled" : m.outcome ? "done" : endOf(m) < now() ? "waiting" : "upcoming");
const listed = (m: Any) => ({ ...m, staff: undefined, endsAt: iso(endOf(m)), status: statusOf(m), mentor: { name: m.mentor.name, email: m.mentor.email } });
/** The meetings already spoken for, as the server's own worker would have read them (seed.ts). */
export const demoOutcomes = (): Any[] => meetings.filter((m) => m.outcome).map(listed);

const timeOff = MENTORS.filter((_, i) => i % 4 === 1).map((m, i) => ({ id: idOf("14", i + 1), mentor: m, startsAt: at(-(i + 1), 9), endsAt: at(-(i + 1), 18), allDay: true, reason: "Personal day", createdByName: m.name }));

const programs: Any[] = ["Weekend Foundations", "Evening Practice Group", "Monthly Market Review", "Risk Workshop", "Beginners' Circle", "Chart Lab"].map((title, i) => {
  const mentor = MENTORS[(i * 5 + 1) % MENTORS.length]!, by = CSES[(i * 5) % CSES.length]!;
  const p: Any = {
    id: idOf("15", i + 1), title, description: "A small group working through the course together.", status: i === 4 ? "stopped" : "active", source: "portal", createdByEmail: by.email, createdByName: by.name,
    repeat: i === 2 ? "monthly" : "weekly", monthDay: i === 2 ? 15 : null, weekdays: i === 2 ? [] : [[6], [1, 3], [], [2], [0], [4]][i], startDate: dayOf(40 - i * 5), endDate: dayOf(-50 - i * 4), time: ["10:00", "19:00", "18:00", "17:00", "11:00", "16:00"][i], durationMins: 60,
    isOnline: i !== 3, location: i === 3 ? "Training room 1" : "", meetingUrl: i === 3 ? "" : `${LINK}program-${i + 1}`, thumbnailUrl: "", mentor: { id: mentor.id, name: mentor.name, email: mentor.email }, coMentors: [], course: COURSES[i % 5]!.name, meetingMode: "fixed",
    students: onLms.filter((s) => s.cs.location === mentor.location).filter((_, k) => k % 6 === i % 6).slice(0, 9).map((s) => ({ id: s.id, name: s.name, email: s.email })),
  };
  return scheduled(p);
});
/** A program's classes, made from its days. */
function scheduled(p: Any): Any {
  const out: Any[] = [];
  for (let d = Date.parse(`${p.startDate}T00:00:00Z`), end = Date.parse(`${p.endDate}T00:00:00Z`); d <= end && out.length < 80; d += DAY) {
    const day = new Date(d);
    if (p.repeat === "monthly" ? day.getUTCDate() !== Number(p.monthDay) : !(p.weekdays ?? []).includes(day.getUTCDay())) continue;
    const startsAt = new Date(`${day.toISOString().slice(0, 10)}T${p.time || "10:00"}:00+04:00`).toISOString();
    out.push({ id: `${p.id.slice(0, 20)}${String(1000 + out.length)}`, startsAt, status: Date.parse(startsAt) < now() ? "completed" : p.status === "stopped" ? "cancelled" : "scheduled", meetUrl: p.isOnline ? p.meetingUrl : "" });
  }
  return Object.assign(p, { classes: out, nextClassAt: p.status === "stopped" ? null : out.find((c) => Date.parse(c.startsAt) > now())?.startsAt ?? null });
}

const SUBJECTS = ["I cannot open the recording", "Which lesson comes next?", "My certificate has the wrong name", "Can I change my class time?", "The quiz did not save", "Asking about the live class link"];
const tickets: Any[] = Array.from({ length: 26 }, (_, i) => {
  const s = onLms[(i * 5) % onLms.length]!, status = ["open", "open", "pending", "resolved", "closed"][i % 5]!, opened = iso(now() - (i * 19 + 2) * 60 * MIN);
  const messages = [{ from: "student", by: s.name, body: `${SUBJECTS[i % SUBJECTS.length]}. Could you help me please?`, at: opened }];
  if (status !== "open") messages.push({ from: "staff", by: s.cs.name, body: "Thank you for writing. We are looking at it and will come back to you today.", at: iso(Date.parse(opened) + 50 * MIN) });
  const last = messages.at(-1)!;
  return { id: idOf("16", i + 1), email: s.email, subject: SUBJECTS[i % SUBJECTS.length], category: ["technical", "course", "certificate", "schedule"][i % 4], status, openedAt: opened, lastMessageAt: last.at, lastFrom: last.from, messages };
});

const requests: Any[] = Array.from({ length: 34 }, (_, i) => {
  const s = STUDENTS[(i * 3) % STUDENTS.length]!, status = i < 9 ? "pending" : i % 5 === 0 ? "rejected" : "approved", appliedAt = iso(now() - (i * 26 + 3) * 60 * MIN);
  return {
    id: idOf("17", i + 1), name: s.name, email: s.email, phone: s.phone, country: s.country, academy: s.cs.location === "bangalore" ? "Bangalore" : "Dubai", programs: ["Forex"], appliedAt, status,
    decidedAt: status === "pending" ? null : iso(Date.parse(appliedAt) + 5 * 60 * MIN), decidedBy: status === "pending" ? "" : s.cs.name, reason: status === "rejected" ? "The form was sent twice; the other one is approved." : "", documents: { passport: false, idDoc: false },
    application: { city: s.city, occupation: ["Engineer", "Teacher", "Accountant", "Shop owner"][i % 4], tradingExperience: ["None", "Under a year", "One to three years"][i % 3], howHeard: ["A friend", "Social media", "An event"][i % 3] },
  };
});

const accessOf = new Map<string, Any>();
function access(email: string): Any {
  const s = byEmail.get(lower(email));
  if (!s?.lms) return { student: null, courses: [], offered: [] };
  const had = accessOf.get(s.email);
  if (had) return had;
  const modules = (open: number) => MODULES.map((title, i) => ({ id: idOf("18", i + 1), title, locked: i >= open }));
  const own = COURSES.slice(0, Math.max(1, s.course)).slice(-2).concat(courseOf(s)).filter((c, i, all) => all.indexOf(c) === i);
  const made = {
    student: { id: s.id, name: s.name, email: s.email, academy: s.cs.location === "bangalore" ? "Bangalore" : "Dubai", approved: true, active: true },
    courses: own.map((c, i) => ({
      enrolmentId: idOf("19", s.n * 8 + i + 1), courseId: idOf("1a", COURSES.indexOf(c) + 1), title: c.name, program: "Forex", academy: s.cs.location === "bangalore" ? "Bangalore" : "Dubai", status: c === courseOf(s) ? "active" : "completed", how: "fee",
      access: c === courseOf(s) ? "part" : "full", progress: c === courseOf(s) ? s.progress : 100, enrolledAt: at(s.joined, 12), completedAt: c === courseOf(s) ? null : at(Math.max(1, s.joined - 5), 15), certificate: null, modules: modules(c === courseOf(s) ? 5 : 8),
    })),
    offered: COURSES.map((c, i) => ({ courseId: idOf("1a", i + 1), title: c.name, modules: modules(0).map(({ id, title }) => ({ id, title })) })),
  };
  accessOf.set(s.email, made);
  return made;
}

// ─── Reading it ───────────────────────────────────────────────────────────────

const within = (when: string, q: Any) => (!q.from || (q.from.length === 10 ? dayIn(when) : when) >= q.from) && (!q.to || (q.to.length === 10 ? dayIn(when) : when) <= q.to);
const emailsIn = (v: unknown): Set<string> | null => { const l = (Array.isArray(v) ? v : String(v ?? "").split(",")).map(lower).filter(Boolean); return l.length ? new Set(l) : null; };
const live = (c: Class) => c.bookings.filter((b) => b.status !== "cancelled");
const avg = (l: number[]) => (l.length ? Math.round((l.reduce((a, b) => a + b, 0) / l.length) * 100) / 100 : null);
const countsOf = (l: Any[]) => Object.fromEntries([1, 2, 3, 4, 5].map((n) => [n, l.filter((r) => r.rating === n).length]));

const classInList = (c: Class) => ({
  id: c.id, title: c.title, startsAt: c.startsAt, durationMins: c.durationMins, status: c.status, mine: true, booked: live(c).length, capacity: c.capacity, course: c.course.name, courseId: idOf("1a", COURSES.indexOf(c.course as any) + 1), module: c.module,
  moduleId: idOf("18", MODULES.indexOf(c.module) + 1), language: "English", meetingUrl: `${LINK}${c.id.slice(-4)}`,
});
const joinedAt = (c: Class, b: Booking) => (b.status === "attended" ? iso(Date.parse(c.startsAt) + b.late * MIN) : null);
const classInFull = (c: Class) => ({
  ...classInList(c), description: "A live class with time for questions.", courseTitle: c.course.name, instructorName: c.mentor.name, room: "", recordingUrl: "", mentorNotes: c.status === "completed" ? "Went well; more practice next time." : "", timezone: "Asia/Dubai",
  students: c.bookings.map((b) => ({ bookingId: b.id, name: b.s.name, email: b.s.email, phone: b.s.phone, status: b.status, bookedAt: b.bookedAt, joinedAt: joinedAt(c, b), cancelledAt: b.status === "cancelled" ? b.bookedAt : null, review: null })),
  timeline: c.bookings.map((b) => ({ at: b.bookedAt, kind: "booked", who: b.s.name })).sort((a, b) => a.at.localeCompare(b.at)),
});

function attendance(emails: unknown) {
  return (Array.isArray(emails) ? emails : []).map(lower).map((email) => {
    const rows = classes.flatMap((c) => c.bookings.filter((b) => b.s.email === email).map((b) => ({ c, b }))).sort((x, y) => y.c.startsAt.localeCompare(x.c.startsAt));
    const n = (s: string) => rows.filter((x) => x.b.status === s).length;
    return {
      email, exists: !!byEmail.get(email)?.lms, attended: n("attended"), missed: n("missed"), upcoming: n("booked"), booked: rows.length, cancelled: n("cancelled"), lastAttendedAt: rows.find((x) => x.b.status === "attended")?.c.startsAt ?? "",
      classes: rows.map(({ c, b }) => ({ bookingId: b.id, classId: c.id, title: c.title, course: c.course.name, mentor: c.mentor.name, academy: academyOf(c.mentor), startsAt: c.startsAt, durationMins: c.durationMins, status: b.status === "booked" ? "upcoming" : b.status, attendedAt: joinedAt(c, b) })),
    };
  });
}

function totalsOf(cs: Class[], ms: Any[], rs: Any[]): Any {
  const held = cs.filter((c) => c.status === "completed" || c.status === "live"), all = cs.flatMap((c) => c.bookings), late = held.filter((c) => c.bookings[0]?.late);
  return {
    classes: cs.length, held: held.length, classesCancelled: cs.filter((c) => c.status === "cancelled").length, bookings: all.length, bookingsCancelled: all.filter((b) => b.status === "cancelled").length, attended: all.filter((b) => b.status === "attended").length,
    missed: all.filter((b) => b.status === "missed").length, meetings: ms.filter((m) => !m.cancelledAt).length, meetingsCancelled: ms.filter((m) => m.cancelledAt).length, lateJoins: late.length, lateMinutes: late.reduce((n, c) => n + c.bookings[0]!.late, 0), notJoined: 0,
    reviews: rs.length, lowRatings: rs.filter((r) => r.rating <= 2).length, avgRating: avg(rs.map((r) => r.rating)), ratingCounts: countsOf(rs),
  };
}
function report(q: Any) {
  const only = emailsIn(q.emails), used: Class[] = [];
  const mentors = MENTORS.filter((m) => !only || only.has(m.email)).map((m) => {
    const cs = classes.filter((c) => c.mentor === m && within(c.startsAt, q) && Date.parse(c.startsAt) < now()), ms = meetings.filter((x) => x.mentor === m && within(x.startsAt, q) && Date.parse(x.startsAt) < now()), rs = reviews.filter((x) => x.mentor === m && within(x.createdAt, q));
    used.push(...cs);
    const days = [...new Set([...cs, ...ms].map((x) => dayIn(x.startsAt)))].sort();
    return { instructorId: m.id, email: m.email, name: m.name, total: totalsOf(cs, ms, rs), days: days.map((day) => ({ day, ...totalsOf(cs.filter((c) => dayIn(c.startsAt) === day), ms.filter((x) => dayIn(x.startsAt) === day), rs.filter((x) => dayIn(x.createdAt) === day)) })) };
  });
  const who = (st: (b: Booking) => boolean) => new Set(used.flatMap((c) => c.bookings.filter(st).map((b) => b.s.id))).size;
  return { mentors, students: { booked: who((b) => b.status !== "cancelled"), attended: who((b) => b.status === "attended") } };
}
function details(q: Any) {
  const only = emailsIn(q.emails), mine = (m: Staff) => !only || only.has(m.email), kind = String(q.kind ?? "classes");
  const cs = classes.filter((c) => mine(c.mentor) && within(c.startsAt, q) && Date.parse(c.startsAt) < now()).sort((a, b) => b.startsAt.localeCompare(a.startsAt));
  const count = (c: Class, s: string) => c.bookings.filter((b) => b.status === s).length;
  const base = (c: Class) => ({ title: c.title, program: "Forex", course: c.course.name, mentor: c.mentor.name, start: c.startsAt, booked: live(c).length, attended: count(c, "attended") });
  const bookings = cs.flatMap((c) => c.bookings.map((b) => ({ student: b.s.name, studentEmail: b.s.email, class: c.title, classStart: c.startsAt, program: "Forex", mentor: c.mentor.name, status: b.status, bookedAt: b.bookedAt, cancelledAt: b.status === "cancelled" ? b.bookedAt : null, attendedAt: joinedAt(c, b) })));
  const rows = (): Any[] => {
    switch (kind) {
      case "classes": return cs.map((c) => { const rs = reviews.filter((r) => r.cls.id === c.id); return { id: c.id, ...base(c), durationMins: c.durationMins, status: c.status, missed: count(c, "missed"), cancelled: count(c, "cancelled"), avgRating: avg(rs.map((r) => r.rating)), reviews: rs.length }; });
      case "bookings": return bookings;
      case "attended": case "missed": return bookings.filter((b) => b.status === kind);
      case "students": return [...new Set(bookings.map((b) => b.studentEmail))].map((email) => {
        const mineB = bookings.filter((b) => b.studentEmail === email), n = (s: string) => mineB.filter((b) => b.status === s).length;
        return { student: mineB[0]!.student, studentEmail: email, booked: mineB.length, attended: n("attended"), missed: n("missed"), cancelled: n("cancelled"), classes: mineB.length, mentors: [...new Set(mineB.map((b) => b.mentor))], lastClass: mineB[0]!.classStart };
      });
      case "meetings": return meetings.filter((m) => mine(m.mentor) && within(m.startsAt, q)).map((m) => ({ id: m.id, title: m.title, start: m.startsAt, durationMins: m.durationMins, online: !m.inPerson, location: m.location, category: m.category, meetingKind: m.kind, mentor: m.mentor.name, attendees: m.attendees.map((a: Any) => a.name), cancelled: !!m.cancelledAt, cancelledAt: m.cancelledAt, bookedBy: m.bookedByEmail, bookedVia: "CS Portal" }));
      case "programs": return programs.map((p) => ({ title: p.title, course: p.course, status: p.status, startDate: p.startDate, endDate: p.endDate, mentor: p.mentor.name, coMentors: "", students: p.students.length, held: p.classes.filter((c: Any) => c.status === "completed").length, cancelled: 0, bookings: p.students.length * 4, attended: p.students.length * 3, missed: p.students.length, attendancePct: 75, avgRating: 4.6, reviews: 5 }));
      case "late_joins": return cs.filter((c) => c.status === "completed" && c.bookings[0]?.late).map((c) => ({ ...base(c), joinedAt: iso(Date.parse(c.startsAt) + c.bookings[0]!.late * MIN), lateMins: c.bookings[0]!.late }));
      default: return [];
    }
  };
  const all = rows();
  return { kind, total: all.length, rows: all.slice(0, 2000) };
}

const reviewRow = (r: Any) => ({ id: r.id, kind: r.kind, rating: r.rating, comment: r.comment, classComment: r.classComment, createdAt: r.createdAt, instructor: { id: r.mentor.id, name: r.mentor.name }, student: { id: r.s.id, name: r.s.name, email: r.s.email }, class: { id: r.cls.id, title: r.cls.title, scheduledStart: r.cls.startsAt }, program: "forex", studentId: { name: r.s.name }, liveClassId: { title: r.cls.title } });
function reviewsFor(q: Any) {
  const by = emailsIn(q.emails ?? q.instructors), text = lower(q.q ?? q.search), id = String(q.instructor ?? q.instructorId ?? "");
  return reviews.filter((r) => within(r.createdAt, q) && (!by || by.has(r.mentor.email) || by.has(r.mentor.id)) && (!id || r.mentor.id === id) && (!q.rating || (q.rating === "low" ? r.rating <= 2 : String(r.rating) === String(q.rating))) && (!q.kind || r.kind === q.kind)
    && (!/^(1|true)$/.test(String(q.withComment ?? q.with_comment ?? "")) || r.comment) && (!text || lower(`${r.s.name} ${r.cls.title} ${r.comment}`).includes(text))).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}
const pageOf = <T,>(rows: T[], q: Any, size: number) => { const page = Math.max(1, Number(q.page) || 1), perPage = Math.min(200, Number(q.perPage ?? q.per_page) || size); return { rows: rows.slice((page - 1) * perPage, page * perPage), total: rows.length, page, perPage }; };

const EMAILS = ["Your class tomorrow", "Welcome to the course", "A new recording is ready", "Your certificate", "Meeting confirmed"];
const mails: Any[] = Array.from({ length: 160 }, (_, i) => { const s = onLms[(i * 7) % onLms.length]!, createdAt = iso(now() - i * 97 * MIN - 9 * MIN), status = i % 23 === 7 ? "failed" : "sent"; return { id: idOf("1b", i + 1), to: s.email, subject: EMAILS[i % EMAILS.length], status, createdAt, sentAt: status === "sent" ? createdAt : null, error: status === "failed" ? "The address did not accept it" : "" }; });
const texts: Any[] = Array.from({ length: 160 }, (_, i) => {
  const s = onLms[(i * 11) % onLms.length]!, createdAt = iso(now() - i * 83 * MIN - 6 * MIN), status = i % 29 === 5 ? "failed" : "sent", label = ["Class reminder", "Welcome", "Meeting confirmed"][i % 3]!;
  return { id: idOf("1c", i + 1), to: s.phone, person: person(s), label, templateName: label.toLowerCase().replace(/ /g, "_"), status, text: `Hello ${s.name.split(" ")[0]}, ${["your class starts in one hour.", "welcome to the course.", "your meeting is confirmed."][i % 3]}`, values: [{ name: "name", value: s.name.split(" ")[0] }], button: "", login: false, createdAt, sentAt: status === "sent" ? createdAt : null, error: status === "failed" ? "Not on WhatsApp" : "", attempts: 1 };
});
const tally = (l: Any[]) => ({ sent: l.filter((x) => x.status === "sent").length, failed: l.filter((x) => x.status === "failed").length, pending: 0, total: l.length });
const mailBody = (m: Any) => ({ ...m, html: `<p>Hello,</p><p>${m.subject}. This is a made-up email of the demo; nobody received it.</p>`, text: `Hello, ${m.subject}. This is a made-up email of the demo; nobody received it.` });

const exams = COURSES.slice(0, 5).map((c, i) => ({ id: idOf("1d", i + 1), title: `${c.name} — final quiz`, course: c.name, durationMinutes: 45, questionCount: 25, passPercent: 60, link: `https://lms.cs-demo.example/exams/${i + 1}`, shared: i < 3, availableFrom: null, availableTo: null }));

// ─── The questions ────────────────────────────────────────────────────────────

const mentorBy = (email: unknown): Staff => MENTORS.find((m) => m.email === lower(email)) ?? no("No such mentor");
const meetingBy = (id: string): Any => meetings.find((m) => m.id === id) ?? no("No such meeting");
const found = <T,>(x: T | undefined, what: string): T => x ?? no(`No such ${what}`);

export async function demoLms(path: string, init: Init = {}): Promise<unknown> {
  // Copied out: what the portal does to an answer is not done to the LMS.
  return structuredClone(await answer(path, init));
}

async function answer(path: string, init: Init): Promise<unknown> {
  const method = init.method ?? "GET", q = (init.query ?? {}) as Any, b = (init.body ?? {}) as Any;
  const [, area = "", id = "", what = ""] = path.split("/").map(decodeURIComponent);
  switch (area) {
    case "mentors": return {
      timezone: "Asia/Dubai", from: q.from, to: q.to,
      mentors: MENTORS.map((m, i) => ({
        id: m.id, name: m.name, email: m.email, academy: { name: academyOf(m) }, slots: [1, 2, 3, 4, 5, 6].filter((d) => d !== (i % 6) + 1).map((dayOfWeek) => ({ dayOfWeek, startTime: "10:00", endTime: "19:00" })),
        classes: classes.filter((c) => c.mentor === m && c.status !== "cancelled" && within(c.startsAt, q)).map(classInList),
        meetings: meetings.filter((x) => (x.mentor === m || x.staff.includes(m)) && !x.cancelledAt && within(x.startsAt, q)).map((x) => ({ ...listed(x), status: "scheduled", mentor: undefined, outcome: undefined })),
        timeOff: timeOff.filter((t) => t.mentor === m).map((t) => ({ ...t, mentor: undefined })),
      })),
    };
    case "classes": {
      const c = found(classes.find((x) => x.id === id), "class");
      return what ? no("This is a demo, so there is no class to join") : classInFull(c);
    }
    case "mentor-meetings": {
      if (!id) {
        const mentor = mentorBy(b.mentorEmail), start = new Date(b.scheduledStart ?? "");
        if (Number.isNaN(start.getTime())) no("Pick a time");
        const m: Any = { id: idOf("13", meetings.length + 1), title: b.title || "Meeting", category: b.category || "", course: b.course, kind: b.kind || "student", startsAt: start.toISOString(), durationMins: Number(b.durationMins) || 30, inPerson: !!b.inPerson, location: b.location ?? "", meetingUrl: b.inPerson ? "" : b.meetingUrl || `${LINK}${meetings.length + 1}`,
          attendees: b.attendees ?? [], bookedByEmail: b.bookedByEmail ?? "", mentor, notes: b.notes ?? "", staff: (b.staffEmails ?? []).map(mentorBy), cancelledAt: null, cancelReason: "", outcome: null, recordingUrl: "" };
        const clash = meetings.find((x) => x.mentor === mentor && !x.cancelledAt && Date.parse(x.startsAt) < endOf(m) && endOf(x) > Date.parse(m.startsAt));
        if (clash) no(`${mentor.name} already has a meeting then`);
        meetings.push(m);
        return { meeting: listed(m) };
      }
      const m = meetingBy(id);
      if (what === "cancel") Object.assign(m, { cancelledAt: iso(), cancelReason: b.reason ?? "" });
      else if (what === "outcome") m.outcome = { courseTitle: "", paymentDate: "", paymentMode: "", followUpKind: "", followUpDate: "", withMentorName: MENTORS.find((x) => x.email === lower(b.withMentorEmail))?.name ?? "", moduleTitle: "", reason: "", concern: "", remark: "", ...b, filledByName: m.mentor.name, filledByEmail: m.mentor.email, filledVia: "demo", filledAt: iso() };
      else if (method === "PATCH") {
        if (b.scheduledStart) m.startsAt = new Date(b.scheduledStart).toISOString();
        if (b.staffEmails) m.staff = b.staffEmails.map(mentorBy);
        for (const k of ["title", "kind", "category", "course", "durationMins", "inPerson", "location", "meetingUrl", "notes", "attendees"]) if (b[k] !== undefined) m[k] = b[k];
      }
      return { meeting: { ...listed(m), staff: m.staff.map(({ name, email }: Staff) => ({ name, email })), scheduledStart: m.startsAt } };
    }
    case "mentor-time-off": {
      if (what === "remove") { const i = timeOff.findIndex((t) => t.id === id); if (i >= 0) timeOff.splice(i, 1); return { removed: i >= 0 }; }
      const t = { id: idOf("14", timeOff.length + 50), mentor: mentorBy(b.mentorEmail), startsAt: b.startsAt, endsAt: b.endsAt, allDay: !!b.allDay, reason: b.reason ?? "", createdByName: b.byName ?? "" };
      timeOff.push(t);
      return { timeOff: { ...t, mentor: undefined }, mentor: { name: t.mentor.name, email: t.mentor.email }, alreadyBooked: [] };
    }
    case "meeting-outcomes": {
      if (id === "options") return { stages: ["interested", "follow_up", "meeting_with", "revision", "not_interested"], followUpKinds: ["cse_follow_up", "revision_needed"], paymentModes: ["Card", "Bank transfer", "Cash", "Tabby"], notInterestedReasons: ["The timing is not right for them", "The price", "Another course"],
        courses: COURSES.map((c, i) => ({ id: idOf("1a", i + 1), title: c.name, modules: MODULES.map((title, k) => ({ id: idOf("18", k + 1), title })) })), mentors: MENTORS.map(({ name, email }) => ({ name, email })) };
      if (id === "pending") return { meetings: meetings.filter((m) => m.mentor.email === lower(q.mentorEmail) && statusOf(m) === "waiting").map(listed) };
      if (id === "meetings") { const only = emailsIn(q.emails); return { meetings: meetings.filter((m) => within(m.startsAt, q) && (!only || m.attendees.some((a: Any) => only.has(lower(a.email))))).map(listed) }; }
      return { meetings: meetings.filter((m) => m.outcome && m.outcome.filledAt > String(q.since ?? "")).map(listed), next: null };
    }
    case "programs": {
      if (!id && method === "GET") return programs;
      const students = (emails: string[]) => emails.map((e) => byEmail.get(lower(e))).filter((s): s is DemoStudent => !!s?.lms).map((s) => ({ id: s.id, name: s.name, email: s.email }));
      const missing = (emails: string[]) => emails.filter((e) => !byEmail.get(lower(e))?.lms);
      if (!id) {
        const mentor = mentorBy(b.mentorEmail);
        const p = scheduled({ description: "", isOnline: true, location: "", thumbnailUrl: "", repeat: "weekly", weekdays: [], ...b, id: idOf("15", programs.length + 1), status: "active", source: "portal", createdByEmail: b.actorEmail ?? "", createdByName: b.actorName ?? "", meetingUrl: `${LINK}program-${programs.length + 1}`, coMentors: [], course: "", meetingMode: "fixed", mentor: { id: mentor.id, name: mentor.name, email: mentor.email }, students: students(b.students ?? []) });
        programs.unshift(p);
        return { ...p, missing: missing(b.students ?? []) };
      }
      const p = found(programs.find((x) => x.id === id), "program");
      if (what === "students") { p.students = [...p.students.filter((s: Any) => !(b.remove ?? []).map(lower).includes(s.email)), ...students(b.add ?? []).filter((s) => !p.students.some((x: Any) => x.email === s.email))]; return { ...p, missing: missing(b.add ?? []) }; }
      if (what === "stop") p.status = "stopped";
      else if (method === "PATCH") Object.assign(p, b);
      return method === "GET" ? p : scheduled(p);
    }
    case "support-tickets": {
      if (id) {
        const t = found(tickets.find((x) => x.id === id), "ticket");
        if (what === "resolve") t.status = "resolved";
        else { t.messages.push({ from: "staff", by: b.byName ?? "CS", body: String(b.body ?? b.text ?? b.message ?? ""), at: iso() }); Object.assign(t, { status: "pending", lastFrom: "staff", lastMessageAt: iso() }); }
        return { ticket: t, from: "shared" };
      }
      if (b.email) return { exists: !!byEmail.get(lower(b.email))?.lms, tickets: tickets.filter((t) => t.email === lower(b.email)) };
      const only = emailsIn(b.emails) ?? new Set();
      return { students: onLms.filter((s) => only.has(s.email)).map((s) => ({ email: s.email, name: s.name, phone: s.phone, city: s.city, emergencyContact: "" })), tickets: tickets.filter((t) => only.has(t.email)) };
    }
    case "class-assignments": {
      const s = byEmail.get(lower(b.email));
      return { exists: !!s?.lms, assignments: s?.lms && s.n % 3 === 0 ? [{ id: idOf("1e", s.n + 1), title: "Mark the trend on three charts", course: courseOf(s).name, className: TITLES[4], classAt: at(9, 11), mentor: s.mentor.name, status: "reviewed", attempt: 1, note: "", reason: "", files: [], submittedAt: at(8, 20), reviewedAt: at(7, 12) }] : [] };
    }
    case "enrolment-requests": {
      if (id) {
        const r = found(requests.find((x) => x.id === id), "request");
        if (what === "document") no("This is a demo, so there is no document to open");
        if (what === "approve") { const already = r.status === "approved"; Object.assign(r, { status: "approved", decidedAt: iso(), decidedBy: b.byName ?? "", reason: "" }); return { request: r, from: "shared", already, courses: b.courses ? { given: b.courses.map((c: Any) => COURSES[parseInt(String(c.courseId).slice(-4), 16) - 1]?.name).filter(Boolean), already: [] } : undefined }; }
        if (what === "reject") Object.assign(r, { status: "rejected", decidedAt: iso(), decidedBy: b.byName ?? "", reason: b.reason ?? "" });
        return { request: r, from: "shared" };
      }
      const only = emailsIn(b.emails), text = lower(b.q);
      const { rows, ...page } = pageOf(requests.filter((r) => (!b.status || b.status === "all" || r.status === b.status) && (!only || only.has(r.email)) && within(r.appliedAt, b) && (!b.academy || lower(r.academy) === lower(b.academy)) && (!b.program || r.programs.includes(b.program)) && (!text || lower(`${r.name} ${r.email} ${r.phone}`).includes(text))), b, 25);
      return { requests: rows.map(({ application: _a, ...r }) => r), ...page, programs: ["Forex"] };
    }
    case "instructor-reviews": {
      if (id === "feed") {
        const all = reviewsFor(q), { rows, ...page } = pageOf(all, q, 25);
        return { reviews: rows.map(reviewRow), ...page, stats: { count: all.length, average: avg(all.map((r) => r.rating)), counts: countsOf(all), low: all.filter((r) => r.rating <= 2).length, withComment: all.filter((r) => r.comment).length } };
      }
      if (id) { const { rows, ...page } = pageOf(reviewsFor({ ...q, instructor: id }), q, 50); return { reviews: rows.map(reviewRow), ...page }; }
      return MENTORS.map((m) => { const l = reviewsFor({ ...q, instructor: m.id }); return { instructorId: m.id, name: m.name, email: m.email, avatarUrl: "", avgRating: avg(l.map((r) => r.rating)) ?? 0, totalReviews: l.length, lowRatingCount: l.filter((r) => r.rating <= 2).length, ratingCounts: countsOf(l) }; }).filter((r) => r.totalReviews);
    }
    case "mentor-report": return id === "details" ? details(q) : report(q);
    case "mentor-pending": return {
      generatedAt: iso(),
      mentors: MENTORS.map((m, i) => {
        const outcomes = meetings.filter((x) => x.mentor === m && statusOf(x) === "waiting").map((x) => ({ id: x.id, title: x.title, category: x.category, attendees: x.attendees.map((a: Any) => a.name), startsAt: x.startsAt, endsAt: iso(endOf(x)) }));
        const unverified = classes.filter((c) => c.mentor === m && c.status === "completed").slice(-(i % 3)).filter(() => i % 3 > 0).map((c, k) => ({ id: c.id, title: c.title, startsAt: c.startsAt, overdue: k === 1, due: iso(Date.parse(c.startsAt) + DAY) }));
        const s = onLms[(i * 9) % onLms.length]!, messages = i % 3 === 1 ? [{ id: idOf("1f", i + 1), student: s.name, studentEmail: s.email, unread: 2, lastMessageAt: iso(now() - (i + 1) * 40 * MIN), preview: "Could you look at my homework?" }] : [];
        return { instructorId: m.id, name: m.name, email: m.email, active: true, total: outcomes.length + unverified.length + messages.length, counts: { outcomes: outcomes.length, unverified: unverified.length, unverifiedOverdue: unverified.filter((x) => x.overdue).length, messages: messages.length * 2, chats: messages.length }, rows: { outcomes, unverified, messages } };
      }),
    };
    case "exams": {
      if (id !== "student") return { exams };
      const s = byEmail.get(lower(q.email));
      return { account: !!s?.lms, exams: s?.lms ? exams.slice(0, 3).map((e, i) => ({ ...e, status: ["graded", "in_progress", "not_started"][i], totalMarks: i ? null : 60 + (s.n % 40), maxMarks: 100, passed: i ? null : true })) : [] };
    }
    case "message-logs": {
      const wa = b.channel === "whatsapp", only = emailsIn(b.emails), text = lower(b.q ?? b.search), all = wa ? texts : mails;
      const rows = all.filter((m) => within(m.createdAt, b) && (!b.status || b.status === "all" || m.status === b.status) && (!only || only.has(wa ? m.person.email : m.to)) && (!text || lower(JSON.stringify(m)).includes(text)));
      const size = Number(b.limit) || 50, skip = Number(b.skip ?? b.offset) || (Math.max(1, Number(b.page) || 1) - 1) * size;
      const templates = [...new Map(texts.map((t) => [t.templateName, { name: t.templateName, label: t.label }])).values()];
      return { rows: rows.slice(skip, skip + size), total: rows.length, summary: { today: tally(all.filter((m) => dayIn(m.createdAt) === dayOf())), last7Days: tally(all.filter((m) => dayIn(m.createdAt) > dayOf(7))) }, templates: wa ? templates : [] };
    }
    case "student-emails": return id ? mailBody(found(mails.find((m) => m.id === id), "email")) : { keptDays: 30, emails: mails.filter((m) => m.to === lower(q.email)) };
    case "live-not-joined": return {
      day: dayOf(),
      classes: classes.filter((c) => dayIn(c.startsAt) === dayOf() && Date.parse(c.startsAt) < now() && c.status !== "cancelled").map((c) => ({
        id: c.id, title: c.title, course: c.course.name, language: "English", startsAt: c.startsAt, endsAt: iso(Date.parse(c.startsAt) + c.durationMins * MIN), live: c.status === "live", mentor: { name: c.mentor.name, email: c.mentor.email }, coMentors: [], booked: live(c).length,
        joined: c.bookings.filter((x) => x.status === "attended").length, notJoined: c.bookings.filter((x) => x.status === "booked" || x.status === "missed").map((x) => ({ bookingId: x.id, name: x.s.name, email: x.s.email, phone: x.s.phone, bookedAt: x.bookedAt })),
      })),
    };
    case "class-attendance": return { students: attendance(b.emails) };
    case "enrolments": return { students: (b.emails ?? []).map((e: string) => { const a = access(e); return { email: lower(e), exists: !!a.student, courses: a.courses }; }) };
    case "accounts": return { accounts: (b.emails ?? []).map(lower).filter((e: string) => byEmail.get(e)?.lms).map((email: string) => ({ email, id: byEmail.get(email)!.id })) };
    case "program-completions": return { completions: [] };
    case "student-activity": return { events: [], until: iso(), more: false };
    case "student-cs": return { updated: 0, unchanged: 0, notFound: [] };
    case "students": {
      if (id !== "course-access") return no("This is a demo, so there is no LMS to open");
      const a = access(b.email);
      if (!a.student) return what || method === "GET" ? no("They have no LMS account yet") : a;
      const lock = (modules: Any[], locked: string[] = []) => modules.map((m) => ({ ...m, locked: locked.includes(m.id) }));
      if (what === "give") for (const g of b.courses ?? []) {
        const c = a.offered.find((o: Any) => o.courseId === g.courseId);
        if (c && !a.courses.some((x: Any) => x.courseId === c.courseId)) a.courses.push({ enrolmentId: idOf("19", 5000 + accessOf.size * 9 + a.courses.length + byEmail.get(lower(b.email))!.n * 8), ...c, program: "Forex", status: "active", how: "given", access: "part", progress: 0, enrolledAt: iso(), modules: lock(c.modules, g.locked) });
      }
      else if (what) { const c = found(a.courses.find((x: Any) => x.enrolmentId === what), "course"); c.modules = lock(c.modules, b.locked); }
      return a;
    }
    default: return no("This is a demo, so the LMS does not do that");
  }
}
