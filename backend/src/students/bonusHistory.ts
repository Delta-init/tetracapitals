import { col } from "../db";

/* ────────────────────────────────────────────────────────────────────────────
   A student's bonuses, step by step, for their Funding tab (the user,
   2026-12-25: "add bonus widget and his history also"). Read-only, from two
   places: the bonus requests themselves (raised, passed by finance, approved,
   turned down) and the student's history (sent for credit, sent back,
   corrected, deleted, not credited and its answer) — which is all that is left
   of a request since deleted. A step both of them have is said once.
──────────────────────────────────────────────────────────────────────────── */

export type BonusStepKind = "raised" | "sent_back" | "corrected" | "deleted" | "not_credited" | "passed" | "approved" | "rejected" | "closed";
export interface BonusStep { at: string; kind: BonusStepKind; text: string; by: string; amount_usd?: number; mt5_login?: string; transaction_id?: string }

const usd = (n: number) => `$${n.toLocaleString("en-US", { maximumFractionDigits: 2 })}`;
/** The MT5 bonus of a request: a course payment's own bonus — never what the student paid — else its amount. */
export const bonusUsd = (t: any): number => Number(t?.course_payment ? t.course_payment.bonus_usd : t?.amount_usd) || 0;
/** Written together, by one action: the request and the student's history a moment apart. */
const near = (a: string, b: string) => Math.abs(Date.parse(a) - Date.parse(b)) <= 5_000;

const TYPES = ["bonus_sent", "funding_returned", "funding_corrected", "funding_deleted", "credit_request"];

/** Deposits and withdrawals are sent back, corrected and deleted under the same types: the bonus ones only. */
function kindOf(h: any): BonusStepKind | null {
  const text = String(h.text ?? "");
  if (h.type === "bonus_sent") return "raised";
  if (/^Sales-close bonus not sent to be credited again\b/.test(text)) return "closed"; // creditedBonus.ts settleIfCredited
  if (h.type === "credit_request") return /: (already )?credited\b/.test(text) ? "approved" : "not_credited";
  if (h.type === "funding_deleted") return /\bbonus request of\b/i.test(text) ? "deleted" : null;
  if (!/^bonus\b/i.test(text)) return null;
  return h.type === "funding_returned" && !/^bonus request corrected/i.test(text) ? "sent_back" : "corrected";
}

/** Newest first. `txs`: the student's funding requests this person may read. */
export async function bonusHistoryOf(studentId: string, txs: any[]): Promise<BonusStep[]> {
  const kept: BonusStep[] = [];
  for (const h of (await col("student_history").find({ student_id: studentId, type: { $in: TYPES } }).toArray()) as any[]) {
    const kind = kindOf(h);
    // The answer to a Not credited request, said as what it is: "Bonus of $500 credited in MT5 …", not "Bonus not credited (…): credited".
    const text = String(h.text ?? "").replace(/^Bonus not credited \((.+?), MT5 [^)]*\): (?=(already )?credited\b)/, "Bonus of $1 ");
    if (kind) kept.push({ at: String(h.at ?? ""), kind, text, by: String(h.by_name ?? "") });
  }
  const out = [...kept];
  const has = (kind: BonusStepKind, at: string) => kept.some((k) => k.kind === kind && near(k.at, at));
  for (const t of txs.filter((x) => x.type === "BONUS")) {
    const amount = bonusUsd(t);
    const course = String(t.sales_close?.course || t.course_payment?.product || t.course_upgrade?.course || "");
    const what = `${t.bonus_credit === "sales_close" ? "Sales-close bonus" : t.bonus_credit === "course_upgrade" ? "Course upgrade bonus" : "Bonus"}${amount > 0 ? ` of ${usd(amount)}` : ""}${course ? `, ${course}` : ""}`;
    const facts = { amount_usd: amount, mt5_login: String(t.mt5_login ?? "") };
    const raisedAt = String(t.requested_at || t.created_date || "");
    if (raisedAt && !has("raised", raisedAt)) out.push({ at: raisedAt, kind: "raised", text: `${what} requested`, by: String(t.requested_by_name ?? ""), ...facts });
    const f = t.finance_approval;
    if (f?.decision === "approved" && f.decided_at) out.push({ at: String(f.decided_at), kind: "passed", text: `${what} approved by finance, sent on to the broker admin`, by: String(f.decided_by_name ?? ""), ...facts });
    const decidedAt = String(t.approved_at ?? "");
    const reason = String(t.rejection_reason ?? "").trim();
    if (t.status === "APPROVED" && decidedAt && !has("approved", decidedAt)) {
      out.push({ at: decidedAt, kind: "approved", text: `${what} ${t.already_credited?.at ? "approved: credited already" : "approved"}`, by: String(t.approved_by_name ?? ""), ...facts, transaction_id: String(t.transaction_id ?? "") });
    } else if (t.status === "REJECTED" && decidedAt) {
      const back = f?.sent_back === true;
      out.push({ at: decidedAt, kind: back ? "sent_back" : "rejected", text: `${what} ${back ? "sent back by accounts" : "rejected"}${reason ? `: ${reason}` : ""}`, by: String(t.approved_by_name ?? ""), ...facts });
    }
  }
  return out.filter((e) => e.at).sort((a, b) => b.at.localeCompare(a.at));
}
