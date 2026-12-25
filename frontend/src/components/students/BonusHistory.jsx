import { useState } from 'react';
import { format } from 'date-fns';
import { useQuery } from '@tanstack/react-query';
import { History } from 'lucide-react';
import { base44 } from '@/api/base44Client';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';

/* Each step of a student's bonuses, newest first (the user, 2026-12-25) — the server's getStudentBonusHistory. */

const KIND = {
  raised: ['Raised', 'bg-blue-500'],
  passed: ['Finance approved', 'bg-sky-400'],
  approved: ['Approved', 'bg-emerald-500'],
  rejected: ['Rejected', 'bg-red-500'],
  sent_back: ['Sent back', 'bg-amber-500'],
  corrected: ['Corrected', 'bg-indigo-400'],
  not_credited: ['Not credited', 'bg-rose-400'],
  deleted: ['Deleted', 'bg-slate-400'],
  closed: ['Closed', 'bg-teal-500'],
};
const FIRST = 8;

/** `version` changes with the student's requests, so a decision made on this page is read again. */
export default function BonusHistory({ studentId, version = '' }) {
  const [all, setAll] = useState(false);
  const { data, isLoading, error } = useQuery({
    queryKey: ['student-bonus-history', studentId, version],
    queryFn: async () => (await base44.functions.invoke('getStudentBonusHistory', { studentId })).data,
    enabled: !!studentId,
    retry: false,
  });
  const events = data?.events || [];
  const shown = all ? events : events.slice(0, FIRST);

  return (
    <Card className="border-gray-200">
      <CardHeader className="border-b border-gray-100 bg-slate-50/70">
        <CardTitle className="flex items-center gap-2 text-lg font-semibold"><History className="h-5 w-5 text-slate-500" /> Bonus history{events.length > 0 && ` (${events.length})`}</CardTitle>
      </CardHeader>
      <CardContent className="p-4 sm:p-6">
        {isLoading ? <p className="text-sm text-gray-500">Loading bonus history…</p>
          : error ? <p className="text-sm text-red-600">The bonus history could not be loaded.</p>
            : events.length === 0 ? <p className="text-sm text-gray-500">No bonus for this student yet.</p>
              : (<>
                <ol className="relative ml-2 border-l border-gray-200">
                  {shown.map((e, i) => {
                    const [label, dot] = KIND[e.kind] || ['Bonus', 'bg-gray-400'];
                    return (
                      <li key={`${e.at}-${i}`} className="mb-5 ml-5 last:mb-0">
                        <span className={`absolute -left-[5px] mt-1.5 h-2.5 w-2.5 rounded-full ring-4 ring-white ${dot}`} />
                        <p className="whitespace-pre-line break-words text-sm text-gray-900"><span className="font-semibold">{label}</span> · {e.text}</p>
                        <p className="mt-0.5 flex flex-wrap gap-x-2 text-xs text-gray-500">
                          <span>{format(new Date(e.at), 'd MMM yyyy, HH:mm')}</span>
                          {e.by && <span>· by {e.by}</span>}
                          {e.mt5_login && <span>· MT5 <span className="font-mono">{e.mt5_login}</span></span>}
                          {e.transaction_id && <span className="font-mono">· {e.transaction_id}</span>}
                        </p>
                      </li>
                    );
                  })}
                </ol>
                {events.length > FIRST && <Button variant="outline" size="sm" className="mt-4" onClick={() => setAll(!all)}>{all ? 'Show fewer' : `Show all ${events.length}`}</Button>}
              </>)}
      </CardContent>
    </Card>
  );
}
