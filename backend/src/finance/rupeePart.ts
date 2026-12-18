/* ────────────────────────────────────────────────────────────────────────────
   The part of a request that was paid in rupees (the user, 2026-12-04: "the CS INR payment commission will be INR
   also"). Commission on that part is counted in rupees — the level's % of the rupees paid — and paid in rupees,
   whoever earns it; the rest stays in dollars as before.

   A payment is in rupees when it was typed in INR, or its method is one that only takes rupees (INR TRANSFER,
   Razorpay) whatever it was typed in — then its rupees are its amount turned back at the rate kept on the request.
   A request paid partly in rupees: each part by what it came to in dollars, so the two parts add up to the whole.
──────────────────────────────────────────────────────────────────────────── */

const AED_PER_USD = 3.67;
const FIXED_USD_PER_INR = 0.01;
const cents = (n: number) => Math.round(n * 100) / 100;
const RUPEE_METHOD = /^\s*(inr\s*transfer|razorpay)\s*$/i;

const usdPerInrOf = (tx: any): number => (Number(tx?.fx_rate_usd_per_inr) > 0 ? Number(tx.fx_rate_usd_per_inr) : FIXED_USD_PER_INR);
const usdOf = (amount: number, currency: string, tx: any): number =>
  currency === "INR" ? amount * usdPerInrOf(tx) : currency === "AED" ? amount / AED_PER_USD : amount;

export interface RupeePart {
  /** 0…1: how much of the request, by its dollar worth, was paid in rupees. */
  share: number;
  /** The rupees paid. */
  rupees: number;
}

export function rupeePartOf(tx: any): RupeePart {
  const whole = String(tx?.amount_currency ?? "").toUpperCase();
  const rows: any[] = Array.isArray(tx?.payments) ? tx.payments.filter((p: any) => Number(p?.amount) > 0) : [];
  if (!rows.length) {
    const typed = Number(tx?.amount_original) || 0;
    if (whole === "INR" && typed > 0) return { share: 1, rupees: cents(typed) };
    if (RUPEE_METHOD.test(String(tx?.payment_method ?? "")) && Number(tx?.amount_usd) > 0) return { share: 1, rupees: cents(Number(tx.amount_usd) / usdPerInrOf(tx)) };
    return { share: 0, rupees: 0 };
  }
  let totalUsd = 0, rupeeUsd = 0, rupees = 0;
  for (const p of rows) {
    const currency = String(p.currency || whole || "USD").toUpperCase();
    const amount = Number(p.amount) || 0;
    const usd = usdOf(amount, currency, tx);
    totalUsd += usd;
    if (currency === "INR") { rupeeUsd += usd; rupees += amount; }
    else if (RUPEE_METHOD.test(String(p.method ?? ""))) { rupeeUsd += usd; rupees += usd / usdPerInrOf(tx); }
  }
  if (!(totalUsd > 0) || !(rupeeUsd > 0)) return { share: 0, rupees: 0 };
  return { share: Math.min(1, rupeeUsd / totalUsd), rupees: cents(rupees) };
}

/**
 * A credit's rupee fields, for its base and % — none when nothing was paid in rupees. `baseUsd` is what the credit is
 * on (capped for a deposit, negative for a withdrawal) and `fullUsd` the request's whole amount: the rupees count in the
 * same proportion.
 */
export function rupeeFields(part: RupeePart, baseUsd: number, fullUsd: number, pct: number): Record<string, number> {
  if (!(part.share > 0)) return {};
  const ratio = fullUsd ? baseUsd / fullUsd : 0;
  const baseInr = cents(part.rupees * ratio);
  return {
    inr_share: part.share,
    base_inr: baseInr,
    commission_inr: cents(baseInr * (pct / 100)),
    // The dollars of this credit that the rupees stand for: finance pays the rest in its own currency.
    commission_inr_usd: baseUsd * (pct / 100) * part.share,
  };
}

/** What several credits' rupee parts come to (a pool member's own accruals). */
export function rupeeSum(credits: any[]): { commission_inr?: number; commission_inr_usd?: number } {
  const inr = credits.reduce((t, c) => t + (Number(c.commission_inr) || 0), 0);
  const usd = credits.reduce((t, c) => t + (Number(c.commission_inr_usd) || 0), 0);
  return inr || usd ? { commission_inr: cents(inr), commission_inr_usd: usd } : {};
}
