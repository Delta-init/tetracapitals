import { col } from "../db";
import type { AuthUser } from "../auth/middleware";
import { toObjectId } from "../lib/id";
import { notify } from "../lib/notify";
import { isAdminRole } from "../lib/roles";
import { salesBonusOf, raiseSalesBonusCredits } from "../functions/studentFollowups";
import { halfOf, owedText } from "./salesBonusPaid";
import { notSentOf } from "./bonusPending";
import { recordHistory } from "./history";
import { MT5_LOGIN, mt5LoginOf } from "./mt5";
import { isMt5Desk, Mt5CallError } from "./mt5Calls";

/* ────────────────────────────────────────────────────────────────────────────
   The bonus request, raised by the MT5 Desk (the user, 2026-12-23): "the MT5
   desk team … bonus will be requested from their side, and they can enter the
   amount they get from finance or the sales CRMs".

   The desk person on a call sees the student's sales-close bonus as finance
   and the sales CRM sent it (course_fees — the amount, its course and invoice,
   half of it while the course is part paid) and raises its request with the
   account: the very request the CS's call log or the Bonus pending badge
   raises (raiseSalesBonusCredits — once per invoice, a credit only, straight
   to MT5 Approvals), into the MT5 login the call collected. They may type the
   amount; one that differs from the bonus's own is kept on the request
   (amount_typed) and said in its note, and the halves leave it as typed.
   A bonus whose course still owes under AED 2,000 paid waits, as everywhere.
   The CS is told; the student's history says who raised it.
──────────────────────────────────────────────────────────────────────────── */

const CALLS = "mt5_calls";
const nameOf = (u: AuthUser) => String(u.full_name ?? "").trim() || u.email || "somebody";
const money = (amount: number, currency: string) => (currency === "USD" ? `$${amount.toLocaleString("en-US")}` : `${currency} ${amount.toLocaleString("en-US")}`);
/** The most the desk may type for one bonus — a typing slip, not a rule about bonuses. */
const MAX_AMOUNT = 100_000;

/** The call, for the desk person it is with (or who did it), or an admin. */
async function callFor(user: AuthUser, callId: string): Promise<any> {
  const oid = toObjectId(callId);
  const c: any = oid ? await col(CALLS).findOne({ _id: oid }) : null;
  if (!c) throw new Mt5CallError("Call not found", 404);
  const mine = isMt5Desk(user) && (c.desk_id === user.id || c.done_by_id === user.id);
  if (!(isAdminRole(user.app_role) || mine)) throw new Mt5CallError("This call is booked with someone else on the MT5 Desk", 403);
  return c;
}

async function studentOf(c: any): Promise<any> {
  const s: any = await col("students").findOne({ _id: toObjectId(c.student_id) as any });
  if (!s) throw new Mt5CallError("Student not found", 404);
  return s;
}

type Waiting = { invoice_id: string; invoice_number: string; course: string; currency: string; promised: number; half: boolean; now: number; owed?: string };
type Raised = { invoice_number: string; course: string; amount: number; currency: string; status: string; part: string | null; mt5_login: string; by_name: string; at: string | null; typed: boolean };
type CallBonus = { waiting: Waiting[]; held: Held[]; raised: Raised[] };
type Held = { invoice_id: string; invoice_number: string; course: string; currency: string; promised: number; owed: string };

/** The student's sales-close bonuses: to raise now, waiting for the course's payment, and those already raised. */
async function bonusOf(student: any): Promise<CallBonus> {
  const sid = String(student._id);
  const credits = (await col("funding_transactions")
    .find({ bonus_credit: "sales_close", student_id: sid }, { projection: { sales_close: 1, status: 1, bonus_part: 1, amount_original: 1, amount_currency: 1, mt5_login: 1, requested_by_name: 1, requested_at: 1, amount_typed: 1 } })
    .toArray()) as any[];
  const raisedFor = new Set(credits.map((t) => String(t.sales_close?.invoice_id ?? "")));
  const given = salesBonusOf(student).filter((b: any) => b.given && b.amount > 0);
  return {
    waiting: given.filter((b: any) => !raisedFor.has(b.invoice_id) && b.stage !== "held").map((b: any): Waiting => ({
      invoice_id: b.invoice_id, invoice_number: b.invoice_number, course: b.course, currency: b.currency,
      promised: b.amount, half: b.stage === "half", now: b.stage === "half" ? halfOf(b.amount) : b.amount,
      ...(b.stage === "half" ? { owed: owedText(b.owed_minor, b.fee_currency) } : {}),
    })),
    held: given.filter((b: any) => !raisedFor.has(b.invoice_id) && b.stage === "held").map((b: any): Held => ({
      invoice_id: b.invoice_id, invoice_number: b.invoice_number, course: b.course, currency: b.currency, promised: b.amount,
      owed: owedText(b.owed_minor, b.fee_currency),
    })),
    raised: credits.map((t) => ({
      invoice_number: String(t.sales_close?.invoice_number ?? ""), course: String(t.sales_close?.course ?? ""),
      amount: Number(t.amount_original) || 0, currency: String(t.amount_currency || "USD"), status: String(t.status ?? ""),
      part: t.bonus_part ?? null, mt5_login: String(t.mt5_login ?? ""), by_name: String(t.requested_by_name ?? ""), at: t.requested_at ?? null,
      typed: !!t.amount_typed,
    })),
  };
}

/** What the desk person sees about the bonus on one of their calls. */
export async function mt5CallBonus(user: AuthUser, callId: string): Promise<CallBonus> {
  const c = await callFor(user, callId);
  return bonusOf(await studentOf(c));
}

export type BonusAsk = { invoiceId: string; amount: number };

/** The amounts asked, checked before anything is written: each a positive figure to the cent. */
export function bonusAsks(raw: unknown): BonusAsk[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) throw new Mt5CallError("The bonus to raise is a list of invoices with their amounts");
  const seen = new Set<string>();
  return raw.map((r: any) => {
    const invoiceId = String(r?.invoiceId ?? "").slice(0, 80);
    const amount = Math.round(Number(r?.amount) * 100) / 100;
    if (!invoiceId || seen.has(invoiceId)) throw new Mt5CallError("Each bonus is raised once, by its invoice");
    seen.add(invoiceId);
    if (!Number.isFinite(amount) || !(amount > 0)) throw new Mt5CallError("The bonus amount is a figure above 0");
    if (amount > MAX_AMOUNT) throw new Mt5CallError(`The bonus amount can't be above ${MAX_AMOUNT.toLocaleString("en-US")} — check the figure`);
    return { invoiceId, amount };
  });
}

/**
 * Raise the bonus request(s) of a call whose MT5 account is in — each with the amount the desk typed — to credit in
 * that MT5 login. Only bonuses waiting to be raised; one already raised, or held for the course's payment, is refused.
 */
export async function raiseMt5CallBonus(user: AuthUser, callId: string, asks: BonusAsk[]): Promise<{ raised: number; bonus: CallBonus }> {
  if (!asks.length) throw new Mt5CallError("Pick the bonus to raise");
  const c = await callFor(user, callId);
  if (c.status !== "collected") throw new Mt5CallError("The bonus is raised once the MT5 account is in", 409);
  const login = mt5LoginOf(c.mt5_login);
  if (!MT5_LOGIN.test(login)) throw new Mt5CallError("This call has no MT5 login to credit the bonus in", 409);
  const student = await studentOf(c);
  const before = await bonusOf(student);
  const waiting = new Map(before.waiting.map((b) => [b.invoice_id, b]));
  for (const a of asks) {
    if (waiting.has(a.invoiceId)) continue;
    const held = before.held.find((b) => b.invoice_id === a.invoiceId);
    if (held) throw new Mt5CallError(`${held.owed} is still owed on ${held.invoice_number || held.course || "the course"} — its bonus is raised once the course is paid in full, or half of it once AED 2,000 is paid`, 409);
    throw new Mt5CallError("That bonus was raised already, or isn't this student's", 409);
  }
  const by = nameOf(user);
  const raised = await raiseSalesBonusCredits(student, login, user, {
    only: new Set(asks.map((a) => a.invoiceId)), amounts: new Map(asks.map((a) => [a.invoiceId, a.amount])),
    via: `Raised by ${by} on the MT5 Desk.`,
  });
  if (raised) {
    const said = asks.map((a) => {
      const b = waiting.get(a.invoiceId)!;
      return `${b.course || "course"} ${money(a.amount, b.currency)}${a.amount !== b.now ? ` (finance / the sales CRM: ${money(b.promised, b.currency)}${b.half ? `, half now ${money(b.now, b.currency)}` : ""})` : b.half ? " (first half, the course part paid)" : ""}`;
    }).join(", ");
    await recordHistory([{
      student_id: String(student._id), at: new Date().toISOString(), type: "bonus_sent", by_id: user.id, by_name: by,
      text: `Sales-close bonus sent for credit in MT5 ${login} by the MT5 Desk — ${said}`.slice(0, 400),
    } as any]);
    if (c.cs_id) await notify([c.cs_id], {
      type: "mt5_call_bonus_raised", title: `Bonus request raised: ${c.student_name}`,
      body: `${said} · MT5 ${login} — by ${by} on the MT5 Desk`.slice(0, 300), link: `/StudentDetail?id=${c.student_id}`,
    }).catch(() => {});
  }
  return { raised, bonus: await bonusOf(await studentOf(c)) };
}

/** How many sales-close bonuses each of these students has to raise now (not held for payment) — for the desk's list. */
export async function bonusToRaiseOf(studentIds: string[]): Promise<Map<string, number>> {
  const oids = [...new Set(studentIds)].map((id) => toObjectId(id)).filter(Boolean);
  const out = new Map<string, number>();
  if (!oids.length) return out;
  for (const [sid, left] of await notSentOf({ _id: { $in: oids } })) {
    const n = left.filter((b) => !b.owed).length;
    if (n) out.set(sid, n);
  }
  return out;
}
