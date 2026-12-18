import { col } from "../db";
import { config } from "../config";
import { ok, refuse, secretMatches, text, isEmail, answer, studentWithEmail, createStudent, madeUpEmail, madeUpNote } from "../students/intake";
import { lmsEnrolledFields } from "../students/lmsEnrolment";
import { languageOf } from "../students/language";
import { salesCrmOf, salesCrmName, CRM_BONUS_CURRENCY } from "../students/salesCrm";
import { studentLocationOf, locationOf, type Location } from "../lib/location";
import { closedByEntry, type ClosedBy } from "../students/closedBy";
import { recordHistory } from "../students/history";
import { leadersOf } from "../students/followupReminders";
import { loadTeams } from "../students/teams";
import { notify } from "../lib/notify";
import { toObjectId } from "../lib/id";
import { keepMt5, mt5LoginOf } from "../students/mt5";

/* ────────────────────────────────────────────────────────────────────────────
   POST /api/v1/integrations/finance/students — a new Delta LMS student.

   When accounts approve an enrolment the sales CRM raised, finance gives the
   student their LMS course; once the LMS has them, finance sends them here.
   Server to server, with a shared secret in `x-finance-secret`
   (FINANCE_S2S_SECRET here, COMMISSION_S2S_SECRET in finance). Unset means
   off, never open. Its own secret rather than the Root portal's: finance may
   add students, and nothing else.

   The student goes to the next team in turn, in the one round every intake
   shares — see students/intake.ts.

   Safe to repeat. The same invoice twice is the same student. An email that is
   already here — a mentor added them, or it is their second course — keeps
   their mentor, team and record exactly as they are, and does not use up a
   team's turn.

   What the course cost comes too, when finance sends it: the fee, what was
   paid, the balance, whether a bonus was given at the close, and the receipt.
   Kept on the student as `course_fees`, one entry per invoice — so a second
   course adds its own — for the mentors to see. Information only: the bonus
   is what the counsellor promised, not a BONUS request; it credits nobody and
   creates nothing.

   And the language they study in, as the sales CRM asked it at the close
   (students/language.ts): on the course's fees, and on the student — the
   language of their latest close, so a new close for a student already here
   sets theirs, said in their history. The same invoice again does not.

   And which sales CRM sold it (students/salesCrm.ts): on the course's fees,
   and on the student — the CRM they first came through, so a later course
   from another CRM is tagged on its own fees and leaves the student's alone.

   And who closed it — the sales person in that CRM (students/closedBy.ts): on
   the student's closed_by, once each; a later course can add another.

   And the academy picked at the close — Dubai or Bangalore (`academy`, the
   user 2026-10-10; lib/location.ts): a new student goes only to that
   academy's teams and keeps it as `location`; each course's fees say which
   academy sold it. A student already here stays on their team, whichever
   academy the new course is from.

   A DUBAI-STUD (the user, 2026-11-20): a Sales CRM, Draw or Remote close for
   the Bangalore academy, which finance tags DUBAI-STUD and sends with
   `dubaiStudent: true` beside `academy: "bangalore"`. Served by Dubai — a new
   one goes to Dubai's teams in Dubai's round and is stored as `location`
   "dubai" — with `dubai_student` kept on them, so their money stays in the
   Bangalore books (lib/location.ts moneyLocationOf). The course's fees still
   say Bangalore: that is the academy it was sold for, in rupees. A student
   already here is not moved; the flag is set on them all the same.

   A new student is told at once: their CS gets "New student" (intake.ts),
   their CS's leaders and the Super Admins a notice of their own (tellLeaders).
──────────────────────────────────────────────────────────────────────────── */

/** One course's money, as finance approved it. Minor units (cents / fils). */
type CourseFee = {
  invoice_id: string;
  invoice_number: string;
  course: string;
  /** What this course is studied in, from the close; "" when the CRM did not say. */
  language: string;
  /** Which sales CRM sold it ("delta", "remote", "draw", "banglore"); "" when finance did not say. */
  sales_crm: string;
  /** The academy picked at the close (lib/location.ts) — Dubai for a finance that did not say, unless the Banglore CRM sold it. */
  academy: Location;
  currency: string;
  fee_minor: number;
  paid_minor: number;
  balance_minor: number;
  bonus_given: boolean | null;
  bonus_minor: number;
  /** The bonus's own currency — USD from the sales CRMs since 2026-10-09; a sales CRM's sent with none, USD too (the user, 2026-10-12); absent, the fee's (`currency`). */
  bonus_currency?: string;
  receipt_url: string;
  receipt_name: string;
  /**
   * What the counsellor declared collected at the close, and how, and what accounts recorded against the invoice
   * (the user, 2026-10-12) — `paid_minor` is the larger of the two. Absent from an older finance.
   */
  collected_minor?: number;
  collected_method?: string;
  recorded_minor?: number;
  /** Each payment declared at the close, with its own receipt (the salesperson's upload) — not `payments`, which are
   *  what accounts recorded (finance/feeUpdates.ts). */
  declared_payments?: { method: string; amount_minor: number; paid_on: string; receipt_url: string; receipt_name: string }[];
  recorded_at: string;
};

export const link = (v: unknown) => { const u = text(v, 2048); return /^https?:\/\//i.test(u) ? u : ""; };
/** Finance's declared payments, each with its receipt — only what is well formed. */
export function declaredPaymentsOf(raw: unknown): NonNullable<CourseFee["declared_payments"]> {
  if (!Array.isArray(raw)) return [];
  return raw.slice(0, 20).flatMap((p: any) => {
    if (!p || typeof p !== "object") return [];
    const amount = minor(p.amountMinor) ?? 0;
    const receipt = p.receipt && typeof p.receipt === "object" ? p.receipt : null;
    return [{ method: text(p.method, 60), amount_minor: amount, paid_on: text(p.paidOn, 20), receipt_url: link(receipt?.url), receipt_name: text(receipt?.name, 200) }];
  });
}

const minor = (v: unknown): number | null => (typeof v === "number" && Number.isInteger(v) && v >= 0 ? v : null);

/**
 * The course's money from finance's `feeSummary`, or null when it sent none
 * — or sent one that does not add up. A malformed summary is dropped rather
 * than refused: refusing would cost the student their team, and the money is
 * the part that can be looked up in finance.
 */
function courseFee(raw: unknown, invoiceId: string, invoiceNumber: string, course: string, language: string, salesCrm: string, academy: Location): CourseFee | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const f = raw as Record<string, unknown>;
  const fee = minor(f.feeMinor), paid = minor(f.paidMinor), balance = minor(f.balanceMinor);
  const currency = text(f.currency, 3).toUpperCase();
  if (fee === null || paid === null || balance === null || !/^[A-Z]{3}$/.test(currency)) {
    console.warn("[finance students] fee summary ignored — not in the expected shape", { invoiceId });
    return null;
  }
  const bonus = f.bonus && typeof f.bonus === "object" ? (f.bonus as Record<string, unknown>) : null;
  const receipt = f.receipt && typeof f.receipt === "object" ? (f.receipt as Record<string, unknown>) : null;
  const payments = declaredPaymentsOf(f.declaredPayments);
  // The close's receipt — or, from a finance that sends one per payment, the first payment's.
  const receiptUrl = text(receipt?.url, 2048) || payments.find((p) => p.receipt_url)?.receipt_url || "";
  const receiptName = text(receipt?.name, 200) || payments.find((p) => p.receipt_url)?.receipt_name || "";
  return {
    invoice_id: invoiceId,
    invoice_number: invoiceNumber,
    course,
    language,
    sales_crm: salesCrm,
    academy,
    currency,
    fee_minor: fee,
    paid_minor: paid,
    balance_minor: balance,
    bonus_given: bonus ? bonus.given === true : null,
    bonus_minor: bonus?.given === true ? minor(bonus.amountMinor) ?? 0 : 0,
    ...(/^[A-Z]{3}$/.test(text(bonus?.currency, 3).toUpperCase())
      ? { bonus_currency: text(bonus?.currency, 3).toUpperCase() }
      // A sales CRM's bonus that came with no currency was meant in US dollars (the user, 2026-10-12).
      : bonus && salesCrmOf(salesCrm) ? { bonus_currency: CRM_BONUS_CURRENCY } : {}),
    // Only a link a browser can open — anything else would be a dead or hostile one.
    receipt_url: /^https?:\/\//i.test(receiptUrl) ? receiptUrl : "",
    receipt_name: receiptName,
    ...(minor(f.declaredPaidMinor) !== null ? { collected_minor: minor(f.declaredPaidMinor)! } : {}),
    ...(text(f.declaredPaymentMethod, 60) ? { collected_method: text(f.declaredPaymentMethod, 60) } : {}),
    ...(minor(f.recordedPaidMinor) !== null ? { recorded_minor: minor(f.recordedPaidMinor)! } : {}),
    ...(payments.length ? { declared_payments: payments } : {}),
    recorded_at: new Date().toISOString(),
  };
}

/**
 * Adds the course's fees to a student already here, once per invoice: a retry finds it there. Sent again: only what
 * this summary adds that the entry lacks — what the counsellor collected and each declared payment's receipt (the user,
 * 2026-10-12). Never the fee, paid or balance: finance's fee updates keep those current (finance/feeUpdates.ts), and
 * this summary is as it was at approval.
 */
async function recordCourseFee(student: { _id: unknown }, fee: CourseFee | null): Promise<void> {
  if (!fee) return;
  const pushed = await col("students").updateOne(
    { _id: student._id as never, "course_fees.invoice_id": { $ne: fee.invoice_id } },
    { $push: { course_fees: fee } } as never,
  );
  if (pushed.modifiedCount) return;
  const set: Record<string, unknown> = {
    ...(fee.collected_minor !== undefined ? { "course_fees.$[f].collected_minor": fee.collected_minor } : {}),
    ...(fee.collected_method ? { "course_fees.$[f].collected_method": fee.collected_method } : {}),
    ...(fee.declared_payments?.length ? { "course_fees.$[f].declared_payments": fee.declared_payments } : {}),
  };
  if (Object.keys(set).length) {
    await col("students").updateOne({ _id: student._id as never }, { $set: set } as never, { arrayFilters: [{ "f.invoice_id": fee.invoice_id }] } as never);
  }
  // Finance's receipt as it is now: where there was none, or a different one (replaced in finance — 2026-10-30).
  if (fee.receipt_url) {
    await col("students").updateOne({ _id: student._id as never }, { $set: { "course_fees.$[f].receipt_url": fee.receipt_url, "course_fees.$[f].receipt_name": fee.receipt_name } } as never,
      { arrayFilters: [{ "f.invoice_id": fee.invoice_id, "f.receipt_url": { $ne: fee.receipt_url } }] } as never);
  }
}

/**
 * The MT5 login the salesperson gave at the close, optional (2026-12-18), kept as one of the student's MT5 accounts.
 * Never refuses the student: a login that is not a number, or is another student's already, is left out and said in
 * their history instead, for their CS to sort out.
 */
async function recordCloseMt5(studentId: string, login: string, closer: ClosedBy | null, invoiceNumber: string): Promise<void> {
  if (!login) return;
  try {
    const oid = toObjectId(studentId);
    if (!oid) return;
    const student: any = await col("students").findOne({ _id: oid as never }, { projection: { full_name: 1, student_code: 1 } });
    if (!student) return;
    const kept = await keepMt5(student, login, { email: closer?.email, name: closer?.name || "Sales close" }, "sales_close");
    if (kept === "saved" || kept === "had") return;
    const why = kept === "taken" ? "it is another student's already" : "it is not an MT5 login (4–15 digits)";
    await recordHistory([{
      student_id: studentId, at: new Date().toISOString(), type: "details_changed",
      text: `MT5 ${login} from the sales close${invoiceNumber ? ` (invoice ${invoiceNumber})` : ""} was not kept — ${why}`,
      by_id: null, by_name: "Delta finance", via: "finance",
    }]);
  } catch (err) {
    console.error("[mt5] a sales close's MT5 login was not kept:", err);
  }
}

/** The language of their latest close, on a student already here — in their history when it changes. */
async function recordCloseLanguage(student: { _id: unknown; language?: unknown }, language: string, invoiceNumber: string): Promise<void> {
  const was = String(student.language ?? "");
  if (!language || was === language) return;
  const now = new Date().toISOString();
  await col("students").updateOne({ _id: student._id as never }, { $set: { language, updated_date: now } });
  await recordHistory([{
    student_id: String(student._id), at: now, type: "details_changed",
    text: `Details changed — Language: ${was || "none"} → ${language} (the sales close${invoiceNumber ? `, invoice ${invoiceNumber}` : ""})`,
    by_id: null, by_name: "Delta finance", from: { language: was }, to: { language }, via: "finance",
  }]);
}

/**
 * The CRM a student already here first came through, where they have none yet
 * — one from before finance said. A later course from another CRM is tagged on
 * its own fees, and leaves this alone.
 */
async function recordSalesCrm(student: { _id: unknown; sales_crm?: unknown }, salesCrm: string): Promise<void> {
  if (!salesCrm || student.sales_crm) return;
  await col("students").updateOne({ _id: student._id as never, sales_crm: { $in: [null, ""] } }, { $set: { sales_crm: salesCrm } });
}

/** Who closed this course, on the student's list — once each: the same invoice again, or another course of theirs, adds nobody twice. */
async function recordClosedBy(student: { _id: unknown }, closer: ClosedBy | null): Promise<void> {
  if (!closer) return;
  await col("students").updateOne({ _id: student._id as never, "closed_by.email": { $ne: closer.email } }, { $push: { closed_by: closer } as never });
}

/**
 * A DUBAI-STUD close for a student already here (2026-11-20): `dubai_student` set, once, said in their history. Their
 * team is left as it is — only the backfill (scripts/dubai-students.ts) moves anybody.
 */
async function recordDubaiStudent(student: { _id: unknown; dubai_student?: unknown }, invoiceNumber: string): Promise<void> {
  if (student.dubai_student === true) return;
  const now = new Date().toISOString();
  const res = await col("students").updateOne({ _id: student._id as never, dubai_student: { $ne: true } }, { $set: { dubai_student: true, updated_date: now } });
  if (!res.modifiedCount) return;
  await recordHistory([{
    student_id: String(student._id), at: now, type: "details_changed",
    text: `DUBAI-STUD — a sales close for the Bangalore academy${invoiceNumber ? ` (invoice ${invoiceNumber})` : ""}: served by Dubai, the money in Bangalore's books`,
    by_id: null, by_name: "Delta finance", from: { dubai_student: false }, to: { dubai_student: true }, via: "finance",
  }]);
}

const TEST_EMAIL = /@deltatest\.dev$/i;

/**
 * A new student from finance, told at once to their CS's leaders — the team's Chief Mentor and any CS Manager above
 * the CS, as the follow-up and onboarding alerts — and to every Super Admin: the bell and a push to their devices,
 * no email (the user, 2026-10-03). The CS has their own "New student". A test CS's student tells nobody; test and
 * inactive accounts are never told. Never throws: the student is what matters.
 */
async function tellLeaders(studentId: string, course: string): Promise<void> {
  try {
    const s: any = await col("students").findOne(
      { _id: toObjectId(studentId) as any },
      { projection: { full_name: 1, student_code: 1, primary_mentor_id: 1, primary_mentor_name: 1, team_name: 1 } },
    );
    if (!s) return;
    const teams = await loadTeams();
    const cs = String(s.primary_mentor_id ?? "");
    if (cs && TEST_EMAIL.test(String(teams.userById.get(cs)?.email ?? ""))) return;
    const superAdmins = [...teams.userById.values()].filter((u) => u.app_role === "super_admin").map((u) => String(u._id));
    const ids = [...new Set([...(cs ? leadersOf(cs, teams) : []), ...superAdmins])].filter((id) => id !== cs);
    if (!ids.length) return;
    const people = (await col("users")
      .find({ _id: { $in: ids.map(toObjectId).filter(Boolean) as any[] } }, { projection: { email: 1, status: 1, is_test: 1 } })
      .toArray()) as any[];
    const told = people.filter((u) => u.status !== "inactive" && !u.is_test && !TEST_EMAIL.test(String(u.email ?? ""))).map((u) => String(u._id));
    const name = String(s.full_name ?? "").trim() || s.student_code || "A student";
    const where = cs ? `Given to ${s.primary_mentor_name || "their CS"}${s.team_name ? `, ${s.team_name}` : ""}` : "No CS to give them to — in Delta Open Students";
    await notify(told, {
      type: "student_arrived",
      title: `New student from finance: ${name}`,
      body: `${name}${s.student_code ? ` (${s.student_code})` : ""}${course ? ` — ${course}` : ""}. ${where}; not onboarded yet.`,
      link: `/StudentDetail?id=${String(s._id)}`,
      tag: `arrived-${String(s._id)}`,
      renotify: true,
    });
  } catch (err) {
    console.error("[finance students] could not tell the leaders", err instanceof Error ? err.message : err);
  }
}

export async function handleFinanceStudents(req: Request): Promise<Response> {
  if (!config.financeS2sSecret) return refuse(503, "INTEGRATION_DISABLED", "The Delta finance link is not configured on this server");
  if (!secretMatches(req.headers.get("x-finance-secret"), config.financeS2sSecret)) return refuse(401, "UNAUTHORISED", "Bad secret");

  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body || typeof body !== "object" || Array.isArray(body)) return refuse(400, "VALIDATION_ERROR", "Body must be a JSON object");

  const invoiceId = text(body.invoiceId, 64);
  const email = text(body.email).toLowerCase();
  if (!invoiceId) return refuse(400, "VALIDATION_ERROR", "invoiceId is required");
  if (!isEmail(email)) return refuse(400, "VALIDATION_ERROR", "A valid email is required");

  const name = text(body.name) || email.split("@")[0]!;
  const invoiceNumber = text(body.invoiceNumber, 64);
  const course = text(body.course);
  const language = languageOf(body.language);
  const salesCrm = salesCrmOf(body.crm);
  const closer = closedByEntry(body.closedBy);
  const mt5Login = mt5LoginOf(body.mt5Login);
  // Dubai or Bangalore — the academy picked at the close, or (an older finance) the CRM's.
  const academy = studentLocationOf({ salesCrm: body.crm, academy: body.academy });
  // A DUBAI-STUD (2026-11-20): sold for the Bangalore academy, served by Dubai. Only ever for a Bangalore sale.
  const dubaiStudent = body.dubaiStudent === true && academy === "bangalore";
  const location: Location = dubaiStudent ? "dubai" : academy;

  // The fees keep the academy it was sold for — Bangalore's rupees for a DUBAI-STUD too.
  const fee = courseFee(body.feeSummary, invoiceId, invoiceNumber, course, language, salesCrm, academy);

  // The same invoice again — finance retrying, or asked twice. One student.
  // …or on a record another was merged into (students/merge.ts, other_finance_invoice_ids).
  const already = await col("students").findOne({ $or: [{ finance_invoice_id: invoiceId }, { other_finance_invoice_ids: invoiceId }] });
  if (already) {
    // Not the language: this close's was set when it first came, and a later close may have set another since.
    await recordCourseFee(already, fee);
    await recordClosedBy(already, closer);
    await recordCloseMt5(String(already._id), mt5Login, closer, invoiceNumber);
    if (dubaiStudent) await recordDubaiStudent(already, invoiceNumber);
    return ok(answer(already, false, "invoice", "This invoice's student is already here"));
  }

  const existing = await studentWithEmail(email);
  if (existing) {
    // Not moved: their team is theirs, whichever academy this course is from.
    if (locationOf((existing as any).location) !== location) {
      console.warn("[finance students] a close for the other academy — the student already here stays where they are", { invoiceId, academy: location });
    }
    await recordCourseFee(existing, fee);
    await recordCloseLanguage(existing, language, invoiceNumber);
    await recordSalesCrm(existing, salesCrm);
    await recordClosedBy(existing, closer);
    await recordCloseMt5(String(existing._id), mt5Login, closer, invoiceNumber);
    // Not moved for it either; their money for it is in the Bangalore books all the same.
    if (dubaiStudent) await recordDubaiStudent(existing, invoiceNumber);
    return ok(answer(existing, false, "email", `${email} is already a student here — left as they are${fee ? ", with this course's fees added" : ""}`));
  }

  const created = await createStudent({
    location,
    name,
    email,
    phone: text(body.phone, 40),
    country: text(body.country, 80),
    notes: `From Delta LMS — ${course || "a course"}${invoiceNumber ? `, invoice ${invoiceNumber}` : ""}${madeUpEmail(email) ? `\n\n${madeUpNote(email)}` : ""}`,
    trace: {
      source: "delta_lms",
      finance_invoice_id: invoiceId,
      finance_invoice_number: invoiceNumber,
      lms_course: course,
      lms_user_id: text(body.lmsUserId, 64),
      ...(language ? { language } : {}),
      ...(salesCrm ? { sales_crm: salesCrm } : {}),
      ...(closer ? { closed_by: [closer] } : {}),
      // Written with the student, so a new student never exists without the course they paid for.
      course_fees: fee ? [fee] : [],
      // With an LMS account: enrolled from the start (the hourly LMS check confirms it).
      ...(text(body.lmsUserId, 64) ? lmsEnrolledFields() : {}),
      ...(dubaiStudent ? { dubai_student: true } : {}),
    },
    arrived: `Arrived from ${salesCrm === "draw" ? "" : "the "}${salesCrmName(salesCrm)}${academy === "bangalore" && salesCrm !== "banglore" ? " for the Bangalore academy" : ""}${dubaiStudent ? " (DUBAI-STUD: served by a Dubai team, the money in Bangalore's books)" : ""}, via finance — ${course || "a course"}${invoiceNumber ? `, invoice ${invoiceNumber}` : ""}${madeUpEmail(email) ? `. ${madeUpNote(email)}` : ""}`,
    createdBy: "delta-finance",
    createdByName: "Delta LMS (via finance)",
    unique: { field: "finance_invoice_id", value: invoiceId, existing: "invoice", detail: "This invoice's student is already here" },
  });
  if (created.studentId) await recordCloseMt5(created.studentId, mt5Login, closer, invoiceNumber);
  if (created.created) void tellLeaders(created.studentId, course);
  return ok(created);
}
