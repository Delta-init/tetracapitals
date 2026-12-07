/**
 * Loyalty commission (functions/loyaltyCommission.ts, the user, 2026-12-05) on course payments approved before their
 * course's loyalty row existed — only from the day you give. Each approved course payment for a course with an active
 * row gets a credit for each of its people who has none on it yet, as approving it now would write. Left out, and listed:
 * someone whose counting Delta finance had stopped when the payment was approved, someone it left out then, and a month
 * already approved for that person (its payout is settled — the credit would not be paid with it).
 *
 *   cd backend
 *   bun src/scripts/loyalty-commission-backfill.ts --from=2026-12-01                  shows what it would add
 *   bun src/scripts/loyalty-commission-backfill.ts --from=2026-12-01 --apply          adds it; saves an undo file in your home folder
 *   bun src/scripts/loyalty-commission-backfill.ts --from=2026-12-01 --course=MSNR    one course only
 *   bun src/scripts/loyalty-commission-backfill.ts --undo=<file> [--apply]            takes off what --apply added, if not paid out
 *
 * --from is a Dubai day; payments count by the day they were raised, as the commission months do.
 */
import { homedir } from "node:os";
import { join } from "node:path";
import { config } from "../config";
import { connectDb, col, closeDb } from "../db";
import { toObjectId } from "../lib/id";
import { productKey } from "../courses/lmsMapping";
import { stopWindows, inStop } from "../finance/commissionStops";
import { RULES, loyaltyCourseOf, loyaltyCreditsOf } from "../functions/loyaltyCommission";

const apply = process.argv.includes("--apply");
const option = (name: string) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
const now = new Date().toISOString();
const host = config.mongoUri.replace(/^mongodb(\+srv)?:\/\//, "").replace(/^[^@]*@/, "").split("/")[0];
const money = (n: number) => n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
/** The bonus month a payment's credits count in, as approveCommissionPeriod's periodRange reads it (server time). */
const monthOf = (iso: string) => { const d = new Date(iso); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`; };

await connectDb();
try {
  console.log(`Database "${config.mongoDb}" on ${host}${apply ? "" : "  — dry run, nothing is written"}\n`);
  const undo = option("undo");
  if (undo) {
    const saved = await Bun.file(undo).json();
    if (apply) {
      const ids = (saved.ids as string[]).map((id) => toObjectId(id)).filter(Boolean);
      const r = await col("commission_credits").deleteMany({ _id: { $in: ids as any[] }, loyalty: true, loyalty_backfilled_at: saved.applied_at, status: "accrued" });
      // A payment this run claimed, with no loyalty credit left on it: unclaimed again.
      let unclaimed = 0;
      for (const id of saved.claimed as string[]) {
        if (await col("commission_credits").countDocuments({ transaction_id: id, loyalty: true })) continue;
        const u = await col("funding_transactions").updateOne({ _id: toObjectId(id) as any, loyalty_credited_at: saved.applied_at }, { $unset: { loyalty_credited_at: "" } });
        unclaimed += u.modifiedCount;
      }
      console.log(`${r.deletedCount} of ${saved.ids.length} credit(s) taken off (any others were paid out since); ${unclaimed} payment(s) unclaimed.`);
    } else {
      console.log(`${saved.ids.length} credit(s) would be taken off — add --apply.`);
    }
  } else {
    const from = option("from");
    if (!from || !/^\d{4}-\d{2}-\d{2}$/.test(from)) throw new Error("--from wants a Dubai day, like --from=2026-12-01");
    const fromIso = new Date(`${from}T00:00:00+04:00`).toISOString();
    const course = option("course");
    const rules = ((await col(RULES).find({ active: { $ne: false } }).toArray()) as any[])
      .filter((r) => !course || r.course_key === productKey(course));
    if (!rules.length) {
      console.log(course ? `No active loyalty row for ${course}.` : "No active loyalty rows — add them on the Commission Plans page first.");
    } else {
      console.log(`Loyalty rows: ${rules.map((r) => `${r.course} → ${r.recipient_name} ${r.percentage}%`).join(", ")}\n`);
      const keys = new Set(rules.map((r) => r.course_key));
      const txs = ((await col("funding_transactions").find({
        type: "BONUS", status: "APPROVED", course_payment: { $exists: true }, requested_at: { $gte: fromIso },
      }).sort({ requested_at: 1 }).toArray()) as any[]).filter((t) => { const c = loyaltyCourseOf(t); return !!c && keys.has(productKey(c)); });
      const windows = await stopWindows([...new Set(rules.map((r) => String(r.recipient_id)))]);
      const add: any[] = [], skipped: string[] = [], claimed: string[] = [];
      const approvedMonths = new Map<string, boolean>();
      const monthApproved = async (recipientId: string, month: string) => {
        const k = `${recipientId}|${month}`;
        if (!approvedMonths.has(k)) {
          const a: any = await col("commission_period_approvals").findOne({ kind: "bonus", period: month, recipient_id: recipientId }, { projection: { overall_status: 1 } });
          approvedMonths.set(k, ["released", "paid"].includes(String(a?.overall_status ?? "")));
        }
        return approvedMonths.get(k)!;
      };
      let totalUsd = 0;
      for (const t of txs) {
        const txId = String(t._id);
        const key = productKey(loyaltyCourseOf(t));
        const had = new Set((await col("commission_credits").find({ transaction_id: txId, loyalty: true }, { projection: { recipient_id: 1 } }).toArray()).map((c: any) => String(c.recipient_id)));
        const leftOut = new Set((Array.isArray(t.loyalty_stopped) ? t.loyalty_stopped : []).map((s: any) => String(s.recipient_id)));
        const day = String(t.requested_at ?? "").slice(0, 10);
        const paid = Number(t.course_payment?.paid_today_aed) || 0;
        const mine: any[] = [];
        for (const r of rules.filter((x) => x.course_key === key)) {
          const who = String(r.recipient_id);
          const line = `${day} · ${t.transaction_id ?? txId} · ${r.course} · AED ${money(paid)} → ${r.recipient_name}`;
          if (had.has(who)) continue;
          if (leftOut.has(who)) { skipped.push(`${line}: left out when approved (counting stopped)`); continue; }
          if (inStop({ recipient_id: who, created_date: t.approved_at ?? t.requested_at }, windows)) { skipped.push(`${line}: counting was stopped when it was approved`); continue; }
          if (await monthApproved(who, monthOf(t.requested_at))) { skipped.push(`${line}: ${monthOf(t.requested_at)} already approved for them`); continue; }
          mine.push(r);
        }
        if (!mine.length) continue;
        for (const c of await loyaltyCreditsOf(t, mine, now)) {
          add.push({ ...c, loyalty_backfilled_at: now });
          totalUsd += c.commission_usd;
          console.log(`${day} · ${t.transaction_id ?? txId} · ${c.loyalty_course} · AED ${money(paid)}  ${c.recipient_name.padEnd(20)} ${String(c.percentage).padStart(5)}%  ` +
            `$${money(c.commission_usd)} (AED ${money(c.commission_usd * 3.67)})${c.commission_inr ? `, INR ${money(c.commission_inr)} of it in rupees` : ""}`);
        }
        if (!t.loyalty_credited_at) claimed.push(txId);
      }
      if (skipped.length) console.log(`\nLeft out:\n  ${skipped.join("\n  ")}`);
      console.log(`\n${add.length} credit(s) on ${txs.length} payment(s) from ${from}: $${money(totalUsd)} (AED ${money(totalUsd * 3.67)}).`);
      if (add.length && apply) {
        const file = join(homedir(), `loyalty-commission-backfill-undo-${now.replace(/[:.]/g, "-")}.json`);
        const r = await col("commission_credits").insertMany(add);
        const ids = Object.values(r.insertedIds).map(String);
        for (const id of claimed) await col("funding_transactions").updateOne({ _id: toObjectId(id) as any, loyalty_credited_at: { $exists: false } }, { $set: { loyalty_credited_at: now } });
        await Bun.write(file, JSON.stringify({ database: config.mongoDb, host, applied_at: now, ids, claimed }));
        console.log(`\nDone: ${ids.length} credit(s) added.\nUndo file: ${file}\n  bun src/scripts/loyalty-commission-backfill.ts --undo=${file} --apply`);
      } else if (add.length) {
        console.log("\nNothing was written. Run again with --apply to do it.");
      }
    }
  }
} finally {
  await closeDb();
}
