import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { CalendarClock, CandlestickChart, Phone, Search, Pencil } from 'lucide-react';
import { base44 } from '@/api/base44Client';
import PageHeader from '@/components/common/PageHeader';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { createPageUrl } from '@/utils';
import { BookMt5CallDialog, Mt5OutcomeDialog, Mt5EditDialog, Mt5BonusDialog, MT5_DESK_ROLE, SEND_BACK, dubai, mt5Fn } from '@/components/students/mt5Calls';
import { Mt5TimetableDialog } from '@/components/students/mt5Timetable';
import { isAdminRole } from '@/components/utils/roles';

/* ────────────────────────────────────────────────────────────────────────────
   MT5 calls (the user, 2026-12-13; backend students/mt5Calls.ts).
   - The MT5 Desk: "My MT5 calls" — today's (and any overdue), upcoming, done;
     Call, then say how it went (the account, or back to the CS).
   - The CS side (a CS their own students, a CS Manager / team leader their
     people's, admins all): "Needs MT5" — onboarded students with no MT5
     account yet, to book — and the calls they booked, by the same tabs.
──────────────────────────────────────────────────────────────────────────── */

const STATUS = {
  booked: ['Booked', 'bg-slate-100 text-slate-700'],
  overdue: ['Overdue', 'bg-red-50 text-red-700'],
  collected: ['Collected', 'bg-emerald-50 text-emerald-700'],
  sent_back: ['Sent back', 'bg-amber-50 text-amber-700'],
};
const Pill = ({ s }) => <span className={`inline-block rounded-md px-2 py-0.5 text-xs ${STATUS[s]?.[1] ?? ''}`}>{STATUS[s]?.[0] ?? s}</span>;
const statusOf = (c) => (c.status === 'booked' && Date.parse(c.call_at) < Date.now() ? 'overdue' : c.status);

function Stat({ label, value, tone }) {
  return (
    <div className="rounded-lg bg-slate-50 px-4 py-3">
      <div className="text-xs text-gray-500">{label}</div>
      <div className={`text-2xl font-semibold ${tone ?? 'text-gray-900'}`}>{value ?? '—'}</div>
    </div>
  );
}

function CallsTable({ desk }) {
  const [tab, setTab] = useState('today');
  const [deskId, setDeskId] = useState('all');
  const [doing, setDoing] = useState(null);
  const [raising, setRaising] = useState(null);    // a collected call whose bonus is being raised
  const [editing, setEditing] = useState(null);   // a collected call's details being corrected
  const { data, isLoading } = useQuery({
    queryKey: ['mt5-calls', tab, deskId],
    queryFn: () => mt5Fn('listMt5Calls', { tab, deskId: deskId === 'all' ? undefined : deskId }),
    refetchInterval: 60_000,
  });
  const { data: people } = useQuery({ queryKey: ['mt5-desk'], queryFn: () => mt5Fn('listMt5Desk'), enabled: !desk, staleTime: 60_000 });
  const calls = data?.calls ?? [];
  const n = data?.counts ?? {};

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Stat label="Today" value={n.today} />
        <Stat label="Collected today" value={n.collected_today} tone="text-emerald-700" />
        <Stat label="Sent back today" value={n.sent_back_today} tone="text-amber-700" />
        <Stat label="Overdue" value={n.overdue} tone={n.overdue ? 'text-red-600' : undefined} />
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {[['today', `Today${n.today ? ` (${n.today})` : ''}`], ['upcoming', `Upcoming${n.upcoming ? ` (${n.upcoming})` : ''}`], ['done', 'Done']].map(([k, label]) => (
          <Button key={k} size="sm" variant={tab === k ? 'default' : 'outline'} onClick={() => setTab(k)}>{label}</Button>
        ))}
        {!desk && (
          <Select value={deskId} onValueChange={setDeskId}>
            <SelectTrigger className="ml-auto h-9 w-48"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">Everyone on the desk</SelectItem>
              {(people?.people ?? []).map((p) => <SelectItem key={p.id} value={p.id}>{p.name}</SelectItem>)}
            </SelectContent>
          </Select>
        )}
      </div>
      <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
        <table className="w-full text-sm">
          <thead className="bg-slate-50 text-left text-xs text-gray-500">
            <tr>
              <th className="px-3 py-2">{tab === 'done' ? 'Done' : 'Time (Dubai)'}</th>
              <th className="px-3 py-2">Student</th>
              <th className="px-3 py-2">CS</th>
              {!desk && <th className="px-3 py-2">MT5 Desk</th>}
              <th className="px-3 py-2">Status</th>
              <th className="px-3 py-2" />
            </tr>
          </thead>
          <tbody>
            {isLoading && [0, 1, 2].map((i) => <tr key={i}><td colSpan={6} className="px-3 py-2"><Skeleton className="h-8 w-full" /></td></tr>)}
            {!isLoading && !calls.length && (
              <tr><td colSpan={6} className="px-3 py-10 text-center text-gray-500">
                <CalendarClock className="mx-auto mb-2 h-8 w-8 text-slate-300" />
                {tab === 'done' ? 'No calls done in the last 30 days.' : desk ? 'No MT5 calls booked for you here.' : 'No MT5 calls booked here.'}
              </td></tr>
            )}
            {calls.map((c) => {
              const s = statusOf(c);
              return (
                <tr key={c.id} className="border-t border-slate-100 align-top">
                  <td className={`px-3 py-2 whitespace-nowrap ${s === 'overdue' ? 'text-red-600' : ''}`}>{dubai(tab === 'done' ? c.done_at : c.call_at)}</td>
                  <td className="px-3 py-2">
                    {desk ? <span className="font-medium">{c.student_name}</span>
                      : <Link className="font-medium text-blue-700 hover:underline" to={`${createPageUrl('StudentDetail')}?id=${c.student_id}`}>{c.student_name}</Link>}
                    <div className="text-xs text-gray-500">{c.student_code}{c.phone ? ` · ${c.phone}` : ''}</div>
                    {c.note && <div className="text-xs text-gray-500">Note: {c.note}</div>}
                  </td>
                  <td className="px-3 py-2">{c.cs_name || '—'}</td>
                  {!desk && <td className="px-3 py-2">{c.desk_name}</td>}
                  <td className="px-3 py-2">
                    <Pill s={s} />
                    {c.status === 'collected' && <div className="mt-1 text-xs text-gray-600">MT5 {c.mt5_login} · {c.mt5_server}</div>}
                    {c.status === 'collected' && c.edited_at && <div className="text-xs text-amber-700">Edited {dubai(c.edited_at)} by {c.edited_by_name}</div>}
                    {c.status === 'sent_back' && <div className="mt-1 text-xs text-gray-600">{SEND_BACK[c.reason]}{c.outcome_note ? ` — ${c.outcome_note}` : ''}</div>}
                  </td>
                  <td className="px-3 py-2 text-right whitespace-nowrap">
                    {c.status === 'collected' && desk && c.bonus_to_raise > 0 && (
                      <Button size="sm" className="mr-2" onClick={() => setRaising(c)}>Raise bonus</Button>
                    )}
                    {c.status === 'collected' && desk && (
                      <Button size="sm" variant="outline" onClick={() => setEditing(c)}><Pencil className="mr-1 h-3.5 w-3.5" />Edit</Button>
                    )}
                    {c.status === 'booked' && desk && (
                      <div className="flex justify-end gap-2">
                        {c.phone && <Button asChild size="sm" variant="outline"><a href={`tel:${String(c.phone).replace(/[^\d+]/g, '')}`}><Phone className="mr-1 h-3.5 w-3.5" />Call</a></Button>}
                        <Button size="sm" onClick={() => setDoing(c)}>After the call</Button>
                      </div>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <Mt5OutcomeDialog call={doing} onOpenChange={(o) => !o && setDoing(null)} />
      <Mt5EditDialog call={editing} onOpenChange={(o) => !o && setEditing(null)} />
      <Mt5BonusDialog call={raising} onOpenChange={(o) => !o && setRaising(null)} />
    </div>
  );
}

function NeedsMt5() {
  const [days, setDays] = useState('30');
  const [q, setQ] = useState('');
  const [booking, setBooking] = useState(null);
  const { data, isLoading } = useQuery({ queryKey: ['mt5-needs', days], queryFn: () => mt5Fn('getMt5Needs', { days: Number(days) }) });
  const rows = useMemo(() => {
    const all = data?.students ?? [];
    const t = q.trim().toLowerCase();
    const hit = t ? all.filter((s) => [s.full_name, s.student_code, s.phone, s.cs_name].some((v) => String(v ?? '').toLowerCase().includes(t))) : all;
    // Not booked and sent back first — what's left to do — then booked.
    const rank = (s) => (!s.call ? 0 : s.call.status === 'sent_back' ? 1 : 2);
    return [...hit].sort((a, b) => rank(a) - rank(b));
  }, [data, q]);
  const toBook = (data?.students ?? []).filter((s) => !s.call || s.call.status === 'sent_back').length;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative w-64"><Search className="absolute left-2.5 top-2.5 h-4 w-4 text-gray-400" /><Input className="pl-8" placeholder="Name, code, phone, CS" value={q} onChange={(e) => setQ(e.target.value)} /></div>
        <Select value={days} onValueChange={setDays}>
          <SelectTrigger className="h-9 w-56"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="7">Onboarded in the last 7 days</SelectItem>
            <SelectItem value="30">Onboarded in the last 30 days</SelectItem>
            <SelectItem value="90">Onboarded in the last 90 days</SelectItem>
            <SelectItem value="0">Every onboarded student</SelectItem>
          </SelectContent>
        </Select>
        <span className="text-sm text-gray-500">{toBook} to book</span>
      </div>
      <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
        <table className="w-full text-sm">
          <thead className="bg-slate-50 text-left text-xs text-gray-500">
            <tr><th className="px-3 py-2">Student</th><th className="px-3 py-2">CS</th><th className="px-3 py-2">Onboarded</th><th className="px-3 py-2">MT5 call</th><th className="px-3 py-2" /></tr>
          </thead>
          <tbody>
            {isLoading && [0, 1, 2].map((i) => <tr key={i}><td colSpan={5} className="px-3 py-2"><Skeleton className="h-8 w-full" /></td></tr>)}
            {!isLoading && !rows.length && (
              <tr><td colSpan={5} className="px-3 py-10 text-center text-gray-500">
                <CandlestickChart className="mx-auto mb-2 h-8 w-8 text-slate-300" />Every onboarded student here has an MT5 account.
              </td></tr>
            )}
            {rows.map((s) => (
              <tr key={s.id} className="border-t border-slate-100 align-top">
                <td className="px-3 py-2">
                  <Link className="font-medium text-blue-700 hover:underline" to={`${createPageUrl('StudentDetail')}?id=${s.id}`}>{s.full_name}</Link>
                  <div className="text-xs text-gray-500">{s.student_code}{s.phone ? ` · ${s.phone}` : ''}</div>
                </td>
                <td className="px-3 py-2">{s.cs_name || '—'}</td>
                <td className="px-3 py-2 whitespace-nowrap">{dubai(s.onboarded_at)}</td>
                <td className="px-3 py-2">
                  {!s.call ? <span className="text-gray-500">Not booked</span>
                    : s.call.status === 'booked' ? <span><Pill s={statusOf(s.call)} /> <span className="text-xs text-gray-600">{dubai(s.call.call_at)} · {s.call.desk_name}</span></span>
                    : <span><Pill s="sent_back" /> <span className="text-xs text-gray-600">{SEND_BACK[s.call.reason]}{s.call.outcome_note ? ` — ${s.call.outcome_note}` : ''}</span></span>}
                </td>
                <td className="px-3 py-2 text-right">
                  <Button size="sm" variant={s.call?.status === 'booked' ? 'outline' : 'default'} onClick={() => setBooking(s)}>
                    {s.call?.status === 'booked' ? 'Change' : s.call ? 'Book again' : 'Book MT5 call'}
                  </Button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <BookMt5CallDialog open={!!booking} onOpenChange={(o) => !o && setBooking(null)} student={booking} current={booking?.call ?? null} />
    </div>
  );
}

export default function Mt5Calls() {
  const [me, setMe] = useState(null);
  const [view, setView] = useState('needs');
  const [timetable, setTimetable] = useState(false);
  useEffect(() => { base44.auth.me().then(setMe).catch(() => setMe(null)); }, []);
  if (!me) return <div className="p-6"><Skeleton className="h-40 w-full" /></div>;
  // On the desk: the MT5 Desk role, or Broker Admin + MT5 Desk (2026-12-16), who signs in as a broker admin.
  const desk = me.app_role === MT5_DESK_ROLE || me.role_key === 'broker_mt5_desk';

  return (
    <div className="space-y-5 p-4 md:p-6">
      <PageHeader title={desk ? 'My MT5 calls' : 'MT5 calls'} description={desk ? 'Call each student at the booked time and fill in their MT5 account.' : 'Book a call with the MT5 Desk for every new student with no MT5 account yet.'} />
      {desk ? <CallsTable desk /> : (
        <>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant={view === 'needs' ? 'default' : 'outline'} onClick={() => setView('needs')}>Needs MT5</Button>
            <Button size="sm" variant={view === 'calls' ? 'default' : 'outline'} onClick={() => setView('calls')}>Booked calls</Button>
            {/* The Needs-a-call students on the desk's day, in one go (2026-12-25): admins and CS Managers */}
            {(isAdminRole(me.app_role) || me.app_role === 'cs_manager') && (
              <Button size="sm" variant="outline" className="ml-auto" onClick={() => setTimetable(true)}>
                <CalendarClock className="mr-1 h-3.5 w-3.5" />Book Needs-a-call students
              </Button>
            )}
          </div>
          {timetable && <Mt5TimetableDialog open onOpenChange={setTimetable} />}
          {view === 'needs' ? <NeedsMt5 /> : <CallsTable desk={false} />}
        </>
      )}
    </div>
  );
}
