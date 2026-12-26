import { col } from "../db";
import { toObjectId } from "../lib/id";
import { businessToday } from "../students/followups";
import { DESK_ROLES, SEND_BACK, type SendBack } from "../students/mt5Calls";
import type { Period } from "./csOverview";

/* ────────────────────────────────────────────────────────────────────────────
   GET /api/v1/service/mt5-desk[?from&to]  and  /service/mt5-desk/:userId
   — the Root portal's MT5 Desk page (the user, 2026-12-23): the people on the
   MT5 Desk (that role, or Broker Admin + MT5 Desk) and what each did.

   In the period: the MT5 calls booked with them, the ones they finished — MT5
   account in, or sent back to the CS and why — what they corrected afterwards,
   the bonus requests they raised from a call (students/mt5CallBonus.ts) with
   where each stands now, and, for who is a broker admin too, the MT5 approvals
   they decided. What is
   open is as of now: today's, later, and overdue. A call counts for who said
   how it went (`done_by_id`), which can be an admin rather than who it was
   booked with. Somebody no longer on the desk is still listed, as not active,
   while calls are kept under their name. `from`/`to` are instants. Read-only;
   no student's phone or email leaves here.
──────────────────────────────────────────────────────────────────────────── */

const ACTIVITY_MAX = 500;

type Kind = "collected" | "sent_back" | "corrected" | "bonus" | "approved" | "rejected";
type BonusStatus = "pending" | "approved" | "rejected";
interface Event { id: string; kind: Kind; at: string; studentId: string; student: string; code: string; cs: string; detail: string; note: string; callAt: string | null; status?: BonusStatus }

const blank = () => ({
  booked: 0, done: 0, collected: 0, sentBack: 0,
  reasons: { no_answer: 0, not_ready: 0, wrong_number: 0 } as Record<SendBack, number>,
  corrections: 0, bonus: { raised: 0, usd: 0, pending: 0, approved: 0, rejected: 0 },
  // Their MT5 collected commission in the period — 2 AED each (students/mt5DeskCommission.ts, 2026-12-26).
  commission: { count: 0, aed: 0 }, approved: 0, rejected: 0, openToday: 0, upcoming: 0, overdue: 0, lastActivityAt: null as string | null,
});
type Figures = ReturnType<typeof blank>;

const text = (v: unknown) => String(v ?? "").trim();
const inPeriod = (at: unknown, p: Period) => { const t = text(at); return !!t && (!p.from || t >= p.from) && (!p.to || t <= p.to); };
const range = (p: Period) => ({ $gt: "", ...(p.from ? { $gte: p.from } : {}), ...(p.to ? { $lte: p.to } : {}) });
/** Changed fields by name, never the MT5 email itself. */
const FIELD: Record<string, string> = { mt5_login: "MT5 login", mt5_server: "server", mt5_email: "MT5 email", outcome_note: "note" };

/** The desk's people: on it now, or with calls kept under their name. */
async function people(only?: string) {
  const had = (await col("mt5_calls").distinct("desk_id", only ? { desk_id: only } : {})) as unknown[];
  const ids = had.map((id) => toObjectId(String(id))).filter(Boolean) as any[];
  const self = only ? toObjectId(only) : null;
  const rows = (await col("users").find(
    { $and: [{ $or: [{ app_role: { $in: DESK_ROLES } }, { _id: { $in: ids } }] }, ...(only ? [{ _id: self as any }] : [])] },
    { projection: { full_name: 1, email: 1, app_role: 1, status: 1 } },
  ).toArray()) as any[];
  return rows.map((u) => {
    const onDesk = DESK_ROLES.includes(String(u.app_role));
    return { id: String(u._id), name: text(u.full_name) || text(u.email), email: text(u.email), role: String(u.app_role ?? ""), broker: u.app_role === "broker_mt5_desk", active: onDesk && u.status !== "inactive" };
  }).sort((a, b) => Number(b.active) - Number(a.active) || a.name.localeCompare(b.name));
}

async function gather(period: Period, ids: string[]) {
  const now = new Date().toISOString();
  const dayEnd = new Date(Date.parse(`${businessToday()}T00:00:00+04:00`) + 86_400_000).toISOString();
  const [calls, bonuses, credits, raised, lastBonus, lastCredit, earned] = (await Promise.all([
    // A booking replaced by a later one is not work done, nor waiting.
    col("mt5_calls").find({ status: { $ne: "replaced" }, $or: [{ desk_id: { $in: ids } }, { done_by_id: { $in: ids } }, { "edits.by_id": { $in: ids } }] }, { projection: { phone: 0, reminder: 0 } }).toArray(),
    // The approval screens write approved_by / approved_at for a rejection too.
    col("funding_transactions").find({ type: { $in: ["DEPOSIT", "WITHDRAWAL", "BONUS"] }, status: { $in: ["APPROVED", "REJECTED"] }, approved_by_id: { $in: ids }, approved_at: range(period) },
      { projection: { type: 1, status: 1, approved_by_id: 1, approved_at: 1, student_id: 1, student_name: 1, primary_mentor_name: 1, mt5_login: 1, amount_usd: 1, rejection_reason: 1 } }).toArray(),
    // "Not credited" requests they answered; one tied to a funding request is that request, counted above.
    col("credit_requests").find({ status: { $in: ["credited", "already_credited"] }, "decided.by_id": { $in: ids }, "decided.at": range(period), funding_tx_id: { $in: [null, ""] } },
      { projection: { student_id: 1, student_name: 1, student_code: 1, cs_name: 1, mt5_login: 1, amount_usd: 1, decided: 1 } }).toArray(),
    // The bonus requests raised on the MT5 Desk: their note says so — not one the same person raised as a CS.
    col("funding_transactions").find({ bonus_credit: "sales_close", requested_by_id: { $in: ids }, notes: /MT5 Desk/ },
      { projection: { status: 1, requested_by_id: 1, requested_at: 1, student_id: 1, student_name: 1, student_code: 1, primary_mentor_name: 1, mt5_login: 1, amount_usd: 1, amount_original: 1, amount_currency: 1, amount_typed: 1, bonus_part: 1, "sales_close.course": 1, rejection_reason: 1 } }).toArray(),
    // Their latest decision of any date, for "last active".
    col("funding_transactions").aggregate([{ $match: { status: { $in: ["APPROVED", "REJECTED"] }, approved_by_id: { $in: ids } } }, { $group: { _id: "$approved_by_id", at: { $max: "$approved_at" } } }]).toArray(),
    col("credit_requests").aggregate([{ $match: { "decided.by_id": { $in: ids } } }, { $group: { _id: "$decided.by_id", at: { $max: "$decided.at" } } }]).toArray(),
    col("commission_credits").find({ mt5_desk: true, recipient_id: { $in: ids }, requested_at: range(period), status: { $ne: "cancelled" } }, { projection: { recipient_id: 1, commission_aed: 1 } }).toArray(),
  ])) as [any[], any[], any[], any[], any[], any[], any[]];

  const figures = new Map<string, Figures>(ids.map((id) => [id, blank()]));
  for (const c of earned) {
    const f = figures.get(String(c.recipient_id));
    if (f) { f.commission.count++; f.commission.aed = Math.round((f.commission.aed + (Number(c.commission_aed) || 0)) * 100) / 100; }
  }
  const events = new Map<string, Event[]>(ids.map((id) => [id, []]));
  const seen = (who: unknown, at: unknown) => {
    const f = figures.get(String(who)), t = text(at);
    if (f && t && (!f.lastActivityAt || t > f.lastActivityAt)) f.lastActivityAt = t;
  };
  for (const x of [...lastBonus, ...lastCredit]) seen(x._id, x.at);
  const add = (who: unknown, e: Event) => {
    const f = figures.get(String(who));
    if (!f) return;
    seen(who, e.at);
    if (inPeriod(e.at, period)) { if (e.kind !== "bonus") f[e.kind === "sent_back" ? "sentBack" : e.kind === "corrected" ? "corrections" : e.kind]++; events.get(String(who))!.push(e); }
  };
  for (const c of calls) {
    const base = { studentId: text(c.student_id), student: text(c.student_name), code: text(c.student_code), cs: text(c.cs_name), callAt: c.call_at ?? null };
    const desk = figures.get(String(c.desk_id));
    if (desk) {
      if (inPeriod(c.created_date, period)) desk.booked++;
      if (c.status === "booked") {
        if (c.call_at >= dayEnd) desk.upcoming++; else desk.openToday++;
        if (c.call_at < now) desk.overdue++;
      }
    }
    if (c.done_at && (c.status === "collected" || c.status === "sent_back")) {
      const reason = c.reason as SendBack;
      add(c.done_by_id, {
        ...base, id: String(c._id), kind: c.status, at: c.done_at, note: text(c.outcome_note),
        detail: c.status === "collected" ? [`MT5 ${text(c.mt5_login)}`, text(c.mt5_server)].filter(Boolean).join(" · ") : SEND_BACK[reason] ?? "",
      });
      const doer = figures.get(String(c.done_by_id));
      if (doer && inPeriod(c.done_at, period)) {
        doer.done++;
        if (c.status === "sent_back" && reason in doer.reasons) doer.reasons[reason]++;
      }
    }
    (Array.isArray(c.edits) ? c.edits : []).forEach((e: any, i: number) => {
      if (!e?.at) return;
      const changed = Object.keys(e.after ?? {});
      add(e.by_id, {
        ...base, id: `${c._id}-e${i}`, kind: "corrected", at: e.at, note: "",
        detail: changed.map((k) => (k === "mt5_login" || k === "mt5_server" ? `${FIELD[k]} ${text(e.before?.[k]) || "—"} → ${text(e.after?.[k]) || "—"}` : FIELD[k] ?? k)).join(" · "),
      });
    });
  }
  const usd = (n: unknown) => `$${(Number(n) || 0).toLocaleString("en-US", { maximumFractionDigits: 2 })}`;
  const money = (n: unknown, currency: unknown) => (!currency || currency === "USD" ? usd(n) : `${text(currency)} ${(Number(n) || 0).toLocaleString("en-US", { maximumFractionDigits: 2 })}`);
  for (const t of raised) {
    const status: BonusStatus = t.status === "APPROVED" ? "approved" : t.status === "REJECTED" ? "rejected" : "pending";
    const at = text(t.requested_at), f = figures.get(String(t.requested_by_id));
    if (f && inPeriod(at, period)) {
      f.bonus.raised++;
      f.bonus[status]++;
      f.bonus.usd = Math.round((f.bonus.usd + (Number(t.amount_usd) || 0)) * 100) / 100;
    }
    add(t.requested_by_id, {
      id: String(t._id), kind: "bonus", at, status, studentId: text(t.student_id), student: text(t.student_name), code: text(t.student_code), cs: text(t.primary_mentor_name), callAt: null,
      detail: [money(t.amount_original ?? t.amount_usd, t.amount_currency), t.bonus_part === "first_half" ? "first half" : "", text(t.sales_close?.course), t.mt5_login ? `MT5 ${text(t.mt5_login)}` : ""].filter(Boolean).join(" · "),
      note: [t.amount_typed ? `Amount typed; ${money(t.amount_typed.promised, t.amount_typed.currency)} was promised` : "", status === "rejected" ? text(t.rejection_reason) : ""].filter(Boolean).join(" · "),
    });
  }
  for (const t of bonuses) add(t.approved_by_id, {
    id: String(t._id), kind: t.status === "APPROVED" ? "approved" : "rejected", at: text(t.approved_at), studentId: text(t.student_id), student: text(t.student_name), code: "",
    cs: text(t.primary_mentor_name), callAt: null, note: t.status === "REJECTED" ? text(t.rejection_reason) : "",
    detail: [`${text(t.type).charAt(0)}${text(t.type).slice(1).toLowerCase()} ${usd(t.amount_usd)}`, t.mt5_login ? `MT5 ${text(t.mt5_login)}` : ""].filter(Boolean).join(" · "),
  });
  for (const r of credits) add(r.decided?.by_id, {
    id: String(r._id), kind: "approved", at: text(r.decided?.at), studentId: text(r.student_id), student: text(r.student_name), code: text(r.student_code),
    cs: text(r.cs_name), callAt: null, note: text(r.decided?.note),
    detail: [`Not-credited request ${usd(r.amount_usd)}`, r.decided?.mt5_login || r.mt5_login ? `MT5 ${text(r.decided?.mt5_login || r.mt5_login)}` : ""].filter(Boolean).join(" · "),
  });
  return { calls, figures, events, now };
}

export async function mt5DeskOverview(period: Period) {
  const who = await people();
  const { figures } = await gather(period, who.map((p) => p.id));
  return { today: businessToday(), period, rows: who.map((p) => ({ ...p, ...figures.get(p.id)! })) };
}

/** One of them: their figures, the calls open with them, and everything they did in the period, newest first. */
export async function mt5DeskPerson(userId: string, period: Period) {
  const [person] = await people(userId);
  if (!person) return null;
  const { calls, figures, events, now } = await gather(period, [person.id]);
  const all = events.get(person.id)!.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
  return {
    person, today: businessToday(), period, summary: figures.get(person.id)!,
    open: calls.filter((c) => c.status === "booked" && String(c.desk_id) === person.id).sort((a, b) => (a.call_at < b.call_at ? -1 : 1)).map((c) => ({
      id: String(c._id), studentId: text(c.student_id), student: text(c.student_name), code: text(c.student_code), cs: text(c.cs_name),
      callAt: c.call_at, overdue: c.call_at < now, bookedBy: text(c.booked_by_name), bookedAt: c.created_date ?? null, note: text(c.note),
    })),
    activity: all.slice(0, ACTIVITY_MAX), activityTotal: all.length,
  };
}
