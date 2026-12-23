import { DAY, DEMO_ADMIN, MENTORS, MIN, dayOf } from "./people";

/*
 * The demo's stand-in for the HRMS (working hours, attendance, the wallet) and for Root's mentor KPIs: lib/hrms.ts and
 * functions/mentorKpis.ts ask these instead of the network, in the shapes those systems answer in. Made up; sends nothing.
 */
type Any = Record<string, any>;
const listOf = (v: unknown) => String(v ?? "").split(",").filter(Boolean);
const weekday = (day: string) => new Date(`${day}T12:00:00Z`).getUTCDay();
const schedule = { name: "Day shift", timeZone: "Asia/Dubai", loginTime: "10:00", logoutTime: "19:00", workDays: [1, 2, 3, 4, 5, 6], halfDays: [6], mode: "fixed", requiredHours: 8, assigned: true };
/** A number that is always the same for the same words. */
const same = (words: string, of: number) => [...words].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7) % of;

export async function demoHrms(path: string, q: Any): Promise<unknown> {
  if (path === "/directory/work-modes") return ((q.people ?? []) as Any[]).map((p) => ({ email: p.email, photoUrl: null }));
  if (path === "/directory/work-hours") return listOf(q.emails).map((email) => ({ email, name: "", schedule, leaves: [] }));
  if (path === "/directory/attendance-day") {
    const day = String(q.day), work = weekday(day) !== 0;
    return listOf(q.emails).map((email) => {
      const late = same(email + day, 5) === 1 ? 5 + same(day + email, 25) : 0, here = work && same(day + email, 17) !== 3;
      const start = Date.parse(`${day}T10:00:00+04:00`) + late * MIN, end = Date.parse(`${day}T19:05:00+04:00`), out = end < Date.now() ? new Date(end).toISOString() : null;
      if (!here || start > Date.now()) return { email, schedule, workDay: work, attendance: null, leave: null, wfh: false };
      const firstIn = new Date(start).toISOString();
      return { email, schedule, workDay: work, attendance: { status: late ? "late" : "present", firstIn, lastOut: out, sessions: [{ in: firstIn, out }], workedMinutes: Math.round((Math.min(Date.now(), end) - start) / MIN), lateMinutes: late }, leave: null, wfh: false };
    });
  }
  if (path === "/wallet") return wallet(String(q.month || dayOf().slice(0, 7)));
  return [];
}

function wallet(month: string): Any {
  const today = dayOf(), now = today.slice(0, 7), perDay = 200, count = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)), 0)).getUTCDate();
  const days = Array.from({ length: count }, (_, i) => {
    const date = `${month}-${String(i + 1).padStart(2, "0")}`, off = weekday(date) === 0, counted = date <= today, late = !off && i % 11 === 6;
    return {
      date, counted, kind: off ? "week_off" : "present", label: off ? "Day off" : "Worked", credit: i < 30 ? perDay : 0, note: "", checkIn: off || !counted ? null : `${date}T06:0${late ? 9 : 1}:00.000Z`, checkOut: off || date >= today ? null : `${date}T15:05:00.000Z`,
      deductions: late && counted ? [{ reason: "Came in late", amount: 25, days: 0.125 }] : [],
    };
  });
  const sum = (l: number[]) => l.reduce((a, b) => a + b, 0), commission = [{ name: "Course commission", detail: "Made up for the demo", state: month < now ? "paid" : "earned", amount: 1_450, currency: "AED", inBalance: true, note: "" }];
  const credited = sum(days.filter((d) => d.counted).map((d) => d.credit)) + 1_450, deducted = sum(days.flatMap((d) => d.deductions.map((x) => x.amount))), net = month > now ? 0 : credited - deducted, paid = month < now ? net : 0;
  return {
    month, currency: "AED", status: month < now ? "paid" : "in_progress", muted: null, employee: { name: DEMO_ADMIN.name }, salary: { monthly: 6_000, perDay, employedShare: 1 }, days, reconcile: [], commission, items: [],
    totals: { credited, deducted, net, paid, balance: net - paid }, finance: { connected: true, error: "", onHold: "", crmError: "", runNumbers: paid ? [`DEMO-${month}`] : [] },
    payments: paid ? [{ date: `${month}-${String(count).padStart(2, "0")}`, method: "Bank transfer", account: "", label: "Salary", reference: `DEMO-${month}`, amount: paid, note: "", reversed: false }] : [],
  };
}

const KPIS = [
  ["classes", "Classes", 40, [["classes_held", "Classes held", "classes", 20, "up"], ["attendance", "Attendance", "%", 80, "up"], ["late_joins", "Late starts", "times", 2, "down"]]],
  ["meetings", "Student meetings", 35, [["meetings_held", "Meetings held", "meetings", 12, "up"], ["collections", "Paid after a meeting", "AED", 15_000, "up"]]],
  ["reviews", "Reviews", 25, [["rating", "Average rating", "stars", 4.5, "up"], ["low_ratings", "Low ratings", "reviews", 1, "down"]]],
] as const;
const ROLE: Record<string, string> = { chief_mentor: "Chief Mentor", senior_mentor: "Senior Mentor", junior_mentor: "Junior Mentor" };
const until = () => new Date(Date.now() + 30 * DAY).toISOString();

function mentorOf(email: string, month: string): Any | null {
  const m = MENTORS.find((x) => x.email === email);
  if (!m) return null;
  const categories = KPIS.map(([key, name, weight, list]) => {
    const kpis = list.map(([metric, label, unit, target, direction]) => {
      const score = 55 + same(email + month + metric, 46), value = Math.round((direction === "up" ? (target * score) / 100 : target * (2 - score / 100)) * 10) / 10;
      return { metric, name: label, unit, target, effectiveTarget: target, targetFrom: "plan", direction, value, score, mode: "scored", status: "scored", corrected: null };
    });
    const score = Math.round(kpis.reduce((a, k) => a + k.score, 0) / kpis.length);
    return { key, name, weight, share: weight, score, subs: [{ key, name, score, kpis }] };
  });
  return { name: m.name, email: m.email, role: m.role, roleLabel: ROLE[m.role] ?? m.role, coverage: 100, score: Math.round(categories.reduce((a, c) => a + (c.score * c.weight) / 100, 0)), categories };
}

/** Root's /mentor-kpis: one mentor, the team, a correction sent. */
export async function demoKpis(path: string, body?: unknown): Promise<unknown> {
  const url = new URL(path, "http://demo"), month = url.searchParams.get("month") || dayOf().slice(0, 7);
  if (url.pathname === "/corrections") return { ok: true, correction: { ...(body as Any), id: "demo", status: "pending" } };
  if (url.pathname === "/scores") return { month, observationUntil: until(), snapshot: null, categories: KPIS.map(([key, name, share]) => ({ key, name, share })), mentors: listOf(url.searchParams.get("emails")).map((e) => mentorOf(e, month)).filter(Boolean) };
  const email = url.searchParams.get("email") ?? "", mentor = mentorOf(email, month);
  if (!mentor) return { missing: true, message: "No figures for this month" };
  const back = (k: number) => { const [y, m] = month.split("-").map(Number) as [number, number]; return new Date(Date.UTC(y, m - 1 - k, 1)).toISOString().slice(0, 7); };
  const daysIn = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)), 0)).getUTCDate();
  return { month, observationUntil: until(), snapshot: null, elapsed: month < dayOf().slice(0, 7) ? 100 : Math.round((Number(dayOf().slice(8)) / daysIn) * 100), mentor, trend: [3, 2, 1, 0].map((k) => ({ month: back(k), score: mentorOf(email, back(k))!.score })), corrections: [], statusLabels: {} };
}
