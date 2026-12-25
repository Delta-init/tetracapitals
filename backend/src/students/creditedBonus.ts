import { ObjectId } from "mongodb";
import { col } from "../db";
import { toObjectId } from "../lib/id";
import { recordHistory } from "./history";

/* ────────────────────────────────────────────────────────────────────────────
   A bonus a broker admin credited from a "Bonus not credited?" request that
   named no bonus request (the user, 2026-12-25: "not credited raised and
   approved but it's not calculated in funding"). Such a request is a message,
   not a funding request, so the student's Funding tab never showed the credit
   and the same bonus could still be raised — and credited — again.

     creditedRowsOf      those credits, as approved rows for the Funding tab;
     pendingForCredit    the sales-close bonus request still waiting that a
                         credit answers: approved with it (creditRequests.ts);
     settleIfCredited    a sales-close bonus raised after it was credited that
                         way: approved at once as credited already, so it never
                         waits for a broker admin.

   Sales-close bonuses only — one per invoice, and no commission on them. Any
   other bonus request is still closed only when the CS names it.
──────────────────────────────────────────────────────────────────────────── */

const cents = (n: unknown) => Math.round((Number(n) || 0) * 100);
const DONE = ["credited", "already_credited"];
const NO_LINK = { $in: [null, ""] };

/** The credited requests of a student that no approved funding request stands for, as Funding shows a request. */
export async function creditedRowsOf(studentId: string) {
  const rows = (await col("credit_requests").find({ student_id: studentId, status: "credited" }).sort({ "decided.at": -1 }).toArray()) as any[];
  const ids = rows.map((r) => String(r.funding_tx_id ?? "")).filter((id) => ObjectId.isValid(id)).map((id) => new ObjectId(id));
  const approved = new Set(((await col("funding_transactions").find({ _id: { $in: ids }, status: "APPROVED" }, { projection: { _id: 1 } }).toArray()) as any[]).map((t) => String(t._id)));
  return rows.filter((r) => !approved.has(String(r.funding_tx_id ?? ""))).map((r) => ({
    id: `nc_${r._id}`, not_credited_row: true, type: "BONUS", status: "APPROVED", student_id: studentId,
    amount_usd: Number(r.amount_usd) || 0, mt5_login: String(r.decided?.mt5_login || r.mt5_login || ""),
    transaction_id: String(r.decided?.transaction_id ?? ""), requested_at: r.raised_at ?? null,
    initiating_mentor_id: String(r.raised_by_id ?? ""), initiating_mentor_name: String(r.raised_by_name ?? ""),
    approved_at: r.decided?.at ?? null, approved_by_name: String(r.decided?.by_name ?? ""),
  }));
}

/** The one sales-close bonus request of this amount still waiting; none when there are several — which one isn't known. */
export async function pendingForCredit(r: any): Promise<any | null> {
  const waiting = (await col("funding_transactions")
    .find({ student_id: String(r.student_id), type: "BONUS", bonus_credit: "sales_close", status: "PENDING" }).toArray()) as any[];
  const same = waiting.filter((t) => cents(t.amount_usd) === cents(r.amount_usd));
  const mine = same.filter((t) => [r.mt5_login, r.decided?.mt5_login].includes(String(t.mt5_login ?? "")));
  return mine.length === 1 ? mine[0] : same.length === 1 ? same[0] : null;
}

/**
 * This sales-close bonus request, just raised, was credited already from a Not credited request → approved as credited
 * already, tied to it. Only when that credit came after the sale (a later course's bonus is a new one) and no other
 * approved bonus of the amount accounts for it. → whether it was.
 */
export async function settleIfCredited(student: any, invoiceId: string): Promise<boolean> {
  const sid = String(student?._id ?? "");
  const tx: any = await col("funding_transactions").findOne({ student_id: sid, bonus_credit: "sales_close", "sales_close.invoice_id": invoiceId, status: "PENDING" });
  const soldAt = String((student?.course_fees ?? []).find((f: any) => String(f?.invoice_id ?? "") === invoiceId)?.recorded_at ?? "");
  if (!tx || !soldAt) return false;
  const credits = (await col("credit_requests")
    .find({ student_id: sid, status: { $in: DONE }, funding_tx_id: NO_LINK, "decided.at": { $gte: soldAt } }).sort({ "decided.at": 1 }).toArray()) as any[];
  const r = credits.find((c) => cents(c.amount_usd) === cents(tx.amount_usd));
  if (!r) return false;
  const others = (await col("funding_transactions").find({ student_id: sid, type: "BONUS", status: "APPROVED" }, { projection: { amount_usd: 1 } }).toArray()) as any[];
  if (others.some((t) => cents(t.amount_usd) === cents(tx.amount_usd))) return false;

  // Tied to it first: one credit never stands for two bonuses.
  const claimed = await col("credit_requests").updateOne({ _id: r._id, funding_tx_id: NO_LINK }, { $set: { funding_tx_id: String(tx._id), "decided.linked": "approved" } });
  if (!claimed.modifiedCount) return false;
  const d = r.decided ?? {};
  const ref = String(d.transaction_id || d.note || "");
  const note = `Credited already from a Not credited yet request${ref ? ` — ${ref}` : ""}`;
  const done = await col("funding_transactions").updateOne({ _id: tx._id, status: "PENDING" }, {
    $set: {
      status: "APPROVED", approved_at: d.at, approved_by_id: d.by_id ?? "", approved_by_name: d.by_name ?? "", updated_date: new Date().toISOString(),
      ...(d.transaction_id ? { transaction_id: d.transaction_id } : {}), mt5_login: String(d.mt5_login || r.mt5_login || tx.mt5_login || ""),
      already_credited: { at: d.at, by_id: d.by_id ?? "", by_name: d.by_name ?? "", note },
      notes: [tx.notes, note].filter(Boolean).join("\n"),
    },
  });
  if (!done.modifiedCount) {
    await col("credit_requests").updateOne({ _id: r._id, funding_tx_id: String(tx._id) }, { $set: { funding_tx_id: "" }, $unset: { "decided.linked": "" } });
    return false;
  }
  await recordHistory([{ student_id: sid, at: new Date().toISOString(), type: "credit_request", by_id: d.by_id ?? "", by_name: d.by_name ?? "",
    text: `Sales-close bonus not sent to be credited again: ${note}`.slice(0, 400) } as any]);
  return true;
}

/** After a credit with no bonus request: the promised bonus it is, not raised yet, goes on record as credited. */
export async function recordCredited(r: any, raise: (student: any, invoiceId: string, login: string) => Promise<unknown>, promisedOf: (student: any) => any[]): Promise<boolean> {
  const oid = toObjectId(String(r.student_id ?? ""));
  const student: any = oid ? await col("students").findOne({ _id: oid }) : null;
  if (!student) return false;
  const raised = new Set(((await col("funding_transactions").find({ student_id: String(oid), bonus_credit: "sales_close" }, { projection: { "sales_close.invoice_id": 1 } }).toArray()) as any[])
    .map((t) => String(t.sales_close?.invoice_id ?? "")));
  const approved = (await col("funding_transactions").find({ student_id: String(oid), type: "BONUS", status: "APPROVED" }, { projection: { amount_usd: 1 } }).toArray()) as any[];
  if (approved.some((t) => cents(t.amount_usd) === cents(r.amount_usd))) return false;
  const soldBy = (id: string) => String((student.course_fees ?? []).find((f: any) => String(f?.invoice_id ?? "") === id)?.recorded_at ?? "");
  const b = promisedOf(student).find((x: any) => x.given && x.amount_usd_now > 0 && !raised.has(x.invoice_id)
    && cents(x.amount_usd_now) === cents(r.amount_usd) && soldBy(x.invoice_id) && soldBy(x.invoice_id) <= String(r.decided?.at ?? ""));
  if (!b) return false;
  await raise(student, b.invoice_id, String(r.decided?.mt5_login || r.mt5_login));
  return true;
}
