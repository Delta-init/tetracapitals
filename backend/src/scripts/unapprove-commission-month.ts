/**
 * Takes back one person's approved (released) commission month — what finance's "Undo approval" on the CS commission
 * page does (finance/csCommission.ts handleFinanceCsCommissionUnapprove), from the server, for a month released either
 * by Delta finance or in the CS Portal (the user, 2026-12-09: Tony's November, so his loyalty credits can be added).
 *   - the month goes back to waiting for finance's approval (or, released early by finance, to where it waited);
 *   - the credits that approval released go back to accrued — counted again when the month is approved again.
 * A month marked paid is refused: it is closed.
 *
 *   cd backend
 *   bun src/scripts/unapprove-commission-month.ts --recipient=<user id or email> --month=2026-11              what it would do
 *   bun src/scripts/unapprove-commission-month.ts --recipient=<user id or email> --month=2026-11 --apply      does it; an undo file first
 *   bun src/scripts/unapprove-commission-month.ts --undo=<file> --apply                                       puts the approval back
 *   --kind=bonus (default) or deposit (then --month is the quarter's period, as finance names it)
 */
import { homedir } from "node:os";
import { join } from "node:path";
import { EJSON } from "bson";
import { config } from "../config";
import { connectDb, col, closeDb } from "../db";
import { toObjectId } from "../lib/id";
import { METHODS } from "../functions/approveCommissionPeriod";
import { stampRupeeParts } from "../finance/csCommission";

const FINANCE_ID = "delta-finance";
const apply = process.argv.includes("--apply");
const option = (name: string) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
const host = config.mongoUri.replace(/^mongodb(\+srv)?:\/\//, "").replace(/^[^@]*@/, "").split("/")[0];
const money = (n: number) => n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

await connectDb();
try {
  console.log(`Database "${config.mongoDb}" on ${host}${apply ? "" : "  — dry run, nothing is written"}\n`);
  const undo = option("undo");
  if (undo) {
    const saved: any = EJSON.parse(await Bun.file(undo).text(), { relaxed: false });
    console.log(`Approval ${saved.record.kind} ${saved.record.period} for ${saved.record.recipient_name ?? saved.record.recipient_id}: back to ${saved.record.overall_status}, ${saved.credits.length} credit(s) back to released.`);
    if (apply) {
      await col("commission_period_approvals").replaceOne({ _id: saved.record._id }, saved.record);
      let n = 0;
      for (const c of saved.credits) {
        const r = await col("commission_credits").updateOne({ _id: c._id, status: "accrued" }, { $set: { status: c.status, released_at: c.released_at, released_by_id: c.released_by_id, released_by_name: c.released_by_name } });
        n += r.modifiedCount;
      }
      console.log(`Done: approval put back, ${n} of ${saved.credits.length} credit(s) released again.`);
    } else console.log("Add --apply to put it back.");
  } else {
    const who = (option("recipient") ?? "").trim();
    const month = (option("month") ?? "").trim();
    const kind = (option("kind") ?? "bonus").trim() as keyof typeof METHODS;
    if (!who || !month) throw new Error("Give --recipient=<user id or email> and --month=YYYY-MM");
    if (!METHODS[kind]) throw new Error(`--kind is bonus or deposit`);
    const oid = toObjectId(who);
    const user: any = oid ? await col("users").findOne({ _id: oid }) : await col("users").findOne({ email: { $regex: `^\\s*${who.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*$`, $options: "i" } });
    if (!user) throw new Error(`No staff member ${who}`);
    const recipientId = String(user._id);
    const record: any = await col("commission_period_approvals").findOne({ kind, period: month, recipient_id: recipientId });
    console.log(`${user.full_name} · ${kind} ${month}: ${record ? record.overall_status : "no approval record"}${record?.released_by_name ? ` (released by ${record.released_by_name}, ${String(record.released_at ?? "").slice(0, 10)})` : ""}`);
    if (!record) { console.log("Nothing to take back."); }
    else if (record.overall_status === "paid") { console.log("Marked paid — closed; not taken back. Pay what's missing as an addition on a later month instead."); }
    else if (record.overall_status !== "released") { console.log("Not approved — nothing to take back."); }
    else {
      const released = { recipient_id: recipientId, method: { $in: METHODS[kind] }, is_pool: { $ne: true }, status: "released", released_at: record.released_at };
      const credits = (await col("commission_credits").find(released).toArray()) as any[];
      const usd = credits.reduce((t, c) => t + (Number(c.commission_usd) || 0), 0);
      const byFinance = record.released_by_id === FINANCE_ID;
      const backTo = byFinance && record.finance_override ? String(record.finance_override_from || "pending_broker_approval") : "pending_finance_approval";
      console.log(`Would go back to: ${backTo}. ${credits.length} credit(s) back to accrued: $${money(usd)} (AED ${money(usd * 3.67)}).`);
      if (apply) {
        const file = join(homedir(), `unapprove-commission-${recipientId}-${kind}-${month}-${Date.now()}.json`);
        await Bun.write(file, EJSON.stringify({ record, credits: credits.map((c) => ({ _id: c._id, status: c.status, released_at: c.released_at, released_by_id: c.released_by_id, released_by_name: c.released_by_name })) }, { relaxed: false }));
        const now = new Date().toISOString();
        await col("commission_period_approvals").updateOne({ _id: record._id, overall_status: "released" }, {
          $set: { overall_status: backTo, finance_admin_approval_status: "pending", updated_date: now, unapproved_by_script_at: now },
          $unset: {
            finance_admin_approved_by_id: "", finance_admin_approved_by_name: "", finance_admin_approved_at: "", released_at: "", released_by_id: "", released_by_name: "",
            finance_override: "", finance_override_reason: "", finance_override_from: "",
          },
        });
        const r = await col("commission_credits").updateMany(released, { $set: { status: "accrued", updated_date: now }, $unset: { released_at: "", released_by_id: "", released_by_name: "" } });
        // As finance's Undo does: credits back to not paid out get the rupee part they lack (loyalty credits never have one).
        const rupees = await stampRupeeParts(credits.map((c) => c._id), now);
        console.log(`Done: ${user.full_name}'s ${kind} ${month} is waiting for finance again; ${r.modifiedCount} credit(s) accrued${rupees ? `, ${rupees} given their rupee part` : ""}.\nUndo file: ${file}\n  bun src/scripts/unapprove-commission-month.ts --undo=${file} --apply`);
      } else console.log("Add --apply to take it back.");
    }
  }
} finally {
  await closeDb();
}
