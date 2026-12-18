import { col } from "../db";
import { json, forbidden } from "../lib/response";
import type { AuthUser } from "../auth/middleware";
import { teamIndex } from "../lib/userLocation";
import { roleLabel } from "../students/history";
import { roleOfPosition } from "./creditCommission";
import { RULES as LOYALTY_RULES } from "./loyaltyCommission";

/* ────────────────────────────────────────────────────────────────────────────
   The commission plans as they pay (the user, 2026-12-07: "we need to show as plan in commission portal and root as
   well … we can see this plan"). The plans table only counted positions, and a bonus's Junior / Senior levels still
   read "pool" though they have gone to the mentor who held the meeting since 2026-11-09. This reads each plan the way
   creditCommission.ts pays it — who gets each position, the meeting mentor's share, the pool — with the staff on it
   and the courses' loyalty rows, for the Commission Plans page here and Root's Commission plans → CS Portal tab
   (portal/service.ts GET /commission-plans). Read only: the plans are still edited on the Commission Plans page.

   Keep it in step with creditCommission.ts: the position names (roleOfPosition), "paid by role" (every position
   after the first named for a role), the meeting mentor (MEETING_MENTOR_ROLES, meeting_mentor_pct) and the pool flag.

     POST /api/functions/getCommissionPlanSummary → { plans, loyalty, rules }   (Super Admin, Admin)
──────────────────────────────────────────────────────────────────────────── */

const METHODS = [
  { key: "bonus_with", label: "With Bonus" },
  { key: "bonus_without", label: "Without Bonus" },
  { key: "deposit", label: "Deposit" },
] as const;
type MethodKey = (typeof METHODS)[number]["key"];

/** Kept in step with creditCommission.ts: who can be a bonus's meeting mentor. */
const MEETING_MENTOR_ROLES = new Set(["junior_mentor", "senior_mentor", "subjunior_mentor"]);

const round2 = (n: number) => Math.round(n * 100) / 100;
const num = (v: unknown) => (Number.isFinite(Number(v)) ? Number(v) : 0);

export interface PlanRow {
  /** The plan's level, 1 = who raised it; null for the meeting mentor, who is no level of their own. */
  level: number | null;
  position: string;
  pct: number;
  who: string;
  /** "raiser" | "role" | "uphead" | "pool" | "meeting" — how the person is found. */
  kind: "raiser" | "role" | "uphead" | "pool" | "meeting";
  note?: string;
}
export interface PlanMethod { keys: MethodKey[]; label: string; rows: PlanRow[]; total: number; nothing: string[] }
export interface PlanPerson { id: string; name: string; role: string; role_label: string; team: string }
export interface PlanSummary {
  id: string; name: string; active: boolean; by_role: boolean; meeting_mentor_pct: number | null;
  methods: PlanMethod[]; people: PlanPerson[]; inactive_people: number; updated_date: string | null;
}
export interface LoyaltySummary { id: string; course: string; name: string; role_label: string; pct: number; active: boolean }

/** A method's positions, as creditCommission.ts reads them (the per-method array, else the oldest single list). */
function levelsOf(plan: any, key: MethodKey): { label: string; percentage: number; pool: boolean }[] {
  const arr = plan[`${key}_levels`];
  if (Array.isArray(arr) && arr.length) return arr.map((l: any) => ({ label: String(l?.label ?? "").trim(), percentage: num(l?.percentage), pool: !!l?.pool }));
  if (Array.isArray(plan.levels)) return plan.levels.map((l: any) => ({ label: "", percentage: num(l?.[`${key}_pct`]), pool: false }));
  return [];
}

const UP = ["", "Their Up Head", "Their Up Head's Up Head"];
const upHead = (i: number) => UP[i] ?? `${i} steps up the Up Head chain`;

/** Who a role-named position goes to on a plan paid by role (creditCommission.ts, 2026-10-08). */
function roleWho(role: string): string {
  switch (role) {
    case "cs_manager": return "The team's CS Manager (or the one over every team, same location)";
    case "chief_mentor": return "The team's Chief";
    case "junior_mentor": return "The team's Junior Mentors, shared equally";
    case "senior_mentor": return "The team's Senior Mentors, shared equally";
    case "subjunior_mentor": return "The team's Sub-junior Mentors, shared equally";
    case "cs": return "The team's other CSs, shared equally";
    default: return "Nobody";
  }
}

const POOL_NOTE = "into the team's pool, split among its members at closing (bonus month-end, deposit quarter-end)";

/** One method of a plan, the way creditCommission.ts pays it. */
export function methodRows(plan: any, key: MethodKey): { rows: PlanRow[]; total: number; nothing: string[]; byRole: boolean } {
  const levels = levelsOf(plan, key);
  const roles = levels.map((l) => roleOfPosition(l.label));
  const byRole = levels.length > 1 && roles.slice(1).every(Boolean);
  const isBonus = key !== "deposit";
  const mentorAt = byRole && isBonus ? roles.map((r, i) => (r && MEETING_MENTOR_ROLES.has(r) ? i : -1)).filter((i) => i >= 0) : [];
  const set = plan.meeting_mentor_pct;
  const meetingPct = mentorAt.length
    ? set !== null && set !== undefined && set !== "" && Number.isFinite(Number(set)) ? Number(set) : mentorAt.reduce((t, i) => t + levels[i]!.percentage, 0)
    : 0;

  const rows: PlanRow[] = [];
  const nothing: string[] = [];
  levels.forEach((l, i) => {
    const position = l.label || `Level ${i + 1}`;
    if (mentorAt.includes(i)) {
      if (i === mentorAt[0] && meetingPct > 0) {
        const instead = mentorAt.map((j) => `${levels[j]!.label} ${round2(levels[j]!.percentage)}%`).join(" + ");
        rows.push({
          level: null, position: "Meeting mentor", pct: round2(meetingPct), kind: "meeting",
          who: "The mentor who held the student's meeting (Junior, Senior or Sub-junior), named on the request",
          note: `Instead of ${instead}. "None" on the request: nobody is paid. A Chief's own meeting adds nothing to their Chief %.`,
        });
      }
      return;
    }
    if (!(l.percentage > 0)) { nothing.push(position); return; }
    let who: string; let kind: PlanRow["kind"];
    if (i === 0) { who = "The staff who raised it"; kind = "raiser"; }
    else if (byRole) { who = roleWho(roles[i]!); kind = "role"; }
    else { who = upHead(i); kind = "uphead"; }
    if (l.pool) { who = `${who} — ${POOL_NOTE}`; kind = "pool"; }
    rows.push({ level: i + 1, position, pct: round2(l.percentage), who, kind });
  });
  return { rows, total: round2(rows.reduce((t, r) => t + r.pct, 0)), nothing, byRole };
}

/** Every plan as it pays, the staff on each, and the courses' loyalty rows. */
export async function commissionPlanSummary(): Promise<{ plans: PlanSummary[]; loyalty: LoyaltySummary[]; rules: string[] }> {
  const [plans, users, loyalty, idx] = await Promise.all([
    col("commission_plans").find({}).sort({ name: 1 }).toArray(),
    col("users").find({ commission_plan_id: { $exists: true, $nin: [null, ""] } }, { projection: { full_name: 1, app_role: 1, status: 1, commission_plan_id: 1 } }).toArray(),
    col(LOYALTY_RULES).find({}).sort({ course: 1, recipient_name: 1 }).toArray(),
    teamIndex(),
  ]);
  const summaries: PlanSummary[] = (plans as any[]).map((p) => {
    const id = String(p._id);
    const per = METHODS.map((m) => ({ m, ...methodRows(p, m.key) }));
    // With and without bonus the same: one table.
    const methods: PlanMethod[] = [];
    for (const x of per) {
      const same = methods.find((y) => y.keys[0] !== "deposit" && x.m.key !== "deposit" && JSON.stringify(y.rows) === JSON.stringify(x.rows) && y.nothing.join() === x.nothing.join());
      if (same) { same.keys.push(x.m.key); same.label = `${same.label} · ${x.m.label}`; continue; }
      methods.push({ keys: [x.m.key], label: x.m.label, rows: x.rows, total: x.total, nothing: x.nothing });
    }
    const on = (users as any[]).filter((u) => String(u.commission_plan_id) === id);
    const set = p.meeting_mentor_pct;
    return {
      id, name: String(p.name ?? ""), active: p.active !== false, by_role: per.some((x) => x.byRole),
      meeting_mentor_pct: set !== null && set !== undefined && set !== "" && Number.isFinite(Number(set)) ? Number(set) : null,
      methods,
      people: on.filter((u) => u.status !== "inactive")
        .map((u) => ({ id: String(u._id), name: String(u.full_name ?? ""), role: String(u.app_role ?? ""), role_label: roleLabel(u.app_role), team: idx.teamOf(String(u._id))?.name ?? "" }))
        .sort((a, b) => a.name.localeCompare(b.name)),
      inactive_people: on.filter((u) => u.status === "inactive").length,
      updated_date: p.updated_date ?? null,
    };
  });
  return {
    plans: summaries,
    loyalty: (loyalty as any[]).map((r) => ({
      id: String(r._id), course: String(r.course ?? ""), name: String(r.recipient_name ?? ""), role_label: roleLabel(r.recipient_role),
      pct: num(r.percentage), active: r.active !== false,
    })),
    rules: [
      "A payment is paid on the plan of the staff who raised it.",
      "Bonuses and course payments: a % of what the student paid (the AED, at 3.67), part payments too.",
      "Deposits: on each student's net deposit up to $25,000; a withdrawal takes it back at the same %.",
      "Paid in rupees: that part's commission is in rupees.",
      "Several people in one role (two Senior Mentors) share its % equally; a role nobody holds pays nobody.",
      "Anyone whose commission finance has stopped gets nothing for that time.",
      "Loyalty commission is on top: a course's own people get their % of every payment for it.",
    ],
  };
}

export async function getCommissionPlanSummary(_req: Request, user: AuthUser): Promise<Response> {
  if (user.app_role !== "super_admin" && user.app_role !== "admin") return forbidden("Commission plans are managed by admins");
  return json(await commissionPlanSummary());
}
