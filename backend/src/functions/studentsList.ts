import { LANGUAGES } from "../students/language";
import { courseBalancesOf, idsOwingOnCourses } from "../courses/courseBalance";
import { col } from "../db";
import { json, error, forbidden, notFound } from "../lib/response";
import { toObjectId } from "../lib/id";
import { allOf as and, escapeRe, pageOf, textMatch, MAX_ALL, PAGE_SIZES } from "../lib/paging";
import { serializeMany } from "../lib/id";
import type { AuthUser } from "../auth/middleware";
import { FOREX_READERS, buildScopeFilter, getConfiguredScope, getDownlineIds } from "../lib/scope";
import { isMentorRole } from "../lib/roles";
import { userCanListEntity, userCanReadDoc } from "../entities/crud";
import { courseLabel } from "../students/tags";
import { businessToday, CLOSED_STAGES, OLD_STAGES, STAGES as CLIENT_STAGES } from "../students/followups";
import { loadTeams } from "../students/teams";
import { LOCATIONS, currentLocationOf } from "../lib/location";
import { bonusPendingOf, idsWithBonusPending } from "../students/bonusPending";
import { IS_STUDENT, OF_A_STUDENT } from "../students/notStudent";
import { MEETING_STAGES } from "../students/meetingOutcomes";
import { MISSING, NOTHING_DONE, SOMETHING_DONE } from "../students/touch";
const BONUS_FILTERS = ["pending", "sent_back", "after_payment", "needs_call", "with_finance", "waiting_broker"];

/* ────────────────────────────────────────────────────────────────────────────
   The Students page, one page at a time. Which students each tab holds and
   every filter on the page are worked out here, with the same rules the page
   used to apply in the browser to the whole list:

     my                their students and the ones Common with them
                       (Assistance with an assigned mentor: that mentor's)
     team              Team visibility (Chief Mentor): everyone under them on
                       the Up Head chain, and where they are the senior mentor
                       — not their own
     co_managed        where they are a co-mentor
     all               everyone they may see (admin roles, and anyone who is
                       not a mentor); a CS Manager every team's, and the
                       Chief / Senior / Junior / Sub-junior Mentors every
                       Forex student (2026-11-10) — to read
     open_pool         Delta Open Students
     admin_co_managed  every student with co-mentors

   …always within the role's row-level scope, as the Students list API. The
   co-managed tabs take no filters (as before).
──────────────────────────────────────────────────────────────────────────── */

type Tab = "my" | "team" | "co_managed" | "all" | "open_pool" | "admin_co_managed";
const ADMIN_TAB_ROLES = ["super_admin", "broker_admin", "academic_head"];
const CLOSED_PREFIX = "Closed - ";

const str = (v: unknown, max = 200) => String(v ?? "").trim().slice(0, max);

/** The tabs this person's Students page has — the same choice the page makes. */
async function tabsFor(user: AuthUser): Promise<Tab[]> {
  // The Sales role: one list — the students they closed (their scope) — however custom roles are otherwise treated.
  if ((await getConfiguredScope(user)) === "closed") return ["all"];
  if (isMentorRole(user.app_role)) {
    const tabs: Tab[] = ["my"];
    if ((await getConfiguredScope(user)) === "downline") tabs.push("team");
    // A CS Manager sees every team's students too (lib/scope.ts CS_MANAGER_READS_ALL); and the mentors every Forex
    // student — everyone in the portal — to read (FOREX_READERS, 2026-11-10).
    if (user.app_role === "cs_manager" || FOREX_READERS.has(user.app_role)) tabs.push("all");
    tabs.push("co_managed");
    return tabs;
  }
  if (ADMIN_TAB_ROLES.includes(user.app_role)) {
    return user.app_role === "academic_head" ? ["all", "open_pool"] : ["all", "open_pool", "admin_co_managed"];
  }
  return ["all"];
}

/** Their own students, Common ones included. */
const mine = (id: string) => ({ $or: [{ primary_mentor_id: id }, { "common_cs.id": id }] });
/** co_mentors_details is stored as a JSON string (an array on a few older records). */
const coMentorIs = (id: string) => ({ $or: [{ co_mentors_details: { $regex: `"mentor_id"\\s*:\\s*"${escapeRe(id)}"` } }, { "co_mentors_details.mentor_id": id }] });
const hasCoMentors = { $or: [{ co_mentors_details: { $regex: '"mentor_id"' } }, { "co_mentors_details.0": { $exists: true } }] };

async function tabFilter(user: AuthUser, tab: Tab): Promise<Record<string, any>> {
  switch (tab) {
    case "my": {
      const assigned = user.app_role === "assistance" ? str(user.assigned_mentor_id, 40) : "";
      return assigned ? { primary_mentor_id: assigned } : mine(user.id);
    }
    case "team": {
      const team = await getDownlineIds(user.id);
      return and(
        { $nor: mine(user.id).$or },
        { $or: [{ primary_mentor_id: { $in: team } }, { "common_cs.id": { $in: team } }, { senior_mentor_id: user.id }] },
      );
    }
    case "co_managed": return coMentorIs(user.id);
    case "open_pool": return { assignment_status: "open_pool" };
    case "admin_co_managed": return hasCoMentors;
    default: return {};
  }
}

/** A tag as the page shows tags: Old / Closed from the Enrolment, Common, then the ones put on the student. */
function tagFilter(name: string): Record<string, any> {
  const own = { tags: name };
  if (name === "Old") return { $or: [{ enrolment_status: "old" }, own] };
  if (name === "Closed") return { $or: [{ enrolment_status: "closed", tags: { $not: /^Closed - / } }, own] };
  if (name === "Common") {
    const commonWithAnother = {
      $expr: {
        $gt: [{
          $size: {
            $filter: {
              input: { $cond: [{ $isArray: "$common_cs" }, "$common_cs", []] },
              as: "c",
              cond: { $and: [{ $gt: [{ $ifNull: ["$$c.id", ""] }, ""] }, { $ne: ["$$c.id", "$primary_mentor_id"] }] },
            },
          },
        }, 0],
      },
    };
    return { $or: [commonWithAnother, own] };
  }
  return own;
}

/** "Course / Product": course:<name> (LMS course, a Closed tag or a Course fee), product:<tag on an approved deposit>, or none. */
async function courseFilter(value: string): Promise<Record<string, any> | null> {
  const withProducts = async (tag?: string) => {
    const filter: Record<string, any> = { type: "DEPOSIT", status: "APPROVED", student_id: { $nin: [null, ""] } };
    filter.tags = tag === undefined ? { $exists: true, $ne: [] } : tag;
    return (await col("funding_transactions").distinct("student_id", filter)).map((id) => toObjectId(String(id))).filter(Boolean);
  };
  if (value === "none") {
    return {
      $nor: [
        { lms_course: { $nin: [null, ""] } },
        { tags: /^Closed - / },
        { "course_fees.course": { $nin: [null, ""] } },
        { _id: { $in: await withProducts() } },
      ],
    };
  }
  if (value.startsWith("product:")) return { _id: { $in: await withProducts(value.slice("product:".length)) } };
  if (value.startsWith("course:")) {
    const want = value.slice("course:".length).toLowerCase();
    const same = (raw: unknown) => courseLabel(raw).toLowerCase() === want;
    const [lms, fees, tags] = await Promise.all([
      col("students").distinct("lms_course"),
      col("students").distinct("course_fees.course"),
      col("students").distinct("tags", { tags: /^Closed - / }),
    ]);
    return {
      $or: [
        { lms_course: { $in: lms.filter(same) } },
        { "course_fees.course": { $in: fees.filter(same) } },
        { tags: { $in: tags.filter((t) => typeof t === "string" && t.startsWith(CLOSED_PREFIX) && same(t.slice(CLOSED_PREFIX.length))) } },
      ],
    };
  }
  return null;
}

/* "Follow-up today" (the user, 2026-10-06): due today or overdue and not called yet — they drop off once the call is
   logged — or called today; and (2026-10-07) every student not called today, follow-up or not. Called = a follow-up
   logged today, or opened today with what they said (the Follow-ups page's Done today), or a 3CX call with them today.
   Today is the follow-ups' business day (students/followups.ts BUSINESS_OFFSET_MS). */
const FOLLOWUP_FILTERS = new Set(["due_not_called", "called_today", "not_called_today"]);
const BUSINESS_OFFSET_MS = 330 * 60_000;

async function followupFilter(which: string): Promise<Record<string, any>> {
  const today = businessToday();
  const dayStart = new Date(Date.parse(`${today}T00:00:00.000Z`) - BUSINESS_OFFSET_MS).toISOString();
  const calledToday = {
    $or: [{ last_contact_date: today }, { client_said: { $nin: [null, ""] }, created_date: { $gte: dayStart } }],
  };
  const [logged, rang] = await Promise.all([
    col("student_followups").distinct("student_id", calledToday),
    col("student_calls").distinct("student_id", { started_at: { $gte: dayStart } }),
  ]);
  const called = new Set([...logged, ...rang].map(String).filter(Boolean));
  const asIds = (ids: string[]) => ids.map((id) => toObjectId(id)).filter(Boolean);
  if (which === "called_today") return { _id: { $in: asIds([...called]) } };
  if (which === "not_called_today") return { _id: { $nin: asIds([...called]) } };
  // Due today or before ("" is no date — not due), still open.
  const due = (await col("student_followups").distinct("student_id", { next_followup_date: { $gt: "", $lte: today }, stage: { $nin: [...CLOSED_STAGES] } }))
    .map(String).filter((id) => !called.has(id));
  return { _id: { $in: asIds(due) } };
}

/**
 * Client stage (the user, 2026-11-08): the stage of the student's latest follow-up — one of the CSE client stages, an
 * old one, or "none" (no follow-up).
 */
const CLIENT_STAGE_FILTERS = new Set<string>([...CLIENT_STAGES, ...OLD_STAGES, "none"]);
async function clientStageFilter(stage: string): Promise<Record<string, any>> {
  const latest = (await col("student_followups").aggregate([
    { $match: { student_id: { $nin: [null, ""] } } },
    { $sort: { created_date: -1 } },
    { $group: { _id: "$student_id", stage: { $first: "$stage" } } },
    ...(stage === "none" ? [] : [{ $match: { stage } }]),
  ]).toArray()) as any[];
  const ids = latest.map((r) => toObjectId(String(r._id))).filter(Boolean);
  return { _id: { [stage === "none" ? "$nin" : "$in"]: ids } };
}

/*
 * Several values per filter (the user, 2026-12-07: "excel like filter"): a filter may come as one value, as before, or a
 * list — the students matching any of them. "all" and empty mean no filter.
 */
const many = (v: unknown, max = 200): string[] =>
  [...new Set((Array.isArray(v) ? v : [v]).map((x) => str(x, max)).filter((x) => x && x !== "all"))].slice(0, 60);
const anyOf = (conds: Record<string, any>[]): Record<string, any> | null => (!conds.length ? null : conds.length === 1 ? conds[0]! : { $or: conds });
const PRIORITIES = ["high", "medium", "valli"];

/** Which date the date filter is on (2026-12-07): added (the default, as before), given to the CS, onboarded, last call. */
const DATE_FIELDS: Record<string, string> = { added: "created_date", assigned: "assigned_at", onboarded: "onboarded_at", called: "last_call_at", whatsapp: "last_whatsapp_at" };

/** Every filter on the page, as Mongo — the search and the selects. */
/** Students with an MT5 account saved here ("has"), or without one ("none"). */
async function mt5Filter(kind: "has" | "none"): Promise<Record<string, any>> {
  const ids = ((await col("mt5_accounts").distinct("student_id", { student_id: { $nin: [null, ""] } })) as unknown[])
    .map((id) => toObjectId(String(id))).filter(Boolean);
  return { _id: kind === "has" ? { $in: ids } : { $nin: ids } };
}

/**
 * The search box: name, code, email or phone — and, since 2026-12-26 ("we need option to search MT5 also"), an MT5
 * login saved on the student (mt5_accounts), whole or in part. Either matches.
 */
export async function searchFilter(q: string): Promise<Record<string, any> | null> {
  const text = textMatch(["full_name", "student_code", "email", "phone"], q);
  if (!text) return null;
  const login = q.replace(/\s+/g, "");
  if (login.length < 3) return text;
  const ids = ((await col("mt5_accounts").distinct("student_id", { $expr: { $regexMatch: { input: { $convert: { input: "$mt5_login", to: "string", onError: "", onNull: "" } }, regex: escapeRe(login), options: "i" } } })) as unknown[])
    .map((id) => toObjectId(String(id))).filter(Boolean);
  return ids.length ? { $or: [text, { _id: { $in: ids } }] } : text;
}

async function filters(user: AuthUser, tab: Tab, f: any): Promise<Record<string, any>[]> {
  const out: Record<string, any>[] = [];
  const search = await searchFilter(str(f?.search, 100));
  if (search) out.push(search);
  if (f?.onlyNew) out.push({ new_for_id: user.id, primary_mentor_id: user.id });
  const tag = anyOf(many(f?.tag).map(tagFilter));
  if (tag) out.push(tag);
  if (f?.enrolment === "enrolled") out.push({ enrolment_status: "closed" });
  if (f?.enrolment === "not_enrolled") out.push({ enrolment_status: { $ne: "closed" } });
  // Language (the user, 2026-10-10): one of the sales CRMs' four, or "none" — not set.
  const language = anyOf(many(f?.language, 30).flatMap<Record<string, any>>((v) =>
    (LANGUAGES as readonly string[]).includes(v) ? [{ language: v }] : v === "none" ? [{ language: { $nin: [...LANGUAGES] } }] : []));
  if (language) out.push(language);
  // Priority (the user, 2026-10-10): Normal is also everyone with none set.
  const priority = anyOf(many(f?.priority, 20).flatMap<Record<string, any>>((v) =>
    PRIORITIES.includes(v) ? [{ priority: v }] : v === "normal" ? [{ priority: { $nin: PRIORITIES } }] : []));
  if (priority) out.push(priority);
  // Category (the user, 2026-10-25): attended a class that ended (class_completion), completed an LMS program
  // (program_completion), or neither.
  if (["class_completion", "program_completion"].includes(f?.category)) out.push({ categories: f.category });
  if (f?.category === "none") out.push({ categories: { $nin: ["class_completion", "program_completion"] } });
  // Stage after their latest meeting (the mentor's outcome, students/meetingOutcomes.ts, 2026-10-27), or "none".
  const stage = anyOf(many(f?.meetingStage, 40).flatMap<Record<string, any>>((v) =>
    (MEETING_STAGES as readonly string[]).includes(v) ? [{ meeting_stage: v }] : v === "none" ? [{ meeting_stage: { $nin: [...MEETING_STAGES] } }] : []));
  if (stage) out.push(stage);
  if (f?.onboarding === "onboarded") out.push({ onboarded: true });
  if (f?.onboarding === "not_onboarded") out.push({ onboarded: { $ne: true } });
  // LMS classes in their own courses (the hourly LMS check keeps the counts on the student).
  if (["attended", "booked", "upcoming"].includes(f?.classes)) out.push({ [`lms_classes.${f.classes}`]: { $gt: 0 } });
  // …or none attended yet (2026-12-07: the quick view "No class attended").
  if (f?.classes === "none_attended") out.push({ $or: [{ "lms_classes.attended": { $in: [null, 0] } }, { "lms_classes.attended": { $exists: false } }] });
  // MT5 account (the user, 2026-12-09: "no MT5 students filter"): has one saved on the portal (mt5_accounts — the MT5
  // column and the student's picker), or none.
  if (f?.mt5 === "has" || f?.mt5 === "none") out.push(await mt5Filter(f.mt5));
  if (FOLLOWUP_FILTERS.has(f?.followup)) out.push(await followupFilter(f.followup));
  if (CLIENT_STAGE_FILTERS.has(f?.clientStage)) out.push(await clientStageFilter(f.clientStage));
  const courses = anyOf((await Promise.all(many(f?.course).map(courseFilter))).filter(Boolean) as Record<string, any>[]);
  if (courses) out.push(courses);
  if (f?.balance === "owing") {
    // Finance's balance, or one on a course recorded here (courses/courseBalance.ts).
    const owing = (await idsOwingOnCourses()).map(toObjectId).filter(Boolean);
    out.push({ $or: [{ course_fees: { $elemMatch: { balance_minor: { $gt: 0 } } } }, { _id: { $in: owing } }] });
  }
  if (f?.balance === "paid") {
    out.push({ course_fees: { $elemMatch: { balance_minor: { $type: "number" } } } });
    out.push({ course_fees: { $not: { $elemMatch: { balance_minor: { $gt: 0 } } } } });
  }
  // Bonus pending (the user, 2026-10-10): a BONUS funding request not decided yet, wherever it waits (students/bonusPending.ts).
  // "pending" any; or one stage — needs a connected call + MT5 (a sales-close bonus not sent yet), with finance, waiting for the broker admin.
  if (BONUS_FILTERS.includes(f?.bonus)) out.push({ _id: { $in: (await idsWithBonusPending(f.bonus)).map(toObjectId).filter(Boolean) } });
  const from = str(f?.from, 40), to = str(f?.to, 40);
  if (from && to) out.push({ [DATE_FIELDS[str(f?.dateField, 20)] ?? "created_date"]: { $gte: from, $lte: to } });
  // Since given to their CS (students/touch.ts): nothing done — no answered call, no WhatsApp sent, no class, no meeting — or something;
  // and each of the four still missing (several = all of them missing).
  if (f?.touch === "untouched") out.push(NOTHING_DONE);
  if (f?.touch === "touched") out.push(SOMETHING_DONE);
  for (const m of many(f?.missing, 10)) if (m in MISSING) out.push(MISSING[m as keyof typeof MISSING]);
  // Birthday (the user, 2026-10-14; the date of birth from the LMS — students/lmsEnrolment.ts): today, this week, this
  // month or from–to (YYYY-MM-DD, the day and month only, whatever the year) — in Dubai days.
  const bday = str(f?.birthday, 10);
  if (["today", "week", "month", "range"].includes(bday)) {
    const days = birthdayDays(bday, str(f?.bday_from, 10), str(f?.bday_to, 10));
    if (days) out.push({ birth_md: { $in: days } });
  }
  const status = str(f?.status);
  if (status && status !== "all") out.push({ status });
  const team = anyOf(many(f?.team, 40).map((v) => (v === "none" ? { team_id: { $in: [null, ""] } } : { team_id: v })));
  if (team) out.push(team);
  // Dubai / Bangalore (lib/location.ts, 2026-10-10): the students of that location's teams — and, with no team yet,
  // those who arrived for it.
  const location = str(f?.location, 20);
  if ((LOCATIONS as readonly string[]).includes(location)) {
    const ids = (await loadTeams()).teams.filter((t) => t.location === location).map((t) => t.id);
    const noTeam = { team_id: { $in: [null, ""] } };
    out.push({ $or: [{ team_id: { $in: ids } }, location === "bangalore" ? { ...noTeam, location: "bangalore" } : { ...noTeam, location: { $ne: "bangalore" } }] });
  }
  const level = str(f?.level, 20);
  if (level === "LEVEL_1") out.push({ student_level: { $in: ["LEVEL_1", null, ""] } });
  else if (level && level !== "all") out.push({ student_level: level });
  const mentors = many(f?.mentor);
  if (tab === "all" && mentors.length) out.push({ primary_mentor_name: { $in: mentors } });
  return out;
}

/*
 * The list's order (the user, 2026-12-07: "sorting — every date, and nothing done"): one of these, else newest added.
 * Dates sort with the empty ones first going up (never called, never attended…) and last going down; ties newest first.
 * "nothing_done" puts those with nothing since given to their CS (students/touch.ts) first, then everyone else, each
 * oldest assignment first — the ones waiting longest at the top.
 */
const SORTS: Record<string, Record<string, 1 | -1>> = {
  added_desc: { created_date: -1 }, added_asc: { created_date: 1 },
  assigned_desc: { assigned_at: -1 }, assigned_asc: { assigned_at: 1 },
  onboarded_desc: { onboarded_at: -1 }, onboarded_asc: { onboarded_at: 1 },
  call_desc: { last_call_at: -1 }, call_asc: { last_call_at: 1 },
  whatsapp_desc: { last_whatsapp_at: -1 }, whatsapp_asc: { last_whatsapp_at: 1 },
  class_desc: { "lms_classes.last_attended_at": -1 }, class_asc: { "lms_classes.last_attended_at": 1 },
  meeting_desc: { meeting_stage_at: -1 }, meeting_asc: { meeting_stage_at: 1 },
  name_asc: { full_name: 1 }, name_desc: { full_name: -1 },
  code_asc: { student_code: 1 }, code_desc: { student_code: -1 },
};
const sortOf = (key: unknown) => ({ ...(SORTS[str(key, 30)] ?? SORTS.added_desc), _id: -1 as const });

/** One page in "nothing done, waiting longest" order: the nothing-done ones first, then the rest, each oldest assignment first. */
async function pageNothingDoneFirst(query: Record<string, any>, body: any) {
  const all = !!body?.all;
  const pageSize = all ? MAX_ALL : PAGE_SIZES.includes(Number(body?.pageSize)) ? Number(body.pageSize) : PAGE_SIZES[0]!;
  const first = and(query, NOTHING_DONE), rest = and(query, SOMETHING_DONE);
  const [nFirst, nRest] = await Promise.all([col("students").countDocuments(first), col("students").countDocuments(rest)]);
  const total = nFirst + nRest;
  const page = all ? 1 : Math.min(Math.max(1, Math.floor(Number(body?.page) || 1)), Math.max(1, Math.ceil(total / pageSize)));
  const skip = (page - 1) * pageSize;
  const order = { assigned_at: 1 as const, _id: 1 as const };
  const fromFirst = skip < nFirst ? await col("students").find(first).sort(order).skip(skip).limit(pageSize).toArray() : [];
  const left = pageSize - fromFirst.length;
  const fromRest = left > 0 ? await col("students").find(rest).sort(order).skip(Math.max(0, skip - nFirst)).limit(left).toArray() : [];
  return { rows: serializeMany([...fromFirst, ...fromRest]), total, page, page_size: all ? total : pageSize, ...(all && total > MAX_ALL ? { truncated: true } : {}) };
}

/**
 * POST /api/functions/listStudents
 * Body: { tab, page?, pageSize? (25 | 50 | 100), all? (every match, up to 10,000 — export, select all), sort? (SORTS, or "nothing_done"),
 *         filters?: { search, onlyNew, tag, enrolment, priority, category, meetingStage, clientStage, language, onboarding, classes, followup, course, balance, bonus, from, to, status, team, level, mentor, location, mt5 ("has" | "none") } }
 *         (location: "dubai" | "bangalore" — by their team, or with none the location they arrived for;
 *          bonus: "pending" — a bonus not decided yet)
 * → { tab, tabs, rows, total, page, page_size, truncated?, counts: { new_for_me, co_managed?, admin_co_managed? },
 *     followup_filter?, bonus_filter? (the follow-up / bonus filter applied — the page tells a server without it apart) }
 *   Each row carries bonus_pending: { count, total_usd, stage, with_finance, waiting_broker, since } or null
 *   (students/bonusPending.ts).
 */
export async function listStudents(req: Request, user: AuthUser): Promise<Response> {
  if (!userCanListEntity(user, "Student")) return forbidden();
  const body: any = await req.json().catch(() => ({}));
  const tabs = await tabsFor(user);
  const tab = (str(body?.tab, 30) || tabs[0]) as Tab;
  if (!tabs.includes(tab)) return error("That list isn't open to you", 403);

  const scope = await buildScopeFilter(user, "Student");
  const takesFilters = tab !== "co_managed" && tab !== "admin_co_managed";
  // Not a student (students/notStudent.ts): never on this page — on Inactive students only.
  const query = and(scope, IS_STUDENT, await tabFilter(user, tab), ...(takesFilters ? await filters(user, tab, body?.filters) : []));

  const result = str(body?.sort, 30) === "nothing_done" ? await pageNothingDoneFirst(query, body) : await pageOf("students", query, sortOf(body?.sort), body);
  const balances = await courseBalancesOf(result.rows.map((r: any) => String(r.id)));
  for (const r of result.rows as any[]) r.course_balances = balances.get(String(r.id)) ?? [];
  // Dubai / Bangalore for each row, the way the Location filter counts it — the page badges Bangalore by the team.
  if (result.rows.length) {
    const teamLocations = new Map((await loadTeams()).teams.map((t) => [t.id, t.location]));
    for (const r of result.rows as any[]) r.current_location = currentLocationOf(r, (id) => teamLocations.get(id));
  }
  // Their primary MT5 login (the user, 2026-10-15: an MT5 column) — the primary one, else their first; one query.
  if (result.rows.length) {
    const accounts = (await col("mt5_accounts").find({ student_id: { $in: result.rows.map((r: any) => String(r.id)) } },
      { projection: { student_id: 1, mt5_login: 1, is_primary: 1, created_date: 1 } }).sort({ created_date: 1 }).toArray()) as any[];
    const best = new Map<string, any>();
    for (const a of accounts) { const k = String(a.student_id), had = best.get(k); if (!had || (a.is_primary === true && had.is_primary !== true)) best.set(k, a); }
    const count = new Map<string, number>();
    for (const a of accounts) count.set(String(a.student_id), (count.get(String(a.student_id)) ?? 0) + 1);
    for (const r of result.rows as any[]) { const a = best.get(String(r.id)); r.mt5_primary = a ? String(a.mt5_login ?? "") : ""; r.mt5_count = count.get(String(r.id)) ?? 0; }
  }
  // Their bonuses not decided yet, and where they wait — one query for the whole page.
  const bonuses = await bonusPendingOf(result.rows.map((r: any) => String(r.id)));
  for (const r of result.rows as any[]) r.bonus_pending = bonuses.get(String(r.id)) ?? null;

  const counts: Record<string, number> = {
    new_for_me: await col("students").countDocuments(and(scope, IS_STUDENT, { new_for_id: user.id, primary_mentor_id: user.id })),
  };
  if (tabs.includes("co_managed")) counts.co_managed = await col("students").countDocuments(and(scope, coMentorIs(user.id)));
  if (tabs.includes("admin_co_managed")) counts.admin_co_managed = await col("students").countDocuments(and(scope, hasCoMentors));

  const followup = takesFilters && FOLLOWUP_FILTERS.has(body?.filters?.followup) ? body.filters.followup : undefined;
  const bonus = takesFilters && BONUS_FILTERS.includes(body?.filters?.bonus) ? String(body.filters.bonus) : undefined;
  return json({ tab, tabs, ...result, counts, ...(followup ? { followup_filter: followup } : {}), ...(bonus ? { bonus_filter: bonus } : {}) });
}

/*
 * POST /api/functions/getStudentFacets { tab, filters, fields } (2026-12-07) — for the column filters: how many students
 * have each value of a field, under every other filter but that field's own (as a spreadsheet's filter lists do).
 * fields: any of mentor, team, language, priority, meetingStage, enrolment, touch, missing, mt5.
 * → { facets: { [field]: [{ key, name, count }] } }
 */
const FACET_FIELDS: Record<string, { path: string; none?: string; name?: (k: string) => string }> = {
  mentor: { path: "$primary_mentor_name", none: "" },
  team: { path: "$team_id", none: "none" },
  language: { path: "$language", none: "none" },
  priority: { path: "$priority", none: "normal" },
  meetingStage: { path: "$meeting_stage", none: "none" },
  enrolment: { path: "$enrolment_status", none: "none" },
};
export async function getStudentFacets(req: Request, user: AuthUser): Promise<Response> {
  if (!userCanListEntity(user, "Student")) return forbidden();
  const body: any = await req.json().catch(() => ({}));
  const tabs = await tabsFor(user);
  const tab = (str(body?.tab, 30) || tabs[0]) as Tab;
  if (!tabs.includes(tab)) return error("That list isn't open to you", 403);
  if (tab === "co_managed" || tab === "admin_co_managed") return json({ facets: {} });
  const scope = await buildScopeFilter(user, "Student");
  const wanted = many(body?.fields, 20).filter((k) => k in FACET_FIELDS || k === "touch" || k === "missing" || k === "mt5");
  const facets: Record<string, { key: string; name: string; count: number }[]> = {};
  const teamNames = new Map((await loadTeams()).teams.map((t) => [t.id, t.name]));
  for (const field of wanted) {
    // Every other filter applies; this field's own does not.
    const query = and(scope, IS_STUDENT, await tabFilter(user, tab), ...(await filters(user, tab, { ...(body?.filters ?? {}), [field]: undefined })));
    if (field === "touch") {
      const [nothing, all] = await Promise.all([col("students").countDocuments(and(query, NOTHING_DONE)), col("students").countDocuments(query)]);
      facets.touch = [{ key: "untouched", name: "Nothing done", count: nothing }, { key: "touched", name: "Something done", count: all - nothing }];
      continue;
    }
    if (field === "mt5") {
      const [has, all] = await Promise.all([col("students").countDocuments(and(query, await mt5Filter("has"))), col("students").countDocuments(query)]);
      facets.mt5 = [{ key: "none", name: "No MT5", count: all - has }, { key: "has", name: "Has MT5", count: has }];
      continue;
    }
    if (field === "missing") {
      const [call, whatsapp, klass, meeting] = await Promise.all((["call", "whatsapp", "class", "meeting"] as const).map((m) => col("students").countDocuments(and(query, MISSING[m]))));
      facets.missing = [{ key: "call", name: "No call yet", count: call }, { key: "whatsapp", name: "No WhatsApp yet", count: whatsapp },
        { key: "class", name: "No class yet", count: klass }, { key: "meeting", name: "No meeting yet", count: meeting }];
      continue;
    }
    const def = FACET_FIELDS[field]!;
    const rows = (await col("students").aggregate([{ $match: query }, { $group: { _id: def.path, count: { $sum: 1 } } }, { $sort: { count: -1 } }, { $limit: 300 }]).toArray()) as any[];
    const merged = new Map<string, number>();
    for (const r of rows) {
      let k = r._id == null || r._id === "" ? def.none ?? "" : String(r._id);
      if (field === "priority" && !PRIORITIES.includes(k)) k = "normal";
      if (field === "language" && !(LANGUAGES as readonly string[]).includes(k)) k = "none";
      if (field === "meetingStage" && !(MEETING_STAGES as readonly string[]).includes(k)) k = "none";
      merged.set(k, (merged.get(k) ?? 0) + r.count);
    }
    facets[field] = [...merged.entries()].filter(([k]) => k !== "" || field !== "mentor")
      .map(([key, count]) => ({ key, name: field === "team" ? (key === "none" ? "No team" : teamNames.get(key) ?? key) : key, count }))
      .sort((a, b) => b.count - a.count);
  }
  return json({ facets });
}

/**
 * POST /api/functions/getStudentBonusPending { studentId }
 * → { bonus_pending: { count, total_usd, stage, with_finance, waiting_broker, since } | null } — the student page's
 * "Bonus pending" (students/bonusPending.ts), for somebody who may see the student: the same test as opening them.
 */
export async function getStudentBonusPending(req: Request, user: AuthUser): Promise<Response> {
  const body: any = await req.json().catch(() => ({}));
  const oid = toObjectId(str(body?.studentId, 40));
  if (!oid) return error("studentId is required", 400);
  const s: any = await col("students").findOne({ _id: oid });
  if (!s) return notFound("No such student");
  if (!(await userCanReadDoc(user, "Student", s))) return forbidden();
  return json({ bonus_pending: (await bonusPendingOf([String(s._id)])).get(String(s._id)) ?? null });
}

/**
 * POST /api/functions/getStudentListOptions
 * → { courses, products, mentors } — the choices in the page's filters, from the students they may see.
 */
export async function getStudentListOptions(_req: Request, user: AuthUser): Promise<Response> {
  if (!userCanListEntity(user, "Student")) return forbidden();
  const scope = await buildScopeFilter(user, "Student");
  const visible = scope ?? {};
  const [lms, fees, tags, mentors] = await Promise.all([
    col("students").distinct("lms_course", visible),
    col("students").distinct("course_fees.course", visible),
    col("students").distinct("tags", visible),
    col("students").distinct("primary_mentor_name", visible),
  ]);
  const courses = new Map<string, string>();
  const closed = tags.filter((t): t is string => typeof t === "string" && t.startsWith(CLOSED_PREFIX)).map((t) => t.slice(CLOSED_PREFIX.length));
  for (const raw of [...lms, ...closed, ...fees]) {
    const c = courseLabel(raw);
    if (c && !courses.has(c.toLowerCase())) courses.set(c.toLowerCase(), c);
  }
  const deposits: Record<string, any> = { type: "DEPOSIT", status: "APPROVED", student_id: { $nin: [null, ""] } };
  if (scope) deposits.student_id = { $in: (await col("students").distinct("_id", scope)).map(String) };
  const products = new Set((await col("funding_transactions").distinct("tags", deposits)).map((t) => String(t ?? "").trim()).filter(Boolean));
  return json({
    courses: [...courses.values()].sort(),
    products: [...products].sort(),
    mentors: mentors.filter(Boolean).map(String).sort(),
  });
}

/**
 * POST /api/functions/findStudentByEmail { email }
 * The student with this email among those the person may see (any letter case), or null — the check before adding one.
 */
export async function findStudentByEmail(req: Request, user: AuthUser): Promise<Response> {
  if (!userCanListEntity(user, "Student")) return forbidden();
  const body: any = await req.json().catch(() => ({}));
  const email = String(body?.email ?? "").slice(0, 200);
  if (!email.trim()) return json({ student: null });
  const scope = await buildScopeFilter(user, "Student");
  const doc: any = await col("students").findOne(
    and(scope, { email: { $regex: `^${escapeRe(email)}$`, $options: "i" } }),
    { projection: { full_name: 1, student_code: 1, primary_mentor_id: 1, common_cs: 1 } },
  );
  return json({ student: doc ? { id: String(doc._id), full_name: doc.full_name ?? "", student_code: doc.student_code ?? "", primary_mentor_id: doc.primary_mentor_id ?? "", common_cs: doc.common_cs ?? [] } : null });
}

/** The "MM-DD" days a Birthday filter covers — Dubai days, across a year end too; null when it can't tell. */
export function birthdayDays(kind: string, fromDay: string, toDay: string): string[] | null {
  const today = new Date(Date.now() + 4 * 3_600_000);
  const day = (d: Date) => d.toISOString().slice(0, 10);
  let a = day(today), b = a;
  if (kind === "week") {
    const wd = (today.getUTCDay() + 6) % 7;                       // Monday first
    a = day(new Date(today.getTime() - wd * 86_400_000));
    b = day(new Date(today.getTime() + (6 - wd) * 86_400_000));
  } else if (kind === "month") {
    a = `${day(today).slice(0, 8)}01`;
    b = day(new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() + 1, 0)));
  } else if (kind === "range") {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(fromDay) || !/^\d{4}-\d{2}-\d{2}$/.test(toDay)) return null;
    [a, b] = fromDay <= toDay ? [fromDay, toDay] : [toDay, fromDay];
  }
  const out = new Set<string>();
  for (let t = Date.parse(`${a}T00:00:00Z`), end = Date.parse(`${b}T00:00:00Z`), n = 0; t <= end && n < 366; t += 86_400_000, n++) {
    out.add(new Date(t).toISOString().slice(5, 10));
  }
  return [...out];
}
