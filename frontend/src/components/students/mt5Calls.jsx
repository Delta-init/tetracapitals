import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { CalendarClock, Loader2 } from 'lucide-react';
import { base44 } from '@/api/base44Client';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useStudentMt5 } from './mt5Accounts';

/* ────────────────────────────────────────────────────────────────────────────
   MT5 calls (the user, 2026-12-13; backend students/mt5Calls.ts): the CS books
   a call with someone on the MT5 Desk to get a new student's MT5 account; the
   desk calls and fills it in. Shared by the MT5 calls page and the student page.
──────────────────────────────────────────────────────────────────────────── */

export const MT5_DESK_ROLE = 'mt5_desk';
export const SEND_BACK = { no_answer: 'No answer', not_ready: 'Not ready', wrong_number: 'Wrong number' };

const fn = async (name, body = {}) => {
  try { return (await base44.functions.invoke(name, body)).data; }
  catch (e) { throw new Error(e?.response?.data?.error || e?.response?.data?.message || e?.message || 'Something went wrong'); }
};
export const mt5Fn = fn;

/** "Mon 14 Dec, 2:30 PM" in Dubai. */
export const dubai = (iso) => (iso ? new Date(iso).toLocaleString('en-GB', { timeZone: 'Asia/Dubai', weekday: 'short', day: '2-digit', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true }) : '—');
/** Now in Dubai as a datetime-local value. */
const dubaiLocalNow = () => new Date().toLocaleString('sv-SE', { timeZone: 'Asia/Dubai' }).slice(0, 16).replace(' ', 'T');
const toLocal = (iso) => new Date(iso).toLocaleString('sv-SE', { timeZone: 'Asia/Dubai' }).slice(0, 16).replace(' ', 'T');

export const invalidateMt5 = (qc) => {
  qc.invalidateQueries({ queryKey: ['mt5-needs'] });
  qc.invalidateQueries({ queryKey: ['mt5-calls'] });
  qc.invalidateQueries({ queryKey: ['student-mt5-calls'] });
  qc.invalidateQueries({ queryKey: ['mt5accounts'] });
};

/** Booked with nobody picked: the next person on the MT5 Desk in turn (2026-12-18, backend students/mt5Calls.ts). */
export const AUTO_DESK = 'auto';

/** Book (or book again) a student's MT5 call: when (Dubai), with whom on the MT5 Desk (Auto, else who is picked), a note. */
export function BookMt5CallDialog({ open, onOpenChange, student, current }) {
  const qc = useQueryClient();
  const [at, setAt] = useState('');
  const [deskId, setDeskId] = useState('');
  const [note, setNote] = useState('');
  const [err, setErr] = useState('');
  const { data: desk, isLoading: deskLoading } = useQuery({ queryKey: ['mt5-desk'], queryFn: () => fn('listMt5Desk'), enabled: open, staleTime: 60_000 });
  const people = desk?.people ?? [];

  useEffect(() => {
    if (!open) return;
    setErr('');
    setNote(current?.status === 'booked' ? current.note ?? '' : '');
    // Changing a booked call keeps who it is with; a new one (or one sent back) goes to the next in turn.
    setDeskId(current?.status === 'booked' && current.desk_id ? current.desk_id : AUTO_DESK);
    setAt(current?.status === 'booked' && Date.parse(current.call_at) > Date.now() ? toLocal(current.call_at) : '');
  }, [open]);

  const book = useMutation({
    mutationFn: () => fn('bookMt5Call', { studentId: student.id, at: new Date(`${at}:00+04:00`).toISOString(), deskId, note }),
    onSuccess: (d) => { toast.success(`MT5 call booked with ${d.call.desk_name} · ${dubai(d.call.call_at)}`); invalidateMt5(qc); onOpenChange(false); },
    onError: (e) => setErr(e.message),
  });
  const submit = () => {
    if (!at) return setErr('Pick when to call');
    if (Date.parse(`${at}:00+04:00`) < Date.now() - 5 * 60_000) return setErr('That time has passed — pick a time from now');
    if (!people.length && !deskLoading) return setErr('Nobody is on the MT5 Desk yet');
    setErr('');
    book.mutate();
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2"><CalendarClock className="h-5 w-5 text-blue-600" />{current?.status === 'booked' ? 'Change the MT5 call' : 'Book MT5 call'}</DialogTitle>
          <DialogDescription>{student?.full_name} — the MT5 Desk calls them for their MT5 account.</DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          {current?.status === 'sent_back' && (
            <p className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
              Last call: {SEND_BACK[current.reason] ?? 'sent back'}{current.outcome_note ? ` — ${current.outcome_note}` : ''} ({current.done_by_name})
            </p>
          )}
          <label className="block space-y-1 text-sm">
            <span className="font-medium">When (Dubai time) *</span>
            <Input type="datetime-local" value={at} min={dubaiLocalNow()} onChange={(e) => { setAt(e.target.value); setErr(''); }} />
          </label>
          <label className="block space-y-1 text-sm">
            <span className="font-medium">MT5 Desk person</span>
            <Select value={deskId} onValueChange={(v) => { setDeskId(v); setErr(''); }}>
              <SelectTrigger><SelectValue placeholder={deskLoading ? 'Loading…' : 'Nobody on the MT5 Desk yet'} /></SelectTrigger>
              <SelectContent>
                <SelectItem value={AUTO_DESK}>Auto — next in turn</SelectItem>
                {people.map((p) => <SelectItem key={p.id} value={p.id}>{p.name}</SelectItem>)}
              </SelectContent>
            </Select>
            <span className="block text-xs text-gray-500">Auto shares the calls across the MT5 Desk, one each in turn.</span>
          </label>
          <label className="block space-y-1 text-sm">
            <span className="font-medium">Note for the desk</span>
            <Textarea rows={2} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Speaks Hindi, call after 6 PM" />
          </label>
          {err && <p className="text-sm text-red-600">{err}</p>}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button onClick={submit} disabled={book.isPending}>{book.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Book call</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Correct a collected call's MT5 details (2026-12-18): the CS who booked it is told what changed. */
export function Mt5EditDialog({ call, onOpenChange }) {
  const qc = useQueryClient();
  const [login, setLogin] = useState('');
  const [server, setServer] = useState('');
  const [email, setEmail] = useState('');
  const [note, setNote] = useState('');
  const [err, setErr] = useState('');
  useEffect(() => {
    if (call) { setLogin(call.mt5_login || ''); setServer(call.mt5_server || ''); setEmail(call.mt5_email || ''); setNote(call.outcome_note || ''); setErr(''); }
  }, [call?.id]);
  const save = useMutation({
    mutationFn: () => fn('editMt5CallOutcome', { callId: call.id, login, server, email, note }),
    onSuccess: (d) => {
      toast.success(d.changed?.length ? `Updated ${d.changed.join(', ')} — the CS is told` : 'Nothing changed');
      invalidateMt5(qc); onOpenChange(false);
    },
    onError: (e) => setErr(e.message),
  });
  const submit = () => {
    if (!/^\d{4,15}$/.test(login.replace(/\s+/g, ''))) return setErr('The MT5 login is its number: 4 to 15 digits');
    if (!server.trim()) return setErr('Which MT5 server is it on?');
    if (email.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) return setErr("That MT5 email doesn't look right");
    setErr('');
    save.mutate();
  };
  return (
    <Dialog open={!!call} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Edit MT5 details: {call?.student_name}</DialogTitle>
          <DialogDescription>Saved {dubai(call?.done_at)} by {call?.done_by_name}. The CS ({call?.cs_name || 'who booked it'}) is told what you change.</DialogDescription>
        </DialogHeader>
        <div className="grid grid-cols-2 gap-3">
          <label className="space-y-1 text-sm"><span className="font-medium">MT5 login *</span>
            <Input inputMode="numeric" value={login} onChange={(e) => { setLogin(e.target.value.replace(/[^\d\s]/g, '')); setErr(''); }} /></label>
          <label className="space-y-1 text-sm"><span className="font-medium">Server *</span>
            <Input value={server} maxLength={80} onChange={(e) => { setServer(e.target.value); setErr(''); }} /></label>
          <label className="col-span-2 space-y-1 text-sm"><span className="font-medium">MT5 email</span>
            <Input type="email" value={email} onChange={(e) => { setEmail(e.target.value); setErr(''); }} /></label>
          <label className="col-span-2 space-y-1 text-sm"><span className="font-medium">Note</span>
            <Textarea rows={2} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} /></label>
        </div>
        <p className="text-xs text-gray-500">A new MT5 login replaces the old one on the student, and on their funding requests still pending. Never write the MT5 password here.</p>
        {err && <p className="text-sm text-red-600">{err}</p>}
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button onClick={submit} disabled={save.isPending}>{save.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Save changes</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

const moneyOf = (amount, currency) => (currency === 'USD' ? `$${Number(amount).toLocaleString('en-US')}` : `${currency} ${Number(amount).toLocaleString('en-US')}`);
const bonusKey = (callId) => ['mt5-call-bonus', callId];

/**
 * The student's sales-close bonus on a call (2026-12-23, backend students/mt5CallBonus.ts): what finance and the sales
 * CRM sent, with the amount to raise — the desk may type another. `picked`: { [invoiceId]: { on, amount } }.
 */
function BonusToRaise({ bonus, picked, setPicked }) {
  if (!bonus) return null;
  const { waiting = [], held = [], raised = [] } = bonus;
  if (!waiting.length && !held.length && !raised.length) return <p className="text-xs text-gray-500">No bonus from finance or the sales CRM for this student.</p>;
  const set = (id, patch) => setPicked((p) => ({ ...p, [id]: { ...p[id], ...patch } }));
  return (
    <div className="space-y-2 rounded-md border border-gray-200 p-3">
      <div className="text-sm font-medium">Bonus request</div>
      {waiting.map((b) => {
        const mine = picked[b.invoice_id] ?? { on: true, amount: String(b.now) };
        return (
          <div key={b.invoice_id} className="space-y-1">
            <label className="flex items-start gap-2 text-sm">
              <input type="checkbox" className="mt-1" checked={mine.on} onChange={(e) => set(b.invoice_id, { on: e.target.checked, amount: mine.amount })} />
              <span>
                Raise for {b.course || 'the course'}{b.invoice_number ? ` · ${b.invoice_number}` : ''}
                <span className="block text-xs text-gray-500">
                  Finance / sales CRM: {moneyOf(b.promised, b.currency)}{b.half ? ` — part paid (${b.owed} still owed), so half now: ${moneyOf(b.now, b.currency)}` : ''}
                </span>
              </span>
            </label>
            {mine.on && (
              <label className="ml-6 flex items-center gap-2 text-sm"><span className="text-gray-600">Amount ({b.currency})</span>
                <Input className="h-8 w-32" inputMode="decimal" value={mine.amount}
                  onChange={(e) => set(b.invoice_id, { on: true, amount: e.target.value.replace(/[^0-9.]/g, '') })} />
                {Number(mine.amount) !== b.now && Number(mine.amount) > 0 && <span className="text-xs text-amber-700">differs from {moneyOf(b.now, b.currency)}</span>}
              </label>
            )}
          </div>
        );
      })}
      {held.map((b) => (
        <p key={b.invoice_id} className="text-xs text-amber-700">{b.course || 'Course'}{b.invoice_number ? ` · ${b.invoice_number}` : ''}: {moneyOf(b.promised, b.currency)} waits — {b.owed} still owed on the course.</p>
      ))}
      {raised.map((r, i) => (
        <p key={i} className="text-xs text-gray-600">Already raised: {r.course || 'course'}{r.invoice_number ? ` · ${r.invoice_number}` : ''} {moneyOf(r.amount, r.currency)}{r.part === 'first_half' ? ' (first half)' : r.part === 'rest' ? ' (the rest)' : ''} · {r.status.toLowerCase()}{r.by_name ? ` · by ${r.by_name}` : ''}</p>
      ))}
    </div>
  );
}

/** The picked bonuses as the API takes them, or a message when an amount is wrong. */
const asksOf = (bonus, picked) => {
  const out = [];
  for (const b of bonus?.waiting ?? []) {
    const mine = picked[b.invoice_id] ?? { on: true, amount: String(b.now) };
    if (!mine.on) continue;
    const amount = Number(mine.amount);
    if (!Number.isFinite(amount) || !(amount > 0)) return { error: `Type the bonus amount for ${b.course || 'the course'}, or untick it` };
    out.push({ invoiceId: b.invoice_id, amount });
  }
  return { asks: out };
};

/** Raise the bonus on a call whose MT5 account is already in (2026-12-23). */
export function Mt5BonusDialog({ call, onOpenChange }) {
  const qc = useQueryClient();
  const [picked, setPicked] = useState({});
  const [err, setErr] = useState('');
  useEffect(() => { setPicked({}); setErr(''); }, [call?.id]);
  const { data: bonus, isLoading } = useQuery({ queryKey: bonusKey(call?.id), queryFn: () => fn('getMt5CallBonus', { callId: call.id }), enabled: !!call });
  const save = useMutation({
    mutationFn: (asks) => fn('raiseMt5CallBonus', { callId: call.id, bonus: asks }),
    onSuccess: (d) => { toast.success(d.raised ? 'Bonus request raised — the CS is told' : 'It was raised already'); invalidateMt5(qc); qc.invalidateQueries({ queryKey: ['mt5-call-bonus'] }); onOpenChange(false); },
    onError: (e) => setErr(e.message),
  });
  const submit = () => {
    const { asks, error } = asksOf(bonus, picked);
    if (error) return setErr(error);
    if (!asks.length) return setErr('Tick the bonus to raise');
    setErr('');
    save.mutate(asks);
  };
  return (
    <Dialog open={!!call} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Raise bonus: {call?.student_name}</DialogTitle>
          <DialogDescription>To credit in MT5 {call?.mt5_login} · {call?.mt5_server}. It goes to MT5 Approvals; the CS ({call?.cs_name || 'who booked it'}) is told.</DialogDescription>
        </DialogHeader>
        {isLoading ? <Loader2 className="h-4 w-4 animate-spin" /> : <BonusToRaise bonus={bonus} picked={picked} setPicked={setPicked} />}
        {err && <p className="text-sm text-red-600">{err}</p>}
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button onClick={submit} disabled={save.isPending || !bonus?.waiting?.length}>{save.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Raise bonus request</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** After the call: got the account (login, server, email) — with the bonus request, if one is waiting — or back to the CS with why. */
export function Mt5OutcomeDialog({ call, onOpenChange }) {
  const qc = useQueryClient();
  const [outcome, setOutcome] = useState('collected');
  const [login, setLogin] = useState('');
  const [server, setServer] = useState('');
  const [email, setEmail] = useState('');
  const [note, setNote] = useState('');
  const [err, setErr] = useState('');
  const [picked, setPicked] = useState({});
  useEffect(() => { if (call) { setOutcome('collected'); setLogin(''); setServer(''); setEmail(''); setNote(''); setErr(''); setPicked({}); } }, [call?.id]);
  const { data: bonus } = useQuery({ queryKey: bonusKey(call?.id), queryFn: () => fn('getMt5CallBonus', { callId: call.id }), enabled: !!call });

  const save = useMutation({
    mutationFn: (asks) => fn('saveMt5CallOutcome', { callId: call.id, outcome, login, server, email, note, ...(asks?.length ? { bonus: asks } : {}) }),
    onSuccess: (d) => {
      if (outcome !== 'collected') toast.success('Sent back to the CS to book again');
      else if (d.bonus_error) toast.warning(`MT5 account saved — but the bonus was not raised: ${d.bonus_error}`);
      else toast.success(d.bonus_raised ? 'MT5 account saved and the bonus request raised — the CS is told' : 'MT5 account saved — the CS is told');
      invalidateMt5(qc); qc.invalidateQueries({ queryKey: ['mt5-call-bonus'] }); onOpenChange(false);
    },
    onError: (e) => setErr(e.message),
  });
  const submit = () => {
    if (outcome === 'collected') {
      if (!/^\d{4,15}$/.test(login.replace(/\s+/g, ''))) return setErr('The MT5 login is its number: 4 to 15 digits');
      if (!server.trim()) return setErr('Which MT5 server is it on?');
      if (email.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) return setErr("That MT5 email doesn't look right");
      const { asks, error } = asksOf(bonus, picked);
      if (error) return setErr(error);
      setErr('');
      return save.mutate(asks);
    }
    setErr('');
    save.mutate();
  };
  const choices = [['collected', 'Got the account'], ...Object.entries(SEND_BACK)];

  return (
    <Dialog open={!!call} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>After the call: {call?.student_name}</DialogTitle>
          <DialogDescription>Booked by {call?.booked_by_name || call?.cs_name} for {dubai(call?.call_at)} (Dubai){call?.note ? ` · ${call.note}` : ''}</DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <div className="flex flex-wrap gap-2">
            {choices.map(([k, label]) => (
              <Button key={k} type="button" size="sm" variant={outcome === k ? 'default' : 'outline'} onClick={() => { setOutcome(k); setErr(''); }}>{label}</Button>
            ))}
          </div>
          {outcome === 'collected' && (
            <div className="grid grid-cols-2 gap-3">
              <label className="space-y-1 text-sm"><span className="font-medium">MT5 login *</span>
                <Input inputMode="numeric" value={login} onChange={(e) => { setLogin(e.target.value.replace(/[^\d\s]/g, '')); setErr(''); }} placeholder="81234567" /></label>
              <label className="space-y-1 text-sm"><span className="font-medium">Server *</span>
                <Input value={server} maxLength={80} onChange={(e) => { setServer(e.target.value); setErr(''); }} placeholder="Broker-Live 2" /></label>
              <label className="col-span-2 space-y-1 text-sm"><span className="font-medium">MT5 email</span>
                <Input type="email" value={email} onChange={(e) => { setEmail(e.target.value); setErr(''); }} placeholder="name@example.com" /></label>
            </div>
          )}
          {outcome === 'collected' && <BonusToRaise bonus={bonus} picked={picked} setPicked={setPicked} />}
          <label className="block space-y-1 text-sm"><span className="font-medium">Note</span>
            <Textarea rows={2} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} placeholder={outcome === 'collected' ? 'Opened on the phone app' : 'Asked to call tomorrow evening'} /></label>
          <p className="text-xs text-gray-500">Never write the MT5 password here.</p>
          {err && <p className="text-sm text-red-600">{err}</p>}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button onClick={submit} disabled={save.isPending}>{save.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}{outcome === 'collected' ? 'Save MT5 account' : 'Send back to CS'}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** On the student page: their MT5 call — not booked, booked (when, with whom), sent back (why) or done — and Book. */
export function StudentMt5CallCard({ student, canBook }) {
  const [open, setOpen] = useState(false);
  const { data } = useQuery({ queryKey: ['student-mt5-calls', student?.id], queryFn: () => fn('getStudentMt5Calls', { studentId: student.id }), enabled: !!student?.id });
  const latest = data?.calls?.[0] ?? null;
  const { data: accounts = [] } = useStudentMt5(student?.id);
  // They have an MT5 account and no call was ever booked: nothing to book.
  if (accounts.length && !latest) return null;
  const line = !latest ? 'Not booked'
    : latest.status === 'booked' ? `Booked ${dubai(latest.call_at)} with ${latest.desk_name}`
    : latest.status === 'collected' ? `Done — MT5 ${latest.mt5_login} (${latest.mt5_server}) by ${latest.done_by_name}`
    : `Sent back: ${SEND_BACK[latest.reason] ?? ''}${latest.outcome_note ? ` — ${latest.outcome_note}` : ''}`;
  const tone = !latest ? 'text-gray-900' : latest.status === 'sent_back' ? 'text-amber-700' : latest.status === 'collected' ? 'text-emerald-700' : 'text-blue-700';
  return (
    <div>
      <label className="text-sm font-medium text-gray-500">MT5 call</label>
      <div className="mt-1 flex flex-wrap items-center gap-2">
        <span className={`text-sm ${tone}`}>{line}</span>
        {canBook && latest?.status !== 'collected' && (
          <Button size="sm" variant="outline" className="h-7 px-2 text-xs" onClick={() => setOpen(true)}>
            <CalendarClock className="mr-1 h-3.5 w-3.5" />{latest?.status === 'booked' ? 'Change' : latest?.status === 'sent_back' ? 'Book again' : 'Book MT5 call'}
          </Button>
        )}
      </div>
      {canBook && <BookMt5CallDialog open={open} onOpenChange={setOpen} student={student} current={latest} />}
    </div>
  );
}
