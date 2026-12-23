import { jwtVerify } from "jose";
import { col } from "../db";
import { serialize, toObjectId } from "../lib/id";
import { error, json } from "../lib/response";
import { signJwt } from "../auth/jwt";
import { DEMO_ADMIN } from "./people";
import { plainPath } from "./inside";

/*
 * Signing in to the demo (demo/inside.ts) — used in the demo's own process only. Every visitor is the same made-up
 * Super Admin: they may add, change and delete as one, and it is all thrown away when the demo closes. What they may
 * not do is lock the next visitor out: that account, its password and its role stay as they are.
 */
const spent = new Map<string, number>();
const adminId = toObjectId(DEMO_ADMIN.id)!;

/** Root's pass for one opening → a normal session as the demo's Super Admin. */
export async function demoSignIn(pass: string): Promise<Response> {
  const no = () => error("This demo link has expired or was already used. Open the demo from Root again.", 401);
  let jti = "";
  try {
    const { payload } = await jwtVerify(pass, new TextEncoder().encode(process.env.DEMO_LAUNCH_KEY || crypto.randomUUID()), { algorithms: ["HS256"], audience: "portal-demo" });
    jti = payload.jti ?? "";
  } catch { return no(); }
  for (const [k, at] of spent) if (Date.now() - at > 600_000) spent.delete(k);
  if (!jti || spent.has(jti)) return no();
  spent.set(jti, Date.now());
  const doc = await col("users").findOne({ _id: adminId }, { projection: { password_hash: 0 } });
  if (!doc) return no();
  const user = serialize(doc) as any;
  return json({ token: await signJwt({ sub: user.id, email: user.email, app_role: user.app_role, full_name: user.full_name }), user });
}

const KEPT = new RegExp(`^/api/(entities/User/${DEMO_ADMIN.id}|auth/change-password|functions/wipeData)(/|$)`, "i");
/** Where an account is changed by naming it in what is sent. */
const NAMES_IT = /^\/api\/functions\/\w*(user|password)\w*$/i;

/** Every request to the demo: as the app answers it, with the demo's own account kept as it is. */
export async function demoRoute(req: Request, route: (r: Request) => Promise<Response>): Promise<Response> {
  if (["GET", "HEAD", "OPTIONS"].includes(req.method)) return route(req);
  const path = plainPath(new URL(req.url).pathname);
  if (KEPT.test(path) || (NAMES_IT.test(path) && (await req.clone().text()).toLowerCase().includes(DEMO_ADMIN.id))) {
    return error("The demo's own account and its data stay, so the next visitor can sign in. Everything else can be changed.", 403);
  }
  const before = await col("users").findOne({ _id: adminId });
  const res = await route(req);
  // Whatever way round it was changed, it is put back before anybody is answered.
  const after = await col("users").findOne({ _id: adminId });
  if (before && JSON.stringify(before) !== JSON.stringify(after)) await col("users").replaceOne({ _id: adminId }, before, { upsert: true });
  return res;
}
