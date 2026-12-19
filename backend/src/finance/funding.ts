import { createHash, createHmac, randomUUID } from "node:crypto";
import { ObjectId } from "mongodb";
import { col } from "../db";
import { config } from "../config";
import { toObjectId } from "../lib/id";
import { ok, refuse, secretMatches, text } from "../students/intake";
import { recordHistory, type HistoryEntry } from "../students/history";
import { creditCommissionFor } from "../functions/creditCommission";
import { recomputeCoMentorContribution } from "../functions/referrals";
import { notify } from "../lib/notify";
import { csManagerReach } from "../lib/userLocation";
import { bonusDeciderIds, bonusLocationOf } from "./bonusLocation";
import { staffEmailOf } from "./staffEmail";
import { productKey } from "../courses/lmsMapping";

/* ────────────────────────────────────────────────────────────────────────────
   Bonus requests are approved in Delta finance first.

   Every new BONUS (a course payment) is sent to finance's approvals the moment
   it is raised — signed, through the same door the sales CRM and Media ERP
   use — and the accountants approve or reject it there. Finance's approval is
   the first of two (the user, 2026-10-04): it confirms the money, and the
   bonus then waits for a broker admin or a Super Admin here to credit it and
   approve (awaitingBroker, decisionRefusal below).

   Deposits and withdrawals no longer go to finance (the user, 2026-10-10):
   a broker admin or a Super Admin approves them here, straight away. Deposits
   finance already had are still decided there, and their decisions still
   come back. A sales-close bonus credit
   (`bonus_credit`) skips finance — finance approved it with the enrolment —
   and waits for them straight away. Finance sends the decision
   back to POST /api/v1/integrations/finance/funding-decisions
   (x-finance-secret, as for new students), and only then does it change here:
   approved with everything CS Portal's own approval does — commission
   credited up the chain, a Level 1 student's first deposit moving them to
   Level 2, co-mentor contributions, the audit log — or rejected with the
   accountant's reason.

   New requests only. A request raised before the link was configured carries
   no `finance_approval` and is approved here, as before.
   While finance has a request, nobody here can approve, reject, delete or
   change what is being approved (crud.ts and the master editor refuse). One
   finance will not take at all — malformed — is handed back and approved here
   (a bonus by a broker admin or a Super Admin).

   A Bangalore team's bonus goes to finance's Bangalore organization, in
   rupees (the user, 2026-10-15): the rupees paid as they were typed, or the
   dollars at the portal's fixed 100 INR = $1, with the rate finance turns the
   course's AED figures into rupees at (coursePayment.inrPerAed). Finance's
   decision then comes back in rupees too, and is turned back into dollars
   here at the same rate. Never to Delta HQ: with FINANCE_ORG_ID_BANGALORE
   unset, it waits, still trying, until it is set. Only Bangalore's broker
   admins (and Super Admins) are told of it and decide it (./bonusLocation.ts).

   `finance_approval` on the funding transaction, the server's alone:
     state  queued   waiting to be sent (retried until finance takes it)
            sent     with finance, waiting for a decision
            decided  finance's decision is recorded here
            refused  finance would not take it; decided here instead
──────────────────────────────────────────────────────────────────────────── */

const INTAKE_PATH = "/api/v1/integrations/tetra-deposits";
/** Course upgrade payments go to the same door, as type COURSE_UPGRADE (courses/coursePayments.ts). */
export const FINANCE_INTAKE_PATH = INTAKE_PATH;
const TIMEOUT_MS = 20_000;
const TICK_MS = 15_000;
const BATCH = 20;

export function financeFundingConfigured(): boolean {
  return Boolean(config.financeApiUrl && config.financeClientId && config.financeIntegrationSecret && config.financeOrgId);
}

/** The requests finance approves: bonuses — but not a sales-close bonus credit (see above). Deposits stopped going on 2026-10-10. */
export const goesToFinance = (doc: any): boolean => doc?.type === "BONUS" && !doc?.bonus_credit;

/**
 * Mark a new funding request for finance, if it is one that goes there (goesToFinance), raised PENDING, while the
 * link is configured. Whatever the caller sent as `finance_approval` is dropped either way. Mutates `doc`; true when
 * it was marked, so the caller can send it straight after the insert.
 */
export function stampFundingForFinance(doc: Record<string, any>): boolean {
  delete doc.finance_approval;
  if (!financeFundingConfigured()) return false;
  if (!goesToFinance(doc) || doc.status !== "PENDING") return false;
  const now = new Date().toISOString();
  doc.finance_approval = { state: "queued", queued_at: now, attempts: 0, next_attempt_at: now };
  return true;
}

/**
 * Whether finance has this request to decide, so nobody here may. One still
 * waiting to be sent counts only while the link is on: switched off, it never
 * reached finance and is decided here instead.
 */
export function withFinance(tx: any): boolean {
  if (!tx || tx.status !== "PENDING") return false;
  const state = tx.finance_approval?.state;
  return state === "sent" || (state === "queued" && financeFundingConfigured());
}

export const WITH_FINANCE_MESSAGE = "This request is with Delta Finance for approval — it is approved or rejected there";

/* ── Correct and send again (the user, 2026-10-07) ──────────────────────────
   A rejected request is corrected — every field — and sent as a new request,
   which goes the whole way again (Delta finance knows a request by its id and
   has already decided the old one). The rejected one stays, with its reason,
   and says which request it was sent again as. Once each. */

// CS Managers correct any CS's rejected request too (the user, 2026-10-12).
const MAY_RESEND_ANY = ["super_admin", "admin", "cs_manager"];

/**
 * For a new request that names `resubmit_of`: the rejected request it corrects. Claims that one — its
 * `resubmitted_as` set to the new request's id, given here as `data._id` — so it is sent again only once, even
 * twice at the same instant. Mutates `data`; a refusal, or null (also when it corrects nothing).
 */
export async function claimResubmit(data: Record<string, any>, user: { id: string; app_role: string; full_name?: string; email?: string }): Promise<{ status: number; message: string } | null> {
  const from = String(data.resubmit_of ?? "").trim();
  delete data.resubmit_of;
  delete data.resubmit_reason;
  if (!from) return null;
  const oid = toObjectId(from);
  const old: any = oid ? await col("funding_transactions").findOne({ _id: oid }) : null;
  if (!old) return { status: 404, message: "The rejected request to correct wasn't found" };
  if (old.status !== "REJECTED") return { status: 409, message: "Only a rejected request can be corrected and sent again" };
  if (old.resubmitted_as) return { status: 409, message: "This request has already been corrected and sent again" };
  const theirs = [old.requested_by_id, old.initiating_mentor_id, old.created_by].map((v) => String(v ?? "")).includes(user.id);
  if (!theirs && !MAY_RESEND_ANY.includes(user.app_role)) return { status: 403, message: "Only whoever made this request, a CS Manager or an admin, can send it again" };
  // A CS Manager: their own location's requests (2026-10-14).
  const reach = !theirs ? await csManagerReach(user) : null;
  if (reach && ![old.primary_mentor_id, old.initiating_mentor_id, old.requested_by_id].some((v) => reach.ids.includes(String(v ?? ""))))
    return { status: 403, message: "That request is another location's — its own CS Manager corrects it" };
  const id = new ObjectId();
  const claimed = await col("funding_transactions").updateOne(
    { _id: old._id, status: "REJECTED", resubmitted_as: { $in: [null, ""] } },
    { $set: { resubmitted_as: String(id), resubmitted_at: new Date().toISOString(), resubmitted_by_id: user.id, resubmitted_by_name: user.full_name || user.email || "" } },
  );
  if (!claimed.modifiedCount) return { status: 409, message: "This request has already been corrected and sent again" };
  data._id = id;
  data.resubmit_of = String(oid);
  data.resubmit_reason = String(old.rejection_reason ?? "");
  return null;
}

/** The new request wasn't made after all: the rejected one may be sent again. */
export async function releaseResubmit(data: Record<string, any>): Promise<void> {
  const oid = toObjectId(String(data.resubmit_of ?? ""));
  if (oid && data._id) {
    await col("funding_transactions").updateOne({ _id: oid, resubmitted_as: String(data._id) }, { $unset: { resubmitted_as: "", resubmitted_at: "", resubmitted_by_id: "", resubmitted_by_name: "" } });
  }
}

/* ── Who decides: a bonus's second approval, deposits and withdrawals ─────── */

/**
 * Who approves a bonus here — a broker admin or a Super Admin (the user, 2026-10-04) — and, since 2026-10-10, a
 * deposit or a withdrawal too.
 */
export const BONUS_APPROVERS = ["broker_admin", "super_admin"];
/** Their stored roles, to find them in the database — Broker Admin + MT5 Desk too (lib/roles.ts). */
export const BONUS_APPROVER_ROLES = [...BONUS_APPROVERS, "broker_mt5_desk"];
export const BONUS_APPROVERS_MESSAGE = "A bonus is approved or rejected by a broker admin or a Super Admin";
const FUNDING_APPROVERS_MESSAGE = "A deposit or a withdrawal is approved or rejected by a broker admin or a Super Admin";
/** The requests only a broker admin or a Super Admin decides. */
const DECIDED_BY_APPROVERS = ["DEPOSIT", "WITHDRAWAL", "BONUS"];

/** A bonus finance approved, waiting for a broker admin or a Super Admin. */
export const awaitingBroker = (tx: any): boolean =>
  tx?.type === "BONUS" && tx?.status === "PENDING" && tx?.finance_approval?.state === "decided" && tx?.finance_approval?.decision === "approved";

/**
 * For a change to a deposit's, a withdrawal's or a bonus's status (approve or reject) here: the refusal, or null to
 * go ahead. Only a broker admin or a Super Admin decides them. One finance still has is refused before this, as
 * every request finance has is (financeLock) — so a bonus is decided here once finance approved it, or straight away
 * when it never went there.
 */
export function decisionRefusal(existing: any, data: Record<string, any>, role: string): { status: 403; message: string } | null {
  const type = String(existing?.type ?? "");
  const becomes = "type" in data ? String(data.type) : type;
  if (!DECIDED_BY_APPROVERS.includes(type) && !DECIDED_BY_APPROVERS.includes(becomes)) return null;
  if (!("status" in data) || String(data.status) === String(existing.status)) return null;
  if (BONUS_APPROVERS.includes(role)) return null;
  return { status: 403, message: type === "BONUS" ? BONUS_APPROVERS_MESSAGE : FUNDING_APPROVERS_MESSAGE };
}

/**
 * What only the server sets on a funding request, dropped from whatever a caller sends (crud.ts): a sales-close bonus
 * credit is made by the call log (students/followups), never raised — a caller claiming one would skip finance.
 */
export function dropServerFields(doc: Record<string, any>): void {
  delete doc.bonus_credit;
  delete doc.sales_close;
}

/** A new bonus (not a sales-close credit) names the student's MT5 login and carries the payment receipt (the user, 2026-10-04). */
export function bonusMissing(doc: any): string | null {
  if (doc?.type !== "BONUS" || doc?.bonus_credit) return null;
  if (!String(doc.mt5_login ?? "").trim()) return "A bonus needs the student's MT5 login";
  if (!String(doc.screenshot_url ?? "").trim()) return "A bonus needs the payment receipt";
  // Paid in several payments (the user, 2026-10-06): each with its own receipt.
  if (Array.isArray(doc.payments) && doc.payments.some((p: any) => !String(p?.receipt_url ?? "").trim())) {
    return "Every payment of a bonus needs its receipt";
  }
  return null;
}

/**
 * A course payment names who held the meeting with the student (the user, 2026-11-09): a mentor, or None on purpose
 * (meeting_mentor_none) — the mentor's commission follows it (functions/creditCommission.ts).
 */
export function meetingMentorMissing(doc: any): string | null {
  if (doc?.type !== "BONUS" || doc?.bonus_credit || !doc?.course_payment?.product) return null;
  if (doc.meeting_mentor_none === true) return null;
  if (!String(doc.meeting_mentor_id ?? "").trim()) return "Pick who conducted the meeting — or None if no mentor met the student";
  // Which of their meetings the payment came from (2026-11-09) — or none of them, said.
  const link = doc.meeting_link;
  if (!link || (link.none !== true && !String(link.meeting_id ?? "").trim())) return "Pick which meeting this payment is from — or that it isn't from one listed";
  return null;
}

/** A Full course payment that paid the price (not short of it by more than rounding). */
const paidInFull = (cp: any) => cp?.kind === "full" && !(Number(cp?.short_aed) > 1);

/**
 * A course paid in full already can't be paid again (the user, 2026-10-23: the form offered Full again for a course
 * with no instalments — a second MT5 bonus and a second commission): a new Bonus for the same course — Full or
 * Partial — is refused while an earlier one paid in full stands (pending or approved). Matched by the course's name
 * whatever its case or spacing. A sales-close credit is not a payment.
 */
export async function coursePaidInFullRefusal(doc: any): Promise<string | null> {
  if (doc?.type !== "BONUS" || doc?.bonus_credit || !doc?.student_id) return null;
  const key = productKey(doc?.course_payment?.product);
  if (!key) return null;
  const earlier = (await col("funding_transactions").find(
    { type: "BONUS", student_id: String(doc.student_id), status: { $nin: ["REJECTED", "CANCELLED"] }, "course_payment.kind": "full", bonus_credit: { $in: [null, ""] } },
    { projection: { course_payment: 1, status: 1, requested_at: 1, created_date: 1 } },
  ).toArray()) as any[];
  const paid = earlier.find((t) => productKey(t.course_payment?.product) === key && paidInFull(t.course_payment));
  if (!paid) return null;
  const when = String(paid.requested_at ?? paid.created_date ?? "").slice(0, 10);
  return `${doc.course_payment.product} is paid in full already${when ? ` (${when}` : " ("}${paid.status === "PENDING" ? ", waiting for approval" : ""}) — a second payment isn't taken for it`;
}

const paidAedOf = (t: any) => Number(t?.course_payment?.paid_today_aed ?? t?.amount_aed ?? 0);

/* The repeat-payment refusal that used to live here was removed on 2026-11-14 at the user's request.
   It refused a new course payment while the student had one for the same course and the same amount,
   raised in the last 24 hours and still pending or approved. It was added on 2026-10-31 after one
   AED 2,000 payment was raised three times in a morning and finance approved and counted all three.
   Nothing now stops the same payment being raised twice; `git log -S repeatPaymentRefusal` has it. */

/**
 * A course payment needs the student's email (the user, 2026-10-31: one reached finance without it and could not be
 * approved — finance invoices the student by their email, so it had nobody to invoice). Refused here, where their CS
 * can add it on the student's profile, rather than at finance. Only a payment made today: a bonus with nothing paid
 * makes no invoice.
 */
export async function studentEmailMissing(doc: any): Promise<string | null> {
  if (doc?.type !== "BONUS" || doc?.bonus_credit || !doc?.course_payment) return null;
  if (doc?.status && doc.status !== "PENDING") return null;
  if (!(paidAedOf(doc) > 0)) return null;
  const oid = toObjectId(String(doc.student_id ?? ""));
  if (!oid) return null;
  const s: any = await col("students").findOne({ _id: oid }, { projection: { email: 1, full_name: 1 } });
  if (!s || String(s.email ?? "").trim()) return null;
  return noEmailMessage(s.full_name);
}

/** The words for a student with no email, wherever a course payment is raised. */
export const noEmailMessage = (name: unknown) =>
  `${String(name ?? "").trim() || "This student"} has no email — add it on their profile first: Delta finance invoices the course payment to the student's email`;

/* ────────────────────────────────────────────────────────────────────────────
   A student's two emails (the user, 2026-11-10):
     - `email` — the primary one, their LMS email: View / Act as student, every
       LMS link, and the client Delta finance invoices a course payment to;
     - `mt5_email` — the email their MT5 (broker) account is under, used only for
       funding requests. None set: their LMS email.
   Each funding request keeps the MT5 email it was raised with (`mt5_email`):
   as typed on the form, else the student's MT5 email, else their LMS email.
──────────────────────────────────────────────────────────────────────────── */

const ONE_ADDRESS = /^[^\s@,;<>/]+@[^\s@,;<>/]+\.[^\s@,;<>/]+$/;
export const MT5_EMAIL_INVALID = "The MT5 email is one email address — or leave it empty to use their LMS email";

/** An MT5 email as typed → lower-cased and trimmed; "" for none; null when it isn't one address. */
export function mt5EmailOf(raw: unknown): string | null {
  const v = String(raw ?? "").trim().toLowerCase();
  if (!v) return "";
  return ONE_ADDRESS.test(v) ? v : null;
}

/** The email a student's funding requests go on: their MT5 email, else their LMS (primary) email. */
export const fundingEmailOf = (student: any): string => mt5EmailOf(student?.mt5_email) || mt5EmailOf(student?.email) || "";

/**
 * A student's MT5 email changed (the user, 2026-12-19): their open requests — pending, sent back included — that were
 * raised with the email they had go on the new one, so MT5 Approvals and the broker admin see it. A request decided
 * (approved, rejected) keeps the one it was decided with. `before` / `after`: the student as they were and are now
 * (their MT5 email, else their LMS email, is the email a request is raised with). → how many requests moved.
 */
export async function carryMt5EmailToOpenRequests(studentId: string, before: any, after: any): Promise<number> {
  const was = fundingEmailOf(before), now = fundingEmailOf(after);
  if (!studentId || !was || !now || was === now) return 0;
  const res = await col("funding_transactions").updateMany(
    { student_id: studentId, status: "PENDING", mt5_email: was },
    { $set: { mt5_email: now, updated_date: new Date().toISOString() } },
  );
  return res.modifiedCount;
}

/**
 * A student saved through the entity API (the full Edit Student form, a new student): their MT5 email tidied, or
 * refused when it isn't one address. Not sent: left as it is. → the refusal's words, or null.
 */
export function tidyStudentMt5Email(data: Record<string, any>): string | null {
  if (!("mt5_email" in data)) return null;
  const v = mt5EmailOf(data.mt5_email);
  if (v === null) return MT5_EMAIL_INVALID;
  data.mt5_email = v;
  return null;
}

/**
 * Before a funding request is saved: the MT5 email it goes on — as typed on the form, else the student's (MT5, else
 * LMS). → the refusal's words when what was typed isn't one address, or null.
 */
export async function stampRequestMt5Email(data: Record<string, any>): Promise<string | null> {
  const typed = mt5EmailOf(data.mt5_email);
  if (typed === null) return MT5_EMAIL_INVALID;
  if (typed) {
    data.mt5_email = typed;
    return null;
  }
  const oid = toObjectId(String(data.student_id ?? ""));
  const s: any = oid ? await col("students").findOne({ _id: oid }, { projection: { email: 1, mt5_email: 1 } }) : null;
  const fallback = fundingEmailOf(s);
  if (fallback) data.mt5_email = fallback;
  else delete data.mt5_email;
  return null;
}

/**
 * After a funding request is saved: an MT5 email typed on it, for a student who has none yet, kept as theirs — the
 * form offers it next time, as with an MT5 login (students/mt5.ts). Never their LMS email (that is the default
 * anyway), never over one they have. In their history. → whether it was kept.
 */
export async function keepRequestMt5Email(tx: any, by: { id: string | null; name: string }): Promise<boolean> {
  const email = mt5EmailOf(tx?.mt5_email);
  const oid = toObjectId(String(tx?.student_id ?? ""));
  if (!email || !oid) return false;
  const s: any = await col("students").findOne({ _id: oid }, { projection: { email: 1, mt5_email: 1 } });
  if (!s || mt5EmailOf(s.mt5_email) || email === mt5EmailOf(s.email)) return false;
  const now = new Date().toISOString();
  const res = await col("students").updateOne(
    { _id: oid, $or: [{ mt5_email: { $exists: false } }, { mt5_email: "" }, { mt5_email: null }] } as any,
    { $set: { mt5_email: email, updated_date: now } },
  );
  if (!res.modifiedCount) return false;
  await recordHistory([{
    student_id: String(oid), at: now, type: "details_changed",
    text: `Details changed — MT5 email: none → ${email} (from a funding request)`,
    by_id: by.id, by_name: by.name, from: { mt5_email: "" }, to: { mt5_email: email },
  }]);
  return true;
}

/**
 * A deposit asked for needs its receipt — on every payment when paid in several (the user, 2026-10-12): the funding
 * form has asked for it since 2026-10-04, and now the server does too, so no request comes without one whatever sends
 * it. A withdrawal's stays optional; a deposit recorded as already decided (an admin's record) and the bulk import are
 * left as they were.
 */
export function depositReceiptMissing(doc: any): string | null {
  if (doc?.type !== "DEPOSIT") return null;
  if (doc?.status && doc.status !== "PENDING") return null;
  const payments = Array.isArray(doc.payments) ? doc.payments : [];
  if (payments.length) {
    return payments.some((p: any) => !String(p?.receipt_url ?? "").trim()) ? "Every payment of a deposit needs its receipt" : null;
  }
  return String(doc.screenshot_url ?? "").trim() ? null : "A deposit needs the payment receipt";
}

/** What finance is deciding: nothing here may change these while it has the request. */
const LOCKED = ["status", "amount_usd", "type", "student_id"] as const;

/**
 * For an update to a funding request. Drops `finance_approval` from what the
 * caller sent, and refuses a change to what finance is deciding while finance
 * has it. The message to answer with, or null to go ahead.
 */
export function financeLock(existing: any, data: Record<string, any>): string | null {
  delete data.finance_approval;
  const differs = (f: (typeof LOCKED)[number]) =>
    f === "amount_usd" ? Number(data[f]) !== Number(existing[f]) : String(data[f] ?? "") !== String(existing[f] ?? "");
  // The payment finance confirmed is settled (the user, 2026-10-15): the broker admin credits the bonus and approves,
  // but the amount the student paid stays as finance approved it — J Vijay's $1,500 had been typed over with the $1,000 bonus.
  if (awaitingBroker(existing) && "amount_usd" in data && differs("amount_usd")) return FINANCE_CONFIRMED_MESSAGE;
  if (!withFinance(existing)) return null;
  return LOCKED.some((f) => f in data && differs(f)) ? WITH_FINANCE_MESSAGE : null;
}

/**
 * A course payment's MT5 bonus, changed by the broker admin as they approve (the user, 2026-10-30: STU-3999's $5,000
 * was to be $4,500). Sent as `credit_bonus_usd`, never kept as it is: it becomes course_payment.bonus_usd — what
 * reports, the leaderboard and the CS's Bonus In count — with the CS's kept as course_payment.requested_bonus_usd.
 * Only a broker admin or a Super Admin, only on a pending one, never above the course's full bonus. Commission and
 * the LMS share read the AED paid, so they don't move. The refusal, or the history line to record (null: nothing).
 */
export function bonusEdit(existing: any, data: Record<string, any>, role: string, byId: string, byName: string): { error: string } | HistoryEntry | null {
  if (!("credit_bonus_usd" in data)) return null;
  const raw = data.credit_bonus_usd;
  delete data.credit_bonus_usd;
  const cp = existing?.course_payment;
  const was = Number(cp?.bonus_usd) || 0;
  const usd = Math.round(Number(raw) * 100) / 100;
  if (raw === null || raw === "" || usd === was) return null;
  if (!BONUS_APPROVERS.includes(role)) return { error: "Only a broker admin or a Super Admin changes the MT5 bonus" };
  if (existing?.type !== "BONUS" || !cp?.product || existing?.bonus_credit) return { error: "Only a course payment's MT5 bonus is changed here" };
  if (existing.status !== "PENDING") return { error: "The MT5 bonus is changed only before the bonus is approved" };
  if (!Number.isFinite(usd) || usd < 0) return { error: "The MT5 bonus must be 0 or more" };
  const most = Number(cp.bonus_full_usd) > 0 ? Number(cp.bonus_full_usd) : Number(cp.requested_bonus_usd ?? was) || was;
  if (usd > most) return { error: `The MT5 bonus can't be more than the course's $${most.toLocaleString("en-US")}` };
  const at = new Date().toISOString();
  const set = {
    bonus_usd: usd,
    ...(cp.requested_bonus_usd == null ? { requested_bonus_usd: was } : {}),
    bonus_changed: { at, by_id: byId, by_name: byName, from: was, to: usd },
  };
  // A caller sending the whole course_payment too: onto that, or the two would clash in one $set.
  if (data.course_payment && typeof data.course_payment === "object") Object.assign(data.course_payment, set);
  else for (const [k, v] of Object.entries(set)) data[`course_payment.${k}`] = v;
  return {
    student_id: String(existing.student_id ?? ""), at, type: "course_fees", by_id: byId, by_name: byName,
    text: `MT5 bonus for ${cp.product} changed from $${was.toLocaleString("en-US")} to $${usd.toLocaleString("en-US")} by ${byName}`,
    from: { bonus_usd: was }, to: { bonus_usd: usd },
  };
}

export const FINANCE_CONFIRMED_MESSAGE =
  "Delta Finance approved this payment at this amount — it can't be changed here. Credit the MT5 bonus it shows, and approve.";

/* ── Sending ─────────────────────────────────────────────────────────────── */

/** Finance will never take it as it is. Everything else is waited out. */
export class FinancePermanentError extends Error {}

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

/**
 * A signed POST to finance's integration API, in the scheme its
 * middleware/service-auth.ts checks and the sales CRM's financeClient.ts sends:
 * METHOD \n PATH \n TIMESTAMP \n NONCE \n sha256(body), HMAC-SHA256.
 */
export async function postToFinance(path: string, payload: unknown, orgId: string = config.financeOrgId): Promise<any> {
  const raw = JSON.stringify(payload);
  const timestamp = String(Date.now());
  const nonce = randomUUID();
  const signature = createHmac("sha256", config.financeIntegrationSecret)
    .update(["POST", path, timestamp, nonce, sha256(raw)].join("\n"))
    .digest("hex");
  const res = await fetch(`${config.financeApiUrl.replace(/\/+$/, "")}${path}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-delta-client": config.financeClientId,
      "x-delta-timestamp": timestamp,
      "x-delta-nonce": nonce,
      "x-delta-signature": signature,
      "x-delta-org": orgId,
    },
    body: raw,
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const body: any = await res.json().catch(() => ({}));
  if (res.ok) return body?.data ?? {};
  const message = String(body?.error?.message ?? body?.message ?? `Delta Finance answered ${res.status}`);
  // A malformed request stays malformed. A bad signature, a finance not
  // deployed yet (404) or switched off (503), a timeout: each comes right when
  // somebody fixes it, and the deposit waits for that rather than being lost.
  if ([400, 409, 422].includes(res.status)) throw new FinancePermanentError(message);
  throw new Error(message);
}

/** The day a bonus's course payment was collected (its first payment's), YYYY-MM-DD — "" when not asked. */
function paidOnOf(tx: any): string {
  const list: any[] = Array.isArray(tx?.payments) ? tx.payments : [];
  const day = String(list[0]?.collected_on ?? tx?.collected_on ?? "");
  return collectedOn({ collected_on: day }) ? day : "";
}

/*
 * The invoice finance recorded an approved course payment on, and its receipt (the user, 2026-10-12):
 * kept on the bonus (funding_transactions.course_invoice) or the upgrade payment (course_payments.course_invoice)
 * — from every decision that carries it, a repeat too (finance's backfill sends the old ones again).
 */
export function courseInvoiceOf(raw: unknown): Record<string, unknown> | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const minor = (v: unknown) => (Number.isSafeInteger(Number(v)) && Number(v) >= 0 ? Number(v) : 0);
  const number = text(r.invoiceNumber, 40);
  if (!number) return null;
  return {
    invoice_id: text(r.invoiceId, 40),
    invoice_number: number,
    payment_id: text(r.paymentId, 40),
    receipt_number: text(r.receiptNumber, 40),
    amount_minor: minor(r.amountMinor),
    currency: /^[A-Z]{3}$/.test(text(r.currency, 3)) ? text(r.currency, 3) : "AED",
    total_minor: minor(r.totalMinor),
    paid_minor: minor(r.paidMinor),
    balance_minor: minor(r.balanceMinor),
    created: r.created === true,
    at: new Date().toISOString(),
  };
}

/** A bonus's course payment, as the accountants see it (FundingRequestForm's course_payment). */
function coursePaymentOf(cp: any) {
  if (!cp || typeof cp !== "object") return undefined;
  const num = (v: unknown) => (v === null || v === undefined || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));
  return {
    product: String(cp.product ?? "").trim().slice(0, 160),
    kind: cp.kind === "full" || cp.kind === "partial" ? cp.kind : "",
    withBonus: cp.with_bonus === true,
    bonusUsd: num(cp.bonus_usd),
    holdAed: num(cp.hold_aed),
    balanceAed: num(cp.balance_aed),
    paidTodayAed: num(cp.paid_today_aed),
    paidBeforeAed: num(cp.paid_before_aed ?? cp.before_aed),
    price: num(cp.price),
    priceCurrency: /^[A-Za-z]{3}$/.test(String(cp.price_currency ?? "")) ? String(cp.price_currency).toUpperCase() : "",
  };
}

/** Finance's limit on a request's notes (its tetra-deposit schema) — longer, and it refuses the request for good. */
const NOTES_MAX = 2000;
const twoPlaces = (n: number) => n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** A payment's collected_on (2026-10-05) as "05 Oct 2026" — "" for one from before the date was asked (the user, 2026-10-07). */
function collectedOn(p: any): string {
  const day = String(p?.collected_on ?? "");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return "";
  const [y, m, d] = day.split("-").map(Number);
  const at = new Date(Date.UTC(y, m - 1, d));
  // A day that isn't one (2026-13-45) would roll over into another: left out instead.
  if (at.toISOString().slice(0, 10) !== day) return "";
  return at.toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric", timeZone: "UTC" });
}

/**
 * The notes, and — paid in several payments (the user, 2026-10-06; frontend components/funding/payments.jsx) — every
 * payment with its method, amount, the day it was collected and its receipt: finance takes one method and one receipt,
 * the first payment's. One payment: only the day it was collected is added. Within finance's 2,000 characters; the
 * payments that don't fit are counted instead.
 */
export function notesForFinance(tx: any): string {
  const notes = String(tx?.notes ?? "").trim();
  const list: any[] = Array.isArray(tx?.payments) ? tx.payments : [];
  if (list.length < 2) {
    const on = list.length ? collectedOn(list[0]) : "";
    if (!on) return notes.slice(0, NOTES_MAX);
    const line = `Collected on ${on}`;
    return notes ? `${notes.slice(0, NOTES_MAX - line.length - 2)}\n\n${line}` : line;
  }
  const lines = list.map((p, i) => {
    const currency = /^[A-Z]{3}$/.test(String(p?.currency ?? "")) ? `${p.currency} ` : "";
    const receipt = /^https?:\/\//i.test(String(p?.receipt_url ?? "")) ? String(p.receipt_url) : "no receipt";
    const on = collectedOn(p);
    return `${i + 1}. ${String(p?.method ?? "").trim().slice(0, 60) || "Payment"} · ${currency}${twoPlaces(Number(p?.amount) || 0)}${on ? ` · collected ${on}` : ""} · ${receipt}`;
  });
  const more = (n: number) => `\n… and ${n} more — every receipt is on the request in CS Portal`;
  let out = [notes, `Paid in ${list.length} payments:`].filter(Boolean).join("\n\n");
  for (const [i, line] of lines.entries()) {
    const after = lines.length - i - 1;
    // This one, with room left to say how many didn't fit — the last needs no such room.
    if ((out + "\n" + line + (after ? more(after) : "")).length <= NOTES_MAX) out += `\n${line}`;
    else return (out + more(lines.length - i)).slice(0, NOTES_MAX);
  }
  return out.slice(0, NOTES_MAX);
}

/**
 * The same payments as a list, for finance to show each with its receipt (finance-delta's tetraDepositPaymentSchema):
 * in cents of the currency typed. Only when every one is well formed — none at all rather than one that finance would
 * refuse the request for; the notes say them all either way.
 */
export function paymentsForFinance(tx: any): Array<{ method: string; amountMinor: number; currency: string; receiptUrl: string; receiptName: string; aedMinor?: number }> {
  const list: any[] = Array.isArray(tx?.payments) ? tx.payments : [];
  if (list.length < 2 || list.length > 10) return [];
  // Paid in several currencies (2026-11-30): each with what it came to in AED, so finance records each part as paid.
  const mixed = tx?.payments_mixed === true && list.every((p) => Number(p?.amount_aed) > 0);
  const out = list.map((p) => {
    const url = String(p?.receipt_url ?? "");
    return {
      method: String(p?.method ?? "").trim(),
      amountMinor: Math.round((Number(p?.amount) || 0) * 100),
      currency: String(p?.currency ?? "").toUpperCase(),
      receiptUrl: /^https?:\/\//i.test(url) && url.length <= 1000 ? url : "",
      receiptName: String(p?.receipt_name ?? "").trim().slice(0, 200),
      ...(mixed ? { aedMinor: Math.round(Number(p.amount_aed) * 100) } : {}),
    };
  });
  return out.every((p) => p.method && p.method.length <= 60 && p.amountMinor > 0 && /^[A-Z]{3}$/.test(p.currency)) ? out : [];
}

/** The portal's fixed rates (frontend FundingRequestForm): 1 USD = 3.67 AED, 1 INR = 0.010 USD. */
const AED_PER_USD = 3.67;
const FIXED_USD_PER_INR = 0.01;
/** What a request's rupees were turned into dollars at — the rate kept on it, else the fixed one. */
export const usdPerInrOf = (tx: any): number => (Number(tx?.fx_rate_usd_per_inr) > 0 ? Number(tx.fx_rate_usd_per_inr) : FIXED_USD_PER_INR);
/** A Bangalore bonus's amount for finance, in paise: the rupees as typed, else its dollars at its rate. */
export function rupeesMinorOf(tx: any): number {
  if (String(tx?.amount_currency ?? "").toUpperCase() === "INR" && Number(tx?.amount_original) > 0) return Math.round(Number(tx.amount_original) * 100);
  return Math.round((Number(tx?.amount_usd) || 0) / usdPerInrOf(tx) * 100);
}

/** What the accountants see: the request, the student, and the proof. In rupees for a Bangalore bonus. */
async function depositPayload(tx: any, location: "dubai" | "bangalore" = "dubai") {
  const inr = location === "bangalore" && tx.type === "BONUS";
  const sid = tx.student_id ? toObjectId(String(tx.student_id)) : null;
  const student: any = sid
    ? await col("students").findOne({ _id: sid }, { projection: { email: 1, mt5_email: 1, phone: 1, full_name: 1, student_code: 1, student_level: 1, team_name: 1 } })
    : null;
  const accounts = tx.student_id
    ? await col("mt5_accounts").find({ student_id: String(tx.student_id) }).project({ mt5_login: 1, platform: 1 }).limit(20).toArray()
    : [];
  return {
    externalId: String(tx._id),
    // A bonus is a course payment: the money in, and what it earns in MT5 (coursePayment).
    type: tx.type === "BONUS" ? "BONUS" : "DEPOSIT",
    amountMinor: inr ? rupeesMinorOf(tx) : Math.round(Number(tx.amount_usd || 0) * 100),
    currency: inr ? "INR" : "USD",
    // Bangalore's: finance's course invoice is in rupees, at the rate the request's AED figures were worked out at.
    ...(inr ? { academy: "bangalore" } : {}),
    ...(Number(tx.amount_original) > 0 && /^[A-Z]{3}$/.test(String(tx.amount_currency ?? ""))
      ? { amountOriginal: Number(tx.amount_original), amountCurrency: String(tx.amount_currency) }
      : {}),
    ...(tx.type === "BONUS" && coursePaymentOf(tx.course_payment)
      ? { coursePayment: {
          ...coursePaymentOf(tx.course_payment), ...(paidOnOf(tx) ? { paidOn: paidOnOf(tx) } : {}),
          ...(inr ? { inrPerAed: Math.round(1 / (AED_PER_USD * usdPerInrOf(tx)) * 1e6) / 1e6 } : {}),
        } }
      : {}),
    student: {
      id: String(tx.student_id ?? ""),
      code: String(tx.student_code || student?.student_code || ""),
      name: String(tx.student_name || student?.full_name || ""),
      email: String(student?.email ?? ""),
      level: String(student?.student_level ?? ""),
      // For the client finance invoices a bonus's course payment to (the user, 2026-10-12).
      ...(String(student?.phone ?? "").trim() ? { phone: String(student.phone).trim().slice(0, 40) } : {}),
    },
    team: String(student?.team_name ?? ""),
    // Paid in several payments: the first one's method and receipt here, and all of them in the notes.
    paymentMethod: String(tx.payment_method ?? ""),
    mt5Login: String(tx.mt5_login ?? ""),
    // The email the MT5 account is under (2026-11-10) — the invoice stays on student.email, their LMS email.
    mt5Email: mt5EmailOf(tx.mt5_email) || fundingEmailOf(student),
    mt5Accounts: accounts
      .map((a: any) => ({ login: String(a.mt5_login ?? ""), platform: String(a.platform ?? "") }))
      .filter((a) => a.login),
    screenshotUrl: String(tx.screenshot_url ?? ""),
    // …and each payment with its receipt, which finance lists on the review (the user, 2026-10-06).
    ...(paymentsForFinance(tx).length ? { payments: paymentsForFinance(tx) } : {}),
    notes: notesForFinance(tx),
    // A corrected request, sent again after accounts sent it back or rejected it (the user, 2026-10-13): which, and why.
    ...(tx.resubmit_of ? { resubmitOf: String(tx.resubmit_of), resubmitReason: String(tx.resubmit_reason ?? "").slice(0, 1000) } : {}),
    requestedAt: String(tx.requested_at || tx.created_date || new Date().toISOString()),
    requestedBy: String(tx.requested_by_name ?? ""),
    // Their emails too, so finance puts the right person on the invoice it makes (2026-10-30).
    requestedByEmail: await staffEmailOf(tx.requested_by_id),
    initiatingMentor: String(tx.initiating_mentor_name ?? ""),
    initiatingMentorEmail: await staffEmailOf(tx.initiating_mentor_id),
    primaryMentor: String(tx.primary_mentor_name ?? ""),
    meetingMentor: String(tx.meeting_mentor_name ?? ""),
  };
}

/* ── Back to finance to check again (the user, 2026-11-19) ───────────────────
   A bonus finance approved can go back there: sent by the broker admin who finds the amount asked isn't the
   receipt's, or by its CS correcting the amount or the receipt after the broker admin sent it to them. Finance takes
   the payment it recorded back off its invoice, decides it again (at a corrected amount if need be) and its decision
   comes back as any other does (handleFundingDecision). Asked straight away, not queued: whoever asks learns at once
   whether finance took it back — a payment reconciled there, or finance unreachable, and nothing here changes. */

const RECHECK_PATH = `${INTAKE_PATH}/recheck`;

/** Who sent it back to finance, and what to check: the money and its proof. */
export interface RecheckAsk { from: "broker_admin" | "cs"; by_id: string; by_name: string; fields: string[]; note: string }

/**
 * Asks finance to take `tx` back and decide it again. `tx` as finance should now see it — a CS's corrected amount,
 * receipt or MT5 login in it. To the finance organization it went to. Throws with finance's words; a
 * FinancePermanentError when finance won't (it isn't approved there, its payment is reconciled, …).
 */
export async function recheckAtFinance(tx: any, ask: RecheckAsk, at: string): Promise<{ amountMinor: number; currency: string; org: string }> {
  if (!financeFundingConfigured()) throw new FinancePermanentError("The Delta Finance link isn't set up on this server");
  const location: "dubai" | "bangalore" = tx.finance_approval?.org === "bangalore" || (!tx.finance_approval?.org && (await bonusLocationOf(tx)) === "bangalore")
    ? "bangalore" : "dubai";
  const orgId = location === "bangalore" ? config.financeOrgIdBangalore : config.financeOrgId;
  if (!orgId) throw new FinancePermanentError("FINANCE_ORG_ID_BANGALORE is not set on the CS Portal server");
  const payload = await depositPayload(tx, location);
  await postToFinance(RECHECK_PATH, {
    ...payload,
    // One ask, one key: a retry of it is the same ask to finance.
    recheck: { key: `${String(tx._id)}:${at}`, from: ask.from, byName: ask.by_name.slice(0, 120), fields: ask.fields.slice(0, 6), note: ask.note.slice(0, 1000) },
  }, orgId);
  return { amountMinor: payload.amountMinor, currency: payload.currency, org: location === "bangalore" ? "bangalore" : "delta_hq" };
}

/**
 * The request once finance has it back: with finance again (withFinance — nobody here decides it, and it leaves MT5
 * Approvals), its earlier approval kept in `finance_approval.rechecks`, and `rechecking` saying who sent it and why.
 */
export function recheckUpdate(tx: any, ask: RecheckAsk, at: string, sent: { amountMinor: number; currency: string; org: string }) {
  const fa = tx.finance_approval ?? {};
  return {
    $set: {
      "finance_approval.state": "sent",
      "finance_approval.sent_at": at,
      "finance_approval.org": sent.org,
      "finance_approval.amount_minor": sent.amountMinor,
      "finance_approval.currency": sent.currency,
      "finance_approval.last_error": null,
      rechecking: { at, ...ask },
      updated_date: at,
    },
    $unset: {
      "finance_approval.decision": "", "finance_approval.decided_at": "", "finance_approval.decided_by_name": "",
      "finance_approval.decided_by_email": "", "finance_approval.note": "",
    },
    $push: {
      "finance_approval.rechecks": {
        at, ...ask,
        previous: { decided_by_name: fa.decided_by_name ?? "", decided_at: fa.decided_at ?? "", amount_usd: tx.amount_usd ?? null, amount_aed: tx.amount_aed ?? null },
      },
    },
  };
}

/** Backs off to a quarter of an hour and stays there, still trying. */
export const backoffMs = (attempts: number) => Math.min(2 ** attempts * 1000, 15 * 60_000);

async function sendOne(tx: any): Promise<void> {
  const now = new Date().toISOString();
  const attempts = (tx.finance_approval?.attempts ?? 0) + 1;
  // Only while it is still ours to send: a decision may have come in first.
  const stillQueued = { _id: tx._id, status: "PENDING", "finance_approval.state": "queued" };
  // A Bangalore team's bonus: Bangalore's finance, in rupees — and never Delta HQ's, so it waits while that is not set.
  const location = tx.type === "BONUS" ? await bonusLocationOf(tx) : "dubai";
  if (location === "bangalore" && !config.financeOrgIdBangalore) {
    const message = "FINANCE_ORG_ID_BANGALORE is not set on the CS Portal server — a Bangalore team's bonus goes only to Bangalore's finance";
    await col("funding_transactions").updateOne(stillQueued, {
      $set: {
        "finance_approval.attempts": attempts,
        "finance_approval.last_attempt_at": now,
        "finance_approval.next_attempt_at": new Date(Date.now() + backoffMs(attempts)).toISOString(),
        "finance_approval.last_error": message,
      },
    });
    console.warn(`[finance funding] bonus ${tx._id} not sent: ${message}`);
    return;
  }
  try {
    const payload = await depositPayload(tx, location);
    const result = await postToFinance(INTAKE_PATH, payload, location === "bangalore" ? config.financeOrgIdBangalore : config.financeOrgId);
    await col("funding_transactions").updateOne(stillQueued, {
      $set: {
        // What finance was sent, so its decision is read in the same currency.
        "finance_approval.org": location === "bangalore" ? "bangalore" : "delta_hq",
        "finance_approval.currency": payload.currency,
        "finance_approval.amount_minor": payload.amountMinor,
        "finance_approval.state": "sent",
        "finance_approval.sent_at": now,
        "finance_approval.request_id": String(result?.id ?? ""),
        "finance_approval.attempts": attempts,
        "finance_approval.last_error": null,
      },
    });
    console.log(`[finance funding] ${String(tx.type).toLowerCase()} ${tx._id} (${tx.student_name ?? "?"}, ${tx.amount_usd} USD) is with Delta Finance`);
  } catch (err) {
    const message = (err as Error).message || "Delta Finance could not be reached";
    if (err instanceof FinancePermanentError) {
      await col("funding_transactions").updateOne(stillQueued, {
        $set: {
          "finance_approval.state": "refused",
          "finance_approval.refused_at": now,
          "finance_approval.reason": message,
          "finance_approval.attempts": attempts,
          "finance_approval.last_error": message,
        },
      });
      console.warn(`[finance funding] Delta Finance will not take deposit ${tx._id}: ${message} — it is approved in CS Portal`);
      return;
    }
    await col("funding_transactions").updateOne(stillQueued, {
      $set: {
        "finance_approval.attempts": attempts,
        "finance_approval.last_attempt_at": now,
        "finance_approval.next_attempt_at": new Date(Date.now() + backoffMs(attempts)).toISOString(),
        "finance_approval.last_error": message,
      },
    });
    console.warn(`[finance funding] deposit ${tx._id} not sent yet (attempt ${attempts}): ${message}`);
  }
}

/** Sends whatever is due. Exported for the tests; the worker below calls it. */
export async function sendDueDeposits(): Promise<number> {
  if (!financeFundingConfigured()) return 0;
  const due = await col("funding_transactions")
    .find({
      status: "PENDING",
      "finance_approval.state": "queued",
      "finance_approval.next_attempt_at": { $lte: new Date().toISOString() },
    })
    .sort({ "finance_approval.next_attempt_at": 1 })
    .limit(BATCH)
    .toArray();
  for (const tx of due) await sendOne(tx);
  return due.length;
}

/*
 * Sent the moment a deposit is raised (kickFinanceFunding), in the background;
 * the timer is the safety net that retries whatever could not go. One pass at
 * a time: a slow finance must not have two passes sending the same requests.
 * A kick that lands mid-pass asks for one more.
 */
let started = false;
let running = false;
let again = false;

async function runPass(): Promise<void> {
  if (running) {
    again = true;
    return;
  }
  running = true;
  try {
    do {
      again = false;
      await sendDueDeposits();
      // Course upgrade payments, on the same beat (courses/coursePayments.ts).
      await (await import("../courses/coursePayments")).sendDueCoursePayments();
      // Balance payments on finance's enrolments, the same way (finance/enrolmentPayments.ts).
      await (await import("./enrolmentPayments")).sendDueEnrolmentPayments();
      // Payments finance approved and this side then rejected or deleted: taken back off there (finance/withdrawals.ts).
      await (await import("./withdrawals")).sendDueWithdrawals();
    } while (again);
  } catch (err) {
    console.error("[finance funding] pass failed", err);
  } finally {
    running = false;
  }
}

/** Send what was just raised now rather than on the next tick. Never throws. */
export function kickFinanceFunding(): void {
  if (!started) return;
  setImmediate(() => void runPass());
}

export function startFinanceFundingWorker(): void {
  if (!financeFundingConfigured()) {
    console.log("[finance funding] Delta Finance is not configured — deposits are approved in CS Portal");
    return;
  }
  started = true;
  setTimeout(() => void runPass(), 5_000);
  setInterval(() => void runPass(), TICK_MS);
  console.log("[finance funding] new deposit requests go to Delta Finance for approval");
}

/* ── The decision ────────────────────────────────────────────────────────── */

const isoOr = (v: unknown, fallback: string) => {
  const s = typeof v === "string" ? v : "";
  return s && !Number.isNaN(Date.parse(s)) ? new Date(s).toISOString() : fallback;
};
/** Ids and logins may have been imported as numbers; match either way. */
const sameIdentifier = (s: string) => (/^\d+$/.test(s) && Number.isSafeInteger(Number(s)) ? { $in: [s, Number(s)] } : s);

function outcome(tx: any, already: boolean, effects: { credited?: number; levelUpgraded?: boolean } = {}) {
  return {
    fundingId: String(tx._id),
    status: tx.status,
    amountUsd: tx.amount_usd,
    transactionId: tx.transaction_id ?? "",
    already,
    credited: effects.credited ?? 0,
    levelUpgraded: effects.levelUpgraded ?? false,
  };
}

/** One audit line per decision, however many times finance delivers it. */
async function logOnce(tx: any, action: string, message: string, byName: string, byEmail: string, newValue: unknown) {
  const now = new Date().toISOString();
  const first = await col("funding_transactions").updateOne(
    { _id: tx._id, "finance_approval.logged_at": { $exists: false } },
    { $set: { "finance_approval.logged_at": now } },
  );
  if (!first.modifiedCount) return;
  await col("logs").insertOne({
    timestamp: now,
    user_id: null,
    user_email: byEmail || null,
    user_name: `${byName} (Delta Finance)`,
    user_role: "delta_finance",
    action_type: action,
    entity_type: "FundingTransaction",
    entity_id: String(tx._id),
    details: JSON.stringify({ message }),
    old_value: null,
    new_value: JSON.stringify(newValue),
    ip_address: null,
    success: true,
    created_date: now,
  } as any);
}

/**
 * Finishing an approval is one request's job at a time: the one that recorded
 * it claims it in the same write, and a repeat takes it over only when that
 * claim has gone stale — its request died part-way. Two at once would each
 * find nothing credited yet, and credit it twice.
 */
const STALE_CLAIM_MS = 2 * 60_000;

async function claimEffects(oid: ObjectId): Promise<boolean> {
  const now = Date.now();
  const res = await col("funding_transactions").updateOne(
    {
      _id: oid,
      status: "APPROVED",
      "finance_approval.effects_at": { $exists: false },
      $or: [
        { "finance_approval.effects_claimed_at": { $exists: false } },
        { "finance_approval.effects_claimed_at": { $lt: new Date(now - STALE_CLAIM_MS).toISOString() } },
      ],
    },
    { $set: { "finance_approval.effects_claimed_at": new Date(now).toISOString() } },
  );
  return res.modifiedCount === 1;
}

/**
 * What an approval does besides the status — everything the Funding Requests
 * page does when an admin approves there. Called by whoever holds the claim.
 * Each step is safe to repeat, so a retry after a failure part-way finishes
 * the job without doing any of it twice. Throws if a step fails, letting go of
 * the claim first: the decision is recorded, and finance's retry comes back
 * here to complete it.
 */
async function applyApproval(oid: ObjectId, byName: string, byEmail: string) {
  try {
    return await approvalEffects(oid, byName, byEmail);
  } catch (err) {
    await col("funding_transactions")
      .updateOne({ _id: oid }, { $unset: { "finance_approval.effects_claimed_at": "" } })
      .catch(() => undefined);
    throw err;
  }
}

async function approvalEffects(oid: ObjectId, byName: string, byEmail: string) {
  const txs = col("funding_transactions");
  const tx: any = await txs.findOne({ _id: oid });
  if (!tx || tx.status !== "APPROVED") return { credited: 0, levelUpgraded: false };
  const now = new Date().toISOString();
  let levelUpgraded = false;

  if (tx.student_id) {
    // A Level 1 student's first approved deposit moves them to Level 2.
    const sid = toObjectId(String(tx.student_id));
    const student: any = sid ? await col("students").findOne({ _id: sid }, { projection: { student_level: 1 } }) : null;
    if (sid && student?.student_level === "LEVEL_1") {
      const earlier = await txs.countDocuments({ student_id: tx.student_id, type: "DEPOSIT", status: "APPROVED", _id: { $ne: oid } });
      if (earlier === 0) {
        const up = await col("students").updateOne(
          { _id: sid, student_level: "LEVEL_1" },
          { $set: { student_level: "LEVEL_2", updated_date: now } },
        );
        if (up.modifiedCount) {
          levelUpgraded = true;
          await recordHistory([{
            student_id: String(sid), at: now, type: "level_changed",
            text: "Level changed from Level 1 to Level 2 — first deposit approved in Delta Finance",
            by_id: null, by_name: `${byName} (Delta Finance)`, from: "LEVEL_1", to: "LEVEL_2",
          }]);
        }
      }
    }
    // Co-mentors' net deposit contributions, now that this deposit counts.
    for (const mentorId of new Set([tx.initiating_mentor_id, tx.primary_mentor_id].filter(Boolean).map(String))) {
      await recomputeCoMentorContribution(String(tx.student_id), mentorId);
    }
  }

  // Commission up the initiator's chain (never twice for one transaction).
  const credit: any = await creditCommissionFor(String(oid));
  await logOnce(
    tx, "approve_funding_transaction",
    `APPROVED transaction for ${tx.student_name ?? "a student"} — approved in Delta Finance by ${byName}`,
    byName, byEmail,
    { status: "APPROVED", amount_usd: tx.amount_usd, transaction_id: tx.transaction_id, approved_by_name: tx.approved_by_name },
  );
  await txs.updateOne(
    { _id: oid },
    { $set: { "finance_approval.effects_at": now }, $unset: { "finance_approval.effects_claimed_at": "" } },
  );
  return { credited: Number(credit?.credited ?? credit?.count ?? 0), levelUpgraded };
}

/** Whoever raised a request accounts sent back: what to correct, and where to send it again. Never throws. */
async function tellSentBack(tx: any, reason: string, byName: string): Promise<void> {
  try {
    const to = [...new Set([tx.requested_by_id, tx.initiating_mentor_id, tx.created_by].map((v) => String(v ?? "")).filter(Boolean))];
    if (!to.length) return;
    await notify(to, {
      type: "funding_sent_back",
      title: `Sent back to correct: ${tx.student_name || tx.student_code || "a request"}`,
      body: `${byName} in Delta Finance sent this ${String(tx.type ?? "").toLowerCase() || "request"} back — ${reason}. Correct it and send it again.`,
      link: "/MyFundingRequests",
      tag: `funding-sent-back-${String(tx._id)}`,
    });
  } catch (err) {
    console.warn("[finance funding] could not tell anyone a request was sent back", err);
  }
}

const logRejection = (tx: any, byName: string, byEmail: string) =>
  logOnce(tx, "reject_funding_transaction",
    `REJECTED transaction for ${tx.student_name ?? "a student"} — rejected in Delta Finance by ${byName}: ${tx.rejection_reason ?? ""}`,
    byName, byEmail, { status: "REJECTED", rejection_reason: tx.rejection_reason ?? "" });

/**
 * Whether a decision on `tx` is settled already — the answer to give if so,
 * null if it is finance's to decide now. The same decision again is finance
 * retrying: yes, and anything a failure left unfinished is finished. Any other
 * decision on a decided request is a conflict finance must be told about.
 */
async function settledAnswer(tx: any, decision: string, byName: string, byEmail: string): Promise<Response | null> {
  const fa = tx.finance_approval;
  if (!fa || (tx.type !== "DEPOSIT" && tx.type !== "BONUS")) {
    return refuse(409, "NOT_WITH_FINANCE", "This funding request was not sent to Delta Finance — it is decided in CS Portal");
  }
  // A bonus finance approved is still PENDING here — waiting for a broker admin — and decided as far as finance goes.
  if (tx.status === "PENDING" && !awaitingBroker(tx)) {
    if (fa.state === "refused") {
      return refuse(409, "NOT_WITH_FINANCE", "Delta Finance handed this request back — it is decided in CS Portal");
    }
    return null;
  }
  if (fa.state === "decided" && fa.decision === decision) {
    let effects = {};
    // A bonus's approval here is the broker admin's: finance's own does nothing more (handleFundingDecision).
    if (decision === "approved" && tx.type === "DEPOSIT" && !fa.effects_at) {
      // Still being finished by the request that recorded it: finance sends it again shortly.
      if (!(await claimEffects(tx._id))) return refuse(503, "IN_PROGRESS", "This decision is still being recorded — send it again shortly");
      effects = await applyApproval(tx._id, byName, byEmail);
    }
    if (decision === "rejected" && !fa.logged_at) await logRejection(tx, byName, byEmail);
    const fresh = await col("funding_transactions").findOne({ _id: tx._id });
    return ok(outcome(fresh ?? tx, true, effects));
  }
  const who = tx.approved_by_name ? ` by ${tx.approved_by_name}` : "";
  return refuse(409, "ALREADY_DECIDED", `Already ${String(tx.status).toLowerCase()} in CS Portal${who}`);
}

/**
 * POST /api/v1/integrations/finance/funding-decisions — the accountants'
 * decision on a deposit they were sent.
 *
 *   { fundingId, financeId, decision: "approved" | "rejected",
 *     amountMinor, transactionId, paymentMethod?, mt5Login?,   (approving)
 *     reason,                                                   (rejecting)
 *     note?, decidedBy: { name, email }, decidedAt }
 *
 * 410 when the request is no longer here, 409 when it is not finance's to
 * decide, was decided otherwise, or its transaction ID is taken — each final,
 * so finance stops sending it. 503 while the same decision, delivered a
 * moment earlier, is still being recorded — finance sends it again. Safe to
 * repeat.
 */
export async function handleFundingDecision(req: Request): Promise<Response> {
  if (!config.financeS2sSecret) return refuse(503, "INTEGRATION_DISABLED", "The Delta finance link is not configured on this server");
  if (!secretMatches(req.headers.get("x-finance-secret"), config.financeS2sSecret)) return refuse(401, "UNAUTHORISED", "Bad secret");

  const body = (await req.json().catch(() => null)) as Record<string, any> | null;
  if (!body || typeof body !== "object" || Array.isArray(body)) return refuse(400, "VALIDATION_ERROR", "Body must be a JSON object");

  const oid = toObjectId(text(body.fundingId, 40));
  const decision = text(body.decision, 20);
  if (!oid) return refuse(400, "VALIDATION_ERROR", "fundingId is required");
  if (decision !== "approved" && decision !== "rejected") return refuse(400, "VALIDATION_ERROR", "decision must be approved or rejected");

  const now = new Date().toISOString();
  const byName = text(body.decidedBy?.name, 120) || "Delta Finance";
  const byEmail = text(body.decidedBy?.email, 200);
  const at = isoOr(body.decidedAt, now);
  const note = text(body.note, 1000);
  const reason = text(body.reason, 1000);
  // Rejected to be corrected and sent again, not refused (the user, 2026-10-13) — a bonus.
  const sentBack = decision === "rejected" && body.sentBack === true;
  const transactionId = text(body.transactionId, 100);
  const amountMinor = Number(body.amountMinor);
  if (decision === "approved") {
    // The transaction ID is optional (the user, 2026-10-25: "not mandatory when finance approves").
    if (!Number.isSafeInteger(amountMinor) || amountMinor <= 0) {
      return refuse(400, "VALIDATION_ERROR", "amountMinor must be a positive whole number of cents");
    }
  } else if (reason.length < 3) {
    return refuse(400, "VALIDATION_ERROR", "A reason is required to reject");
  }

  const txs = col("funding_transactions");
  const courseInvoice = decision === "approved" ? courseInvoiceOf(body.courseInvoice) : null;
  if (courseInvoice) {
    // Kept whatever else this decision turns out to be — a repeat too, which is how an old one gets its invoice.
    const onTx = await txs.updateOne({ _id: oid, type: "BONUS" }, { $set: { course_invoice: courseInvoice } });
    if (!onTx.matchedCount) await col("course_payments").updateOne({ _id: oid }, { $set: { course_invoice: courseInvoice } });
  }
  const tx: any = await txs.findOne({ _id: oid });
  if (!tx) {
    // Not a funding request: a course upgrade payment, decided the same way (courses/coursePayments.ts).
    const answer = await (await import("../courses/coursePayments")).decideCoursePayment(oid, {
      decision, byName, byEmail, at, note, reason, transactionId, amountMinor,
    });
    if (answer) return answer;
    // Nor that: a balance payment on one of finance's enrolments (finance/enrolmentPayments.ts).
    const balance = await (await import("./enrolmentPayments")).decideEnrolmentPayment(oid, {
      decision, byName, byEmail, at, note, reason, transactionId, amountMinor,
    });
    if (balance) return balance;
    return refuse(410, "GONE", "This funding request is no longer in CS Portal");
  }
  const settled = await settledAnswer(tx, decision, byName, byEmail);
  if (settled) return settled;
  // A bonus finance approves stays PENDING: the second approval is a broker admin's here (awaitingBroker).
  const firstOfTwo = tx.type === "BONUS" && decision === "approved";

  const set: Record<string, unknown> = {
    ...(firstOfTwo ? {} : { approved_by_id: null, approved_by_name: `${byName} (Delta Finance)`, approved_at: at }),
    updated_date: now,
    "finance_approval.state": "decided",
    "finance_approval.decision": decision,
    "finance_approval.decided_at": at,
    "finance_approval.decided_by_name": byName,
    "finance_approval.decided_by_email": byEmail,
    "finance_approval.request_id": text(body.financeId, 40) || String(tx.finance_approval?.request_id ?? ""),
    "finance_approval.note": note,
    "finance_approval.last_error": null,
    // Sent back to finance to check again (2026-11-19): decided there now.
    ...(tx.rechecking?.at ? { rechecking: null } : {}),
  };

  if (decision === "approved") {
    /* A transaction ID another request has: accepted, and said so (the user, 2026-10-25 — refusing it left finance's
       approval stuck as "did not go through"). Kept on the request and in finance's note, for whoever checks it. */
    const dup: any = transactionId
      ? await txs.findOne({ transaction_id: sameIdentifier(transactionId), _id: { $ne: oid } }, { projection: { student_name: 1, student_code: 1 } })
      : null;
    if (dup) {
      const who = [dup.student_code, dup.student_name].filter(Boolean).join(" ");
      set.transaction_id_shared_with = { id: String(dup._id), student_code: dup.student_code ?? "", student_name: dup.student_name ?? "" };
      set["finance_approval.note"] = [note, `Same transaction ID as another request${who ? ` (${who})` : ""}`].filter(Boolean).join(" · ");
    }
    if (!firstOfTwo) {
      set.status = "APPROVED";
      // Claimed in the same write that approves it: finishing it is this request's job.
      set["finance_approval.effects_claimed_at"] = now;
    }
    if (transactionId) set.transaction_id = transactionId;
    Object.assign(set, approvedAmountSet(tx, amountMinor, text(body.currency, 3).toUpperCase()));
    const paymentMethod = text(body.paymentMethod, 60);
    if (paymentMethod) set.payment_method = paymentMethod;
    const mt5Login = text(body.mt5Login, 60);
    if (mt5Login) {
      const account: any = tx.student_id
        ? await col("mt5_accounts").findOne({ student_id: String(tx.student_id), mt5_login: sameIdentifier(mt5Login) }, { projection: { _id: 1 } })
        : null;
      set.mt5_login = mt5Login;
      set.mt5_account_id = account ? String(account._id) : "";
    }
  } else {
    set.status = "REJECTED";
    set.rejection_reason = reason;
    // Sent back to correct (the user, 2026-10-13): its CS corrects it and sends it again, rather than it being refused.
    if (sentBack) set["finance_approval.sent_back"] = true;
  }

  const res = await txs.updateOne({ _id: oid, status: "PENDING" }, { $set: set });
  if (!res.matchedCount) {
    // Decided between the read and the write — by this same decision arriving twice, or not.
    const raced: any = await txs.findOne({ _id: oid });
    if (!raced) return refuse(410, "GONE", "This funding request is no longer in CS Portal");
    return (await settledAnswer(raced, decision, byName, byEmail)) ?? refuse(409, "CONFLICT", "The decision could not be recorded — send it again");
  }

  let effects = {};
  if (firstOfTwo) await bonusToBroker({ ...tx, ...set }, byName, byEmail);
  else if (decision === "approved") effects = await applyApproval(oid, byName, byEmail);
  else {
    await logRejection({ ...tx, rejection_reason: reason }, byName, byEmail);
    if (sentBack) await tellSentBack(tx, reason, byName);
  }
  const fresh = await txs.findOne({ _id: oid });
  console.log(`[finance funding] ${String(tx.type).toLowerCase()} ${oid} ${decision} in Delta Finance by ${byName}${firstOfTwo ? " — now with the broker admins" : ""}`);
  return ok(outcome(fresh ?? tx, false, effects));
}

/**
 * The amount finance approved, as this request keeps it. Sent in rupees (a Bangalore bonus — `finance_approval.currency`,
 * or the decision's own `currency`): the same rupees as sent change nothing, and other rupees are turned back into
 * dollars at the request's rate, the rupees typed and the AED with them. Sent in dollars: the dollars, as before. A
 * change is remembered as `requested_amount_usd`.
 */
export function approvedAmountSet(tx: any, amountMinor: number, currency = ""): Record<string, unknown> {
  const inr = (currency || String(tx?.finance_approval?.currency ?? "")).toUpperCase() === "INR";
  if (!inr) {
    const set: Record<string, unknown> = { amount_usd: amountMinor / 100 };
    if (amountMinor !== Math.round(Number(tx?.amount_usd || 0) * 100)) {
      set.requested_amount_usd = tx?.amount_usd;
      Object.assign(set, coursePaidSet(tx, Math.round((amountMinor / 100) * AED_PER_USD * 100) / 100));
    }
    return set;
  }
  const sent = Number(tx?.finance_approval?.amount_minor) > 0 ? Number(tx.finance_approval.amount_minor) : rupeesMinorOf(tx);
  if (amountMinor === sent) return {};
  const usd = Math.round((amountMinor / 100) * usdPerInrOf(tx) * 100) / 100;
  const aed = Math.round(usd * AED_PER_USD * 100) / 100;
  return {
    amount_usd: usd,
    amount_aed: aed,
    ...(String(tx?.amount_currency ?? "").toUpperCase() === "INR" ? { amount_original: amountMinor / 100 } : {}),
    requested_amount_usd: tx?.amount_usd,
    ...coursePaidSet(tx, aed),
  };
}

/**
 * A course payment approved for another amount (the user, 2026-10-23): what the student paid today becomes finance's
 * figure — commission (creditCommission.ts) and the LMS share (courses/upgradeLms.ts) read it, and they used to keep
 * the CS's — the CS's kept as requested_paid_today_aed. The MT5 bonus is left as it was: that is the broker's decision.
 */
export function coursePaidSet(tx: any, aed: number): Record<string, unknown> {
  const cp = tx?.course_payment;
  if (tx?.type !== "BONUS" || !cp?.product || !(aed > 0)) return {};
  const before = Number(cp.paid_before_aed) || 0;
  return {
    amount_aed: aed,
    "course_payment.paid_today_aed": aed,
    "course_payment.paid_total_aed": Math.round((before + aed) * 100) / 100,
    "course_payment.requested_paid_today_aed": Number(cp.paid_today_aed) || 0,
  };
}

/**
 * Finance approved a bonus's payment: one audit line, and the broker admins and Super Admins told it is theirs to
 * credit and approve now (the bell and a push). Never throws.
 */
async function bonusToBroker(tx: any, byName: string, byEmail: string): Promise<void> {
  try {
    await logOnce(tx, "accounts_approve_bonus",
      `Bonus for ${tx.student_name ?? "a student"} approved in Delta Finance by ${byName} — waiting for a broker admin`,
      byName, byEmail, { finance_approval: "approved", amount_usd: tx.amount_usd });
    // Its location's broker admins, and the Super Admins (./bonusLocation.ts).
    const approvers = await bonusDeciderIds(await bonusLocationOf(tx));
    await notify(approvers, {
      type: "bonus_to_approve",
      title: `Bonus to approve: ${tx.student_name || tx.student_code || "a student"}`,
      body: `Delta Finance approved the payment${tx.course_payment?.bonus_usd ? ` — credit the $${tx.course_payment.bonus_usd} MT5 bonus` : ""}${tx.mt5_login ? ` in ${tx.mt5_login}` : ""} and approve it.`,
      link: "/FundingRequests",
      tag: `bonus-${String(tx._id)}`,
    });
  } catch (err) {
    console.error("[finance funding] could not tell the broker admins", err instanceof Error ? err.message : err);
  }
}
