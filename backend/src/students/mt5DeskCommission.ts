import { col } from "../db";
import { AED_PER_USD } from "../lib/fxRate";
import { stoppedNow } from "../finance/commissionStops";
import { toObjectId } from "../lib/id";

/* ────────────────────────────────────────────────────────────────────
   MT5 Desk commission (the user, 2026-12-26: "the MT5 desk also get commission if they collected any MT5 from the
   user, they will get like 2 AED for each"). Whoever on the MT5 Desk marks a call "Got the account"
   (students/mt5Calls.ts finishMt5Call) earns 2 AED for it — once per student, whatever later calls bring in.

   It is a commission credit like any other — position "MT5 collected", level 0, `mt5_desk: true`, on the bonus month
   (method bonus_without, dated when the account came in) — so it is listed, approved and paid with the person's month on
   finance's CS commission page, like loyalty commission. Stored in USD at 3.67 (2 AED = 0.5450 USD) and paid in AED
   (×3.67 = 2.00). It has no funding request behind it: `transaction_id` is empty and the call is on `mt5_call_id`.
   Only the MT5 Desk earns it (an admin or CS marking a call doesn't); someone whose commission counting Delta finance
   has stopped gets none, and it is not made up later. Collections before 2026-12-26 earn none.
──────────────────────────────────────────────────────────────────── */

export const MT5_DESK_AED = 2;
export const MT5_DESK_POSITION = "MT5 collected";

/** Credits the desk person for a collected call. What it did, never a throw — the call is collected either way. */
export async function creditMt5Collected(call: { _id: unknown; student_id: string; student_name?: string; done_at?: string }, by: { id: string; name: string; onDesk: boolean }):
  Promise<"credited" | "not_desk" | "had" | "stopped" | "failed"> {
  try {
    if (!by.onDesk) return "not_desk";
    if ((await stoppedNow([by.id])).has(by.id)) return "stopped";
    const at = call.done_at || new Date().toISOString();
    const usd = Math.round((MT5_DESK_AED / AED_PER_USD) * 1_000_000) / 1_000_000;
    const student: any = toObjectId(call.student_id) ? await col("students").findOne({ _id: toObjectId(call.student_id) as any }, { projection: { email: 1 } }) : null;
    // One per student: the first collection's desk person keeps it (the upsert holds it once).
    const r = await col("commission_credits").updateOne({ mt5_desk: true, student_id: call.student_id }, { $setOnInsert: {
      mt5_desk: true, mt5_call_id: String(call._id), transaction_id: "", transaction_type: "MT5_COLLECTED",
      method: "bonus_without", bonus_type: "without", tag: null, level: 0, position: MT5_DESK_POSITION,
      percentage: 0, base_amount: usd, full_amount: usd, commission_usd: usd, commission_aed: MT5_DESK_AED,
      student_id: call.student_id, student_name: call.student_name ?? "", student_email: student?.email ?? null, txn_id: null,
      initiator_id: by.id, initiator_name: by.name, requested_at: at, created_date: at, updated_date: at,
      is_pool: false, recipient_id: by.id, recipient_name: by.name, status: "accrued",
    } }, { upsert: true });
    return r.upsertedCount ? "credited" : "had";
  } catch (err) {
    console.error("[mt5 desk commission] not credited", { call: String(call._id), err: err instanceof Error ? err.message : err });
    return "failed";
  }
}
