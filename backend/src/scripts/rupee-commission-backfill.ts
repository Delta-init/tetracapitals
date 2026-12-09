/**
 * Commission on what was paid in rupees, in rupees (the user, 2026-12-04: "the CS INR payment commission will be INR
 * also") — for the credits written before creditCommission did it itself. Every credit not paid out yet (accrued, or
 * pooled in a Senior/Junior pool) whose request was paid in rupees, wholly or partly, gets its rupee part: the rupees
 * it is on, its % of them, and the dollars that stands for (finance/rupeePart.ts). Its dollars are not touched. One
 * released or paid already — a period approved — is left as it is.
 *
 *   cd backend
 *   bun src/scripts/rupee-commission-backfill.ts                          shows what it would change
 *   bun src/scripts/rupee-commission-backfill.ts --apply                  changes it; saves an undo file in your home folder
 *   bun src/scripts/rupee-commission-backfill.ts --from=2026-11-01        only requests made from that day on
 *   bun src/scripts/rupee-commission-backfill.ts --undo=<file> [--apply]  takes off what --apply put on
 */
import { homedir } from "node:os";
import { join } from "node:path";
import { config } from "../config";
import { connectDb, col, closeDb } from "../db";
import { toObjectId } from "../lib/id";
import { rupeePartOf, rupeeFields } from "../finance/rupeePart";

const apply = process.argv.includes("--apply");
const option = (name: string) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
const now = new Date().toISOString();
const host = config.mongoUri.replace(/^mongodb(\+srv)?:\/\//, "").replace(/^[^@]*@/, "").split("/")[0];
const KEYS = ["inr_share", "base_inr", "commission_inr", "commission_inr_usd"];
const UNPAID = ["accrued", "pooled"];
const money = (n: number) => n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

await connectDb();
try {
  console.log(`Database "${config.mongoDb}" on ${host}${apply ? "" : "  — dry run, nothing is written"}\n`);
  const undo = option("undo");
  if (undo) {
    const saved = await Bun.file(undo).json();
    let n = 0;
    // Only one still as this script left it, and still not paid out.
    if (apply) {
      for (const id of saved.ids as string[]) {
        const r = await col("commission_credits").updateOne(
          { _id: (toObjectId(id) ?? id) as any, rupee_backfilled_at: saved.applied_at, status: { $in: UNPAID } },
          { $unset: { ...Object.fromEntries(KEYS.map((k) => [k, ""])), rupee_backfilled_at: "" } },
        );
        n += r.modifiedCount;
      }
    }
    console.log(apply
      ? `${n} of ${saved.ids.length} credit(s) put back (any others were paid out or changed since).`
      : `${saved.ids.length} credit(s) would be put back — add --apply.`);
  } else {
    const from = option("from");
    if (from && !/^\d{4}-\d{2}-\d{2}$/.test(from)) throw new Error("--from wants a day, like 2026-11-01");
    const credits = (await col("commission_credits").find({
      status: { $in: UNPAID }, from_pool: { $ne: true }, inr_share: { $exists: false }, transaction_id: { $exists: true, $ne: null },
      ...(from ? { requested_at: { $gte: from } } : {}),
    }).sort({ requested_at: 1 }).toArray()) as any[];
    const txIds = [...new Set(credits.map((c) => String(c.transaction_id)))];
    const txs = new Map<string, any>();
    for (let i = 0; i < txIds.length; i += 500) {
      const oids = txIds.slice(i, i + 500).map((x) => toObjectId(x)).filter(Boolean);
      for (const t of (await col("funding_transactions").find({ _id: { $in: oids as any[] } }).toArray()) as any[]) txs.set(String(t._id), t);
    }
    const changes: Array<{ id: any; set: Record<string, number> }> = [];
    let lastTx = "", totalInr = 0, totalUsd = 0;
    for (const c of credits) {
      const t = txs.get(String(c.transaction_id));
      if (!t) continue;
      if (c.loyalty === true) continue;   // a loyalty credit is all in dollars (functions/loyaltyCommission.ts, 2026-12-09)
      const part = rupeePartOf(t);
      const base = Number(c.base_amount) || 0;
      const set = rupeeFields(part, base, Number(c.full_amount) || Math.abs(base), Number(c.percentage) || 0);
      if (!Object.keys(set).length) continue;
      if (lastTx !== String(t._id)) {
        lastTx = String(t._id);
        const share = part.share < 1 ? ` (${(part.share * 100).toFixed(1)}% of the request)` : "";
        console.log(`\n${String(t.requested_at ?? "").slice(0, 10)} · ${t.type} · ${t.transaction_id ?? t._id} · INR ${money(part.rupees)}${share}`);
      }
      console.log(`  ${String(c.recipient_name ?? "").padEnd(22)} ${`L${c.level ?? ""} ${c.position ?? ""}`.padEnd(18)} ${String(c.percentage ?? "").padStart(5)}%  ` +
        `$${money(Number(c.commission_usd) || 0)} → INR ${money(set.commission_inr!)} for $${money(set.commission_inr_usd!)} of it  (${c.status})`);
      changes.push({ id: c._id, set });
      totalInr += set.commission_inr!;
      totalUsd += set.commission_inr_usd!;
    }
    console.log(`\n${changes.length} credit(s) of ${credits.length} not paid out yet were paid in rupees: INR ${money(totalInr)} in place of $${money(totalUsd)}.`);
    if (changes.length && apply) {
      const file = join(homedir(), `rupee-commission-backfill-undo-${now.replace(/[:.]/g, "-")}.json`);
      await Bun.write(file, JSON.stringify({ database: config.mongoDb, host, applied_at: now, ids: changes.map((c) => String(c.id)) }));
      let n = 0;
      for (const c of changes) {
        const r = await col("commission_credits").updateOne(
          { _id: c.id, status: { $in: UNPAID }, inr_share: { $exists: false } },
          { $set: { ...c.set, rupee_backfilled_at: now } },
        );
        n += r.modifiedCount;
      }
      console.log(`\nDone: ${n} credit(s) changed.\nUndo file: ${file}\n  bun src/scripts/rupee-commission-backfill.ts --undo=${file} --apply`);
    } else if (changes.length) {
      console.log("\nNothing was written. Run again with --apply to do it.");
    }
  }
} finally {
  await closeDb();
}
