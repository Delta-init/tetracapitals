import { randomBytes, timingSafeEqual } from "node:crypto";
import bcrypt from "bcryptjs";
import { col } from "../db";
import { config } from "../config";
import { json } from "../lib/response";
import { BUILTIN_ROLES, isAdminRole } from "../lib/roles";
import { pendingOverview } from "./pending";
import { csPending } from "./csPending";
import { csReportForPortal } from "./csReport";
import { rangeOf, type ReportCtx } from "../functions/reports";
import { loadTeams } from "../students/teams";
import { studentWorkflow, studentWorkflowStudents, isWorkflowBox } from "../students/studentWorkflow";
import { csOverview, csDetail, type Period } from "./csOverview";
import { mt5DeskOverview, mt5DeskPerson } from "./mt5Desk";
import { CallFilterError, callsForPortal, recordingLinkForPortal } from "./calls";
import { instructorInLocation, mentorReport, mentorReportDates, mentorReportDetail } from "../functions/mentorReport";
import { LOCATIONS, type Location } from "../lib/location";
import { meetingsClosedForPortal } from "../functions/meetingsClosed";
import { lmsConfigured, LmsError } from "../lib/lms";
import { instructorReviewList, reviewTrouble } from "../functions/instructorReviews";
import { csTvPayments } from "../functions/csTv";
import { addExtra, addTvPerson, listExtras, removeExtra, removeTvPerson, updateExtra } from "../functions/csTvExtras";
import { commissionPlanSummary } from "../functions/commissionPlanSummary";

/* ────────────────────────────────────────────────────────────────────────────
   /api/v1/service/*   — the Root portal asking about roles and people.

   Server to server, with a shared secret in `x-portal-secret` (ROOT_ERP_SECRET
   here, COMMISSION_SSO_SECRET on the portal). Not a session: the portal is not
   a person. Unset means these routes are off, never open.

   The same five calls, and the same answers, HRMS and Media ERP give the
   portal — its Users page, its launch check and its account creation rely on
   those shapes. Answers use the portal's envelope ({ success, data } /
   { error: { code, message } }) rather than this app's own, because the portal
   reads the reason for a refusal from error.message.
──────────────────────────────────────────────────────────────────────────── */

const ORGANIZATION = "CS Portal";
const MAX_EMAILS = 500;

const ok = (data: unknown) => json({ success: true, data });
const refuse = (status: number, code: string, message: string) =>
  json({ success: false, error: { code, message } }, { status });

function secretOk(presented: string | null): boolean {
  const expected = config.rootErpSecret;
  if (!presented || !expected) return false;
  const a = Buffer.from(presented);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

const titleCase = (key: string) =>
  key.split("_").filter(Boolean).map((w) => w[0]!.toUpperCase() + w.slice(1)).join(" ");

interface PortalRole { key: string; name: string; description: string; permissions: string[]; isSystem: boolean }

/** Every role a person can be given here: the built-in ones, then the ones made in Role Management. */
async function listRoles(): Promise<PortalRole[]> {
  const builtin: PortalRole[] = BUILTIN_ROLES.map((key) => ({
    key,
    name: titleCase(key),
    description: isAdminRole(key) ? "Admin — sees and manages everything" : "Staff — their own students, funding and commissions",
    permissions: isAdminRole(key) ? ["all pages"] : ["own students", "own funding", "own commissions"],
    isSystem: true,
  }));
  const custom = await col("commission_roles").find({ active: { $ne: false } }).sort({ name: 1 }).toArray();
  return [
    ...builtin,
    ...custom
      .filter((r: any) => typeof r.role_key === "string" && r.role_key && !(BUILTIN_ROLES as readonly string[]).includes(r.role_key))
      .map((r: any) => ({
        key: r.role_key as string,
        name: String(r.name ?? titleCase(r.role_key)),
        description: r.data_scope === "closed" ? "Custom role — reads the students they closed in a sales CRM" : `Custom role — sees ${r.data_scope ?? "own"} data`,
        permissions: Array.isArray(r.page_permissions) ? r.page_permissions.map(String) : [],
        isSystem: false,
      })),
  ];
}

async function roleNamed(key: string): Promise<PortalRole | undefined> {
  return (await listRoles()).find((r) => r.key === key);
}

async function accountOf(email: string, roles?: PortalRole[]) {
  const user = (await col("users").findOne({ email })) as any;
  if (!user) {
    return { exists: false, inOrganization: false, name: "", status: "", membershipStatus: null, roleKey: null, roleName: null, permissions: [] as string[], lastLoginAt: null };
  }
  const role = (roles ?? (await listRoles())).find((r) => r.key === user.app_role);
  return {
    exists: true,
    // One organization here, so an account is always in it.
    inOrganization: true,
    name: String(user.full_name ?? ""),
    status: user.status === "inactive" ? "inactive" : "active",
    membershipStatus: null,
    roleKey: String(user.app_role ?? "") || null,
    roleName: role?.name ?? (user.app_role ? titleCase(String(user.app_role)) : null),
    permissions: role?.permissions ?? [],
    lastLoginAt: null,
  };
}

const emailOf = (v: unknown) => String(v ?? "").trim().toLowerCase();

export async function handlePortalService(req: Request, path: string): Promise<Response> {
  if (!config.rootErpSecret) return refuse(503, "INTEGRATION_DISABLED", "The Root portal link is not configured on this server");
  if (!secretOk(req.headers.get("x-portal-secret"))) return refuse(401, "UNAUTHORISED", "Bad secret");

  const url = new URL(req.url);
  const body = req.method === "POST" ? ((await req.json().catch(() => ({}))) as Record<string, unknown>) : {};

  /* GET /roles — what a person can be given here. */
  if (path === "/roles" && req.method === "GET") {
    return ok({ organization: ORGANIZATION, roles: await listRoles() });
  }

  /* GET /user?email= — whether somebody has an account here, and what it is. */
  if (path === "/user" && req.method === "GET") {
    const email = emailOf(url.searchParams.get("email"));
    if (!email) return refuse(400, "VALIDATION_ERROR", "email is required");
    return ok(await accountOf(email));
  }

  /* GET /pending — the sidebar's numbers for the whole organisation, and whom each waits on (portal/pending.ts). */
  if (path === "/pending" && req.method === "GET") {
    return ok(await pendingOverview());
  }

  /* GET /cs-pending — what waits on each CS and which students: onboarding, bonuses by where they are stuck, LMS
     tickets, follow-ups due, class completions to call (portal/csPending.ts) — Root's Pending → CS portal tab. */
  if (path === "/cs-pending" && req.method === "GET") {
    return ok(await csPending());
  }

  /* The CS TV amounts, for Root's "CS TV amounts" page (2026-11-14; functions/csTvExtras.ts): amounts typed for a
     CS that the CS TV shows like payments — on Dubai's board, Bangalore's, or both. One location's CSs at a time:
     Bangalore's unless `location: "dubai"` is asked (2026-11-30). `by` is the root admin's name, kept as who added it.
     GET /cs-tv-amounts[?month=YYYY-MM] · POST /cs-tv-amounts { cs_id, aed, product, at?, show_on?, by } ·
     POST /cs-tv-amounts/update { id, aed?, product?, at?, show_on?, by } · POST /cs-tv-amounts/remove { id }.
     People added by name (2026-11-14) — somebody of the Bangalore academy with no CS account here, to be picked like
     the team's CSs: POST /cs-tv-people { name, team_id?, email?, by } · POST /cs-tv-people/remove { id } (with their
     amounts). The list above carries them (`people`, and in `cs` with tv_only) and the teams to put one under. */
  /* GET /cs-tv-payments?location=dubai|bangalore&month=YYYY-MM — every payment behind the real CS board that month, per
     CS (2026-11-25): Root's Manager TV export, a sheet per CS. Read-only. */
  if (path === "/cs-tv-payments" && req.method === "GET") {
    const location = url.searchParams.get("location") === "bangalore" ? "bangalore" : "dubai";
    const month = url.searchParams.get("month") ?? "";
    if (!/^20\d{2}-(0[1-9]|1[0-2])$/.test(month)) return refuse(400, "VALIDATION_ERROR", "month is YYYY-MM");
    return ok(await csTvPayments(location, month));
  }

  // Whose: Bangalore's CSs, or — since 2026-11-30 ("we can select Dubai employee also") — Dubai's, when asked
  // (?location= / body.location). Nothing said: Bangalore's, as before.
  const tvLocation = (v: unknown): "dubai" | "bangalore" => (v === "dubai" ? "dubai" : "bangalore");
  if (path === "/cs-tv-amounts" && req.method === "GET") {
    return ok(await listExtras(tvLocation(url.searchParams.get("location")), url.searchParams.get("month")));
  }
  if ((path.startsWith("/cs-tv-amounts") || path.startsWith("/cs-tv-people")) && req.method === "POST") {
    const by = { name: `${String(body.by ?? "").trim().slice(0, 80) || "A root admin"} (Root)` };
    const where = tvLocation(body.location);
    if (path === "/cs-tv-people") {
      const r = await addTvPerson(body, by, where);
      return typeof r === "string" ? refuse(400, "VALIDATION_ERROR", r) : ok(r);
    }
    if (path === "/cs-tv-people/remove") {
      return (await removeTvPerson(body.id, where)) ? ok({ removed: true }) : refuse(404, "NOT_FOUND", "They are no longer there");
    }
    if (path === "/cs-tv-amounts") {
      const r = await addExtra(body, by, where);
      return typeof r === "string" ? refuse(400, "VALIDATION_ERROR", r) : ok(r);
    }
    if (path === "/cs-tv-amounts/update") {
      const r = await updateExtra(body, by, where);
      if (r === null) return refuse(404, "NOT_FOUND", "That amount is no longer there");
      return typeof r === "string" ? refuse(400, "VALIDATION_ERROR", r) : ok(r);
    }
    if (path === "/cs-tv-amounts/remove") {
      return (await removeExtra(body.id, where)) ? ok({ removed: true }) : refuse(404, "NOT_FOUND", "That amount is no longer there");
    }
  }

  /* GET /cs-report[?period|from&to, location, team, cs] — what the CSs did in a period: revenue, follow-ups and
     contacted, calls, program scheduling, onboarded, bonuses, commission, course upgrades (portal/csReport.ts) — Root's
     Reports → CS portal tab. */
  if (path === "/cs-report" && req.method === "GET") {
    const q = Object.fromEntries(url.searchParams.entries());
    const report = await csReportForPortal(q);
    return typeof report === "string" ? refuse(400, "VALIDATION_ERROR", report) : ok(report);
  }

  /* GET /mentor-report?from&to — every mentor's classes, bookings, cancellations, meetings and reviews from the LMS,
     with their commission, day by day (functions/mentorReport.ts, as a Super Admin sees it) — Root's Reports → Mentors
     tab (2026-10-24). GET /mentor-reviews?instructorId&from&to&page — one mentor's reviews in those dates. */
  /* &location=dubai|bangalore on these three, and on a recording's link (2026-12-16): one office's mentors (or staff)
     only, for somebody Root keeps to that office — the answer says the location back, so Root can tell it was heard. */
  const asked = url.searchParams.get("location");
  const only: Location | null = asked && (LOCATIONS as readonly string[]).includes(asked) ? (asked as Location) : null;
  if (asked !== null && !only && (/^\/mentor-re/.test(path) || /^\/calls\/[0-9a-f]{24}\/recording-link$/i.test(path))) return refuse(400, "VALIDATION_ERROR", "location is dubai or bangalore");
  if (path === "/mentor-report" && req.method === "GET") {
    const from = url.searchParams.get("from"), to = url.searchParams.get("to");
    const why = mentorReportDates(from, to);
    return why ? refuse(400, "VALIDATION_ERROR", why) : ok(await mentorReport(null, from!, to!, only));
  }
  /* GET /meetings-closed?from&to — CS Portal's student meetings in those days (Dubai days, `to` included, ≤ 400 days)
     with the course payment each became and Converted, as Meetings done works them out, plus the course payments that
     name a "Meeting Conducted By" mentor but no meeting (functions/meetingsClosed.ts) — Root's meetings report
     (2026-12-04). Read only. */
  if (path === "/meetings-closed" && req.method === "GET") {
    const from = url.searchParams.get("from") ?? "", to = url.searchParams.get("to") ?? "";
    if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to) || from > to) return refuse(400, "VALIDATION_ERROR", "Say which days: from and to (YYYY-MM-DD)");
    if (Date.parse(to) - Date.parse(from) > 400 * 86_400_000) return refuse(400, "VALIDATION_ERROR", "At most 400 days at a time");
    if (!lmsConfigured()) return refuse(503, "LMS_NOT_LINKED", "The LMS isn't linked on this server");
    try {
      return ok(await meetingsClosedForPortal(from, to));
    } catch (err) {
      if (err instanceof LmsError) return refuse(err.status >= 400 && err.status < 600 ? err.status : 502, "LMS_ERROR", err.message);
      throw err;
    }
  }
  /* GET /commission-plans — every commission plan as it pays (who gets each position, the meeting mentor's share, the
     pool), the staff on each and the courses' loyalty rows (functions/commissionPlanSummary.ts) — Root's Commission
     plans → CS Portal tab (2026-12-07). Read only; names and roles, no emails. */
  if (path === "/commission-plans" && req.method === "GET") return ok(await commissionPlanSummary());
  /* GET /mentor-report/details?kind&from&to[&mentorId&programId] — the rows behind one number (2026-10-27). */
  if (path === "/mentor-report/details" && req.method === "GET") {
    const r = await mentorReportDetail(null, Object.fromEntries(url.searchParams.entries()), only);
    return typeof r === "string" ? refuse(400, "VALIDATION_ERROR", r) : ok(r);
  }
  if (path === "/mentor-reviews" && req.method === "GET") {
    const id = String(url.searchParams.get("instructorId") ?? "");
    if (!/^[a-f\d]{24}$/i.test(id)) return refuse(400, "VALIDATION_ERROR", "instructorId is required");
    try {
      if (only) {
        // One office's mentors only: somebody else's reviews are not found, rather than shown.
        if (!(await instructorInLocation(id, only, url.searchParams.get("from"), url.searchParams.get("to")))) return refuse(404, "NOT_FOUND", "No such mentor in this location");
        const list = (await instructorReviewList(id, url.searchParams.get("page"), url.searchParams.get("from"), url.searchParams.get("to"))) as Record<string, unknown>;
        return ok({ ...list, location: only });
      }
      return ok(await instructorReviewList(id, url.searchParams.get("page"), url.searchParams.get("from"), url.searchParams.get("to")));
    } catch (err) {
      return refuse(502, "LMS_UNAVAILABLE", reviewTrouble(err));
    }
  }

  /* GET /student-workflow[?period|from&to, location, team, cs] and /student-workflow/students[?…, box|stage, teamId,
     csId] — the student workflow chart and the students behind a box (2026-10-20, students/studentWorkflow.ts) —
     Root's Reports → CS portal tab. Everyone's: Root's root admins. */
  if ((path === "/student-workflow" || path === "/student-workflow/students") && req.method === "GET") {
    const q = Object.fromEntries(url.searchParams.entries());
    const range = rangeOf({ period: q.period ?? (q.from || q.to ? "custom" : "month"), from: q.from, to: q.to });
    if (typeof range === "string") return refuse(400, "VALIDATION_ERROR", range);
    const ctx: ReportCtx = {
      ...range, index: await loadTeams(), reach: null, lockedLocation: null,
      location: q.location === "dubai" || q.location === "bangalore" ? q.location : null,
      team: String(q.team ?? "").slice(0, 40), cs: String(q.cs ?? "").slice(0, 40),
    };
    if (path === "/student-workflow") return ok(await studentWorkflow(ctx));
    if (q.box !== undefined && !isWorkflowBox(q.box)) return refuse(400, "VALIDATION_ERROR", "Unknown box");
    return ok(await studentWorkflowStudents(ctx, {
      box: q.box as never, stage: q.stage ? q.stage.slice(0, 40) : undefined,
      teamId: q.teamId === undefined ? undefined : q.teamId.slice(0, 40), csId: q.csId ? q.csId.slice(0, 40) : undefined,
    }));
  }

  /* GET /calls — every 3CX call with a student, its totals and per person, for Root's "3CX calls" page and its Pending
     page (2026-10-14; portal/calls.ts). GET /calls/:id/recording-link — a recording's signed 10-minute path here. */
  if (path === "/calls" && req.method === "GET") {
    try {
      return ok(await callsForPortal(url.searchParams));
    } catch (err) {
      if (err instanceof CallFilterError) return refuse(400, "VALIDATION_ERROR", err.message);
      throw err;
    }
  }
  const recMatch = path.match(/^\/calls\/([0-9a-f]{24})\/recording-link$/i);
  if (recMatch && req.method === "GET") {
    const link = await recordingLinkForPortal(recMatch[1]!, url.searchParams.get("index"), only);
    if (link === "bad") return refuse(400, "VALIDATION_ERROR", "Invalid call or recording");
    if (!link) return refuse(404, "NOT_FOUND", "No recording for this call");
    return ok(link);
  }

  /* GET /cs-overview[?from&to] and /cs-overview/:userId — each CS's students, deposits, commission and what waits
     on them (portal/csOverview.ts). from/to are instants bounding deposits and commission. */
  /* GET /mt5-desk[?from&to] and /mt5-desk/:userId — the MT5 Desk's people and what each did (portal/mt5Desk.ts,
     2026-12-23), the period as for the CSs. */
  const csMatch = path.match(/^\/cs-overview(?:\/([0-9a-f]{24}))?$/i);
  const deskMatch = path.match(/^\/mt5-desk(?:\/([0-9a-f]{24}))?$/i);
  if ((csMatch || deskMatch) && req.method === "GET") {
    const period: Period = {};
    for (const k of ["from", "to"] as const) {
      const v = url.searchParams.get(k);
      if (!v) continue;
      const t = Date.parse(v);
      if (!Number.isFinite(t)) return refuse(400, "VALIDATION_ERROR", `'${k}' is not a date`);
      period[k] = new Date(t).toISOString();
    }
    if (period.from && period.to && period.from > period.to) return refuse(400, "VALIDATION_ERROR", "'from' is after 'to'");
    const id = (csMatch ?? deskMatch)![1]?.toLowerCase();
    if (!id) return ok(deskMatch ? await mt5DeskOverview(period) : await csOverview(period));
    const detail = deskMatch ? await mt5DeskPerson(id, period) : await csDetail(id, period);
    return detail ? ok(detail) : refuse(404, "NOT_FOUND", "No such person here");
  }

  /* POST /accounts { emails } — the same, for a page of people at once. */
  if (path === "/accounts" && req.method === "POST") {
    const emails = Array.isArray(body.emails) ? [...new Set(body.emails.map(emailOf).filter(Boolean))].slice(0, MAX_EMAILS) : [];
    const roles = await listRoles();
    const accounts = [];
    for (const email of emails) {
      const a = await accountOf(email, roles);
      accounts.push({ email, exists: a.exists, inOrganization: a.inOrganization, name: a.name, status: a.status, roleKey: a.roleKey, roleName: a.roleName });
    }
    return ok({ accounts });
  }

  /* POST /provision-user { email, name, role } — give somebody an account.
     Somebody who already has one is left exactly as they are; changing a role
     is /set-user-role, on purpose, so creating never silently demotes. The
     password is random and never told to anyone: they sign in from the portal. */
  if (path === "/provision-user" && req.method === "POST") {
    const email = emailOf(body.email);
    const roleKey = String(body.role ?? "").trim();
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return refuse(400, "VALIDATION_ERROR", "A valid email is required");
    const role = await roleNamed(roleKey);
    if (!role) return refuse(400, "UNKNOWN_ROLE", `"${roleKey}" is not a role here`);

    const users = col("users");
    const existing = (await users.findOne({ email })) as any;
    if (existing) {
      return ok({ created: false, userId: String(existing._id), detail: `${email} already has an account in ${ORGANIZATION}` });
    }
    const now = new Date().toISOString();
    const res = await users.insertOne({
      email,
      full_name: String(body.name ?? "").trim() || email.split("@")[0],
      app_role: role.key,
      // The same defaults a registration gives.
      commission_rate: 4,
      upline_commission_percentage: 0,
      password_hash: await bcrypt.hash(randomBytes(24).toString("hex"), 10),
      status: "active",
      created_via: "root-portal",
      created_date: now,
      updated_date: now,
    } as any);
    return ok({ created: true, userId: String(res.insertedId), detail: `Created ${email} in ${ORGANIZATION} as ${role.name}` });
  }

  /* POST /set-user-role { email, role?, status? } — change a role, or switch an
     account off ("inactive") and back on ("active"). */
  if (path === "/set-user-role" && req.method === "POST") {
    const email = emailOf(body.email);
    const roleKey = String(body.role ?? "").trim();
    const status = String(body.status ?? "").trim().toLowerCase();
    if (!email) return refuse(400, "VALIDATION_ERROR", "email is required");
    if (!roleKey && !status) return refuse(400, "VALIDATION_ERROR", "Nothing to change: give a role, a status, or both");
    if (status && !["active", "inactive"].includes(status)) return refuse(400, "VALIDATION_ERROR", `"${status}" is not a status here`);

    const users = col("users");
    const user = (await users.findOne({ email })) as any;
    if (!user) return refuse(404, "NOT_FOUND", `${email} has no account in ${ORGANIZATION} — create one first`);

    const set: Record<string, unknown> = {};
    const changes: string[] = [];
    let finalRole = await roleNamed(String(user.app_role ?? ""));
    if (roleKey) {
      const role = await roleNamed(roleKey);
      if (!role) return refuse(400, "UNKNOWN_ROLE", `"${roleKey}" is not a role here`);
      if (user.app_role !== role.key) { set.app_role = role.key; changes.push(`role to ${role.name}`); }
      finalRole = role;
    }
    const currentStatus = user.status === "inactive" ? "inactive" : "active";
    if (status && status !== currentStatus) { set.status = status; changes.push(`status to ${status}`); }
    if (changes.length) {
      set.updated_date = new Date().toISOString();
      await users.updateOne({ _id: user._id }, { $set: set });
    }
    return ok({
      detail: changes.length ? `Changed ${email}'s ${changes.join(" and ")} in ${ORGANIZATION}` : `${email} already held that in ${ORGANIZATION}`,
      roleKey: finalRole?.key ?? String(user.app_role ?? ""),
      membershipStatus: (set.status as string) ?? currentStatus,
    });
  }

  return refuse(404, "NOT_FOUND", "No such service route");
}
