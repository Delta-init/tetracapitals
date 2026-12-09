import { col } from "../db";
import { json, error, forbidden } from "../lib/response";
import { toObjectId } from "../lib/id";
import type { AuthUser } from "../auth/middleware";
import { productKey } from "../courses/lmsMapping";
import { stoppedNow } from "../finance/commissionStops";

/* ────────────────────────────────────────────────────────────────────────────
   Loyalty commission (the user, 2026-12-05: "if the course sells anytime multiple or single guy get commission in
   percentage wise … if MSNR closes Tony will get 1%"). A course can name one person or several, each with their own %:
   every approved course payment for that course — a full payment, a part payment, a balance — pays each of them their %
   of what the student paid, the base the plan's levels are on (the AED paid, at 3.67). It is on top: nobody else's
   commission changes, and it is paid whoever raised the payment, someone with no plan included.

   A loyalty credit is a commission credit like any other — position "Loyalty", level 0, `loyalty: true` — so it is
   reported, approved and paid with the person's bonus month (finance's CS commission page), corrected with the payment's amount
   (../finance/commissionBase.ts), and taken back with the payment (creditCommission.ts reverseCommissionFor). Someone
   whose commission counting Delta finance has stopped gets none, and it is not made up later. A sales-close bonus credit
   (a CRM close) earns none, as it earns nobody commission.

   Every currency the same way (the user, 2026-12-09: "any currency came it will convert to USD then commission
   calculate then convert to AED"): what the student paid, in AED on the payment, turned into USD at 3.67; the % of that
   in USD; shown and paid in AED (×3.67). A loyalty credit never has a rupee part — rupee payments included. Any % above
   0, up to 100 (no 0.1–10% band since 2026-12-09: "remove this validation" — 0.08% is a real rate).

   Only a Super Admin changes the courses' loyalty rows (Admins read them) — on the Commission Plans page:
     POST /api/functions/getLoyaltyCommissionRules   → { rules, courses, people }
     POST /api/functions/saveLoyaltyCommissionRule   { id?, course, recipient_id, percentage, active }
     POST /api/functions/deleteLoyaltyCommissionRule { id } — what it paid already stays paid
   Payments approved before a row existed: scripts/loyalty-commission-backfill.ts.
──────────────────────────────────────────────────────────────────────────── */

export const LOYALTY_POSITION = "Loyalty";
export const RULES = "loyalty_commission_rules";
/** Any % above 0 (MIN_PCT is the step the form offers), up to 100 — a cap so 80 typed for 0.80 can't slip through. */
export const MIN_PCT = 0.01;
export const MAX_PCT = 100;
const AED_PER_USD = 3.67;
const round2 = (n: number) => Math.round(n * 100) / 100;

const mayRead = (u: AuthUser) => u.app_role === "super_admin" || u.app_role === "admin";
const mayEdit = (u: AuthUser) => u.app_role === "super_admin";

const ruleView = (r: any, paid?: { count: number; usd: number }) => ({
  id: String(r._id), course: String(r.course ?? ""), recipient_id: String(r.recipient_id ?? ""), recipient_name: String(r.recipient_name ?? ""),
  recipient_role: String(r.recipient_role ?? ""), percentage: Number(r.percentage) || 0, active: r.active !== false,
  created_by_name: r.created_by_name ?? "", created_date: r.created_date ?? "", updated_by_name: r.updated_by_name ?? "", updated_date: r.updated_date ?? "",
  credits: paid?.count ?? 0, credited_usd: round2(paid?.usd ?? 0),
});

/** The courses' loyalty rows, with what each has credited so far; the courses and people to pick from. */
export async function getLoyaltyCommissionRules(_req: Request, user: AuthUser): Promise<Response> {
  if (!mayRead(user)) return forbidden("Loyalty commission is managed by admins");
  const [rules, tags, people, paid] = await Promise.all([
    col(RULES).find({}).sort({ course: 1, recipient_name: 1 }).toArray(),
    col("transaction_tags").find({ active: { $ne: false } }, { projection: { name: 1 } }).sort({ name: 1 }).toArray(),
    col("users").find({ status: { $ne: "inactive" }, full_name: { $nin: [null, ""] } }, { projection: { full_name: 1, app_role: 1, team_name: 1 } }).sort({ full_name: 1 }).toArray(),
    col("commission_credits").aggregate([
      { $match: { loyalty: true } },
      { $group: { _id: "$loyalty_rule_id", count: { $sum: 1 }, usd: { $sum: "$commission_usd" } } },
    ]).toArray(),
  ]);
  const paidBy = new Map((paid as any[]).map((p) => [String(p._id), { count: p.count, usd: p.usd }]));
  return json({
    rules: (rules as any[]).map((r) => ruleView(r, paidBy.get(String(r._id)))),
    courses: (tags as any[]).map((t) => String(t.name)),
    people: (people as any[]).map((p) => ({ id: String(p._id), name: String(p.full_name), role: String(p.app_role ?? ""), team: String(p.team_name ?? "") })),
    min_pct: MIN_PCT, max_pct: MAX_PCT, can_edit: mayEdit(user),
  });
}

/** Adds or changes a course's loyalty row. One row per course and person. */
export async function saveLoyaltyCommissionRule(req: Request, user: AuthUser): Promise<Response> {
  if (!mayEdit(user)) return forbidden("Only a Super Admin changes loyalty commission");
  const body: any = (await req.json().catch(() => null)) ?? {};
  const id = typeof body.id === "string" ? body.id.trim() : "";
  const pct = Number(body.percentage);
  if (!Number.isFinite(pct) || pct <= 0 || pct > MAX_PCT) return error(`The % must be above 0 and at most ${MAX_PCT}`, 400);
  const percentage = Math.round(pct * 10000) / 10000;   // small rates (0.08%, 0.005%) kept as typed
  const key = productKey(body.course);
  if (!key) return error("Pick a course", 400);
  const tag: any = (await col("transaction_tags").find({ active: { $ne: false } }, { projection: { name: 1 } }).toArray()).find((t: any) => productKey(t.name) === key);
  if (!tag) return error("That course isn't one of the courses", 400);
  const personOid = toObjectId(String(body.recipient_id ?? ""));
  const person: any = personOid ? await col("users").findOne({ _id: personOid }, { projection: { full_name: 1, app_role: 1, status: 1 } }) : null;
  if (!person) return error("Pick who gets it", 400);
  if (person.status === "inactive") return error(`${person.full_name} is inactive`, 400);
  const active = body.active !== false;

  const rulesCol = col(RULES);
  const existing: any = id ? await rulesCol.findOne({ _id: toObjectId(id) as any }) : null;
  if (id && !existing) return error("That loyalty row no longer exists", 404);
  const twin = await rulesCol.findOne({ course_key: key, recipient_id: String(person._id), ...(existing ? { _id: { $ne: existing._id } } : {}) });
  if (twin) return error(`${person.full_name} already has a loyalty row for ${tag.name}`, 409);

  const now = new Date().toISOString();
  const fields = {
    course: String(tag.name), course_key: key, recipient_id: String(person._id), recipient_name: String(person.full_name ?? ""),
    recipient_role: String(person.app_role ?? ""), percentage, active,
  };
  // Every change kept on the row: who, when, and what it was set to.
  const change = { at: now, by_id: user.id, by_name: user.full_name ?? "", ...fields };
  if (existing) {
    await rulesCol.updateOne({ _id: existing._id }, { $set: { ...fields, updated_date: now, updated_by_id: user.id, updated_by_name: user.full_name ?? "" }, $push: { history: change } as any });
  } else {
    await rulesCol.insertOne({ ...fields, created_date: now, created_by_id: user.id, created_by_name: user.full_name ?? "", updated_date: now, updated_by_id: user.id, updated_by_name: user.full_name ?? "", history: [change] } as any);
  }
  const saved: any = await rulesCol.findOne({ course_key: key, recipient_id: String(person._id) });
  return json({ ok: true, rule: ruleView(saved) });
}

/** Removes a loyalty row. The credits it wrote stay — paid or to be paid. */
export async function deleteLoyaltyCommissionRule(req: Request, user: AuthUser): Promise<Response> {
  if (!mayEdit(user)) return forbidden("Only a Super Admin changes loyalty commission");
  const body: any = (await req.json().catch(() => null)) ?? {};
  const oid = toObjectId(String(body.id ?? ""));
  if (!oid) return error("Which row?", 400);
  const r = await col(RULES).deleteOne({ _id: oid });
  if (!r.deletedCount) return error("That loyalty row no longer exists", 404);
  return json({ ok: true });
}

/* ── Crediting ── */

/** The course a payment is for (its course payment's product, else its tag), and whether it earns loyalty commission. */
export function loyaltyCourseOf(tx: any): string | null {
  if (tx?.type !== "BONUS" || tx.status !== "APPROVED" || tx.bonus_credit || !tx.course_payment) return null;
  const course = tx.course_payment?.product ?? (Array.isArray(tx.tags) ? tx.tags[0] : null);
  return productKey(course) ? String(course) : null;
}

/** The active rows for a course. */
export async function loyaltyRulesFor(course: string): Promise<any[]> {
  return (await col(RULES).find({ course_key: productKey(course), active: { $ne: false } }).toArray()) as any[];
}

/** What a course payment's commission is on: the AED the student paid at 3.67, as creditCommission works it out. */
export const loyaltyBaseOf = (tx: any): number => {
  const paidAed = Number(tx?.course_payment?.paid_today_aed) || 0;
  return paidAed > 0 ? round2(paidAed / AED_PER_USD) : Number(tx?.amount_usd) || 0;
};

/** The payment's method key as creditCommission names it: bonus_with, or bonus_without by its tag. */
async function methodOf(tx: any): Promise<{ method: "bonus_with" | "bonus_without"; bonusType: string; tag: string | null }> {
  const tag: string | null = Array.isArray(tx.tags) && tx.tags.length ? String(tx.tags[0]) : null;
  const t: any = tag ? await col("transaction_tags").findOne({ name: tag }, { projection: { bonus_type: 1 } }) : null;
  const bonusType = t?.bonus_type === "without" ? "without" : "with";
  return { method: bonusType === "without" ? "bonus_without" : "bonus_with", bonusType, tag };
}

/** The loyalty credits a payment writes for `rules` — nothing written here. */
export async function loyaltyCreditsOf(tx: any, rules: any[], at = new Date().toISOString()): Promise<any[]> {
  if (!rules.length) return [];
  const { method, bonusType, tag } = await methodOf(tx);
  const base = loyaltyBaseOf(tx);
  const studentOid = tx.student_id ? toObjectId(String(tx.student_id)) : null;
  const student: any = studentOid ? await col("students").findOne({ _id: studentOid }, { projection: { email: 1 } }) : null;
  return rules.map((r) => {
    const pct = Number(r.percentage) || 0;
    return {
      transaction_id: String(tx._id), transaction_type: tx.type, method, bonus_type: bonusType, tag,
      level: 0, position: LOYALTY_POSITION, loyalty: true, loyalty_rule_id: String(r._id), loyalty_course: String(r.course ?? ""),
      percentage: pct, base_amount: base, full_amount: base, commission_usd: base * (pct / 100),
      student_id: tx.student_id, student_name: tx.student_name, student_email: student?.email || null, txn_id: tx.transaction_id || null,
      initiator_id: tx.initiating_mentor_id || tx.primary_mentor_id || null, initiator_name: tx.initiating_mentor_name || tx.primary_mentor_name || null,
      requested_at: tx.requested_at, created_date: at, updated_date: at,
      is_pool: false, recipient_id: String(r.recipient_id), recipient_name: String(r.recipient_name ?? ""), status: "accrued",
    };
  });
}

/**
 * An approved course payment's loyalty commission — called by creditCommissionFor on every approval, so every way a
 * payment is approved credits it. Once per payment: the payment is claimed (loyalty_credited_at) before its credits are
 * written, so two approvals arriving together write them once; a payment turned back is unclaimed with its credits.
 * Null when the payment earns none (not a course payment, or no row for its course).
 */
export async function creditLoyaltyFor(txId: string): Promise<{ credited: number; breakdown: any[]; stopped: any[] } | null> {
  const oid = toObjectId(txId);
  const tx: any = oid ? await col("funding_transactions").findOne({ _id: oid }) : null;
  const course = tx ? loyaltyCourseOf(tx) : null;
  if (!course) return null;
  const rules = await loyaltyRulesFor(course);
  if (!rules.length) return null;
  const at = new Date().toISOString();
  const claim = await col("funding_transactions").updateOne({ _id: oid as any, loyalty_credited_at: { $exists: false } }, { $set: { loyalty_credited_at: at } });
  if (claim.modifiedCount !== 1) return { credited: 0, breakdown: [], stopped: [] };
  // Someone with a loyalty credit on it already — one paid out and kept when the payment was turned back — gets no second.
  const had = new Set((await col("commission_credits").find({ transaction_id: txId, loyalty: true }, { projection: { recipient_id: 1 } }).toArray()).map((c: any) => String(c.recipient_id)));
  const credits = (await loyaltyCreditsOf(tx, rules, at)).filter((c) => !had.has(String(c.recipient_id)));
  const stopped = await stoppedNow([...new Set(credits.map((c) => String(c.recipient_id)))]);
  const kept = credits.filter((c) => !stopped.has(String(c.recipient_id)));
  const left = credits.filter((c) => stopped.has(String(c.recipient_id)))
    .map((c) => ({ recipient_id: c.recipient_id, recipient_name: c.recipient_name, percentage: c.percentage, commission_usd: c.commission_usd }));
  if (kept.length) await col("commission_credits").insertMany(kept);
  // Who was left out, and what they would have had, kept on the payment — there is no credit to say so.
  if (left.length) await col("funding_transactions").updateOne({ _id: oid as any }, { $set: { loyalty_stopped: left } });
  return {
    credited: kept.length,
    breakdown: kept.map((c) => ({ recipient: c.recipient_name, course: c.loyalty_course, pct: c.percentage, amount: c.commission_usd })),
    stopped: left,
  };
}
