import { useQuery } from '@tanstack/react-query';
import { base44 } from '@/api/base44Client';
import { Card, CardContent } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { BookOpenCheck, Loader2, Users } from 'lucide-react';

/* ────────────────────────────────────────────────────────────────────────────
   How each plan pays (the user, 2026-12-07: "we need to show as plan … we can see this plan"). The plans table only
   counts positions, and a bonus's Junior / Senior levels still read "pool" in Edit though they have gone to the mentor
   who held the meeting since 2026-11-09. This shows each plan the way the server pays it — who gets each position, the
   meeting mentor's share, the pool — with the staff on it (backend functions/commissionPlanSummary.ts; Root's
   Commission plans → CS Portal tab shows the same). Read only: plans are changed with Edit above.
──────────────────────────────────────────────────────────────────────────── */

export const PLAN_SUMMARY_KEY = ['commission-plan-summary'];
const EXAMPLE_AED = 12000;
const aed = (n) => `AED ${Math.round(n).toLocaleString('en-US')}`;

export default function PlanHowItPaysCard() {
  const { data, isLoading, error } = useQuery({
    queryKey: PLAN_SUMMARY_KEY,
    queryFn: async () => (await base44.functions.invoke('getCommissionPlanSummary', {})).data,
  });
  const plans = data?.plans ?? [];

  return (
    <Card>
      <CardContent className="p-0">
        <div className="border-b p-4">
          <h2 className="flex items-center gap-2 text-base font-semibold text-slate-900"><BookOpenCheck className="h-4 w-4 text-indigo-600" /> How each plan pays</h2>
          <p className="mt-1 max-w-3xl text-sm text-slate-500">
            Each plan the way commission is worked out today: who gets every position, the meeting mentor's share and the staff on it.
            To change a plan, use Edit in the table above.
          </p>
        </div>
        {isLoading ? (
          <div className="py-10 text-center text-gray-400"><Loader2 className="mx-auto h-5 w-5 animate-spin" /></div>
        ) : error ? (
          <div className="py-10 text-center text-red-600">{error.message || 'Could not load the plans'}</div>
        ) : plans.length === 0 ? (
          <div className="py-10 text-center text-gray-400">No plans yet.</div>
        ) : (
          <div className="divide-y">
            {plans.map((p) => <PlanBlock key={p.id} plan={p} />)}
          </div>
        )}
        {!!data?.rules?.length && (
          <ul className="list-disc space-y-0.5 border-t bg-slate-50/60 px-8 py-3 text-xs text-slate-500">
            {data.rules.map((r) => <li key={r}>{r}</li>)}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

export function PlanBlock({ plan }) {
  return (
    <div className="space-y-3 p-4">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="text-sm font-semibold text-slate-900">{plan.name}</h3>
        <Badge variant="outline" className={plan.active ? 'border-green-200 bg-green-100 text-green-800' : 'bg-gray-100 text-gray-600'}>{plan.active ? 'Active' : 'Inactive'}</Badge>
        <Badge variant="outline" className="border-slate-200 bg-white text-slate-600">{plan.by_role ? 'Paid by role, in the team' : 'Paid up the Up Head chain'}</Badge>
      </div>
      <div className="grid gap-3 lg:grid-cols-2">
        {plan.methods.map((m) => <MethodTable key={m.keys.join('-')} method={m} />)}
      </div>
      <div className="flex flex-wrap items-start gap-1.5 text-xs text-slate-600">
        <span className="mr-1 inline-flex items-center gap-1 font-medium text-slate-700"><Users className="h-3.5 w-3.5" /> On this plan ({plan.people.length}):</span>
        {plan.people.length === 0 ? <span className="text-slate-400">nobody yet — set it on a person in Personnel</span> : plan.people.map((u) => (
          <span key={u.id} className="rounded-full border border-slate-200 bg-white px-2 py-0.5">
            {u.name}<span className="text-slate-400"> · {u.role_label}{u.team ? ` · ${u.team}` : ''}</span>
          </span>
        ))}
        {plan.inactive_people > 0 && <span className="px-1 py-0.5 text-slate-400">+ {plan.inactive_people} who left</span>}
      </div>
    </div>
  );
}

function MethodTable({ method }) {
  const bonus = !method.keys.includes('deposit');
  return (
    <div className="overflow-hidden rounded-lg border">
      <div className={`flex items-center justify-between px-3 py-2 text-sm font-semibold ${bonus ? 'bg-green-50 text-green-800' : 'bg-blue-50 text-blue-800'}`}>
        <span>{method.label}{bonus ? <span className="ml-1 font-normal text-green-700/80">— bonuses and course payments</span> : null}</span>
        <span>Total {method.total}%</span>
      </div>
      <Table>
        <TableHeader>
          <TableRow className="bg-gray-50">
            <TableHead className="h-8">Position</TableHead>
            <TableHead className="h-8 text-right">%</TableHead>
            <TableHead className="h-8">Who gets it</TableHead>
            {bonus && <TableHead className="h-8 whitespace-nowrap text-right">On {aed(EXAMPLE_AED)}</TableHead>}
          </TableRow>
        </TableHeader>
        <TableBody>
          {method.rows.length === 0 ? (
            <TableRow><TableCell colSpan={bonus ? 4 : 3} className="py-4 text-center text-gray-400">{method.nothing.length ? 'Every position is 0% — pays nobody' : 'No positions set — pays nobody'}</TableCell></TableRow>
          ) : method.rows.map((r) => (
            <TableRow key={`${r.position}-${r.level}`} className={r.kind === 'meeting' ? 'bg-violet-50/70' : undefined}>
              <TableCell className="py-2 font-medium">{r.position}</TableCell>
              <TableCell className={`py-2 text-right font-semibold ${r.kind === 'meeting' ? 'text-violet-700' : 'text-slate-800'}`}>{r.pct}%</TableCell>
              <TableCell className="py-2 text-sm text-slate-600">
                {r.who}
                {r.note && <div className="mt-0.5 text-xs text-violet-700/90">{r.note}</div>}
              </TableCell>
              {bonus && <TableCell className="whitespace-nowrap py-2 text-right text-slate-600">{aed((EXAMPLE_AED * r.pct) / 100)}</TableCell>}
            </TableRow>
          ))}
          {bonus && method.rows.length > 0 && (
            <TableRow className="bg-gray-50/70">
              <TableCell className="py-2 font-semibold" colSpan={3}>Total</TableCell>
              <TableCell className="whitespace-nowrap py-2 text-right font-semibold">{aed((EXAMPLE_AED * method.total) / 100)}</TableCell>
            </TableRow>
          )}
        </TableBody>
      </Table>
      {method.nothing.length > 0 && <div className="border-t px-3 py-1.5 text-xs text-slate-400">Nothing for: {method.nothing.join(', ')}</div>}
    </div>
  );
}
