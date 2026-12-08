import { useEffect, useState } from 'react';
import { apiBlob, base44 } from '@/api/base44Client';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Eye, Loader2, Paperclip, Plus, Upload, X } from 'lucide-react';

/* ────────────────────────────────────────────────────────────────────────────
   Several payments on one request (the user, 2026-10-06), as the sales CRM takes
   them at a close: a student may pay part by card and part in cash, and each
   payment has its own method, amount and receipt. Together they are the
   request's amount, in its one currency.

   A request keeps the list (`payments`: method, amount, currency, collected_on —
   the day the money was collected (the user, 2026-10-07) — receipt_url,
   receipt_name) — and the first payment's method and receipt in payment_method
   and screenshot_url, for whatever reads only one: the filters, the reports, the
   server's bonus check and Delta Finance (which gets every payment in the notes,
   backend/src/finance/funding.ts). A request from before has no list: its one
   method and receipt are its payment, and no collected date.
──────────────────────────────────────────────────────────────────────────── */

/** How money came in: the portal's own, Pay by link (the student paid a payment link), and the sales CRMs' — the user,
 *  2026-10-06. POS (the card machine, beside CARD PAYMENT) and Razorpay (rupees, beside INR TRANSFER) added, and
 *  'Other' no longer picked for a new payment — the owner, 2026-11-13. Tamara KSA (Tamara's Saudi account, beside
 *  Tamara) — 2026-11-17. */
export const SALES_CRM_METHODS = ['Cash', 'Bank Transfer', 'Cheque', 'Card', 'Easebuzz EMI', 'Tabby', 'Tabby DGO', 'Tamara', 'Tamara KSA', 'Miles Wallet', 'BillExPro'];
export const DEPOSIT_METHODS = ['AED TRANSFER', 'UPI', 'CARD PAYMENT', 'POS', 'USDT', 'INR TRANSFER', 'Razorpay', 'Cash deposit', 'Pay by link', ...SALES_CRM_METHODS];
/** The same, for a request already saved (processing it): older ones say 'Other', and must go on showing it. */
export const SAVED_DEPOSIT_METHODS = [...DEPOSIT_METHODS, 'Other'];
export const MAX_PAYMENTS = 10;

// A row's own id — random, not a counter, so no two rows ever share one (a counter restarts when the module reloads).
const rowId = () => `payment-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
/** Today on this computer, as a date box has it: 2026-10-07. */
const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
// Collected today, unless they change it.
export const newPayment = (over = {}) => ({ id: rowId(), method: '', amount: '', collected_on: today(), receipt_url: '', receipt_name: '', ...over });
const amountOf = (p) => Math.max(0, Number(p?.amount) || 0);
export const paymentsTotal = (rows) => Math.round(rows.reduce((s, p) => s + amountOf(p), 0) * 100) / 100;
/** 2026-10-05 as that day (midnight UTC), or null — not a date, or one that isn't a day (2026-13-45). */
const dayOf = (s) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s || '')) return null;
  const [y, m, d] = s.split('-').map(Number);
  const at = new Date(Date.UTC(y, m - 1, d));
  return at.toISOString().slice(0, 10) === s ? at : null;
};

/** What the rows still need, the first thing first — '' once every payment has its method, amount, collected date and
 *  receipt. */
export function paymentsMissing(rows) {
  const one = rows.length === 1;
  for (const [i, p] of rows.entries()) {
    const its = one ? 'the' : `payment ${i + 1}'s`;
    if (p.uploading) return `Wait for ${its} receipt to finish uploading`;
    if (!p.method) return `Select ${one ? 'the payment' : its} method`;
    if (!(amountOf(p) > 0)) return `Enter ${its} amount`;
    if (!dayOf(p.collected_on)) return `Enter the date ${one ? 'the payment' : `payment ${i + 1}`} was collected`;
    if (p.collected_on > today()) return `${one ? 'The payment' : `Payment ${i + 1}`} can't be collected in the future — check its date`;
    if (!p.receipt_url) return `Upload ${its} receipt`;
  }
  return '';
}

/** A row's currency: its own, picked on the row (the user, 2026-11-30: "1 payment in INR, 2 payment in AED"), else the
 *  request's. */
export const rowCurrency = (p, currency) => p?.currency || currency;
/** The currencies the rows are in, each once, in order. */
export const rowCurrencies = (rows, currency) => [...new Set(rows.map(p => rowCurrency(p, currency)))];

/** The rows as a request keeps them, each in its own currency — with what it came to in AED (`toAed`), so finance can
 *  record each part as it was paid. */
export const paymentsToSave = (rows, currency, toAed) => rows.map(p => ({
  method: p.method,
  amount: amountOf(p),
  currency: rowCurrency(p, currency),
  ...(toAed ? { amount_aed: toAed(amountOf(p), rowCurrency(p, currency)) } : {}),
  collected_on: p.collected_on,
  receipt_url: p.receipt_url,
  receipt_name: p.receipt_name || '',
}));

/** A request's payments: its list, or — from before there were several — its one method and receipt. */
export function paymentsOf(tx) {
  if (Array.isArray(tx?.payments) && tx.payments.length) return tx.payments;
  return tx?.payment_method || tx?.screenshot_url ? [{ method: tx.payment_method || '', receipt_url: tx.screenshot_url || '' }] : [];
}
/** Its methods, each once: ['CARD PAYMENT', 'Cash deposit']. */
export const methodsOf = (tx) => [...new Set(paymentsOf(tx).map(p => p.method).filter(Boolean))];
/** "CARD PAYMENT + Cash deposit" */
export const methodsText = (tx) => methodsOf(tx).join(' + ');

const fmt = (n) => (Number(n) || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export const amountText = (amount, currency) => (currency === 'USD' ? `$${fmt(amount)}` : `${currency || ''} ${fmt(amount)}`.trim());
/** "collected 05 Oct 2026" — '' for a payment from before the date was asked. */
export const collectedText = (p) => {
  const at = dayOf(p?.collected_on);
  return at ? `collected ${at.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' })}` : '';
};

/** The payments taken: method · amount · collected date · receipt for each, and "Add another payment". */
export function PaymentRows({ rows, onChange, currency, methods = DEPOSIT_METHODS, currencies = null }) {
  const update = (id, patch) => onChange(prev => prev.map(p => (p.id === id ? { ...p, ...patch } : p)));
  const attach = async (id, file) => {
    update(id, { uploading: true, upload_error: '' });
    try {
      const res = await base44.integrations.Core.UploadFile({ file });
      update(id, { uploading: false, receipt_url: res.file_url, receipt_name: res.name || file.name });
    } catch (e) {
      update(id, { uploading: false, upload_error: e?.message || 'Could not upload that file' });
    }
  };

  return (
    <div className="space-y-2">
      {rows.map((p, i) => (
        <div key={p.id} className="space-y-2 rounded-lg border border-slate-200 bg-slate-50/60 p-2.5">
          <div className="flex items-center gap-2">
            <span className="w-4 shrink-0 text-xs font-semibold text-slate-400">{i + 1}.</span>
            <Select value={p.method} onValueChange={(v) => update(p.id, { method: v })}>
              <SelectTrigger className="h-9 w-[150px] shrink-0 bg-white text-sm" aria-label={`Payment ${i + 1} method`}>
                <SelectValue placeholder="Paid by…" />
              </SelectTrigger>
              <SelectContent>
                {/* A payment from an older request, corrected: its own method ('Other', say) still shows though it is
                    no longer on the list (2026-11-13) */}
                {(p.method && !methods.includes(p.method) ? [...methods, p.method] : methods).map(m => <SelectItem key={m} value={m}>{m}</SelectItem>)}
              </SelectContent>
            </Select>
            <div className="relative min-w-0 flex-1">
              <Input
                type="number" step="0.01" min="0.01" inputMode="decimal"
                value={p.amount}
                onChange={(e) => update(p.id, { amount: e.target.value })}
                placeholder="Amount"
                className={currencies ? 'h-9 bg-white' : 'h-9 bg-white pr-12'}
                aria-label={`Payment ${i + 1} amount`}
              />
              {!currencies && <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-xs text-slate-400">{currency}</span>}
            </div>
            {/* Its own currency (2026-11-30): part in rupees, part in dirhams — each as it was paid */}
            {currencies && (
              <Select value={rowCurrency(p, currency)} onValueChange={(v) => update(p.id, { currency: v })}>
                <SelectTrigger className="h-9 w-[84px] shrink-0 bg-white text-sm" aria-label={`Payment ${i + 1} currency`}><SelectValue /></SelectTrigger>
                <SelectContent>
                  {(currencies.includes(rowCurrency(p, currency)) ? currencies : [...currencies, rowCurrency(p, currency)]).map(c => <SelectItem key={c} value={c}>{c}</SelectItem>)}
                </SelectContent>
              </Select>
            )}
            {rows.length > 1 && (
              <button
                type="button"
                onClick={() => onChange(prev => prev.filter(x => x.id !== p.id))}
                className="shrink-0 rounded p-1 text-slate-400 hover:text-rose-600"
                aria-label={`Remove payment ${i + 1}`}
              >
                <X className="h-4 w-4" />
              </button>
            )}
          </div>
          {/* The day the money was collected: today to start, never later. */}
          <label className="flex items-center gap-2 pl-6 text-xs text-slate-500">
            Collected on
            <Input
              type="date"
              value={p.collected_on || ''}
              max={today()}
              onChange={(e) => update(p.id, { collected_on: e.target.value })}
              className="h-8 w-[160px] bg-white text-sm text-slate-900"
              aria-label={`Payment ${i + 1} collected on`}
            />
          </label>
          {p.receipt_url ? (
            <div className="flex items-center gap-2 rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs">
              <Paperclip className="h-3.5 w-3.5 shrink-0 text-slate-400" />
              <a href={p.receipt_url} target="_blank" rel="noopener noreferrer" className="min-w-0 flex-1 truncate text-blue-700 hover:underline">
                {p.receipt_name || 'Receipt'}
              </a>
              <button type="button" onClick={() => update(p.id, { receipt_url: '', receipt_name: '' })} className="shrink-0 text-slate-500 hover:text-rose-600">
                Replace
              </button>
            </div>
          ) : (
            <label className={`flex cursor-pointer items-center justify-center gap-2 rounded-md border border-dashed border-slate-300 bg-white px-3 py-2 text-xs text-slate-500 hover:border-blue-400 hover:text-slate-700 ${p.uploading ? 'pointer-events-none opacity-60' : ''}`}>
              {p.uploading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Upload className="h-3.5 w-3.5" />}
              {p.uploading ? 'Uploading…' : "Attach this payment's receipt — photo or PDF"}
              <input
                type="file"
                accept="image/*,application/pdf"
                className="hidden"
                aria-label={`Payment ${i + 1} receipt`}
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) void attach(p.id, f);
                  e.target.value = '';
                }}
              />
            </label>
          )}
          {p.upload_error && <p className="text-xs text-rose-600">{p.upload_error}</p>}
        </div>
      ))}
      {rows.length < MAX_PAYMENTS && (
        <button
          type="button"
          onClick={() => onChange(prev => [...prev, newPayment()])}
          className="flex items-center gap-1.5 text-xs font-medium text-blue-600 hover:underline"
        >
          <Plus className="h-3.5 w-3.5" /> Add another payment
        </button>
      )}
    </div>
  );
}

const SHOWN_AS_IS = /\.(jpe?g|png|webp|gif|bmp|avif)($|\?)/i;
const PDF = /\.pdf($|\?)/i;

/** The file's first bytes: an iPhone's HEIC/HEIF photo ("ftyp" and one of its brands), or a PDF. */
async function sniff(blob) {
  const b = new Uint8Array(await blob.slice(0, 12).arrayBuffer());
  const text = (from, to) => String.fromCharCode(...b.slice(from, to));
  if (/^ftyp(heic|heix|hevc|hevx|heim|heis|mif1|msf1)$/.test(text(4, 12))) return 'heic';
  if (text(0, 4) === '%PDF') return 'pdf';
  return '';
}

/** A receipt read through the portal's API (the bucket lets no page read it itself): a picture the browser can draw — an
 *  iPhone's HEIC turned into a JPEG first — a PDF, gone from storage, or something it can't show. */
async function readReceipt(url) {
  let blob;
  try {
    blob = await apiBlob(`/api/receipts/file?url=${encodeURIComponent(url)}`);
  } catch (e) {
    return { kind: e?.payload?.gone ? 'gone' : 'cant' };
  }
  const is = await sniff(blob);
  if (is === 'heic' || /^image\/hei[cf]/i.test(blob.type)) {
    try {
      const { default: heic2any } = await import('heic2any');
      const jpeg = await heic2any({ blob, toType: 'image/jpeg', quality: 0.85 });
      return { kind: 'img', src: URL.createObjectURL(Array.isArray(jpeg) ? jpeg[0] : jpeg) };
    } catch {
      return { kind: 'cant' };
    }
  }
  if (is === 'pdf') return { kind: 'pdf', src: URL.createObjectURL(new Blob([blob], { type: 'application/pdf' })) };
  // Anything else is tried as a picture; one the browser can't draw ends as 'cant'.
  return { kind: 'img', src: URL.createObjectURL(blob) };
}

/** One receipt, shown: a photo or a PDF straight from its address; an iPhone photo (HEIC), or one that won't load that
 *  way, read through the API (2026-10-31: the viewer said "no longer in storage" for any file it couldn't draw). */
function ReceiptPreview({ url }) {
  const [state, setState] = useState(() => (PDF.test(url) ? { kind: 'pdf', src: url } : SHOWN_AS_IS.test(url) ? { kind: 'img', src: url } : { kind: 'loading' }));
  useEffect(() => {
    if (state.kind !== 'loading') return undefined;
    let live = true;
    readReceipt(url).then(s => {
      if (live) setState(s);
      else if (s.src) URL.revokeObjectURL(s.src);
    });
    return () => { live = false; };
  }, [state.kind, url]);
  useEffect(() => () => { if (state.src?.startsWith('blob:')) URL.revokeObjectURL(state.src); }, [state.src]);

  if (state.kind === 'loading') {
    return <p className="flex items-center gap-2 py-6 text-sm text-slate-500"><Loader2 className="h-4 w-4 animate-spin" /> Loading the receipt…</p>;
  }
  if (state.kind === 'gone') {
    return <p className="rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-800">This receipt is no longer in storage — it was removed or replaced on the invoice in finance. Ask finance to attach it again.</p>;
  }
  if (state.kind === 'cant') {
    return <p className="rounded-md bg-slate-50 px-3 py-2 text-sm text-slate-700">This receipt can't be shown here. Open it in a new tab to see it.</p>;
  }
  if (state.kind === 'pdf') return <iframe src={state.src} title="Receipt" className="h-[65vh] w-full rounded-md border" />;
  // Straight from its address and it won't draw: read it through the API (an iPhone photo named .jpg, or gone); read so already: can't.
  return <img src={state.src} alt="Receipt" className="max-h-[65vh] w-full rounded-md border object-contain"
    onError={() => setState(s => (s.src === url ? { kind: 'loading' } : { kind: 'cant' }))} />;
}

/** A request's receipts — every payment's — in one viewer, each with its method, amount and collected date; `start`: the
 *  one to show first. */
export function ReceiptsDialog({ tx, title, start, onClose }) {
  const list = paymentsOf(tx).filter(p => p.receipt_url);
  const [at, setAt] = useState(() => Math.max(0, list.findIndex(p => p.receipt_url === start)));
  const shown = list[Math.min(at, list.length - 1)];
  const label = (p) => [p.method, p.amount > 0 ? amountText(p.amount, p.currency) : '', collectedText(p)].filter(Boolean).join(' · ');
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-w-3xl">
        <DialogHeader>
          <DialogTitle>{list.length > 1 ? `Receipts (${list.length})` : 'Receipt'}{title ? ` · ${title}` : ''}</DialogTitle>
        </DialogHeader>
        {list.length > 1 && (
          <div className="-mx-1 flex gap-1.5 overflow-x-auto px-1 pb-1">
            {list.map((p, i) => (
              <button
                key={i}
                type="button"
                onClick={() => setAt(i)}
                aria-pressed={i === at}
                className={`shrink-0 rounded-full border px-3 py-1 text-xs font-medium ${i === at ? 'border-brand-navy bg-brand-navy text-white' : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'}`}
              >
                {i + 1}. {label(p) || 'Payment'}
              </button>
            ))}
          </div>
        )}
        {list.length === 1 && label(shown) && <p className="text-sm text-slate-600">{label(shown)}</p>}
        {shown && <ReceiptPreview key={shown.receipt_url} url={shown.receipt_url} />}
        {shown && <a href={shown.receipt_url} target="_blank" rel="noopener noreferrer" className="text-sm text-blue-600 hover:underline">Open in a new tab</a>}
      </DialogContent>
    </Dialog>
  );
}

/** "View" in a list's Receipt column — "View (2)" for two payments — or a dash. */
export function ReceiptsButton({ tx, title }) {
  const [open, setOpen] = useState(false);
  const count = paymentsOf(tx).filter(p => p.receipt_url).length;
  if (!count) return <span className="text-gray-400">-</span>;
  return (
    <>
      <Button type="button" size="sm" variant="outline" className="h-7 gap-1 px-2 text-xs" onClick={() => setOpen(true)}>
        <Eye className="h-3.5 w-3.5" /> View{count > 1 ? ` (${count})` : ''}
      </Button>
      {open && <ReceiptsDialog tx={tx} title={title} onClose={() => setOpen(false)} />}
    </>
  );
}

/** The payments, listed — method, amount, collected date and receipt each — where a request is looked at closely (the
 *  approval). */
export function PaymentsList({ tx }) {
  const [open, setOpen] = useState(null);   // the receipt opened first
  const list = paymentsOf(tx);
  if (!list.length) return null;
  return (
    <div className="space-y-1.5">
      {list.map((p, i) => (
        <div key={i} className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-md border border-slate-200 bg-slate-50/60 px-3 py-2 text-sm">
          {list.length > 1 && <span className="text-xs font-semibold text-slate-400">{i + 1}.</span>}
          <span className="font-medium text-slate-800">{p.method || '—'}</span>
          {p.amount > 0 && <span className="text-slate-600">{amountText(p.amount, p.currency)}</span>}
          {collectedText(p) && <span className="text-xs text-slate-500">{collectedText(p)}</span>}
          {p.receipt_url
            ? <button type="button" onClick={() => setOpen(p.receipt_url)} className="ml-auto text-xs font-medium text-blue-600 hover:underline">View receipt</button>
            : <span className="ml-auto text-xs text-slate-400">No receipt</span>}
        </div>
      ))}
      {open && <ReceiptsDialog tx={tx} start={open} onClose={() => setOpen(null)} />}
    </div>
  );
}
