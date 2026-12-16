import { homedir } from "node:os";
import { join } from "node:path";
import { config } from "../config";
import { connectDb, col, closeDb } from "../db";
import { toObjectId } from "../lib/id";
import { keepMt5, mt5Owner, MT5_LOGIN, mt5LoginOf } from "../students/mt5";

/**
 * MT5 logins from a sheet → each student's MT5 accounts (the user, 2026-12-16: the "Need to create MT5 ID" sheet,
 * logins opened at the broker and not yet on the student). Kept as the app keeps one (students/mt5.ts keepMt5): the
 * student's first becomes their primary; a login already another student's is left alone and listed.
 *
 * A row with "primary": true makes that login the student's primary one; their other logins stay, not primary.
 *
 *   cd backend
 *   bun src/scripts/add-mt5-logins.ts --file=<JSON>                 dry run: lists what would change, writes nothing
 *   bun src/scripts/add-mt5-logins.ts --file=<JSON> --apply         does it; saves an undo file in the home folder
 *   bun src/scripts/add-mt5-logins.ts --undo=<file> [--apply]       takes back exactly what --apply did
 *
 * The JSON: { "rows": [ { "row": 3, "code": "STU-0001", "name": "…", "mt5": "900001", "primary": false }, … ] }
 * The student is found by code; the name is only shown. Rerunning changes nothing.
 */

const option = (n: string) => process.argv.find((a) => a.startsWith(`--${n}=`))?.slice(n.length + 3);
const apply = process.argv.includes("--apply");
const host = config.mongoUri.replace(/^mongodb(\+srv)?:\/\//, "").replace(/^[^@]*@/, "").split("/")[0];
const now = new Date().toISOString();
const SOURCE = "mt5_sheet";
const BY = { email: "", name: "MT5 sheet" };

interface Row { row?: number; code: string; name?: string; mt5: string; primary?: boolean }
interface Log {
  database: string; host: string; applied_at: string;
  added: string[];                                   // mt5_accounts _ids inserted
  primary_was: { student_id: string; account_ids: string[] }[]; // primaries before a switch
}

const primaryIds = async (sid: string) =>
  ((await col("mt5_accounts").find({ student_id: sid, is_primary: true }, { projection: { _id: 1 } }).toArray()) as any[]).map((a) => String(a._id));

async function run(file: string) {
  const rows: Row[] = (await Bun.file(file).json()).rows ?? [];
  const log: Log = { database: config.mongoDb, host, applied_at: now, added: [], primary_was: [] };
  const count: Record<string, number> = {};
  const say = (what: string, r: Row, more = "") => {
    count[what] = (count[what] ?? 0) + 1;
    console.log(`  ${what.padEnd(12)} row ${String(r.row ?? "").padEnd(4)} ${r.code.padEnd(9)} ${String(r.name ?? "").slice(0, 28).padEnd(28)} ${r.mt5}${more}`);
  };

  for (const r of rows) {
    const login = mt5LoginOf(r.mt5);
    if (!MT5_LOGIN.test(login)) { say("not a login", r); continue; }
    const student: any = await col("students").findOne({ student_code: r.code }, { projection: { full_name: 1, student_code: 1 } });
    if (!student) { say("no student", r); continue; }
    const sid = String(student._id);
    const owner = await mt5Owner(login);
    if (owner && owner !== sid) {
      const other: any = await col("students").findOne({ _id: toObjectId(owner) as any }, { projection: { student_code: 1, full_name: 1 } });
      say("taken", r, `  — already ${other?.student_code ?? owner} ${other?.full_name ?? ""}`);
      continue;
    }
    const had = owner === sid;
    const before = await primaryIds(sid);
    const account: any = had ? await col("mt5_accounts").findOne({ student_id: sid, mt5_login: { $in: [login, Number(login)] } }) : null;
    const needSwitch = r.primary === true && !(had && account?.is_primary === true);
    const others = (await col("mt5_accounts").countDocuments({ student_id: sid })) - (had ? 1 : 0);

    if (!apply) {
      say(had ? (needSwitch ? "make main" : "had") : "add", r, needSwitch && others > 0 ? "  (becomes their main MT5)" : others > 0 ? "  (extra)" : "");
      continue;
    }
    let id = account ? String(account._id) : "";
    if (!had) {
      const kept = await keepMt5(student, login, BY, SOURCE);
      if (kept !== "saved") { say(kept, r); continue; }
      const made: any = await col("mt5_accounts").findOne({ student_id: sid, mt5_login: login }, { projection: { _id: 1 } });
      id = String(made._id);
      log.added.push(id);
    }
    if (needSwitch && id) {
      const after = await primaryIds(sid);
      if (!(after.length === 1 && after[0] === id)) {
        log.primary_was.push({ student_id: sid, account_ids: before });
        await col("mt5_accounts").updateMany({ student_id: sid, is_primary: true }, { $set: { is_primary: false, updated_date: now } });
        await col("mt5_accounts").updateOne({ _id: toObjectId(id) as any }, { $set: { is_primary: true, updated_date: now } });
      }
    }
    say(had ? (needSwitch ? "made main" : "had") : "added", r, needSwitch ? "  (now their main MT5)" : "");
  }

  console.log(`\n${Object.entries(count).map(([k, v]) => `${k}: ${v}`).join(" · ")}`);
  if (apply && (log.added.length || log.primary_was.length)) {
    const undoPath = join(homedir(), `mt5-sheet-undo-${now.replace(/[:.]/g, "-")}.json`);
    await Bun.write(undoPath, JSON.stringify(log, null, 1));
    console.log(`Undo file: ${undoPath}`);
  }
}

async function undo(file: string) {
  const saved: Log = await Bun.file(file).json();
  if (saved.database !== config.mongoDb || saved.host !== host) throw new Error(`That undo file is for "${saved.database}" on ${saved.host}, not this database.`);
  const ids = saved.added.map((i) => toObjectId(i)).filter(Boolean) as any[];
  console.log(`Remove ${ids.length} MT5 login(s) added; put back the main MT5 of ${saved.primary_was.length} student(s).`);
  if (!apply) return;
  const del = await col("mt5_accounts").deleteMany({ _id: { $in: ids }, source: SOURCE });
  for (const p of saved.primary_was) {
    await col("mt5_accounts").updateMany({ student_id: p.student_id }, { $set: { is_primary: false, updated_date: new Date().toISOString() } });
    const back = p.account_ids.map((i) => toObjectId(i)).filter(Boolean) as any[];
    if (back.length) await col("mt5_accounts").updateMany({ _id: { $in: back } }, { $set: { is_primary: true } });
  }
  console.log(`Removed ${del.deletedCount}; main MT5 put back for ${saved.primary_was.length}.`);
}

console.log(`Database "${config.mongoDb}" on ${host}${apply ? "" : "  — dry run, nothing is written"}`);
await connectDb();
try {
  const undoFile = option("undo"), file = option("file");
  if (undoFile) await undo(undoFile);
  else if (file) await run(file);
  else console.log("Give --file=<JSON> (or --undo=<file>).");
} finally {
  await closeDb();
}
