import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { CalendarClock, Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { mt5Fn, invalidateMt5 } from './mt5Calls';

/* ────────────────────────────────────────────────────
   The Needs-a-call students on the MT5 Desk's day, in one go (the user,
   2026-12-25; backend students/mt5Timetable.ts): the day (tomorrow to start),
   from when to when, minutes per call and a break — the timetable shown,
   then booked. Each desk person gets one call per slot, never two at once.
──────────────────────────────────────────────────── */

/** Tomorrow in Dubai, as YYYY-MM-DD. */
const tomorrowDubai = () => new Date(Date.now() + 4 * 3_600_000 + 86_400_000).toISOString().slice(0, 10);
const timeOf = (iso) => new Date(iso).toLocaleTimeString('en-GB', { timeZone: 'Asia/Dubai', hour: 'numeric', minute: '2-digit', hour12: true });

export function Mt5TimetableDialog({ open, onOpenChange }) {
  const qc = useQueryClient();
  const [ask, setAsk] = useState({ day: tomorrowDubai(), start: '10:00', end: '19:00', minutes: '10', breakFrom: '', breakTo: '' });
  useEffect(() => { if (open) setAsk((a) => ({ ...a, day: tomorrowDubai() })); }, [open]);
  const body = { ...ask, minutes: Number(ask.minutes) || 10, ...(ask.breakFrom || ask.breakTo ? {} : { breakFrom: undefined, breakTo: undefined }) };
  const { data: plan, isFetching, error } = useQuery({
    queryKey: ['mt5-timetable', body],
    queryFn: () => mt5Fn('planMt5Timetable', body),
    enabled: open,
    retry: false,
  });
  const book = useMutation({
    mutationFn: () => mt5Fn('bookMt5Timetable', body),
    onSuccess: (r) => {
      toast.success(`${r.booked} MT5 call${r.booked === 1 ? '' : 's'} booked${r.left ? ` · ${r.left} didn't fit the day` : ''}`);
      if (r.failed?.length) toast.warning(`${r.failed.length} not booked: ${r.failed.map((f) => `${f.student_name} (${f.why})`).join('; ')}`.slice(0, 400));
      invalidateMt5(qc);
      onOpenChange(false);
    },
    onError: (e) => toast.error(e.message || 'Nothing was booked'),
  });
  const set = (k) => (e) => setAsk((a) => ({ ...a, [k]: e.target.value }));
  const slots = plan?.slots ?? [];

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!book.isPending) onOpenChange(o); }}>
      <DialogContent className="max-h-[90vh] max-w-3xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Book the Needs-a-call students</DialogTitle>
          <DialogDescription>
            Students whose sales-close bonus waits for a call and who have no MT5 call booked, the longest waiting first — laid out on the MT5 Desk&apos;s day, one call each per slot. Nothing is booked until you press Book.
          </DialogDescription>
        </DialogHeader>

        <div className="grid grid-cols-2 gap-3 sm:grid-cols-6">
          <div className="col-span-2"><Label htmlFor="tt-day">Day</Label><Input id="tt-day" type="date" value={ask.day} onChange={set('day')} className="mt-1" /></div>
          <div><Label htmlFor="tt-start">From</Label><Input id="tt-start" type="time" value={ask.start} onChange={set('start')} className="mt-1" /></div>
          <div><Label htmlFor="tt-end">Until</Label><Input id="tt-end" type="time" value={ask.end} onChange={set('end')} className="mt-1" /></div>
          <div className="col-span-2"><Label htmlFor="tt-min">Minutes per call</Label><Input id="tt-min" type="number" min={5} max={120} step={5} value={ask.minutes} onChange={set('minutes')} className="mt-1" /></div>
          <div><Label htmlFor="tt-bf">Break from</Label><Input id="tt-bf" type="time" value={ask.breakFrom} onChange={set('breakFrom')} className="mt-1" /></div>
          <div><Label htmlFor="tt-bt">Break to</Label><Input id="tt-bt" type="time" value={ask.breakTo} onChange={set('breakTo')} className="mt-1" /></div>
          <p className="col-span-2 self-end text-xs text-slate-500 sm:col-span-4">Dubai time. Leave the break empty for none.</p>
        </div>

        {error ? <p className="py-4 text-sm text-red-600">{error.message}</p>
          : !plan ? <div className="flex items-center gap-2 py-8 text-sm text-slate-500"><Loader2 className="h-4 w-4 animate-spin" />Laying out the day…</div>
          : (
            <div className={`space-y-3 ${isFetching ? 'opacity-60' : ''}`}>
              <div className="flex flex-wrap gap-2 text-sm">
                {plan.desk.map((d) => <span key={d.id} className="rounded-md bg-slate-100 px-2 py-1"><b>{d.name}</b> · {d.calls} call{d.calls === 1 ? '' : 's'}</span>)}
                {plan.already_booked > 0 && <span className="rounded-md bg-sky-50 px-2 py-1 text-sky-700">{plan.already_booked} already booked — left as they are</span>}
                {plan.left.length > 0 && <span className="rounded-md bg-amber-50 px-2 py-1 text-amber-700">{plan.left.length} don&apos;t fit this day</span>}
              </div>
              {slots.length === 0 ? <p className="py-6 text-center text-sm text-slate-500">Nobody to book for these times.</p> : (
                <div className="max-h-[45vh] overflow-y-auto rounded-lg border">
                  <table className="w-full text-sm">
                    <thead className="sticky top-0 bg-slate-50 text-left text-xs text-slate-500">
                      <tr><th className="px-3 py-2">Time</th><th className="px-3 py-2">MT5 Desk</th><th className="px-3 py-2">Student</th><th className="px-3 py-2">CS</th><th className="px-3 py-2 text-right">Waiting</th></tr>
                    </thead>
                    <tbody className="divide-y">
                      {slots.map((s) => (
                        <tr key={s.student_id}>
                          <td className="whitespace-nowrap px-3 py-1.5 font-medium">{timeOf(s.at)}</td>
                          <td className="px-3 py-1.5">{s.desk_name}</td>
                          <td className="px-3 py-1.5">{s.student_name} <span className="text-xs text-slate-400">{s.student_code}</span></td>
                          <td className="px-3 py-1.5 text-slate-600">{s.cs_name || '—'}</td>
                          <td className="px-3 py-1.5 text-right tabular-nums text-slate-600">{s.waiting_days} d</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              {plan.left.length > 0 && <p className="text-xs text-amber-700">Not in this day: {plan.left.map((x) => x.student_name).join(', ')} — make the day longer or the calls shorter, or book them another day.</p>}
            </div>
          )}

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={book.isPending}>Cancel</Button>
          <Button onClick={() => book.mutate()} disabled={book.isPending || isFetching || !slots.length}>
            {book.isPending ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <CalendarClock className="mr-2 h-4 w-4" />}Book {slots.length} call{slots.length === 1 ? '' : 's'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
