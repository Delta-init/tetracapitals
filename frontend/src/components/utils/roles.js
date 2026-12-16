// Single source of truth for role tiers across the frontend.
//
// The app was originally written for a fixed set of built-in roles, with those
// names hardcoded into every access-control check. Roles created at runtime via
// Role Management (e.g. "cs_manager") aren't in those lists, so they fell
// through every gate and got no access.
//
// The rule here mirrors the BACKEND authorization (see backend/src/entities/
// crud.ts): any role that isn't a known built-in is treated as STAFF / mentor
// tier — it can use the app the way a mentor does (own students, own funding,
// raise tickets), while admin-only capabilities stay restricted to built-in
// admin roles. Row-level visibility is further narrowed by the role's
// data_scope (see getScope below and backend/src/lib/scope.ts).

export const BUILTIN_ADMIN_ROLES = [
  'super_admin', 'admin', 'broker_admin', 'academic_head',
  'academic_admin', 'admin_supervisor', 'finance_admin',
];

export const BUILTIN_MENTOR_ROLES = [
  'chief_mentor', 'junior_mentor', 'senior_mentor', 'subjunior_mentor', 'assistance',
];

// Every role name the codebase historically knew about.
export const BUILTIN_ROLES = [...BUILTIN_ADMIN_ROLES, ...BUILTIN_MENTOR_ROLES, 'draw_admin', 'broker_mt5_desk'];

// Broker Admin + MT5 Desk (2026-12-16): signs in as a broker admin (the API sends app_role 'broker_admin') and keeps
// the stored role on `role_key` — the pages it sees and the MT5 Desk side go by that (backend lib/roles.ts).
export const BROKER_MT5_DESK = 'broker_mt5_desk';
/** The role whose pages a person sees: the stored one when it acts as another. */
export const pageRoleOf = (user) => user?.role_key || user?.app_role;

// Display names for the built-in roles, in the order Role Management lists them.
export const BUILTIN_ROLE_NAMES = {
  super_admin: 'Super Admin',
  admin: 'Admin',
  broker_admin: 'Broker Admin',
  academic_head: 'Academic Head',
  academic_admin: 'Academic Admin',
  admin_supervisor: 'Admin Supervisor',
  finance_admin: 'Finance Admin',
  chief_mentor: 'Chief Mentor',
  senior_mentor: 'Senior Mentor',
  junior_mentor: 'Junior Mentor',
  subjunior_mentor: 'Sub Junior Mentor',
  assistance: 'Assistance',
  draw_admin: 'Draw Admin',
  broker_mt5_desk: 'Broker Admin + MT5 Desk',
};

export const isBuiltinRole = (role) => BUILTIN_ROLES.includes(role);

export const isAdminRole = (role) => BUILTIN_ADMIN_ROLES.includes(role);

// A custom role (not built-in) is treated as mentor/staff tier, alongside the
// built-in mentor roles. This is what lets Role-Management roles work.
export const isCustomRole = (role) => !!role && !isBuiltinRole(role);

export const isMentorRole = (role) =>
  BUILTIN_MENTOR_ROLES.includes(role) || isCustomRole(role);

// Alias reading more naturally at some call sites.
export const isStaffTier = isMentorRole;

// Chief Mentor has everything a Senior Mentor has (plus leading a team), so
// capability checks that used to say "senior_mentor" use this instead.
export const SENIOR_TIER_ROLES = ['chief_mentor', 'senior_mentor'];
export const isSeniorTier = (role) => SENIOR_TIER_ROLES.includes(role);

// ── Visibility (data scope) ────────────────────────────────────────────────
// "own" = their own records, "downline" = their team (everyone under them via
// Up Head), "all" = the whole system, "closed" = the students they closed in a
// sales CRM, to read (the Sales role — custom roles only; see readsClosedOnly).
// Mirrors backend/src/lib/scope.ts.
export const SCOPE_LABELS = { own: 'Own students', downline: 'Team students', all: 'Full system', closed: 'Students they closed' };

export const DEFAULT_SCOPES = {
  chief_mentor: 'downline',
  // Their whole team, as the server has had it since 2026-10-20 (lib/scope.ts TEAM_WIDE_MENTORS) — 'own' here hid the
  // Team Students tab from them (2026-11-07).
  senior_mentor: 'downline',
  junior_mentor: 'downline',
  subjunior_mentor: 'downline',
};

/**
 * The visibility that applies to `user`: the backend sends `data_scope` on
 * /api/auth/me (Role Management setting or built-in default). Returns null for
 * roles with no setting, meaning "keep the legacy per-role rules".
 */
export const getScope = (user) => {
  if (!user) return null;
  if (isAdminRole(user.app_role)) return 'all';
  const s = user.data_scope;
  if (s === 'own' || s === 'downline' || s === 'all') return s;
  return DEFAULT_SCOPES[user.app_role] ?? null;
};

/**
 * The Sales role: the students they closed in a sales CRM, to read — the server sends no others and takes no
 * changes from them (backend/src/students/closedBy.ts). Kept out of getScope: the pages that follow it are not theirs.
 */
export const readsClosedOnly = (user) => !!user && isCustomRole(user.app_role) && user.data_scope === 'closed';

/** Ids of `userId` and everyone below them in the Up Head tree. */
/** Mentors whose team is everyone on it (backend lib/scope TEAM_WIDE_MENTORS, 2026-10-20). */
export const TEAM_WIDE_MENTORS = ['senior_mentor', 'junior_mentor', 'subjunior_mentor'];

/** Mentors who read every Forex student — every student in the portal — under All Students, and open any student's
 *  page (the user, 2026-11-10: "every forex student can see by the mentors"). Outside their own and their team's it is
 *  view only (backend lib/scope FOREX_READERS). */
export const FOREX_READERS = ['chief_mentor', 'senior_mentor', 'junior_mentor', 'subjunior_mentor'];
/** Who a view-only page acts as: a role that changes nothing — no admin, no Chief, no CS Manager — so every control
 *  keyed on the role shows what is there and offers no change. */
export const viewOnlyActor = (user) => (user ? { ...user, app_role: 'view_only' } : user);

export const downlineIds = (userId, users = []) => {
  // A senior / junior / sub-junior mentor: their whole team, as the Teams page groups it.
  const me = users.find(u => u.id === userId);
  if (me && TEAM_WIDE_MENTORS.includes(me.app_role)) {
    const byId = {};
    for (const u of users) byId[u.id] = u;
    const rootOf = (u) => {
      let cur = u; const seen = new Set();
      while (cur && cur.app_role !== 'chief_mentor' && cur.up_head_id && !seen.has(cur.id)) {
        seen.add(cur.id);
        const up = byId[cur.up_head_id];
        if (!up || !isMentorRole(up.app_role)) break;
        cur = up;
      }
      return cur?.id;
    };
    const root = rootOf(me);
    return new Set([userId, ...users.filter(u => isMentorRole(u.app_role) && rootOf(u) === root).map(u => u.id)]);
  }
  const childrenOf = {};
  for (const u of users) {
    if (u.up_head_id) (childrenOf[u.up_head_id] = childrenOf[u.up_head_id] || []).push(u.id);
  }
  const out = new Set([userId]);
  const queue = [userId];
  while (queue.length) {
    for (const c of childrenOf[queue.shift()] || []) {
      if (!out.has(c)) { out.add(c); queue.push(c); }
    }
  }
  return out;
};
