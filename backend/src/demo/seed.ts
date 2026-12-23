import { ObjectId } from "mongodb";
import { col } from "../db";
import { isDemoChild } from "./child";
import { creditCommissionFor } from "../functions/creditCommission";
import { applyMeetingOutcome } from "../students/meetingOutcomes";
import { quoteUpgrade } from "../courses/upgradeCalc";
import type { CoursePrice } from "../courses/priceList";
import { demoLms, demoOutcomes } from "./lms";
import { COURSES, CSES, DAY, DEMO_ADMIN, MENTORS, MIN, OFFICE, STAFF, STUDENTS, TEAMS, at, dayOf, idOf, rng, type DemoStudent, type Staff } from "./people";

/*
 * The demo's made-up CS Portal (demo/inside.ts): three teams, their students, and a hundred days of what the pages
 * show — requests at every stage, meetings, follow-ups, commission. Nothing here is copied from anywhere: people and
 * MT5 numbers are invented (demo/people.ts), courses have made-up names and prices. The same seed gives the same
 * people; dates are counted back from now, so "today" and "this month" are never empty.
 */
type Row = Record<string, any>;
const oid = (id: string) => new ObjectId(id);
const FX = 3.67;
const cents = (n: number) => Math.round(n * 100) / 100;

export async function seedDemo(): Promise<void> {
  if (!isDemoChild()) throw new Error("Only the demo's own database is filled");
  const r = rng(23), nowMs = Date.now(), now = new Date(nowMs).toISOString();
  const put = async (name: string, rows: Row[]) => { if (rows.length) await col(name).insertMany(rows as any[], { ordered: true }); };
  /** A time on a day gone by; today's are fitted between midnight and now. */
  const t = (ago: number, hour = 12, minute = 0): string => {
    if (ago > 0) return at(ago, hour, minute);
    const start = Date.parse(at(0, 0));
    return new Date(start + (nowMs - start) * ((hour * 60 + minute) / 1440)).toISOString();
  };
  const after = (iso: string, minutes: number) => new Date(Math.min(nowMs, Date.parse(iso) + minutes * MIN)).toISOString();
  /** `n` things over the hundred days: a few today, more lately, the rest spread. */
  const spread = (n: number, today: number) => Array.from({ length: n }, (_, i) => (i < today ? 0 : 1 + Math.floor(98 * ((i - today) / Math.max(1, n - today)) ** 1.15)));
  const staffOf = (role: string) => OFFICE.filter((o) => o.role === role);
  const broker = staffOf("broker_admin")[0]!, finance = staffOf("finance_admin")[0]!, desks = staffOf("mt5_desk"), manager = OFFICE[0]!;
  const by = (o: { id: string; name: string }) => ({ requested_by_id: o.id, requested_by_name: o.name });

  // ─── People, roles, plans ───────────────────────────────────────────────────
  const plan = (n: number, name: string, scale: number) => {
    const levels = (list: [string, number][]) => list.map(([label, percentage], i) => ({ level: i + 1, label, percentage: cents(percentage * scale), pool: false }));
    return {
      _id: oid(idOf("20", n)), name, active: true, description: "Made up for the demo", meeting_mentor_pct: null,
      bonus_with_levels: levels([["CS", 2], ["CS Manager", 0.5], ["Junior Mentor", 1], ["Senior Mentor", 1], ["Chief Mentor", 2]]),
      bonus_without_levels: levels([["CS", 3], ["CS Manager", 0.5], ["Junior Mentor", 1], ["Senior Mentor", 1], ["Chief Mentor", 2]]),
      deposit_levels: levels([["CS", 1], ["CS Manager", 0.25], ["Junior Mentor", 0.5], ["Senior Mentor", 0.5], ["Chief Mentor", 1]]), created_date: at(99, 9), updated_date: at(99, 9),
    };
  };
  await put("commission_plans", [plan(1, "CS Plan", 1), plan(2, "Mentor Plan", 1.25)]);
  const user = (p: { id: string; name: string; email: string; role: string }, more: Row = {}) =>
    ({ _id: oid(p.id), full_name: p.name, email: p.email, app_role: p.role, role: "user", status: "active", commission_rate: 4, upline_commission_percentage: 0, created_date: at(99, 9), updated_date: at(20, 9), ...more });
  await put("users", [
    user({ ...DEMO_ADMIN, role: "super_admin" }, { created_date: at(100, 9) }),
    ...STAFF.map((s, i) => user(s, {
      created_date: at(99, 9, i), extension: s.role === "cs" ? String(200 + i) : "", extension_source: "manual", commission_plan_id: idOf("20", s.role === "cs" ? 1 : 2), commission_plan_name: s.role === "cs" ? "CS Plan" : "Mentor Plan",
      ...(s.head === null ? { team_name: s.team, team_location: s.location } : { up_head_id: STAFF[s.head]!.id, up_head_name: STAFF[s.head]!.name }),
    })),
    ...OFFICE.map((o, i) => user(o, o.role === "cs_manager" ? { all_teams_cs_manager: i === 0, commission_plan_id: idOf("20", 2), ...(i === 0 ? {} : { up_head_id: STAFF[16]!.id, up_head_name: STAFF[16]!.name }) } : {})),
  ]);
  const page = (role_key: string, name: string, data_scope: string, page_permissions: string[]) => ({ role_key, name, data_scope, page_permissions, active: true, created_date: at(99, 9), updated_date: at(99, 9) });
  for (const doc of [
    page("cs", "CS", "own", ["Dashboard", "Students", "StudentFollowups", "FundingRequests", "MyFundingRequests", "MeetingsDone", "Reminders", "SupportTickets", "WhatsApp"]),
    page("cs_manager", "CS Manager", "all", ["Dashboard", "Students", "StudentFollowups", "FundingRequests", "MeetingRequests", "MeetingsDone", "MeetingsReport", "Teams", "Reports"]),
  ]) await col("commission_roles").updateOne({ role_key: doc.role_key }, { $set: doc }, { upsert: true });
  await put("transaction_tags", COURSES.map((c, i) => ({ _id: oid(idOf("21", i + 1)), name: c.name, color: ["#0ea5e9", "#22c55e", "#f59e0b", "#6366f1", "#ec4899", "#14b8a6"][i], bonus_type: i < 2 ? "without" : "with", active: true, price: c.fullAed, currency: "AED", bonus_usd: c.flatBonusUsd ?? 400 * i, created_date: at(99, 9) })));
  await put("student_tags", [["Evening learner", "#6366f1"], ["Prefers WhatsApp", "#22c55e"], ["Referred a friend", "#f59e0b"], ["Needs a mentor call", "#ef4444"]].map(([name, color]) => ({ name, color, kind: "custom", active: true, created_date: at(90, 9) })));
  await put("settings", [
    { key: "cse_price_list", courses: COURSES, updated_by: DEMO_ADMIN.name, updated_at: at(60, 10) },
    { key: "cs_tv_token", value: "demo-tv", created_date: at(90, 9) },
  ]);
  await put("loyalty_commission_rules", [{ course: "Mentorship Programme", course_key: "mentorship programme", recipient_id: STAFF[0]!.id, recipient_name: STAFF[0]!.name, percentage: 0.5, active: true, created_date: at(80, 9), created_by_name: DEMO_ADMIN.name, updated_date: at(80, 9), updated_by_name: DEMO_ADMIN.name, history: [] }]);

  // ─── Students ───────────────────────────────────────────────────────────────
  const teamLead = (cs: Staff) => STAFF.find((s) => s.team === cs.team && s.role === "chief_mentor")!, senior = (cs: Staff) => STAFF.find((s) => s.team === cs.team && s.role === "senior_mentor")!;
  const mt5Of = (s: DemoStudent) => ({ mt5_login: String(990_000_000 + s.n * 7 + 1), mt5_email: s.email });
  const onboarded = (s: DemoStudent) => s.n >= 12 || s.n % 3 === 2, hasMt5 = (s: DemoStudent) => onboarded(s) && s.n % 7 !== 3;
  const who = (s: DemoStudent) => ({ student_id: s.id, student_name: s.name, student_code: s.code });
  const theirs = (s: DemoStudent) => ({ primary_mentor_id: s.cs.id, primary_mentor_name: s.cs.name });
  const { students: seen } = (await demoLms("/class-attendance", { method: "POST", body: { emails: STUDENTS.map((s) => s.email) } })) as { students: Row[] };
  const classesOf = new Map(seen.map((x) => [x.email, x]));
  await put("students", STUDENTS.map((s) => {
    const joined = t(s.joined, 9 + (s.n % 9), (s.n * 7) % 60), c = COURSES[s.course]!, seenC = classesOf.get(s.email)!, tracker = s.n % 6 === 2 && s.course > 1, paid = tracker ? cents(c.fullAed * 0.5) : c.fullAed;
    const free = s.n % 33 === 20, gone = s.n % 40 === 31;
    return {
      _id: oid(s.id), student_code: s.code, full_name: s.name, email: s.email, mt5_email: hasMt5(s) ? s.email : "", phone: s.n === 57 ? STUDENTS[24]!.phone : s.phone, country: s.country, language: r.pick(["English", "Arabic", "Hindi", "Malayalam"]), location: s.city, gender: r.pick(["Male", "Female"]),
      sales_crm: s.cs.location === "bangalore" ? "banglore" : r.pick(["delta", "delta", "remote"]), closed_by: [{ email: STAFF[0]!.email.replace("nadia.farouk", "sales.person"), name: "Sales Person", crm: "delta" }],
      ...(free ? { primary_mentor_id: "", primary_mentor_name: "", assignment_status: "open_pool" } : { ...theirs(s), team_id: teamLead(s.cs).id, team_name: s.cs.team, senior_mentor_id: senior(s.cs).id, senior_mentor_name: senior(s.cs).name, assigned_at: joined }),
      ...(s.n % 15 === 6 ? { common_cs: [{ id: CSES[(CSES.indexOf(s.cs) + 1) % CSES.length]!.id, name: CSES[(CSES.indexOf(s.cs) + 1) % CSES.length]!.name }] } : {}),
      status: "active", student_level: s.n % 4 ? "LEVEL_1" : "LEVEL_2", ...(s.n % 13 === 5 ? { enrolment_status: "closed" } : s.n % 17 === 9 ? { enrolment_status: "old" } : {}), ...(gone ? { not_student: true, not_student_at: t(9), not_student_by: DEMO_ADMIN.name, not_student_reason: "Asked for information only" } : {}),
      tags: s.n % 5 === 0 ? ["Prefers WhatsApp"] : s.n % 11 === 3 ? ["Needs a mentor call"] : [], priority: ["", "high", "medium", "low"][s.n % 4], birth_date: `19${80 + (s.n % 19)}-${String((s.n % 12) + 1).padStart(2, "0")}-${String((s.n % 27) + 1).padStart(2, "0")}`,
      onboarded: onboarded(s), ...(onboarded(s) ? { onboarded_at: after(joined, 180 + (s.n % 5) * 60), onboarded_by_name: s.cs.name } : {}), ...(s.n < 5 && !free ? { new_for_id: s.cs.id, new_since: joined } : {}),
      last_call_at: s.n % 4 ? t(s.n % 21, 14) : null, last_whatsapp_at: s.n % 3 ? t(s.n % 15, 16) : null, date_of_joining: joined.slice(0, 10), created_date: joined, updated_date: joined,
      ...(s.lms ? {
        lms_account: { exists: true, checked_at: now }, lms_user_id: s.id, lms_course: c.name, lms_courses: [{ course_id: idOf("1a", s.course + 1), title: c.name, program: "Forex", academy: s.cs.location === "bangalore" ? "Bangalore" : "Dubai", status: "active", progress: s.progress, access: "part" }],
        lms_classes: { attended: seenC.attended, missed: seenC.missed, upcoming: seenC.upcoming, booked: seenC.booked, cancelled: seenC.cancelled, last_attended_at: seenC.lastAttendedAt, checked_at: now },
      } : { lms_account: { exists: false, checked_at: now } }),
      finance_invoice_id: idOf("22", s.n + 1),
      course_fees: [{
        invoice_id: idOf("22", s.n + 1), invoice_number: `DEMO-${10001 + s.n}`, course: c.name, currency: "AED", fee_minor: c.fullAed * 100, total_minor: c.fullAed * 100, paid_minor: paid * 100, balance_minor: (c.fullAed - paid) * 100, status: tracker ? "partial" : "paid", next_due_on: tracker ? dayOf((s.n % 20) - 9) : null,
        payments: [{ amount_minor: paid * 100, paid_on: joined.slice(0, 10), method: "Card" }], bonus_given: s.n % 4 === 1, bonus_minor: s.n % 4 === 1 ? 20_000 : 0, bonus_currency: "USD", recorded_at: joined, ...(tracker ? { source: "cs_tracker" } : {}),
      }],
    };
  }));
  const active = STUDENTS.filter((s) => s.n % 33 !== 20 && s.n % 40 !== 31);
  await put("mt5_accounts", STUDENTS.filter(hasMt5).map((s) => ({ student_id: s.id, student_name: s.name, student_code: s.code, ...mt5Of(s), server: "Demo-Server", status: "active", created_date: t(s.joined, 18), created_by_name: s.cs.name })));
  await put("student_history", STUDENTS.flatMap((s) => {
    const joined = t(s.joined, 9 + (s.n % 9)), line = (minutes: number, type: string, text: string, p: { id: string; name: string } = s.cs) => ({ student_id: s.id, at: after(joined, minutes), type, text, by_id: p.id, by_name: p.name });
    return [line(0, "created", `${s.name} came from Sales`, manager), line(5, "assigned", `Given to ${s.cs.name}`, manager), ...(onboarded(s) ? [line(190, "onboarded", "Onboarded: welcome call done")] : []), ...(hasMt5(s) ? [line(240, "mt5", `MT5 ${mt5Of(s).mt5_login} saved`)] : [])];
  }));

  // ─── Funding: course payments (their bonus), deposits, withdrawals ───────────
  const txs: Row[] = [], withdrawals: Row[] = [];
  const PAY = ["Card", "Bank transfer", "Cash", "POS", "Tabby", "Payment link"];
  const outcomes = demoOutcomes();
  const base = (s: DemoStudent, n: number, type: string, requested: string) => ({
    _id: oid(idOf("23", n)), type, ...who(s), student_email: s.email, ...theirs(s), senior_mentor_id: senior(s.cs).id, senior_mentor_name: senior(s.cs).name, initiating_mentor_id: s.cs.id, initiating_mentor_name: s.cs.name, ...by(s.cs), requested_at: requested, created_date: requested, updated_date: requested,
    ...mt5Of(s), payment_method: PAY[n % PAY.length], amount_currency: "AED", fx_rate_aed_per_usd: FX, notes: "",
  });
  const approved = (requested: string, n: number) => ({ status: "APPROVED", approved_at: after(requested, 60 + (n % 6) * 40), approved_by_id: broker.id, approved_by_name: broker.name, transaction_id: `DEMO-TX-${70000 + n}`, finance_approval: { state: "decided", decision: "approved", decided_at: after(requested, 40 + (n % 6) * 30), decided_by: finance.name } });
  /** What becomes of the newest ones: every stage a request can be at. */
  const STAGES: ((at: string, n: number) => Row)[] = [
    () => ({ status: "PENDING", finance_approval: { state: "decided", decision: "approved", decided_at: now, decided_by: finance.name } }),
    () => ({ status: "PENDING", finance_approval: { state: "sent", sent_at: now, attempts: 1 } }),
    (a) => ({ status: "PENDING", finance_approval: { state: "decided", decision: "approved" }, returned: { at: after(a, 90), by_name: broker.name, note: "The MT5 login has a digit missing" } }),
    (a) => ({ status: "REJECTED", approved_at: after(a, 90), approved_by_name: finance.name, rejection_reason: "The receipt is for another payment", finance_approval: { state: "decided", decision: "rejected", sent_back: true } }),
  ];
  let n = 0;
  spread(150, 7).forEach((ago, i) => {
    const s = active[(i * 13 + 5) % active.length]!, c = COURSES[[0, 1, 2, 3, 4, 2, 3, 5][i % 8]!]!, requested = t(ago, 10 + (i % 9), (i * 11) % 60);
    const partial = c.planAed !== null && i % 3 !== 0, aed = partial ? 2_000 + 1_000 * (i % 3) : c.fullAed, usd = cents(aed / FX), full = c.flatBonusUsd ?? Math.round((c.planAed ?? c.fullAed) / 2_000) * 400;
    // Six of today's seven and nearly all the older ones are through; the days between show every stage.
    const stage = i >= 7 && i < 27 ? STAGES[i % 4]!(requested, i) : i % 19 === 12 ? STAGES[3]!(requested, i) : i % 31 === 14 ? { status: "CANCELLED", cancelled_at: after(requested, 60), cancelled_by_name: s.cs.name } : approved(requested, i);
    const met = outcomes.find((m) => m.attendees[0]?.email === s.email && m.startsAt < requested), mentor = met && MENTORS.find((m) => m.email === met.mentor.email);
    const done: Row = {
      ...base(s, ++n, "BONUS", requested), amount_original: aed, amount_aed: aed, amount_usd: usd, tags: [c.name],
      course_payment: { product: c.name, price: c.fullAed, price_currency: "AED", bonus_full_usd: full, plan_aed: c.planAed ?? c.fullAed, instalments: partial ? 4 : 1, with_bonus: true, kind: partial ? "partial" : "full", paid_today_aed: aed, bonus_usd: partial ? Math.round(aed / 2_000) * 200 : full, short_aed: 0 },
      ...(met && mentor && i % 3 !== 1 ? { meeting_mentor_id: mentor.id, meeting_mentor_name: mentor.name, meeting_link: { meeting_id: met.id, title: met.title, starts_at: met.startsAt } } : { meeting_mentor_none: true }), ...stage,
    };
    txs.push(done);
    if (done.status === "REJECTED" || done.status === "CANCELLED") withdrawals.push({ _id: idOf("23", n), funding_id: idOf("23", n), student_name: s.name, student_code: s.code, product: c.name, amount_aed: aed, org: s.cs.location === "bangalore" ? "bangalore" : "delta_hq", queued_at: done.updated_date, state: "done", why: done.status === "REJECTED" ? "rejected" : "cancelled", by_name: s.cs.name, reason: "Asked by the student", attempts: 1, last_error: null });
  });
  spread(105, 4).forEach((ago, i) => {
    const s = active[(i * 17 + 3) % active.length]!, out = i % 5 === 4, requested = t(ago, 9 + (i % 10), (i * 17) % 60), usd = out ? 150 + (i % 6) * 100 : 500 + (i % 9) * 350;
    const stage = i >= 4 && i < 12 ? (out || i % 2 ? { status: "PENDING" } : STAGES[1]!(requested, i)) : i % 17 === 13 ? { status: "REJECTED", approved_at: after(requested, 80), approved_by_name: broker.name, rejection_reason: "The amount does not match the receipt" } : approved(requested, 200 + i);
    txs.push({ ...base(s, ++n, out ? "WITHDRAWAL" : "DEPOSIT", requested), amount_original: usd, amount_currency: "USD", amount_usd: usd, amount_aed: cents(usd * FX), tags: [], ...stage });
  });
  // Bonuses promised at a sales close: some to raise, some waiting for the rest of the fee, some done.
  active.filter((s) => s.n % 4 === 1).slice(0, 22).forEach((s, i) => {
    if (i % 4 === 0) return;   // not raised yet: "needs the call"
    const requested = t(Math.max(0, s.joined - 1), 15, i), c = COURSES[s.course]!;
    txs.push({ ...base(s, ++n, "BONUS", requested), amount_original: 200, amount_currency: "USD", amount_usd: 200, amount_aed: cents(200 * FX), tags: [c.name], bonus_credit: "sales_close", sales_close: { course: c.name, invoice_id: idOf("22", s.n + 1), invoice_number: `DEMO-${10001 + s.n}` }, ...(i % 3 ? approved(requested, 400 + i) : { status: "PENDING" }) });
  });
  await put("funding_transactions", txs);
  await put("finance_withdrawals", withdrawals);
  // Commission as the portal itself works it out, dated when each request was approved.
  const paid = txs.filter((x) => x.status === "APPROVED");
  for (let i = 0; i < paid.length; i += 25) await Promise.all(paid.slice(i, i + 25).map((x) => creditCommissionFor(String(x._id))));
  const month = dayOf().slice(0, 7);
  await col("commission_credits").bulkWrite(paid.map((x) => ({ updateMany: { filter: { transaction_id: String(x._id) }, update: { $set: { created_date: x.approved_at, updated_date: x.approved_at, ...(x.approved_at.slice(0, 7) < month ? { status: "released", released_at: x.approved_at } : {}) } } } })));
  await put("credit_requests", txs.filter((x) => x.type === "BONUS" && x.status === "APPROVED").slice(3, 15).map((x, i) => ({
    student_id: x.student_id, student_name: x.student_name, student_code: x.student_code, cs_id: x.primary_mentor_id, cs_name: x.primary_mentor_name, team_name: STAFF.find((s) => s.id === x.primary_mentor_id)!.team, funding_tx_id: String(x._id), mt5_login: x.mt5_login, amount: 200 + i * 50, amount_usd: 200 + i * 50, currency: "USD",
    note: "The bonus is approved but the student does not see it in MT5", screenshot_url: "", screenshot_name: "", status: ["open", "open", "credited", "already_credited", "rejected", "open"][i % 6], raised_by_id: x.primary_mentor_id, raised_by_name: x.primary_mentor_name, raised_by_role: "cs", raised_at: t(i, 13), updated_at: t(i, 15),
    ...(i % 6 > 1 && i % 6 < 5 ? { decided: { at: t(i, 15), by_name: broker.name, transaction_id: `DEMO-CR-${i + 1}`, note: "Checked in MT5" } } : {}),
  })));

  // ─── Course upgrades and what was paid on them ───────────────────────────────
  const list = COURSES as unknown as CoursePrice[], upgrades: Row[] = [], pays: Row[] = [];
  active.filter((s) => s.course === 2 || s.course === 3).slice(0, 26).forEach((s, i) => {
    const code = (s.course === 2 ? "DSLP_PRO" : "DQMP") as any, had = [{ code: COURSES[s.course]!.code as any, paidAed: COURSES[s.course]!.fullAed }];
    const quote = quoteUpgrade(code, i % 3 ? "installments" : "full", had, list), upgradeId = idOf("24", i + 1), created = t(3 + i * 3, 11);
    const status = i % 9 === 8 ? "cancelled" : i % 5 === 3 ? "done" : "open";
    upgrades.push({ _id: oid(upgradeId), student_id: s.id, course: code, plan: quote.plan, quote, status, created_by: s.cs.id, created_by_name: s.cs.name, created_at: created, updated_at: created });
    (status === "done" ? quote.schedule : quote.schedule.slice(0, 1 + (i % 3))).forEach((amount, k) => {
      const st = status !== "done" && k === i % 3 ? "pending" : "approved", when = t(Math.max(0, 3 + i * 3 - k * 7), 12 + k);
      pays.push({ _id: oid(idOf("25", pays.length + 1)), upgrade_id: upgradeId, student_id: s.id, amount_aed: amount, ...(st === "approved" ? { approved_amount_aed: amount, transaction_id: `DEMO-UP-${pays.length + 1}`, decided_by_name: finance.name, decided_at: after(when, 90) } : {}), method: PAY[k % 4], paid_on: when.slice(0, 10), note: "", status: st, reason: "", recorded_at: when, recorded_by: s.cs.id, recorded_by_name: s.cs.name });
    });
  });
  await put("course_upgrades", upgrades);
  await put("course_payments", pays);
  await put("student_courses", active.filter((s) => s.course > 0).map((s) => ({ student_id: s.id, owned: [{ code: COURSES[s.course]!.code, plan: "full", paid_aed: COURSES[s.course]!.fullAed }], entered_by_name: s.cs.name, entered_at: t(s.joined, 16) })));

  // ─── Follow-ups, meetings, calls ─────────────────────────────────────────────
  const ST = ["New", "Interested", "Ready to Join", "Not Interested", "Active Student", "Concern – In Progress", "Mentor Call Requested", "No Response", "Call Not Answered", "Ready to Upgrade", "Balance Payment Pending", "Concern – Resolved"];
  const CAT = ["feedback_call", "course_pitch", "onboarding_call", "payment_followup"], SAID = ["Will talk it over at home", "Asked for the class times", "Wants to pay in parts", "Happy with the last class", "Asked to be called next week"];
  const follow = Array.from({ length: 110 }, (_, i) => {
    const s = active[(i * 7 + 2) % active.length]!, ago = 1 + (i % 45), next = i < 9 ? 0 : i % 3 === 0 ? (i % 8) + 1 : -((i % 14) + 1), created = t(ago + 5, 11);
    return { _id: oid(idOf("26", i + 1)), student_id: s.id, target_outcome: i % 6 === 5 ? "Onboarding call" : COURSES[(i * 5 + 1) % 6]!.name, stage: ST[i % ST.length], last_contact_date: dayOf(ago), next_followup_date: dayOf(next), next_followup_time: i % 4 ? "" : `${String(11 + (i % 7))}:30`, followup_count: 1 + (i % 4), client_said: SAID[i % 5], objection_reason: i % 7 ? "" : "The price", converted_date: "", deal_value: i % 3 ? null : 5_000, notes: "", created_by_id: s.cs.id, created_by_name: s.cs.name, created_date: created, updated_date: t(ago, 15), category: CAT[i % 4], category_sub: "" };
  });
  await put("student_followups", follow);
  await put("student_followup_events", follow.flatMap((f, i) => [
    { followup_id: String(f._id), student_id: f.student_id, at: f.created_date, by_id: f.created_by_id, by_name: f.created_by_name, kind: "created", stage_to: "New" },
    { followup_id: String(f._id), student_id: f.student_id, at: f.updated_date, by_id: f.created_by_id, by_name: f.created_by_name, kind: "logged", stage_from: "New", stage_to: f.stage, client_said: SAID[i % 5], notes: "", next_followup_date: f.next_followup_date },
  ]));
  await put("followup_reminders", [0, 1, 2, 3].flatMap((ago) => CSES.map((c, i) => {
    const day = dayOf(ago), mine = follow.filter((f) => f.created_by_id === c.id), sent = t(ago, 10), failed = i === 7 && ago > 1;
    return { key: `${day}|${c.id}`, date: day, mentor_id: c.id, mentor_name: c.name, to: c.email, followup_ids: mine.map((f) => String(f._id)), due_today: mine.filter((_, k) => k % 3 === 0).length, overdue: mine.filter((_, k) => k % 3 === 1).length, tomorrow: mine.filter((_, k) => k % 3 === 2).length,
      items: mine.map((f, k) => { const s = STUDENTS.find((x) => x.id === f.student_id)!; return { followup_id: String(f._id), ...who(s), status: ["DUE TODAY", "OVERDUE", "TOMORROW"][k % 3], next_followup_date: f.next_followup_date, target_outcome: f.target_outcome, stage: f.stage }; }), status: failed ? "failed" : "sent", reason_code: null, reason: failed ? "The address did not accept it" : "", attempts: 1, token: `demo-${ago}-${i}-0000000000`, seen_at: i % 3 ? after(sent, 25) : null, seen_count: i % 3 ? 1 : 0, triggered_by: "schedule", history: [], created_at: sent, updated_at: sent, last_attempt_at: sent, sent_at: failed ? null : sent };
  })));
  // How meetings went, put on the students by the portal's own code, oldest first.
  const lately = outcomes.filter((m) => m.outcome.filledAt > at(40, 0)).sort((a, b) => a.outcome.filledAt.localeCompare(b.outcome.filledAt));
  for (const m of lately) await applyMeetingOutcome(m as any, new Date(m.outcome.filledAt));
  await put("meeting_requests", Array.from({ length: 24 }, (_, i) => {
    const s = active[(i * 9 + 1) % active.length]!, status = ["pending", "pending", "approved", "rejected", "pending", "approved", "blocked", "cancelled"][i % 8]!, requested = t(Math.floor(i / 3), 10 + (i % 8));
    return { _id: oid(idOf("27", i + 1)), number: 101 + i, ...who(s), student_email: s.email, cs_ids: [s.cs.id], cs_name: s.cs.name, location: s.cs.location, mentor_id: s.mentor.id, mentor_name: s.mentor.name, mentor_email: s.mentor.email, title: `Course talk with ${s.name}`, category: "course_pitch", course: "", duration_mins: 45, mode: i % 2 ? "online" : "cs", in_person: false, location_text: "", notes: "They would like to know what comes next", status, requested_at: requested, created_date: requested, updated_date: requested, requested_by_id: s.mentor.id, requested_by_name: s.mentor.name,
      ...(status === "approved" ? { decided_at: after(requested, 60), decided_by_name: s.cs.name, scheduled_start: at(-(i % 4) - 1, 14) } : status === "rejected" ? { decided_at: after(requested, 60), decided_by_name: s.cs.name, reject_reason: "They asked to wait until next month" } : {}) };
  }));
  await put("payment_verifications", lately.filter((m) => m.outcome.stage === "interested").filter((_, i) => i % 3 === 0).map((m, i) => {
    const s = STUDENTS.find((x) => x.email === m.attendees[0].email)!, kind = ["confirmed", "changed", "declined", "unreachable"][i % 4]!;
    return { _id: `${m.id}|${s.id}`, meeting_id: m.id, student_id: s.id, confirmation: kind, date: kind === "changed" ? dayOf(-4) : m.outcome.paymentDate, mode: m.outcome.paymentMode, reason: kind === "declined" ? "They decided to wait" : "", note: "", by_id: s.cs.id, by_name: s.cs.name, at: after(m.outcome.filledAt, 300) };
  }));
  const asked = ((await demoLms("/meeting-outcomes/meetings", { query: { from: dayOf(1), to: dayOf() } })) as { meetings: Row[] }).meetings.filter((m) => m.status === "waiting" || m.status === "done").slice(0, 4);
  await put("meeting_status_checks", asked.map((m, i) => {
    const s = STUDENTS.find((x) => x.email === m.attendees[0].email)!;
    return { _id: m.id, meeting_id: m.id, title: m.title, category: m.category, starts_at: m.startsAt, ends_at: m.endsAt, duration_mins: m.durationMins, in_person: m.inPerson, location_text: m.location, mentor: m.mentor, booked_by: m.bookedByEmail, attendees: [s.name], student: { id: s.id, name: s.name, code: s.code, cs_name: s.cs.name }, assignee_ids: [i ? s.cs.id : DEMO_ADMIN.id], area: s.cs.location, status: "asked", asked_at: after(m.startsAt, 10), history: [], created_date: after(m.startsAt, 10) };
  }));
  await put("student_calls", spread(420, 16).map((ago, i) => {
    const s = active[(i * 7) % active.length]!, inbound = i % 4 === 0, answered = i % 5 !== 2, u = s.cs, started = t(ago, 9 + (i % 10), (i * 13) % 60), ext = String(200 + STAFF.indexOf(u));
    return { key: `call:demo-${i + 1}`, call_id: String(i + 1), segment_id: "1", started_at: started, direction: inbound ? "in" : "out", status: answered ? "answered" : inbound ? "missed" : "no_answer", answered, talk_seconds: answered ? 40 + ((i * 37) % 700) : 0, ring_seconds: 5 + (i % 20), number: s.phone, number_key: s.phone.slice(-9), extension: ext, agent_name: u.name, recording_ids: [], recording_url: "", reason: "", rows: 1, not_student: false, ...who(s), mentor_id: s.cs.id, user_id: u.id, user_name: u.name, synced_at: now, created_at: started };
  }));
  await put("mt5_calls", Array.from({ length: 34 }, (_, i) => {
    const s = active.filter(onboarded)[(i * 4 + 1) % 100]!, desk = desks[i % 2]!, status = i < 6 ? "booked" : i < 12 ? "booked" : i % 4 === 3 ? "sent_back" : "collected", callAt = i < 3 ? new Date(nowMs + (i + 1) * 45 * MIN).toISOString() : i < 6 ? new Date(nowMs - i * 30 * MIN).toISOString() : i < 12 ? at(5 - i, 11 + (i % 6)) : t(1 + (i % 26), 13);
    return { ...who(s), phone: s.phone, cs_id: s.cs.id, cs_name: s.cs.name, desk_id: desk.id, desk_name: desk.name, call_at: callAt, status, note: "Best reached in the afternoon", booked_by_id: s.cs.id, booked_by_name: s.cs.name, reminder: {}, created_date: t(1 + (i % 26), 10), updated_date: t(1 + (i % 26), 14),
      ...(status === "collected" ? { ...mt5Of(s), mt5_server: "Demo-Server", done_at: t(1 + (i % 26), 14), done_by_id: desk.id, done_by_name: desk.name } : status === "sent_back" ? { reason: r.pick(["no_answer", "not_ready", "wrong_number"]), outcome_note: "Tried twice", done_at: t(1 + (i % 26), 14), done_by_id: desk.id, done_by_name: desk.name } : {}) };
  }));
  await put("class_completions", active.filter((s) => s.lms).slice(0, 40).flatMap((s, i) => {
    const c = classesOf.get(s.email)?.classes.find((x: Row) => x.status === "attended");
    if (!c) return [];
    const ended = new Date(Date.parse(c.startsAt) + 60 * MIN).toISOString();
    return [{ _id: `demo-${c.bookingId}`, ...who(s), class: { id: c.classId, title: c.title, course: c.course, mentor: c.mentor, academy: c.academy, startsAt: c.startsAt, durationMins: 60, endedAt: ended, endSource: "schedule", heldIn: "online", attendance: "attended", attendedAt: c.attendedAt }, ended_at: ended, notify_at: ended, notified_at: ended, told_to: s.cs.id, told: [s.cs.id], ...(i % 3 === 0 ? { called_at: after(ended, 200) } : {}) }];
  }));

  // ─── Programs, payment links, invoices ───────────────────────────────────────
  const programs = (await demoLms("/programs")) as Row[];
  await put("program_teams", programs.map((p, i) => { const lead = MENTORS.filter((m) => m.role === "chief_mentor")[i % 3]!; return { program_id: p.id, teams: [{ id: lead.id, name: TEAMS[i % 3]!.name }], team_id: lead.id, team_name: TEAMS[i % 3]!.name, set_by_name: p.createdByName, set_at: at(30, 10) }; }));
  await put("program_notices", programs.flatMap((p) => p.students.map((x: Row, i: number) => {
    const s = STUDENTS.find((y) => y.id === x.id)!;
    return { program_id: p.id, program_title: p.title, student_email: s.email, student_id: s.id, student_name: s.name, cs_id: s.cs.id, cs_name: s.cs.name, email: { status: "sent", at: at(20, 11) }, whatsapp: { status: i % 4 ? "sent" : "no_whatsapp", at: at(20, 11) }, sending: false, response: ["confirmed", "confirmed", null, "declined"][i % 4], responded_via: i % 4 === 2 ? null : "whatsapp", responded_at: i % 4 === 2 ? null : at(19, 12), created_date: at(20, 11) };
  })));
  await put("payment_link_requests", Array.from({ length: 28 }, (_, i) => {
    const s = active[(i * 11 + 4) % active.length]!, status = ["pending", "approved", "approved", "pending", "rejected", "approved", "cancelled"][i % 7]!, created = t(Math.floor(i / 2), 10 + (i % 8));
    return { ...who(s), team_name: s.cs.team, amount: 1_000 + (i % 6) * 750, currency: "AED", description: COURSES[i % 6]!.name, note: "", platform: ["tabby", "tamara", "smartinvoice", "billxpro"][i % 4], status, requested_by_id: s.cs.id, requested_by_name: s.cs.name, requested_by_email: s.cs.email, created_at: created, updated_at: created, ...(status === "approved" ? { url: `https://pay.cs-demo.example/${i + 1}`, approved_by_name: finance.name, approved_at: after(created, 45) } : status === "rejected" ? { reject_reason: "Asked twice" } : {}) };
  }));
  await put("zoho_invoices", STUDENTS.filter((s) => s.n % 2 === 0).map((s, i) => {
    const total = COURSES[s.course]!.fullAed, balance = i % 6 === 2 ? total / 2 : 0, linked = i % 8 !== 5;
    return { zoho_invoice_id: `demo-${i + 1}`, number: `DEMO-INV-${1001 + i}`, date: dayOf(400 + i * 5), status: balance ? "Overdue" : "Closed", currency: "AED", total, paid: total - balance, balance, sales_person: "Sales Person", customer: { zoho_id: `demo-c-${i + 1}`, name: s.name, email: s.email, phone: s.phone }, items: [{ name: COURSES[s.course]!.name, quantity: 1, price: total, total }], file: "demo", student_id: linked ? s.id : null, ...(linked ? { student_name: s.name, student_code: s.code } : {}), match: linked ? "email" : "none" };
  }));

  // ─── What people wrote down ──────────────────────────────────────────────────
  await put("reminders", Array.from({ length: 26 }, (_, i) => {
    const s = active[(i * 3) % active.length]!, own = i < 12 ? { owner_id: DEMO_ADMIN.id, owner_name: DEMO_ADMIN.name } : { owner_id: s.cs.id, owner_name: s.cs.name }, done = i % 5 === 4;
    return { ...own, title: ["Call about the next course", "Send the class times", "Check the receipt", "Ask how the class went"][i % 4], note: "", remind_at: i % 3 ? at(-(i % 6), 15) : t(i % 4, 11), ...who(s), done, ...(done ? { done_at: t(1), done_note: "Done" } : {}), created_at: t(3), updated_at: t(3), warned_at: null, notified_at: null };
  }));
  await put("tickets", Array.from({ length: 22 }, (_, i) => {
    const s = active[(i * 8) % active.length]!, status = ["open", "in_progress", "resolved", "closed"][i % 4]!, created = t(i, 11);
    return { _id: oid(idOf("28", i + 1)), ticket_number: `TKT-${String(1001 + i)}`, title: ["MT5 login does not open", "Bonus not showing yet", "Student wants another mentor", "Class time clash"][i % 4], description: "Please have a look when you can.", category: ["technical", "commission", "student", "general"][i % 4], priority: ["high", "medium", "low"][i % 3], status, created_by_id: s.cs.id, created_by_name: s.cs.name, assigned_to_role: "admin", assigned_to_id: OFFICE[8]!.id, assigned_to_name: OFFICE[8]!.name, student_id: s.id, student_name: s.name, screenshot_url: "", escalated: i % 9 === 0, created_date: created, updated_date: created };
  }));
  await put("ticket_messages", Array.from({ length: 44 }, (_, i) => ({ ticket_id: idOf("28", (i >> 1) + 1), sender_id: i % 2 ? OFFICE[8]!.id : CSES[i % 12]!.id, sender_name: i % 2 ? OFFICE[8]!.name : CSES[i % 12]!.name, sender_role: i % 2 ? "admin" : "cs", message: i % 2 ? "Thank you, we are looking at it." : "Please have a look when you can.", created_date: after(t(i >> 1, 11), (i % 2) * 40) })));
  await put("student_requests", Array.from({ length: 16 }, (_, i) => {
    const s = active[(i * 6 + 3) % active.length]!, other = CSES.find((c) => c.team === s.cs.team && c !== s.cs)!;
    return { request_type: i % 4 === 1 ? "LEVEL_UPGRADE" : i % 4 === 3 ? "TRANSFER" : "OPEN_POOL_ASSIGNMENT", existing_student_id: s.id, full_name: s.name, email: s.email, phone: s.phone, country: s.country, previous_mentor_name: s.cs.name, requested_primary_mentor_id: other.id, requested_primary_mentor_name: other.name, requested_by_id: other.id, requested_by_name: other.name, requested_at: t(i, 12), created_date: t(i, 12), status: ["PENDING", "PENDING_LEVEL_UPGRADE", i % 8 ? "APPROVED" : "REJECTED", i % 8 === 3 ? "PENDING_ACADEMIC_APPROVAL" : "TRANSFERRED"][i % 4] };
  }));
  await put("student_logs", active.slice(0, 40).map((s, i) => ({ _id: oid(idOf("29", i + 1)), student_id: s.id, student_code: s.code, student_name: s.name, followup_priority: ["High", "Medium", "Low"][i % 3], active_in_classes: i % 4 !== 1, last_contact_date: dayOf(i % 20), last_contact_person: s.cs.name, contact_history: SAID[i % 5], preferred_contact_mode: "Phone", email: s.email, phone_number: s.phone, nationality: s.country, course_enrolled: COURSES[s.course]!.name, preferred_language: "English", mode_of_study: "Online", payment_status: i % 5 ? "Paid" : "Pending", induction_status: "Completed", created_by_id: s.cs.id, created_date: t(i, 13), updated_date: t(i, 13) })));
  await put("student_log_history", active.slice(0, 40).map((s, i) => ({ student_log_id: idOf("29", i + 1), student_id: s.id, student_code: s.code, student_name: s.name, updated_by_id: s.cs.id, updated_by_name: s.cs.name, updated_by_role: "cs", action_type: i % 3 ? "updated" : "created", tab_section: "General", fields_changed: "[]", contact_history_snapshot: SAID[i % 5], entry_timestamp: t(i, 13), created_date: t(i, 13) })));
  await put("activity_logs", STAFF.flatMap((p, k) => Array.from({ length: 14 }, (_, i) => ({ staff_id: p.id, staff_name: p.name, staff_role: p.role, date: dayOf(i), calls_done: 20 + ((k + i) % 15), calls_connected: 12 + ((k + i) % 9), calls_not_connected: 8, whatsapp_followup: 10, meetings_scheduled: 2, meetings_done: 1 + ((k + i) % 3), classes_taken: p.role === "cs" ? 0 : 1, followups_done: 9 + (i % 6), deposit_usd: ((k + i) % 5) * 300, daily_score: 6 + ((k + i) % 5), daily_summary: "A steady day", late_to_office: "No", created_date: t(i, 19), updated_date: t(i, 19) }))));
  await put("retention_assignments", active.filter((s) => s.n % 11 === 0).map((s, i) => ({ ...who(s), ...theirs(s), net_deposit_usd: 5_200 + i * 340, status: i % 2 ? "assigned" : "pending_assignment", threshold_crossed_date: t(i + 2), ...(i % 2 ? { assigned_date: t(i + 1), assigned_draw_admin_id: OFFICE[8]!.id, assigned_draw_admin_name: OFFICE[8]!.name } : {}), created_date: t(i + 2) })));
  await put("mentor_referrals", Array.from({ length: 8 }, (_, i) => { const s = active[(i * 11 + 7) % active.length]!, to = MENTORS[(i * 3) % MENTORS.length]!; return { ...who(s), initiating_mentor_id: s.cs.id, initiating_mentor_name: s.cs.name, referred_mentor_id: to.id, referred_mentor_name: to.name, status: ["pending", "accepted", "declined"][i % 3], notes: "Would like a second opinion", created_at: t(i * 2), created_date: t(i * 2) }; }));

  // ─── Commission: targets, closings, adjustments ──────────────────────────────
  const [y, m] = month.split("-").map(Number) as [number, number], quarter = Math.floor((m - 1) / 3) + 1;
  const period = (start: string, days: number) => ({ period_start_date: start, period_end_date: new Date(Date.parse(start) + days * DAY).toISOString().slice(0, 10) });
  const lastOf = (yy: number, mm: number) => new Date(Date.UTC(yy, mm, 0)).getUTCDate() - 1;
  await put("mentor_targets", STAFF.map((p, i) => { const target = 4_000 + (i % 5) * 1_500, got = Math.round(target * (0.35 + ((i * 7) % 11) / 10)); return { mentor_id: p.id, mentor_name: p.name, period: month, period_type: "MONTHLY", ...period(`${month}-01`, lastOf(y, m)), target_net_deposit_usd: target, achievement_net_deposit_usd: got, achievement_percent: Math.round((got / target) * 100), target_status: got >= target ? "ACHIEVED" : "IN_PROGRESS", assigned_by_id: DEMO_ADMIN.id, assigned_by_name: DEMO_ADMIN.name, created_date: at(20, 9) }; }));
  const prev = Array.from({ length: 3 }, (_, k) => { const d = new Date(Date.UTC(y, m - 2 - k, 1)); return d.toISOString().slice(0, 7); }), DONE = ["released", "pending_finance_approval", "pending_broker_approval"];
  await put("commission_period_approvals", prev.flatMap((p, k) => CSES.map((c, i) => { const s = k ? "released" : DONE[i % 3]!, ok = (yes: boolean) => (yes ? "approved" : "pending"); return { kind: "bonus", period: p, recipient_id: c.id, recipient_name: c.name, overall_status: s, broker_admin_approval_status: ok(s !== "pending_broker_approval"), academic_head_approval_status: ok(s !== "pending_broker_approval"), finance_admin_approval_status: ok(s === "released"), created_date: at(25 + k * 30, 10), updated_date: at(24 + k * 30, 10) }; })));
  const ledgers: Row[] = [];
  for (let k = 1; k <= 2; k++) {
    const q = ((quarter - 1 - k + 8) % 4) + 1, yy = quarter - k < 1 ? y - 1 : y, start = new Date(Date.UTC(yy, (q - 1) * 3, 1)), end = new Date(Date.UTC(yy, q * 3, 0));
    STAFF.forEach((p, i) => {
      const net = 6_000 + ((i * 1_300) % 9_000), gross = net * 0.04, held = k === 1 ? cents(gross * 0.2) : 0, adjusted = gross + held;
      ledgers.push({ mentor_id: p.id, mentor_name: p.name, quarter: `${yy}-Q${q}`, year: yy, quarter_number: q, start_date: start.toISOString().slice(0, 10), end_date: end.toISOString().slice(0, 10), net_deposit_usd: net, gross_commission_usd: cents(gross), manual_adjustment_usd: 0, adjusted_gross_commission_usd: cents(adjusted), commission_release_usd: cents(adjusted * 0.75), commission_buffer_usd: cents(adjusted * 0.25), buffer_carried_in_usd: held, buffer_carried_out_usd: cents(adjusted * 0.25), is_closed: true, is_released: k === 2, release_date: new Date(end.getTime() + 15 * DAY).toISOString().slice(0, 10), overall_status: k === 2 ? "released" : "pending_broker_approval", closed_by_id: "SYSTEM", closed_by_name: "Automated System", closed_at: end.toISOString(), notes: "", created_date: end.toISOString(), updated_date: end.toISOString() });
    });
  }
  await put("commission_ledgers", ledgers);
  await put("manual_commission_adjustments", Array.from({ length: 10 }, (_, i) => { const p = STAFF[(i * 5) % STAFF.length]!; return { mentor_id: p.id, mentor_name: p.name, amount_usd: i % 3 === 2 ? -40 - i : 60 + i * 10, reason: i % 3 === 2 ? "Paid twice last month" : "Helped with the workshop", adjustment_type: i % 3 === 2 ? "DEDUCTION" : "ADDITION", notes: "", effective_date: dayOf(i * 6), created_by_id: DEMO_ADMIN.id, created_by_name: DEMO_ADMIN.name, created_date: t(i * 6) }; }));
  await put("payout_transactions", CSES.map((p, i) => ({ mentor_id: p.id, mentor_name: p.name, amount_usd: 80 + i * 12, payout_date: dayOf(i % 6), payout_kind: "bonus", status: "paid", created_date: t(i % 6) })));
  await put("mentor_points", STAFF.map((p, i) => ({ mentor_id: p.id, mentor_name: p.name, total_points: 900 - i * 27, current_level: 1 + ((24 - i) >> 3), badges: [], created_date: at(30, 9) })));
  await put("gamification_settings", [["points_per_deposit", "10"], ["points_per_course", "25"]].map(([setting_key, setting_value]) => ({ setting_key, setting_value, created_date: at(60, 9) })));
  await put("academic_counselors", ["Hala Karim", "Sami Rao", "Diya Nair"].map((name, i) => ({ counselor_name: name, email: `${name.toLowerCase().replace(" ", ".")}@cs-demo.example`, phone: `+97150${20_000_000 + i}`, status: "active", created_date: at(50, 9) })));

  // ─── The TV, WhatsApp, emails, the bell, the audit log ───────────────────────
  await put("cs_tv_people", [{ _id: oid(idOf("2a", 1)), name: "Guest Helper", name_key: "guest helper", location: "dubai", team_id: STAFF[0]!.id, email: "", created_by_id: DEMO_ADMIN.id, created_by_name: DEMO_ADMIN.name, created_date: at(20, 9) }]);
  await put("cs_tv_extras", [[idOf("2a", 1), "Guest Helper", "dubai", 1_200], [CSES[1]!.id, CSES[1]!.name, "dubai", 2_500], [CSES[9]!.id, CSES[9]!.name, "bangalore", 1_800]].map(([cs_id, cs_name, location, aed], i) => ({ location, screens: [location], cs_id, cs_name, aed, product: COURSES[i + 1]!.name, at: t(0, 10 + i), created_by_id: DEMO_ADMIN.id, created_by_name: DEMO_ADMIN.name, created_date: t(0, 10 + i) })));
  const CHAT = ["Hello, is there a class this evening?", "Yes, at seven. I have booked you a seat.", "Thank you! Can I bring my questions from last week?", "Of course, please do.", "Great, see you then."];
  await put("whatsapp_messages", [
    ...CSES.flatMap((c) => active.filter((s) => s.cs === c).slice(0, 5).map((s) => ({ s, owner: c as { id: string; name: string } }))),
    ...OFFICE.filter((p) => ["cs_manager", "mt5_desk", "broker_mt5_desk", "broker_admin"].includes(p.role)).flatMap((p, k) => active.slice(k * 4, k * 4 + 4).map((s) => ({ s, owner: p as { id: string; name: string } }))),
  ].flatMap(({ s, owner }, i) => {
    const chat = s.phone.replace("+", "");
    return CHAT.slice(0, 3 + (i % 3)).map((body, k) => { const own = k % 2 === 1; return { owner_id: owner.id, owner_name: owner.name, chat, phone: chat, key: chat.slice(-9), jid: `${chat}@s.whatsapp.net`, direction: own ? "out" : "in", body, message_id: `demo-${i}-${k}`, sender_name: own ? owner.name : s.name, sent_by_id: own ? owner.id : "", sent_by_name: own ? owner.name : "", student_ids: [s.id], read: own || i > 4, media: null, at: t(i % 12, 10 + k, i) }; });
  }));
  await put("whatsapp_saved_messages", ["Your class starts in one hour.", "Welcome! I look after you from today."].map((body, i) => ({ owner_id: DEMO_ADMIN.id, title: ["Class reminder", "Welcome"][i], body, created_at: at(10, 9), updated_at: at(10, 9) })));
  await put("email_log", Array.from({ length: 90 }, (_, i) => { const s = active[(i * 7) % active.length]!, when = t(Math.floor(i / 6), 9 + (i % 9), i % 60), failed = i % 21 === 9; return { to: s.email, subject: ["Welcome to the course", "Your program starts soon", "Your balance", "Follow-ups for today"][i % 4], status: failed ? "failed" : "sent", ...(failed ? { error: "The address did not accept it" } : {}), kind: ["welcome", "program", "balance", "followup"][i % 4], by: s.cs.name, at: when, at_date: new Date(when), html: "<p>A made-up email of the demo; nobody received it.</p>", text: "A made-up email of the demo; nobody received it." }; }));
  const [first, second] = active as [DemoStudent, DemoStudent];
  await put("notifications", ([["New student", `${first.name} is with ${first.cs.name}`, `/StudentDetail?id=${first.id}`], ["Bonus to approve", `${second.name}: a bonus waits for you`, "/BonusApprovals"], ["Meeting request", "A mentor asks for a student meeting", "/MeetingRequests"], ["Ticket", "A new ticket was opened", "/Tickets"], ["Payment link", "A payment link waits for approval", "/PaymentLinks"], ["Follow-ups today", "Nine follow-ups are due today", "/StudentFollowups"]] as const)
    .map(([title, message, link], i) => ({ user_id: DEMO_ADMIN.id, type: "general", title, message, link, read: i > 3, created_date: t(Math.floor(i / 3), 9 + i) })));
  await put("logs", Array.from({ length: 180 }, (_, i) => { const p = STAFF[(i * 5) % STAFF.length]!, s = active[(i * 3) % active.length]!, when = t(Math.floor(i / 6), 9 + (i % 9), i % 60); return { timestamp: when, created_date: when, user_id: p.id, user_name: p.name, user_email: p.email, user_role: p.role, action_type: ["update_student", "create_funding", "login", "log_followup"][i % 4], entity_type: ["Student", "FundingTransaction", "User", "StudentFollowup"][i % 4], entity_id: s.id, description: ["Changed the priority", "Raised a request", "Signed in", "Logged a follow-up"][i % 4], success: true, ip_address: "192.0.2.10" }; }));
  await put("app_settings", [{ _id: "fx_inr", usd_per_inr: 0.0118, inr_per_usd: 84.7, fetched_at: now, source: "demo" }]);
}
