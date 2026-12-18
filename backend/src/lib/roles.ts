/**
 * Single source of truth for role TIERS on the backend.
 *
 * Mirrors frontend/src/components/utils/roles.js. Roles created at runtime via
 * Role Management (e.g. "cs_manager") are not part of the built-in Role union
 * the registry policies are written in terms of. The rule: any role that is not
 * a known built-in is treated as STAFF / mentor tier — it can use the app like a
 * mentor (own students / funding / commissions), while admin-only capabilities
 * stay restricted to built-in admin roles. Row-level visibility is further
 * narrowed by the role's data_scope (see scope.ts).
 */

export const BUILTIN_ADMIN_ROLES = [
  "super_admin", "admin", "broker_admin", "academic_head",
  "academic_admin", "admin_supervisor", "finance_admin",
] as const;

export const BUILTIN_MENTOR_ROLES = [
  "chief_mentor", "junior_mentor", "senior_mentor", "subjunior_mentor", "assistance",
] as const;

export const BUILTIN_ROLES = [
  ...BUILTIN_ADMIN_ROLES, ...BUILTIN_MENTOR_ROLES, "draw_admin", "broker_mt5_desk",
] as const;

/**
 * Broker Admin + MT5 Desk (the user, 2026-12-16): one person who is a broker admin and on the MT5 Desk. Stored as
 * `broker_mt5_desk`; when they sign in they are a broker admin to every check (auth/middleware.ts accessRoleOf), with
 * `role_key` keeping the stored role — the MT5 Desk side reads that (students/mt5Calls.ts isMt5Desk).
 */
export const BROKER_MT5_DESK = "broker_mt5_desk";
/** Stored roles that are another role to every check: the stored role → the one it acts as. */
export const ACTS_AS: Record<string, string> = { [BROKER_MT5_DESK]: "broker_admin" };
/** Stored roles that count as a broker admin — for finding broker admins in the database. */
export const BROKER_ADMIN_ROLES = ["broker_admin", BROKER_MT5_DESK];
/** A stored role as the role it acts as. */
export const accessRoleOf = (role: unknown): string => ACTS_AS[String(role ?? "")] ?? String(role ?? "");

export function isBuiltinRole(role: string): boolean {
  return (BUILTIN_ROLES as readonly string[]).includes(role);
}

export function isAdminRole(role: string): boolean {
  return (BUILTIN_ADMIN_ROLES as readonly string[]).includes(role);
}

/** A role created via Role Management (not one of the built-ins). */
export function isCustomRole(role: string): boolean {
  return !!role && !isBuiltinRole(role);
}

/** Built-in mentor roles PLUS any custom role — the "staff" tier. */
export function isMentorRole(role: string): boolean {
  return (BUILTIN_MENTOR_ROLES as readonly string[]).includes(role) || isCustomRole(role);
}

/** A CS — or a CS Manager, who can do everything a CS can (the user, 2026-10-16): link and message from their own
 *  WhatsApp, send the onboarding and support messages, ask for payment links, and get a CS's alerts for their students. */
export const isCsLike = (role: unknown): boolean => role === "cs" || role === "cs_manager";

/**
 * Who links their own WhatsApp and sends from it (the user, 2026-12-18): a CS and a CS Manager, and now the MT5 Desk
 * and a broker admin (Broker Admin + MT5 Desk signs in as a broker admin, so it is in too). Stored roles, for finding
 * these people in the users collection.
 */
export const WHATSAPP_ROLES = ["cs", "cs_manager", "mt5_desk", "broker_admin", BROKER_MT5_DESK];
export const canUseWhatsApp = (role: unknown): boolean => WHATSAPP_ROLES.includes(String(role ?? ""));
