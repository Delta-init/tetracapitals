import { col } from "../db";
import { config } from "../config";
import { isDemoChild } from "../demo/child";
import { stoppedNow } from "../finance/commissionStops";
import { teamIndex } from "../lib/userLocation";
import { locationOf } from "../lib/location";
import { loyaltyRulesFor, LOYALTY_POSITION } from "./loyaltyCommission";

/* ────────────────────────────────────────────────────────────────────────────
   Sales-close commission (the user, 2026-12-25: "MSNR, DQMP, DGMP, DSLP … they close by sales also, mentors also credit
   there, the same as the CS closes"). Every payment a client makes on a sales CRM's close of one of those courses —
   Sales CRM, Draw, Remote; Root lists them (its GET /service/sales-close-payments) — credits, as a CS's course payment
   would:
     - the mentor who held the meeting (as the close named them): MENTOR_PCT of what was paid, on top — nothing comes off
       the salesperson, team leader or sales manager ("meeting mentor fee is zero but same as commission like CS closes");
     - the Chief of that mentor's team: CHIEF_PCT ("the meeting conducted, which team he exists, that team chief");
       a Chief who held it themselves gets their Chief % and no meeting commission, as on a CS close;
     - nobody held a meeting: NO_MEETING_PCT split between every active Dubai Chief ("the four will get 0.25%");
     - the course's loyalty rows (functions/loyaltyCommission.ts), as on a CS course payment.
   The base is the CS one: the AED paid, at 3.67, in USD. A bundle naming two of the four is one payment for the mentor
   and the Chiefs; its loyalty is split between its courses, so neither course's rows are paid on the other's money.

   Each credit is a commission credit like any other — method bonus_with, the payment's day as its date — so it is on
   the person's bonus month, Meetings done's Meeting commission tab, finance's CS commission page and the reports, and is
   approved and paid with the rest. `sales_close: true`, its `sales_close_key` and `crm` tell it apart; there is no
   funding request behind it (`transaction_id` is "crm:<key>"). Someone whose counting Delta finance has stopped gets
   nothing, as on a CS payment. A sale the CRM reverses or leaves out takes back what is not paid out yet; what was paid
   out is kept and marked.

   Once per payment: its key is claimed in `sales_close_payments` before its credits are written. The worker (every 10
   minutes) only runs once someone has switched it on — scripts/sales-close-commission-backfill.ts --apply, which first
   credits the payments since FROM (December 2026) — and stops again with --undo. SALES_CLOSE_COMMISSION=off keeps a
   server out of it whatever the switch says.
──────────────────────────────────────────────────────────────────────────── */

export const MENTOR_PCT = 2;
export const CHIEF_PCT = 1;
export const NO_MEETING_PCT = 1;
/** The first day a payment can earn (the user: "backfill dec"), Dubai time. */
export const FROM = "2026-12-01T00:00:00+04:00";
export const MENTOR_POSITION = "Meeting mentor";
export const CHIEF_POSITION = "Chief Mentor";
const CLAIMS = "sales_close_payments";
const STATE = "sales_close_commission_state";
const AED_PER_USD = 3.67;
const MENTOR_ROLES = new Set(["junior_mentor", "senior_mentor", "subjunior_mentor"]);
const round2 = (n: number) => Math.round(n * 100) / 100;
const pctOf = (n: number) => Math.round(n * 10000) / 10000;
/** The bonus month a payment's credits count in, as approveCommissionPeriod reads it (server time). */
const monthOf = (iso: string) => { const d = new Date(iso); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`; };

/** One payment, as Root lists it (root-sales-crm services/salesClosePaymentsService.ts). */
export interface SalesClosePayment {
  key: string; crm: string; crmName: string; saleId: string; state: string;
  student: string; studentEmail: string; invoiceNumber: string; course: string; codes: string[];
  paidAt: string; aed: number; inr: boolean;
  meeting: { email: string; name: string; at: string | null; title: string } | null;
}

/** Root's payments for [from, to); the demo has none. */
export async function fetchSalesClosePayments(from: Date, to: Date): Promise<{ payments: SalesClosePayment[]; errors: string[] }> {
  if (isDemoChild()) return { payments: [], errors: [] };
  const base = config.rootErpApiUrl.trim().replace(/\/+$/, "");
  if (!base || !config.rootErpSecret) throw new Error("The Root portal link isn't configured on this server (ROOT_ERP_API_URL / ROOT_ERP_SECRET)");
  const res = await fetch(`${base}/api/v1/service/sales-close-payments?from=${encodeURIComponent(from.toISOString())}&to=${encodeURIComponent(to.toISOString())}`, {
    headers: { "x-portal-secret": config.rootErpSecret }, signal: AbortSignal.timeout(60_000),
  });
  const body: any = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(String(body?.message ?? `Root refused (${res.status})`));
  return { payments: Array.isArray(body?.data?.payments) ? body.data.payments : [], errors: Array.isArray(body?.data?.errors) ? body.data.errors : [] };
}

type Plan = { recipient: any; position: string; pct: number; level: number; loyalty?: { rule: any; course: string; share: number } };

/** Who a payment pays, and their %, before stops — nothing written. `why` says how the Chiefs were found. */
export async function whoIsPaid(p: SalesClosePayment): Promise<{ plans: Plan[]; why: string; heldById: string | null }> {
  const idx = await teamIndex();
  const active = [...idx.userById.values()].filter((u: any) => u.status !== "inactive");
  const email = String(p.meeting?.email ?? "").trim().toLowerCase();
  const held = email ? active.find((u: any) => String(u.email ?? "").trim().toLowerCase() === email) ?? null : null;
  const plans: Plan[] = [];
  let why: string;
  if (held && held.app_role === "chief_mentor") {
    plans.push({ recipient: held, position: CHIEF_POSITION, pct: CHIEF_PCT, level: 2 });
    why = "chief-held";
  } else if (held && MENTOR_ROLES.has(String(held.app_role))) {
    plans.push({ recipient: held, position: MENTOR_POSITION, pct: MENTOR_PCT, level: 1 });
    const team = idx.teamOf(String(held._id));
    const chief = team ? idx.userById.get(team.id) : null;
    if (chief && chief.app_role === "chief_mentor" && chief.status !== "inactive") plans.push({ recipient: chief, position: CHIEF_POSITION, pct: CHIEF_PCT, level: 2 });
    why = chief?.app_role === "chief_mentor" ? "mentor" : "mentor-no-chief";
  } else {
    // Nobody held one — or the close names somebody who is not a mentor here: no meeting commission, as on a CS close.
    // A Chief leads their own team: its location is their own (`team_location`, unset Dubai — students/teams.ts).
    const chiefs = active.filter((x: any) => x.app_role === "chief_mentor" && locationOf(x.team_location) === "dubai");
    for (const c of chiefs) plans.push({ recipient: c, position: CHIEF_POSITION, pct: pctOf(NO_MEETING_PCT / chiefs.length), level: 2 });
    why = !p.meeting ? "no-meeting" : "not-a-mentor";
  }
  // Loyalty: each course of the four the payment names, its share of the money.
  const codes = p.codes.length ? p.codes : [];
  for (const code of codes) {
    for (const rule of await loyaltyRulesFor(code)) {
      const who = idx.userById.get(String(rule.recipient_id));
      plans.push({ recipient: who ?? { _id: rule.recipient_id, full_name: rule.recipient_name }, position: LOYALTY_POSITION, pct: Number(rule.percentage) || 0, level: 0,
        loyalty: { rule, course: code, share: 1 / codes.length } });
    }
  }
  return { plans, why, heldById: held ? String(held._id) : null };
}

/** The credits a payment writes — after stops — and who was left out. Nothing written. */
export async function creditsOf(p: SalesClosePayment, at = new Date().toISOString()): Promise<{ credits: any[]; stopped: any[]; why: string }> {
  const { plans, why, heldById } = await whoIsPaid(p);
  const usd = round2((Number(p.aed) || 0) / AED_PER_USD);
  const student: any = p.studentEmail ? await col("students").findOne({ email: { $regex: `^\\s*${p.studentEmail.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*$`, $options: "i" } }, { projection: { _id: 1, full_name: 1 } }) : null;
  const tag = p.codes.join(" + ") || p.course;
  const all = plans.filter((x) => x.pct > 0 && x.recipient?._id).map((x) => {
    const base = x.loyalty ? round2(usd * x.loyalty.share) : usd;
    return {
      transaction_id: `crm:${p.key}`, transaction_type: "BONUS", plan_name: "Sales close", method: "bonus_with", bonus_type: "with", tag,
      level: x.level, position: x.position, percentage: x.pct, base_amount: base, full_amount: usd, commission_usd: base * (x.pct / 100),
      ...(x.loyalty ? { loyalty: true, loyalty_rule_id: String(x.loyalty.rule._id), loyalty_course: String(x.loyalty.rule.course ?? x.loyalty.course) } : {}),
      student_id: student ? String(student._id) : null, student_name: p.student, student_email: p.studentEmail || null, txn_id: p.invoiceNumber || null,
      initiator_id: null, initiator_name: `${p.crmName} close`, requested_at: p.paidAt, created_date: at, updated_date: at,
      is_pool: false, recipient_id: String(x.recipient._id), recipient_name: String(x.recipient.full_name ?? ""), status: "accrued",
      sales_close: true, sales_close_key: p.key, crm: p.crm, crm_name: p.crmName, crm_sale_id: p.saleId, sales_close_course: p.course, paid_aed: round2(Number(p.aed) || 0),
      crm_meeting: p.meeting, meeting_held_by_id: heldById, meeting_source: "crm", meeting_at: p.meeting?.at ?? null,
      ...(x.position === CHIEF_POSITION && why !== "mentor" && why !== "chief-held" ? { chief_split: true } : {}),
    };
  });
  const stops = await stoppedNow([...new Set(all.map((c) => c.recipient_id))]);
  // A bonus month already released or paid for someone is settled: a credit written into it now would not be paid with
  // it, so it is left out and said, as the loyalty backfill does.
  const month = monthOf(p.paidAt);
  const settled = new Set(((await col("commission_period_approvals").find(
    { kind: "bonus", period: month, recipient_id: { $in: [...new Set(all.map((c) => c.recipient_id))] }, overall_status: { $in: ["released", "paid"] } },
    { projection: { recipient_id: 1 } },
  ).toArray()) as any[]).map((a) => String(a.recipient_id)));
  const credits = all.filter((c) => !stops.has(c.recipient_id) && !settled.has(c.recipient_id));
  const stopped = all.filter((c) => stops.has(c.recipient_id) || settled.has(c.recipient_id)).map((c) => ({
    recipient_id: c.recipient_id, recipient_name: c.recipient_name, position: c.position, commission_usd: c.commission_usd,
    reason: stops.has(c.recipient_id) ? "counting stopped" : `${month} already released for them`,
  }));
  return { credits, stopped, why };
}

export interface SyncSummary {
  payments: number; credited: number; credits: number; usd: number; already: number; waiting: number; reversed: number; removed: number; kept: number;
  rows: Array<{ key: string; crm: string; student: string; course: string; paidAt: string; aed: number; state: string; action: string; why?: string; credits?: Array<{ to: string; position: string; pct: number; usd: number }>; left?: string[] }>;
  errors: string[];
}

/** Credits what Root lists in [from, to) and takes back what was reversed. `apply: false` only says what it would do. */
export async function syncSalesCloseCommission(from: Date, to: Date, opts: { apply: boolean }): Promise<SyncSummary> {
  const floor = new Date(FROM);
  const { payments, errors } = await fetchSalesClosePayments(from < floor ? floor : from, to);
  const out: SyncSummary = { payments: payments.length, credited: 0, credits: 0, usd: 0, already: 0, waiting: 0, reversed: 0, removed: 0, kept: 0, rows: [], errors };
  const claims = new Map(((await col(CLAIMS).find({ _id: { $in: payments.map((p) => p.key) } } as any).toArray()) as any[]).map((c) => [String(c._id), c]));
  for (const p of payments) {
    if (new Date(p.paidAt) < floor) continue;
    const claim = claims.get(p.key);
    const row = { key: p.key, crm: p.crm, student: p.student, course: p.course, paidAt: p.paidAt, aed: p.aed, state: p.state };
    if (p.state === "counted") {
      if (claim && !claim.reversed_at) { out.already++; continue; }
      const at = new Date().toISOString();
      const made = await creditsOf(p, at);
      const { stopped, why } = made;
      // Counted again after being taken back: whoever kept a credit on it then (paid out) gets no second one.
      const kept = claim ? new Set(((await col("commission_credits").find({ sales_close: true, sales_close_key: p.key }, { projection: { recipient_id: 1, position: 1, loyalty_course: 1 } }).toArray()) as any[])
        .map((c) => `${c.recipient_id}|${c.position}|${c.loyalty_course ?? ""}`)) : new Set<string>();
      const credits = made.credits.filter((c: any) => !kept.has(`${c.recipient_id}|${c.position}|${c.loyalty_course ?? ""}`));
      const view = credits.map((c) => ({ to: c.recipient_name, position: c.position, pct: c.percentage, usd: round2(c.commission_usd) }));
      if (opts.apply) {
        // Claimed first: a second run at the same moment writes nothing. A payment credited, taken back and counted
        // again is claimed again.
        if (claim) {
          const r = await col(CLAIMS).updateOne({ _id: p.key, reversed_at: { $ne: null } } as any, { $set: { reversed_at: null, credited_at: at } });
          if (r.modifiedCount !== 1) { out.already++; continue; }
        } else {
          try { await col(CLAIMS).insertOne({ _id: p.key, crm: p.crm, sale_id: p.saleId, paid_at: p.paidAt, credited_at: at, reversed_at: null } as any); }
          catch (err: any) { if (err?.code === 11000) { out.already++; continue; } throw err; }
        }
        if (credits.length) await col("commission_credits").insertMany(credits);
        await col(CLAIMS).updateOne({ _id: p.key } as any, { $set: { credits: credits.length, usd: round2(credits.reduce((s, c) => s + c.commission_usd, 0)), why, ...(stopped.length ? { stopped } : {}) } });
      }
      out.credited++; out.credits += credits.length; out.usd = round2(out.usd + credits.reduce((s, c) => s + c.commission_usd, 0));
      out.rows.push({ ...row, action: opts.apply ? "credited" : "would credit", why, credits: view, ...(stopped.length ? { left: stopped.map((x) => `${x.recipient_name} (${x.position}): ${x.reason}`) } : {}) });
    } else if (p.state === "reversed" || p.state === "excluded") {
      if (!claim || claim.reversed_at) continue;
      const taken = await takeBack(p.key, `${p.crmName}: sale ${p.state}`, opts.apply);
      out.reversed++; out.removed += taken.removed; out.kept += taken.kept;
      out.rows.push({ ...row, action: opts.apply ? `taken back (${taken.removed} removed, ${taken.kept} kept — paid out)` : "would take back" });
    } else {
      out.waiting++;   // not counted yet (with finance, or waiting): credited once the CRM counts it
    }
  }
  return out;
}

/** A payment's credits not paid out removed, the rest marked; its claim kept as taken back. */
async function takeBack(key: string, reason: string, apply: boolean): Promise<{ removed: number; kept: number }> {
  const filter = { sales_close: true, sales_close_key: key };
  if (!apply) {
    const [removed, kept] = await Promise.all([
      col("commission_credits").countDocuments({ ...filter, status: { $in: ["accrued", "pooled"] } }),
      col("commission_credits").countDocuments({ ...filter, status: { $nin: ["accrued", "pooled"] } }),
    ]);
    return { removed, kept };
  }
  const now = new Date().toISOString();
  const removed = await col("commission_credits").deleteMany({ ...filter, status: { $in: ["accrued", "pooled"] } });
  const kept = await col("commission_credits").updateMany(filter, { $set: { tx_reversed_at: now, tx_reversed_by: reason } });
  await col(CLAIMS).updateOne({ _id: key } as any, { $set: { reversed_at: now, reversed_reason: reason } });
  return { removed: removed.deletedCount, kept: kept.modifiedCount };
}

/** Every sales-close credit not paid out removed, the claims cleared and the worker switched off (the backfill's --undo). */
export async function undoSalesCloseCommission(apply: boolean): Promise<{ removed: number; kept: number; claims: number }> {
  const filter = { sales_close: true };
  if (!apply) {
    return {
      removed: await col("commission_credits").countDocuments({ ...filter, status: { $in: ["accrued", "pooled"] } }),
      kept: await col("commission_credits").countDocuments({ ...filter, status: { $nin: ["accrued", "pooled"] } }),
      claims: await col(CLAIMS).countDocuments({}),
    };
  }
  await col(STATE).updateOne({ _id: "live" } as any, { $set: { on: false, switched_off_at: new Date().toISOString() } }, { upsert: true });
  const removed = await col("commission_credits").deleteMany({ ...filter, status: { $in: ["accrued", "pooled"] } });
  // What was paid out stays paid; its claim stays too, so it is not credited a second time.
  const keptKeys = (await col("commission_credits").distinct("sales_close_key", filter)).map(String);
  const claims = await col(CLAIMS).deleteMany({ _id: { $nin: keptKeys } } as any);
  return { removed: removed.deletedCount, kept: keptKeys.length, claims: claims.deletedCount };
}

export async function switchOn(by: string): Promise<void> {
  await col(STATE).updateOne({ _id: "live" } as any, { $set: { on: true, switched_on_at: new Date().toISOString(), switched_on_by: by } }, { upsert: true });
}
export async function isOn(): Promise<boolean> {
  return (await col(STATE).findOne({ _id: "live" } as any))?.on === true;
}

const TICK_MS = 10 * 60_000;
/** The last 110 days (Root answers at most 120), never before FROM, up to tomorrow. */
export const windowNow = (now = Date.now()) => ({ from: new Date(Math.max(Date.parse(FROM), now - 110 * 86_400_000)), to: new Date(now + 86_400_000) });

export function startSalesCloseCommissionWorker(): void {
  if (/^(off|false|0|no)$/i.test(process.env.SALES_CLOSE_COMMISSION ?? "")) {
    console.log("[sales-close commission] off on this server (SALES_CLOSE_COMMISSION=off)");
    return;
  }
  let running = false;
  const tick = async () => {
    if (running || !(await isOn())) return;
    running = true;
    try {
      const { from, to } = windowNow();
      const s = await syncSalesCloseCommission(from, to, { apply: true });
      if (s.credited || s.reversed) console.log(`[sales-close commission] ${s.credited} payment(s) credited (${s.credits} credits, $${s.usd}), ${s.reversed} taken back`);
      if (s.errors.length) console.warn(`[sales-close commission] ${s.errors.join("; ")}`);
    } catch (err) {
      console.error("[sales-close commission] run failed", err);
    } finally {
      running = false;
    }
  };
  setTimeout(() => void tick(), 90_000);
  setInterval(() => void tick(), TICK_MS);
}
