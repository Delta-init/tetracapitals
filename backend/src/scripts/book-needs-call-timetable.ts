/**
 * The Needs-a-call students with no MT5 account, booked with the MT5 Desk for a day (the user, 2026-12-25: "this need to
 * call without MT5 need to go to the book to tomorrow with script") — the same timetable as the MT5 calls page's
 * "Book Needs-a-call students" (students/mt5Timetable.ts): the longest waiting first, a slot every --minutes from
 * --start to --end (Dubai), one call each for every person on the MT5 Desk in turn, never two at once for anybody, a
 * slot someone already has a call in left to them. A student already booked is left as they are.
 *
 *   bun src/scripts/book-needs-call-timetable.ts                         tomorrow 10:00–19:00, 10 minutes: show it
 *   bun src/scripts/book-needs-call-timetable.ts --expect 38 --write     book it (the count the dry run gave)
 * Options: --day 2026-12-26 · --start 10:00 · --end 19:00 · --minutes 10 · --break 13:00-14:00 · --with-mt5 (those
 * with an MT5 account too). Uses this folder's .env (MONGO_URI / MONGO_DB). Booked as "MT5 timetable script".
 */
import { connectDb } from "../db";
import { planNeedsCallTimetable, bookNeedsCallTimetable, type TimetableAsk } from "../students/mt5Timetable";

const argv = process.argv.slice(2);
const arg = (n: string) => { const i = argv.indexOf(n); return i >= 0 ? String(argv[i + 1] ?? "") : ""; };
const tomorrow = new Date(Date.now() + 4 * 3_600_000 + 86_400_000).toISOString().slice(0, 10);
const [breakFrom, breakTo] = arg("--break") ? arg("--break").split("-") : [];
const ask: TimetableAsk = {
  day: arg("--day") || tomorrow, start: arg("--start") || "10:00", end: arg("--end") || "19:00", minutes: Number(arg("--minutes") || 10),
  ...(breakFrom ? { breakFrom, breakTo } : {}), withoutMt5: !argv.includes("--with-mt5"),
};
// Who it is booked as: nobody's account — an admin's reach, named for what it is.
const by = { id: "000000000000000000000000", email: "", full_name: "MT5 timetable script", app_role: "super_admin" };
const time = (iso: string) => new Date(iso).toLocaleTimeString("en-GB", { timeZone: "Asia/Dubai", hour: "2-digit", minute: "2-digit" });

await connectDb();
try {
  const plan = await planNeedsCallTimetable(by, ask);
  console.log(`${plan.day}, ${ask.start}–${ask.end} Dubai, ${ask.minutes} min${breakFrom ? `, break ${breakFrom}–${breakTo}` : ""}${ask.withoutMt5 ? " · students with no MT5 account only" : ""}\n`);
  for (const s of plan.slots) console.log(`  ${time(s.at)}  ${s.desk_name.padEnd(18)} ${s.student_name} (${s.student_code}) · CS ${s.cs_name || "—"} · waiting ${s.waiting_days} d`);
  console.log(`\n${plan.slots.length} to book — ${plan.desk.map((d) => `${d.name} ${d.calls}`).join(", ")}`);
  console.log(`Already booked, left as they are: ${plan.already_booked}${plan.have_mt5 !== undefined ? ` · have an MT5 account, left out: ${plan.have_mt5}` : ""}`);
  if (plan.left.length) console.log(`Don't fit the day (${plan.left.length}): ${plan.left.map((l) => l.student_name).join(", ")}`);
  if (argv.includes("--write")) {
    if (Number(arg("--expect")) !== plan.slots.length) throw new Error(`--expect ${arg("--expect") || "(none)"} but ${plan.slots.length} would be booked — nothing booked`);
    const r = await bookNeedsCallTimetable(by, ask);
    console.log(`\n✓ ${r.booked} booked${r.failed.length ? ` · not booked: ${r.failed.map((f) => `${f.student_name} (${f.why})`).join("; ")}` : ""}`);
  } else {
    console.log(`\nNothing booked. Check it, then run again with --expect ${plan.slots.length} --write.`);
  }
} catch (e) {
  console.error(`\n✗ ${(e as Error).message}`);
  process.exitCode = 1;
}
process.exit();
