import { localFromAed } from '@/components/utils/displayCurrency';
import { SentBackNotice } from '@/components/funding/corrections';
import { useMemo, useState } from 'react';
import { format } from 'date-fns';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Paged, TablePagination } from '@/components/common/TablePagination';
import { Gift, GraduationCap, TrendingDown, TrendingUp, Wallet } from 'lucide-react';
import { useQuery } from '@tanstack/react-query';
import { base44 } from '@/api/base44Client';
import TagChips from '@/components/funding/TagChips';
import BonusHistory from '@/components/students/BonusHistory';
import { AmountCell, PaidCell, bonusUsdOf, studentInfoOf, sourceOf } from '@/components/funding/mt5Cells';
import { useFinanceLink, WithAccountsBadge, FinanceApprovalNote } from '@/components/funding/FinanceApproval';
import { isWithAccounts } from '@/components/utils/FundingAccessControl';

/* ────────────────────────────────────────────────────────────────────────────
   A student's funding requests, every one (the user, 2026-10-05): deposits,
   withdrawals and bonuses — the sales-close bonus credits too — pending,
   approved and rejected, with what each came with: the product, the MT5 login,
   its payments and their receipts, who raised it, and why one was turned down.
   The totals are the approved deposits and withdrawals, as before.
──────────────────────────────────────────────────────────────────────────── */

const STATUSES = { all: 'All', PENDING: 'Pending', APPROVED: 'Approved', REJECTED: 'Rejected' };
const TYPES = { all: 'Every type', DEPOSIT: 'Deposits', WITHDRAWAL: 'Withdrawals', BONUS: 'Bonuses' };
const TYPE_STYLE = {
  DEPOSIT: 'bg-blue-50 text-blue-700 border-blue-200',
  WITHDRAWAL: 'bg-purple-50 text-purple-700 border-purple-200',
  BONUS: 'bg-amber-50 text-amber-800 border-amber-200',
};
const STATUS_STYLE = {
  PENDING: 'bg-amber-100 text-amber-800 border-amber-200',
  APPROVED: 'bg-emerald-100 text-emerald-800 border-emerald-200',
  REJECTED: 'bg-red-100 text-red-800 border-red-200',
};
const money = (n) => `$${(Number(n) || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const typeLabel = (t) => (t.bonus_credit ? 'Bonus credit' : t.type === 'DEPOSIT' ? 'Deposit' : t.type === 'WITHDRAWAL' ? 'Withdrawal' : t.type === 'BONUS' ? 'Bonus' : t.type);

/** Who raised it — their CS, the senior mentor or a co-mentor, said so. */
function AddedBy({ txn, student }) {
  if (!txn.initiating_mentor_name) return <span className="text-gray-400">-</span>;
  let co = [];
  try { co = typeof student.co_mentors_details === 'string' ? JSON.parse(student.co_mentors_details) : student.co_mentors_details || []; } catch { co = []; }
  const role = txn.initiating_mentor_id === student.primary_mentor_id ? 'Primary'
    : txn.initiating_mentor_id === student.senior_mentor_id ? 'Senior'
      : Array.isArray(co) && co.some(cm => cm.mentor_id === txn.initiating_mentor_id) ? 'Co-Mentor' : '';
  return <>{txn.initiating_mentor_name}{role && <span className="block text-xs text-gray-500">({role})</span>}</>;
}

export default function StudentFundingCard({ student, transactions: requests = [], loading = false }) {
  // A bonus credited from a "Bonus not credited?" request that named no funding request: a row of its own (2026-12-25).
  const { data: credited } = useQuery({
    queryKey: ['student-credited-bonuses', student?.id],
    queryFn: async () => (await base44.functions.invoke('getStudentCreditedBonuses', { studentId: student.id })).data,
    enabled: !!student?.id,
    retry: false,
  });
  const transactions = useMemo(() => (credited?.rows?.length
    ? [...requests, ...credited.rows].sort((a, b) => String(b.requested_at || '').localeCompare(String(a.requested_at || '')))
    : requests), [requests, credited]);
  const financeOn = useFinanceLink();
  const [status, setStatus] = useState('all');
  const [type, setType] = useState('all');

  const approved = (t) => t.status === 'APPROVED';
  const totalDeposits = transactions.filter(t => t.type === 'DEPOSIT' && approved(t)).reduce((s, t) => s + (t.amount_usd || 0), 0);
  const totalWithdrawals = transactions.filter(t => t.type === 'WITHDRAWAL' && approved(t)).reduce((s, t) => s + (t.amount_usd || 0), 0);
  // Bonuses: what was approved for their MT5, and what still waits (2026-12-25) — never part of the net deposit.
  const bonusSum = (s) => transactions.filter(t => t.type === 'BONUS' && t.status === s).reduce((sum, t) => sum + bonusUsdOf(t), 0);
  const totalBonus = bonusSum('APPROVED'), pendingBonus = bonusSum('PENDING');
  const ofType = useMemo(() => transactions.filter(t => type === 'all' || t.type === type), [transactions, type]);
  const count = (s) => (s === 'all' ? ofType.length : ofType.filter(t => t.status === s).length);
  const rows = ofType.filter(t => status === 'all' || t.status === status);

  const TH = ({ children }) => <th className="whitespace-nowrap p-3 text-left text-sm font-semibold text-gray-700">{children}</th>;

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5">
        {[
          { label: 'Total Deposits', value: totalDeposits, icon: TrendingUp, tone: 'from-blue-100 to-blue-200 text-blue-900' },
          { label: 'Total Withdrawals', value: totalWithdrawals, icon: TrendingDown, tone: 'from-purple-100 to-purple-200 text-purple-900' },
          { label: 'Net Deposit', value: totalDeposits - totalWithdrawals, icon: Wallet, tone: 'from-emerald-100 to-emerald-200 text-emerald-900' },
          { label: 'Total Bonus', value: totalBonus, icon: Gift, tone: 'from-rose-100 to-rose-200 text-rose-900', note: pendingBonus > 0 ? `${money(pendingBonus)} pending` : '' },
        ].map(({ label, value, icon: Icon, tone, note }) => (
          <Card key={label} className={`border-none bg-gradient-to-br shadow-sm ${tone}`}>
            <CardContent className="flex items-center justify-between p-4">
              <div>
                <p className="text-sm font-medium">{label}</p>
                <p className="mt-1 text-2xl font-bold">{loading ? '…' : money(value)}</p>
                {note && !loading && <p className="text-xs">{note}</p>}
              </div>
              <Icon className="h-7 w-7 opacity-70" />
            </CardContent>
          </Card>
        ))}
        <CourseBalanceBox studentId={studentIdOf(transactions, student)} />
      </div>

      <Card className="border-gray-200">
        <CardHeader className="border-b border-gray-100 bg-slate-50/70">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <CardTitle className="text-lg font-semibold">Funding requests ({transactions.length})</CardTitle>
            <Select value={type} onValueChange={(v) => v && setType(v)}>
              <SelectTrigger className="h-9 w-full sm:w-44" aria-label="Type"><SelectValue /></SelectTrigger>
              <SelectContent>{Object.entries(TYPES).map(([k, l]) => <SelectItem key={k} value={k}>{l}</SelectItem>)}</SelectContent>
            </Select>
          </div>
          {/* Pending / Approved / Rejected, with how many — scrolls sideways on a phone */}
          <div className="-mx-1 mt-3 flex gap-1.5 overflow-x-auto px-1 pb-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
            {Object.entries(STATUSES).map(([k, l]) => (
              <button
                key={k}
                type="button"
                onClick={() => setStatus(k)}
                aria-pressed={status === k}
                className={`shrink-0 rounded-full border px-3 py-1 text-xs font-medium transition-colors ${status === k ? 'border-brand-navy bg-brand-navy text-white' : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'}`}
              >
                {l} <span className={status === k ? 'text-white/80' : 'text-slate-400'}>{count(k)}</span>
              </button>
            ))}
          </div>
        </CardHeader>
        <CardContent className="p-0">
          {rows.length === 0 ? (
            <p className="py-10 text-center text-sm text-gray-500">
              {loading ? 'Loading funding requests…' : transactions.length ? 'No requests match these filters.' : 'No funding requests for this student yet.'}
            </p>
          ) : (
            <Paged items={rows} resetKey={`${student?.id}|${status}|${type}`} urlKey="funding_page">
              {(pageRows, bar) => (<>
                <div className="overflow-x-auto">
                  <table className="w-full">
                    <thead>
                      <tr className="border-b bg-gray-50">
                        <TH>Date</TH><TH>Type</TH><TH>Amount to credit</TH><TH>Paid by the student</TH><TH>MT5 Login</TH><TH>Txn ID</TH>
                        <TH>Product</TH><TH>Added By</TH><TH>Status</TH><TH>Rejection Reason</TH>
                      </tr>
                    </thead>
                    <tbody>
                      {pageRows.map((txn) => (
                        <tr key={txn.id} className="border-b align-top hover:bg-gray-50">
                          <td className="whitespace-nowrap p-3 text-sm">{txn.requested_at ? format(new Date(txn.requested_at), 'MMM d, yyyy HH:mm') : '-'}</td>
                          <td className="p-3 text-sm">
                            <Badge variant="outline" className={`whitespace-nowrap ${TYPE_STYLE[txn.type] || ''}`}>{typeLabel(txn)}</Badge>
                          </td>
                          {/* As MT5 Approvals shows it (components/funding/mt5Cells.jsx) */}
                          <td className="whitespace-nowrap p-3 text-sm"><AmountCell t={{ ...txn, student: studentInfoOf(student), source: sourceOf(txn) }} original={txn.amount_currency && txn.amount_currency !== 'USD' && txn.amount_original ? `${txn.amount_currency} ${Number(txn.amount_original).toLocaleString('en-US', { maximumFractionDigits: 2 })}` : null} /></td>
                          <td className="min-w-[170px] p-3 text-xs"><PaidCell t={{ ...txn, student: studentInfoOf(student), source: sourceOf(txn) }} title={`${typeLabel(txn)} · ${money(txn.amount_usd)}`} /></td>
                          <td className="p-3 font-mono text-sm">{txn.mt5_login || '-'}</td>
                          <td className="p-3 font-mono text-sm">{txn.transaction_id || '-'}</td>
                          <td className="p-3 text-sm">{txn.tags?.length ? <TagChips tags={txn.tags} /> : <span className="text-gray-400">-</span>}</td>
                          <td className="p-3 text-sm"><AddedBy txn={txn} student={student} /></td>
                          <td className="p-3">
                            {isWithAccounts(txn, financeOn)
                              ? <WithAccountsBadge transaction={txn} />
                              : <Badge variant="outline" className={STATUS_STYLE[txn.status] || 'bg-gray-100 text-gray-800 border-gray-200'}>{txn.status}</Badge>}
                            <FinanceApprovalNote transaction={txn} />
                            {txn.not_credited_row && <p className="mt-1 text-[11px] text-slate-500">From Not credited{txn.approved_by_name ? ` · ${txn.approved_by_name}` : ''}</p>}
                          </td>
                          <td className="max-w-[220px] p-3 text-sm">
                            {txn.status === 'REJECTED' && txn.rejection_reason ? <span className="font-medium text-red-600">{txn.finance_approval?.sent_back ? 'Sent back by accounts — correct it and send it again: ' : ''}{txn.rejection_reason}</span> : <span className="text-gray-400">-</span>}
                            <SentBackNotice tx={txn} email={student?.email} compact />
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <TablePagination {...bar} />
              </>)}
            </Paged>
          )}
        </CardContent>
      </Card>

      <BonusHistory studentId={student?.id} version={transactions.map(t => `${t.id}:${t.status}:${t.updated_date || ''}`).join('|')} />
    </div>
  );
}

const studentIdOf = (transactions, student) => student?.id || transactions?.[0]?.student_id || '';

/** What they still owe on courses recorded here: Bonus instalments and an upgrade in progress (courses/courseBalance.ts). */
function CourseBalanceBox({ studentId }) {
  const { data, isLoading } = useQuery({
    queryKey: ['student-courses', studentId],
    queryFn: async () => (await base44.functions.invoke('getStudentCourses', { studentId })).data,
    enabled: !!studentId,
    retry: false,
  });
  const owing = (data?.balances || []).filter((b) => b.balanceAed > 0);
  const total = owing.reduce((s, b) => s + b.balanceAed, 0);
  const aed = (n) => localFromAed(n, { decimals: true }); // INR on a Bangalore team (2026-10-14)
  return (
    <Card className="border-none bg-gradient-to-br from-amber-100 to-amber-200 text-amber-900 shadow-sm">
      <CardContent className="flex items-start justify-between p-4">
        <div>
          <p className="text-sm font-medium">Course balance</p>
          <p className="mt-1 text-2xl font-bold">{isLoading ? '…' : aed(total)}</p>
          {owing.map((b) => (
            <p key={`${b.source}-${b.course}`} className="text-xs">{b.course}: {aed(b.balanceAed)} <span className="opacity-70">of {aed(b.totalAed)}</span></p>
          ))}
        </div>
        <GraduationCap className="h-7 w-7 opacity-70" />
      </CardContent>
    </Card>
  );
}
