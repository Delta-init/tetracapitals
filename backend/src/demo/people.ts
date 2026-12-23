/*
 * The made-up people of the demo (demo/inside.ts), known to its database (seed.ts) and to its stand-in LMS (lms.ts).
 * Nobody here exists: names are put together from short lists, phones are a digit too long to be anybody's, and every
 * address is on a domain kept for examples. Ids are fixed, so a sign-in still works after the demo is built again.
 */
export const DEMO_ADMIN = { id: "6a0000000000000000000a01", name: "Demo Admin", email: "demo.admin@cs-demo.example" };

export const DAY = 86_400_000, MIN = 60_000;
/** A fixed id: a kind (two hex digits) and a number. */
export const idOf = (kind: string, n: number): string => `6a${kind}${"0".repeat(16)}${n.toString(16).padStart(4, "0")}`;
/** The Dubai day `ago` days back (minus: ahead), and a time on it. */
export const dayOf = (ago = 0): string => new Date(Date.now() + 4 * 3600_000 - ago * DAY).toISOString().slice(0, 10);
export const at = (ago: number, hour: number, minute = 0): string =>
  new Date(Date.parse(`${dayOf(ago)}T00:00:00+04:00`) + (hour * 60 + minute) * MIN).toISOString();

/** A small repeatable random source: the same seed, the same demo. */
export function rng(seed: number) {
  let s = seed >>> 0;
  const next = () => { s = (s + 0x6d2b79f5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  return { next, int: (a: number, b: number) => a + Math.floor(next() * (b - a + 1)), pick: <T>(xs: readonly T[]): T => xs[Math.floor(next() * xs.length)]!, chance: (p: number) => next() < p };
}

const mail = (name: string) => `${name.toLowerCase().replace(/[^a-z]+/g, ".")}@cs-demo.example`;

export interface Staff { id: string; name: string; email: string; role: string; head: number | null; team: string; location: "dubai" | "bangalore" }
export const TEAMS = [
  { name: "Falcon Desk", location: "dubai" }, { name: "Harbour Desk", location: "dubai" }, { name: "Garden Desk", location: "bangalore" },
] as const;
/** Each team: a Chief, a Senior, two Juniors and its CSs; then the people over every team. */
const TEAM_PEOPLE = [
  ["Nadia Farouk", "Rohan Aziz", "Lina Verma", "Karim Bose", "Maya Haddad", "Omar Pillai", "Sara Kapoor", "Yusuf Nair"],
  ["Tariq Menon", "Anika Saleh", "Zayd Rao", "Isha Karim", "Hana Shetty", "Adil Iyer", "Meera Nasser", "Farid Joshi"],
  ["Kavya Rahman", "Dev Habib", "Priya Mansour", "Arjun Saleh", "Tara Bose", "Kiran Aziz", "Neha Farouk", "Vikram Haddad"],
];
const TEAM_ROLES = ["chief_mentor", "senior_mentor", "junior_mentor", "junior_mentor", "cs", "cs", "cs", "cs"];
export const STAFF: Staff[] = TEAM_PEOPLE.flatMap((names, t) => names.map((name, i) => ({
  id: idOf("01", t * 10 + i + 1), name, email: mail(name), role: TEAM_ROLES[i]!, head: i === 0 ? null : t * 8, team: TEAMS[t]!.name, location: TEAMS[t]!.location,
})));
export const OFFICE = ([
  ["Rania Kapoor", "cs_manager"], ["Samir Shetty", "cs_manager"], ["Leila Joshi", "finance_admin"], ["Bilal Verma", "broker_admin"], ["Dina Rao", "academic_head"],
  ["Hassan Iyer", "mt5_desk"], ["Noor Pillai", "mt5_desk"], ["Aarav Mansour", "broker_mt5_desk"], ["Salma Nair", "admin"], ["Rayan Menon", "sales"],
] as const).map(([name, role], i) => ({ id: idOf("02", i + 1), name, email: mail(name), role }));
export const MENTORS = STAFF.filter((s) => s.role !== "cs");
export const CSES = STAFF.filter((s) => s.role === "cs");

const FIRST = ["Aarav", "Maya", "Omar", "Lina", "Rohan", "Sara", "Yusuf", "Nadia", "Kiran", "Tara", "Hassan", "Priya", "Adil", "Meera", "Zayd", "Anika", "Farid", "Isha", "Sami", "Diya", "Ravi", "Hala", "Imran", "Leena"];
const LAST = ["Verma", "Haddad", "Menon", "Rahman", "Kapoor", "Nasser", "Pillai", "Aziz", "Shetty", "Farouk", "Iyer", "Saleh", "Bose", "Karim", "Nair", "Habib", "Rao", "Mansour", "Joshi"];
/** The invented courses: the price list's codes with names and prices of our own, and what the LMS calls them. */
export const COURSES: { code: string; name: string; fullAed: number; planAed: number | null; flatBonusUsd?: number; deducts: string[]; oneTime?: boolean }[] = [
  { code: "MBT", name: "Starter Course", fullAed: 1_500, planAed: null, flatBonusUsd: 200, deducts: [], oneTime: true },
  { code: "DWT", name: "Chart Reading", fullAed: 2_400, planAed: null, flatBonusUsd: 200, deducts: [], oneTime: true },
  { code: "MSNR", name: "Market Structure", fullAed: 7_200, planAed: 8_000, deducts: [] },
  { code: "DSLP_OFFER", name: "Trading Foundations", fullAed: 12_800, planAed: 14_000, deducts: ["DWT"] },
  { code: "DSLP_PRO", name: "Professional Programme", fullAed: 18_400, planAed: 20_000, deducts: ["DWT", "MSNR", "DSLP_OFFER"] },
  { code: "DQMP", name: "Mentorship Programme", fullAed: 29_600, planAed: 32_000, deducts: ["DSLP_PRO"] },
];
export const MODULES = ["Welcome", "Reading a chart", "Trends", "Support and resistance", "Risk", "Your plan", "Journalling", "Live practice"];
const PLACES = [["United Arab Emirates", "Dubai", "+97150"], ["United Arab Emirates", "Sharjah", "+97150"], ["Saudi Arabia", "Riyadh", "+96650"], ["Qatar", "Doha", "+97433"], ["India", "Bangalore", "+91900"], ["India", "Kochi", "+91900"]];

export interface DemoStudent {
  n: number; id: string; name: string; email: string; phone: string; country: string; city: string; code: string; cs: Staff; mentor: Staff; joined: number;
  /** On the LMS; what they bought (COURSES), and how far they are. */
  lms: boolean; course: number; progress: number;
}
export const STUDENTS: DemoStudent[] = (() => {
  const r = rng(41);
  return Array.from({ length: 132 }, (_, i) => {
    const name = `${FIRST[(i * 7) % FIRST.length]} ${LAST[(i * 5 + Math.floor(i / 24)) % LAST.length]}`, cs = CSES[i % CSES.length]!;
    const place = PLACES[cs.location === "bangalore" ? 4 + (i % 2) : i % 4]!;
    // The newest first: the first dozen came this week, the rest over a hundred days.
    const joined = i < 12 ? Math.floor(i / 2) : 6 + Math.floor((i - 12) * 0.8);
    const team = STAFF.filter((s) => s.team === cs.team && s.role !== "cs");
    return {
      n: i, id: idOf("03", i + 1), name, email: `${name.toLowerCase().replace(" ", ".")}.${i + 1}@student-demo.example`, phone: `${place[2]}${String(10_000_000 + i * 137).slice(0, 8)}`,
      country: place[0]!, city: place[1]!, code: `STU-${String(9000 - i)}`, cs, mentor: team[i % team.length]!, joined, lms: i % 9 !== 4, course: [0, 1, 2, 2, 3, 3, 4, 5][i % 8]!, progress: r.int(5, 95),
    };
  });
})();
