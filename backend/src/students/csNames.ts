import { col } from "../db";
import { toObjectId } from "../lib/id";

/* ────────────────────────────────────────────────────────────────────────────
   Each student keeps a copy of their CS's name (primary_mentor_name), their
   senior mentor's (senior_mentor_name) and each Common CS's (common_cs[].name).
   The id is what counts; the name is only for showing, and the LMS is told it
   (students/lmsCs.ts). Renaming an account used to leave these copies behind —
   on 2026-12-10 three accounts were given to new people and 1,387 students
   still showed the old names. This puts the account's name now back on them.

   Only those three copies, which mean "who has this student now". Past records
   (deposits, payments, history) keep the name they were made with.
──────────────────────────────────────────────────────────────────────────── */

export interface CsNameFix {
  userId: string;
  name: string;
  /** Old name → how many students showed it, over all three copies. */
  shown: Record<string, number>;
  primary: number;
  senior: number;
  common: number;
}

const clean = (v: unknown) => String(v ?? "").trim();

/**
 * Finds students whose copied name differs from the account's name now, for the
 * given accounts (all when none are given), and with `apply` puts it right.
 * An account with no name is skipped, so a name is never blanked.
 */
export async function refreshStudentCsNames(userIds: string[] | null, apply: boolean): Promise<CsNameFix[]> {
  const oids = userIds ? userIds.map((id) => toObjectId(id)).filter(Boolean) : null;
  if (oids && !oids.length) return [];
  const users = (await col("users")
    .find(oids ? { _id: { $in: oids as any[] } } : {}, { projection: { full_name: 1 } })
    .toArray()) as any[];
  const nameOf = new Map<string, string>();
  for (const u of users) if (clean(u.full_name)) nameOf.set(String(u._id), clean(u.full_name));
  if (!nameOf.size) return [];
  const ids = [...nameOf.keys()];

  const students = (await col("students")
    .find(
      { $or: [{ primary_mentor_id: { $in: ids } }, { senior_mentor_id: { $in: ids } }, { "common_cs.id": { $in: ids } }] },
      { projection: { primary_mentor_id: 1, primary_mentor_name: 1, senior_mentor_id: 1, senior_mentor_name: 1, common_cs: 1 } },
    )
    .toArray()) as any[];

  const fixes = new Map<string, CsNameFix>();
  const fixFor = (id: string) => {
    let f = fixes.get(id);
    if (!f) fixes.set(id, (f = { userId: id, name: nameOf.get(id)!, shown: {}, primary: 0, senior: 0, common: 0 }));
    return f;
  };
  const writes: any[] = [];

  for (const s of students) {
    const pid = String(s.primary_mentor_id ?? "");
    if (nameOf.has(pid) && clean(s.primary_mentor_name) !== nameOf.get(pid)) {
      const f = fixFor(pid);
      f.primary++;
      f.shown[clean(s.primary_mentor_name) || "(none)"] = (f.shown[clean(s.primary_mentor_name) || "(none)"] ?? 0) + 1;
      // Only if the student is still with that account when it is written.
      writes.push({ updateOne: { filter: { _id: s._id, primary_mentor_id: s.primary_mentor_id }, update: { $set: { primary_mentor_name: f.name } } } });
    }
    const sid = String(s.senior_mentor_id ?? "");
    if (nameOf.has(sid) && clean(s.senior_mentor_name) !== nameOf.get(sid)) {
      const f = fixFor(sid);
      f.senior++;
      f.shown[clean(s.senior_mentor_name) || "(none)"] = (f.shown[clean(s.senior_mentor_name) || "(none)"] ?? 0) + 1;
      writes.push({ updateOne: { filter: { _id: s._id, senior_mentor_id: s.senior_mentor_id }, update: { $set: { senior_mentor_name: f.name } } } });
    }
    for (const c of Array.isArray(s.common_cs) ? s.common_cs : []) {
      const cid = String(c?.id ?? "");
      if (!nameOf.has(cid) || clean(c?.name) === nameOf.get(cid)) continue;
      const f = fixFor(cid);
      f.common++;
      f.shown[clean(c?.name) || "(none)"] = (f.shown[clean(c?.name) || "(none)"] ?? 0) + 1;
      // Just that entry's name, so a Common CS added or removed meanwhile is kept.
      writes.push({ updateOne: { filter: { _id: s._id }, update: { $set: { "common_cs.$[c].name": f.name } }, arrayFilters: [{ "c.id": c.id }] } });
    }
  }

  if (apply) for (let i = 0; i < writes.length; i += 500) await col("students").bulkWrite(writes.slice(i, i + 500), { ordered: false });
  return [...fixes.values()].sort((a, b) => b.primary + b.senior + b.common - (a.primary + a.senior + a.common));
}
