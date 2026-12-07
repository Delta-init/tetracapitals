import React, { useState, useEffect, useMemo } from 'react';
import { base44 } from "@/api/base44Client";
import { useQuery } from "@tanstack/react-query";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Button } from "@/components/ui/button";
import { CheckCircle, XCircle } from "lucide-react";
import TagsPicker from "./TagsPicker";
// A request already saved: the deposit methods with 'Other', which older requests still say (2026-11-13).
import { SAVED_DEPOSIT_METHODS as DEPOSIT_PAYMENT_METHODS, PaymentsList, paymentsOf } from "./payments";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import StudentPayments, { useStudentZohoInvoices, paymentsCount } from "./StudentPayments";
import { partLabel } from "./mt5Cells";

const WITHDRAWAL_PAYMENT_METHODS = [
  'AED TRANSFER',
  'UPI',
  'CARD PAYMENT',
  'USDT',
  'INR TRANSFER',
  'Cash Withdrawal',
  'Bank Withdrawal',
  'Other'
];

export default function ProcessFundingDialog({ transaction, open, onClose, onProcess, currentUser, extraReceipts = null }) {
  const [formData, setFormData] = useState({
    amount_usd: 0,
    payment_method: '',
    mt5_account_id: '',
    mt5_login: '',
    transaction_id: '',
    rejection_reason: '',
    notes: '',
    tags: [],
  });
  const [transactionIdError, setTransactionIdError] = useState('');
  // A bonus already credited in MT5 before it came here (the user, 2026-10-12): approved without a new transaction ID,
  // with a note of when / where it was credited.
  const [alreadyCredited, setAlreadyCredited] = useState(false);
  const [alreadyNote, setAlreadyNote] = useState('');
  const mayMarkCredited = transaction?.type === 'BONUS' && transaction?.status === 'PENDING';
  // A course payment's bonus (2026-10-13): the MT5 bonus to credit is the course's, not the request's amount — that is
  // the payment, in USD, which reports and the commission use.
  const coursePayment = transaction?.type === 'BONUS' ? transaction?.course_payment : null;
  const mt5Bonus = coursePayment ? Number(coursePayment.bonus_usd) || 0 : null;
  // The broker admin may change it as they approve (the user, 2026-10-30) — never above the course's full bonus;
  // the server keeps the CS's as requested_bonus_usd (finance/funding.ts bonusEdit).
  const mayEditBonus = mt5Bonus !== null && transaction?.status === 'PENDING' && !transaction?.bonus_credit
    && ['broker_admin', 'super_admin'].includes(currentUser?.app_role);
  const bonusMost = Number(coursePayment?.bonus_full_usd) > 0 ? Number(coursePayment.bonus_full_usd) : (Number(coursePayment?.requested_bonus_usd ?? mt5Bonus) || mt5Bonus);
  const [bonusUsd, setBonusUsd] = useState('');
  // The transaction ID finance's approval left on it — never the MT5 one: the broker admin types that.
  const financeTxnId = transaction?.status === 'PENDING' && transaction?.finance_approval?.decision === 'approved' ? (transaction?.transaction_id || '') : '';
  // Finance confirmed the payment (the user, 2026-10-15): its amount is settled — the broker admin credits the bonus
  // above and approves, never retypes what was paid (the server refuses a change too, finance/funding.ts financeLock).
  const financeConfirmed = transaction?.type === 'BONUS' && transaction?.status === 'PENDING'
    && transaction?.finance_approval?.state === 'decided' && transaction?.finance_approval?.decision === 'approved';
  const [withdrawalMentorId, setWithdrawalMentorId] = useState('');

  const { data: mt5Accounts = [] } = useQuery({
    queryKey: ['mt5accounts', transaction?.student_id],
    queryFn: async () => {
      if (!transaction?.student_id) return [];
      const accounts = await base44.entities.MT5Account.list();
      return accounts.filter(acc => acc.student_id === transaction.student_id);
    },
    enabled: !!transaction?.student_id && open
  });

  const { data: student, isLoading: isLoadingStudent } = useQuery({
    queryKey: ['student', transaction?.student_id],
    // Just this student, by id (2026-12-07): it read every student to find this one, and Approve sat on
    // "Loading…" until all of them had arrived.
    queryFn: async () => {
      if (!transaction?.student_id) return null;
      return (await base44.entities.Student.get(transaction.student_id)) ?? null;
    },
    enabled: !!transaction?.student_id,
    staleTime: 0
  });

  const { data: allTransactions = [] } = useQuery({
    queryKey: ['all-funding-transactions'],
    queryFn: () => base44.entities.FundingTransaction.list(),
    enabled: open
  });

  // The student's payments beside this request — a tab of its own, to verify against (the user, 2026-10-07).
  const [view, setView] = useState('request');
  useEffect(() => { setView('request'); }, [transaction?.id]);
  const { data: zoho, isLoading: loadingZoho } = useStudentZohoInvoices(open ? transaction?.student_id : null);
  const otherRequests = useMemo(
    () => allTransactions.filter(t => t.student_id && t.student_id === transaction?.student_id && t.id !== transaction?.id)
      .sort((a, b) => String(b.requested_at || b.created_date || '').localeCompare(String(a.requested_at || a.created_date || ''))),
    [allTransactions, transaction?.student_id, transaction?.id],
  );
  const courseFees = Array.isArray(student?.course_fees) ? student.course_fees : [];

  // Product catalog — used to recompute bundled products if a super admin
  // changes the product during approval.
  const { data: bonusTags = [] } = useQuery({
    queryKey: ['transaction-tags-catalog'],
    queryFn: async () => (await base44.entities.TransactionTag.list('name')).filter(t => t.active !== false),
    staleTime: 5 * 60_000,
  });

  // Commission credits generated by THIS transaction — who got paid, at what
  // level and how much (same breakdown as the Bonus/Deposit Commission reports).
  const { data: txCredits = [] } = useQuery({
    queryKey: ['tx-credits', transaction?.id],
    queryFn: () => base44.entities.CommissionCredit.filter({ transaction_id: transaction.id }),
    enabled: !!transaction?.id && open,
  });

  // Build co-managed mentor options for withdrawal attribution
  const coManagedMentorOptions = useMemo(() => {
    if (!student || !transaction || transaction.type !== 'WITHDRAWAL') return [];
    let coMentors = [];
    if (student.co_mentors_details) {
      try {
        coMentors = typeof student.co_mentors_details === 'string'
          ? JSON.parse(student.co_mentors_details)
          : student.co_mentors_details;
      } catch (_) {}
    }
    if (!Array.isArray(coMentors) || coMentors.length === 0) return [];
    const options = [{ id: student.primary_mentor_id, name: student.primary_mentor_name }];
    coMentors.forEach(cm => {
      if (!options.find(o => o.id === cm.mentor_id)) {
        options.push({ id: cm.mentor_id, name: cm.mentor_name });
      }
    });
    return options;
  }, [student, transaction]);

  const isCoManagedWithdrawal = coManagedMentorOptions.length > 0;

  useEffect(() => {
    if (transaction) {
      setFormData({
        amount_usd: transaction.amount_usd || 0,
        payment_method: transaction.payment_method || '',
        mt5_account_id: transaction.mt5_account_id || '',
        mt5_login: transaction.mt5_login || '',
        transaction_id: transaction.status === 'PENDING' && transaction.finance_approval?.decision === 'approved' ? '' : (transaction.transaction_id || ''),
        rejection_reason: transaction.rejection_reason || '',
        notes: transaction.notes || '',
        // Carry ALL existing tags through: tags[0] is the primary product and
        // tags[1..] are bundled products auto-included with it (kept for the record).
        tags: Array.isArray(transaction.tags) ? [...transaction.tags] : [],
      });
      setTransactionIdError('');
      setWithdrawalMentorId('');
      setAlreadyCredited(false);
      setAlreadyNote('');
      setBonusUsd(transaction.type === 'BONUS' && transaction.course_payment ? String(Number(transaction.course_payment.bonus_usd) || 0) : '');
    }
  }, [transaction]);

  const handleApprove = async () => {
    const credited = mayMarkCredited && alreadyCredited;
    if (credited && alreadyNote.trim().length < 3) {
      setTransactionIdError('Say when or where it was credited');
      return;
    }
    // The transaction ID is optional (the user, 2026-10-25).
    // A sales-close bonus credit has no product (see the box below), so only other bonuses need one.
    if (transaction.type === 'BONUS' && !transaction.bonus_credit && (!formData.tags || formData.tags.length === 0)) {
      setTransactionIdError('Please pick a product for this bonus before approving');
      return;
    }
    const newBonus = mayEditBonus ? Math.round(Number(bonusUsd) * 100) / 100 : mt5Bonus;
    if (mayEditBonus && (bonusUsd === '' || !Number.isFinite(newBonus) || newBonus < 0 || newBonus > bonusMost)) {
      setTransactionIdError(`The MT5 bonus must be between $0 and $${bonusMost.toLocaleString('en-US')}`);
      return;
    }

    setTransactionIdError('');
    
    const selectedMT5Account = mt5Accounts.find(acc => acc.id === formData.mt5_account_id);
    
    const selectedWithdrawalMentor = isCoManagedWithdrawal && withdrawalMentorId
      ? coManagedMentorOptions.find(m => m.id === withdrawalMentorId)
      : null;

    const updatedData = {
      ...formData,
      mt5_login: formData.mt5_account_id ? (selectedMT5Account?.mt5_login || formData.mt5_login) : formData.mt5_login,
      initiating_mentor_id: transaction.type === 'WITHDRAWAL'
        ? (isCoManagedWithdrawal ? selectedWithdrawalMentor?.id : transaction.primary_mentor_id)
        : (transaction.initiating_mentor_id || undefined),
      initiating_mentor_name: transaction.type === 'WITHDRAWAL'
        ? (isCoManagedWithdrawal ? selectedWithdrawalMentor?.name : transaction.primary_mentor_name)
        : (transaction.initiating_mentor_name || undefined),
      status: 'APPROVED',
      ...(mayEditBonus && newBonus !== mt5Bonus ? { credit_bonus_usd: newBonus } : {}),
      // Finance's ID, kept beside the MT5 one that replaces it.
      ...(financeTxnId && formData.transaction_id !== financeTxnId ? { finance_transaction_id: financeTxnId } : {}),
      ...(credited ? {
        already_credited: { at: new Date().toISOString(), by_id: currentUser?.id || '', by_name: currentUser?.full_name || currentUser?.email || '', note: alreadyNote.trim().slice(0, 300) },
        notes: [formData.notes, `Already credited in MT5 — ${alreadyNote.trim()}`].filter(Boolean).join('\n'),
      } : {}),
    };

    // Auto-upgrade student from Level 1 to Level 2 on first approved deposit
    if (transaction.type === 'DEPOSIT' && student?.student_level === 'LEVEL_1') {
      const previousApprovedDeposits = allTransactions.filter(
        t => t.student_id === transaction.student_id && t.type === 'DEPOSIT' && t.status === 'APPROVED' && t.id !== transaction.id
      );
      if (previousApprovedDeposits.length === 0) {
        await base44.entities.Student.update(transaction.student_id, { student_level: 'LEVEL_2' });
      }
    }
    // Update co_mentors_details via backend function
    console.log('initiating_mentor_id:', transaction.initiating_mentor_id, '| type:', transaction.type);
    if (transaction.type === 'DEPOSIT') {
      // Update co-mentor contribution if initiating mentor exists
      if (transaction.initiating_mentor_id) {
        try {
          await base44.functions.invoke('updateCoMentorContribution', {
            student_id: transaction.student_id,
            mentor_id: transaction.initiating_mentor_id
          });
        } catch (err) { console.error('Failed to update co-mentor contribution:', err); }
      }
      // Also update primary mentor's entry in co_mentors_details if they have one
      if (transaction.primary_mentor_id) {
        try {
          await base44.functions.invoke('updateCoMentorContribution', {
            student_id: transaction.student_id,
            mentor_id: transaction.primary_mentor_id
          });
        } catch (err) { console.error('Failed to update primary mentor contribution:', err); }
      }
    }

    // Withdrawal deductions for co-managed clients are handled via CoManageCalculator tool
    // No additional processing needed here

    onProcess(updatedData);
  };

  const handleReject = () => {
    const updatedData = {
      ...formData,
      status: 'REJECTED'
    };
    
    onProcess(updatedData);
  };

  if (!transaction) return null;

  return (
    <Dialog open={open} onOpenChange={onClose}>
      <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Process Funding Request</DialogTitle>
        </DialogHeader>

        <Tabs value={view} onValueChange={setView}>
          <TabsList className="w-full justify-start">
            <TabsTrigger value="request">Request</TabsTrigger>
            <TabsTrigger value="payments">Payments ({paymentsCount(zoho, courseFees, otherRequests)})</TabsTrigger>
          </TabsList>
          <TabsContent value="request" className="space-y-4">
        {/* A bonus Delta Finance approved: its payment is confirmed — credit the bonus in MT5, then approve. */}
        {transaction.type === 'BONUS' && transaction.status === 'PENDING' && transaction.finance_approval?.state === 'decided' && transaction.finance_approval?.decision === 'approved' && (
          <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-900">
            Delta Finance approved the payment{transaction.finance_approval.decided_by_name ? ` (${transaction.finance_approval.decided_by_name})` : ''}
            {transaction.transaction_id ? ` — transaction ID ${transaction.transaction_id}` : ''}.
            {transaction.course_payment?.bonus_usd ? ` Credit the $${transaction.course_payment.bonus_usd} MT5 bonus` : ' Credit the bonus'}
            {transaction.mt5_login ? ` in ${transaction.mt5_login}` : ''}, then approve.
            {transaction.finance_approval.note && <span className="block text-xs text-emerald-800">Accounts: {transaction.finance_approval.note}</span>}
            {transaction.course_invoice?.invoice_number && (
              <span className="block text-xs text-emerald-800">
                Recorded on invoice {transaction.course_invoice.invoice_number}
                {transaction.course_invoice.receipt_number ? ` · receipt ${transaction.course_invoice.receipt_number}` : ''}
                {' · '}{`${transaction.course_invoice.currency || 'AED'} ${((transaction.course_invoice.balance_minor || 0) / 100).toLocaleString('en-US')}`} left on it
              </span>
            )}
          </div>
        )}

        <div className="space-y-4">
          <div className="bg-gray-50 rounded-lg p-4 space-y-2">
            <div className="grid grid-cols-2 gap-2 text-sm">
              <div>
                <span className="text-gray-600">Type:</span>
                <span className="ml-2 font-semibold">{transaction.type}</span>
              </div>
              <div>
                <span className="text-gray-600">Student:</span>
                <span className="ml-2 font-semibold">{transaction.student_name}</span>
              </div>
              <div>
                <span className="text-gray-600">Code:</span>
                <span className="ml-2 font-mono font-semibold">{transaction.student_code}</span>
              </div>
              <div>
                <span className="text-gray-600">Student Level:</span>
                <span className={`ml-2 font-semibold ${student?.student_level === 'LEVEL_1' ? 'text-yellow-700' : 'text-green-700'}`}>
                  {student?.student_level || 'Unknown'}
                </span>
              </div>
              <div className="col-span-2">
                <span className="text-gray-600">Meeting Conducted By:</span>
                <span className="ml-2 font-semibold">{transaction.meeting_mentor_name || '—'}</span>
              </div>
            </div>
          </div>

          {mt5Bonus !== null && (
            <div className="rounded-lg border-2 border-emerald-300 bg-emerald-50 p-4">
              <p className="text-sm font-medium text-emerald-800">MT5 bonus to credit</p>
              {mayEditBonus ? (
                <div className="my-1 flex flex-wrap items-center gap-2">
                  <span className="text-2xl font-bold text-emerald-700">$</span>
                  <Input
                    type="number" min="0" max={bonusMost} step="0.01"
                    value={bonusUsd}
                    onChange={(e) => setBonusUsd(e.target.value)}
                    className="h-10 w-40 bg-white text-xl font-bold text-emerald-700"
                    aria-label="MT5 bonus to credit (USD)"
                  />
                  {bonusUsd !== '' && Number(bonusUsd) !== mt5Bonus && (
                    <span className="text-xs text-emerald-800">was ${mt5Bonus.toLocaleString('en-US')} · up to ${bonusMost.toLocaleString('en-US')}</span>
                  )}
                  {(bonusUsd === '' || Number(bonusUsd) < 0 || Number(bonusUsd) > bonusMost) && (
                    <span className="w-full text-xs font-medium text-red-600">Between $0 and ${bonusMost.toLocaleString('en-US')}</span>
                  )}
                </div>
              ) : (
                <p className="text-2xl font-bold text-emerald-700">${mt5Bonus.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</p>
              )}
              {Number(coursePayment.requested_bonus_usd) >= 0 && coursePayment.bonus_changed && (
                <p className="text-xs text-emerald-800/80">The CS asked for ${Number(coursePayment.requested_bonus_usd).toLocaleString('en-US')} — changed by {coursePayment.bonus_changed.by_name || 'a broker admin'}</p>
              )}
              <p className="text-xs text-emerald-800/80">
                {coursePayment.product || 'Course'} · {coursePayment.kind === 'partial' ? 'partial payment' : coursePayment.kind === 'full' ? 'full payment' : 'payment'}
                {Number(coursePayment.paid_today_aed) > 0 ? ` of AED ${Number(coursePayment.paid_today_aed).toLocaleString('en-US')}` : ''}
                {Number(coursePayment.hold_aed) > 0 ? ` · AED ${Number(coursePayment.hold_aed).toLocaleString('en-US')} on hold` : ''}
                {mt5Bonus === 0 ? ' — no bonus to credit yet' : ''}
              </p>
            </div>
          )}

          <div className="space-y-2 bg-blue-50 p-4 rounded-lg border-2 border-blue-200">
            <Label htmlFor="amount_usd" className="text-base font-semibold">
              {financeConfirmed ? 'Payment received (USD) — confirmed by Delta Finance' : mt5Bonus !== null ? 'Payment received (USD) - Editable' : 'Amount (USD) - Editable'}
            </Label>
            {mt5Bonus !== null && (
              <p className="text-xs text-slate-500">
                What the student paid, in USD — used for reports and the commission, not what you credit in MT5.
                {financeConfirmed ? ' Finance approved this payment, so it stays as it is: credit the MT5 bonus shown above.' : ''}
                {transaction.amount_currency === 'INR' && Number(transaction.amount_original) > 0
                  ? ` Paid INR ${Number(transaction.amount_original).toLocaleString('en-US')}.` : ''}
              </p>
            )}
            <Input
              id="amount_usd"
              type="number"
              step="0.01"
              value={formData.amount_usd}
              onChange={(e) => setFormData({ ...formData, amount_usd: parseFloat(e.target.value) || 0 })}
              placeholder="Enter amount in USD"
              className="text-lg font-semibold"
              readOnly={financeConfirmed}
              disabled={financeConfirmed}
            />
          </div>

          {/* The bonus promised at a sales close: raised with no product, and it earns no commission
              (backend creditCommission skips bonus credits) — nothing to pick, for anyone. */}
          {transaction.type === 'BONUS' && transaction.bonus_credit && (
            <div className="space-y-1 bg-violet-50 p-4 rounded-lg border-2 border-violet-200">
              <p className="text-base font-semibold">
                Sales-close bonus — no product needed
                {/* Credited in halves when the course is part paid (2026-10-27). */}
                {transaction.bonus_part && <span className="ml-2 rounded-full bg-violet-200 px-2 py-0.5 text-xs font-medium text-violet-900">{partLabel(transaction)}</span>}
              </p>
              <p className="text-sm text-violet-900">
                Promised at the sales close
                {transaction.sales_close?.course ? ` (${transaction.sales_close.course}${transaction.sales_close.invoice_number ? `, invoice ${transaction.sales_close.invoice_number}` : ''})` : ''}.
                {transaction.bonus_part === 'first_half' && ' The course is part paid: credit this half now — the rest comes as its own request once it is paid in full.'}
                {transaction.bonus_part === 'rest' && ' The first half was credited; the course is now paid in full — credit the rest.'}
                {' '}No commission on it — credit it in MT5, then approve.
              </p>
            </div>
          )}

          {/* Tag editor — visible only for BONUS transactions. Super admins can
              change the tag before approving; other roles see it read-only. */}
          {transaction.type === 'BONUS' && !transaction.bonus_credit && (
            <div className="space-y-2 bg-amber-50 p-4 rounded-lg border-2 border-amber-200">
              <Label className="text-base font-semibold">
                Product
                {currentUser?.app_role === 'super_admin'
                  ? <span className="ml-2 text-xs font-normal text-amber-700">(super admin can change before approval)</span>
                  : <span className="ml-2 text-xs font-normal text-gray-500">(only super admins can change this)</span>}
              </Label>
              {currentUser?.app_role === 'super_admin' ? (
                <TagsPicker
                  value={formData.tags}
                  onChange={(picked) => {
                    // Re-derive bundled products when the primary product changes.
                    const primary = picked[0];
                    const product = bonusTags.find(t => t.name === primary);
                    const included = Array.isArray(product?.includes)
                      ? product.includes.filter(n => n && n !== primary)
                      : [];
                    setFormData({ ...formData, tags: primary ? [primary, ...included] : [] });
                  }}
                />
              ) : (
                <p className="text-sm font-medium">
                  {formData.tags?.[0] || <span className="text-gray-500 italic">No product set</span>}
                </p>
              )}
              {formData.tags.length > 1 && (
                <p className="text-xs text-green-700 font-medium">
                  Includes (no extra charge): {formData.tags.slice(1).join(', ')}
                </p>
              )}
            </div>
          )}

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="space-y-2">
              <Label htmlFor="payment_method">Payment Method</Label>
              <Select
                value={formData.payment_method}
                onValueChange={(value) => setFormData({ ...formData, payment_method: value })}
              >
                <SelectTrigger>
                  <SelectValue placeholder="Select payment method" />
                </SelectTrigger>
                <SelectContent>
                  {(transaction?.type === 'WITHDRAWAL' ? WITHDRAWAL_PAYMENT_METHODS : DEPOSIT_PAYMENT_METHODS).map((method) => (
                    <SelectItem key={method} value={method}>
                      {method}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-2">
              <Label htmlFor="mt5_account">MT5 Account</Label>
              <Select
                value={formData.mt5_account_id}
                onValueChange={(value) => setFormData({ ...formData, mt5_account_id: value })}
              >
                <SelectTrigger>
                  <SelectValue placeholder="Select MT5 account" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={null}>None</SelectItem>
                  {mt5Accounts.map((account) => (
                    <SelectItem key={account.id} value={account.id}>
                      {account.mt5_login} ({account.platform})
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-2 md:col-span-2">
              <Label htmlFor="mt5_login">MT5 Login (Manual)</Label>
              <Input
                id="mt5_login"
                value={formData.mt5_login}
                onChange={(e) => setFormData({ ...formData, mt5_login: e.target.value })}
                placeholder="Or enter manually"
                disabled={!!formData.mt5_account_id}
              />
            </div>

            {mayMarkCredited && (
              <div className={`space-y-2 rounded-lg border p-3 md:col-span-2 ${alreadyCredited ? 'border-emerald-300 bg-emerald-50/60' : 'border-slate-200'}`}>
                <label className="flex cursor-pointer items-center gap-2 text-sm font-medium text-slate-800">
                  <input type="checkbox" className="h-4 w-4 accent-emerald-600" checked={alreadyCredited}
                    onChange={(e) => { setAlreadyCredited(e.target.checked); setTransactionIdError(''); }} />
                  Already credited in MT5
                </label>
                <p className="text-xs text-slate-500">The bonus was credited before it came here — approve it without crediting again. The transaction ID is optional; type the earlier one if you have it.</p>
                {alreadyCredited && (
                  <Input value={alreadyNote} onChange={(e) => { setAlreadyNote(e.target.value); setTransactionIdError(''); }}
                    placeholder="When / where it was credited, e.g. credited by hand on 3 Oct" />
                )}
              </div>
            )}

            <div className="space-y-2 md:col-span-2">
              <Label htmlFor="transaction_id">
                Transaction ID <span className="text-xs font-normal text-slate-500">(optional)</span>
              </Label>
              <Input
                id="transaction_id"
                value={formData.transaction_id}
                onChange={(e) => {
                  setFormData({ ...formData, transaction_id: e.target.value });
                  setTransactionIdError('');
                }}
                placeholder="Transaction ID, if there is one"
                className={transactionIdError ? 'border-red-500' : ''}
              />
              {financeTxnId && <p className="text-xs text-slate-500">Finance's ID: {financeTxnId} — type the MT5 transaction ID here.</p>}
              {transactionIdError && (
                <p className="text-sm text-red-600">{transactionIdError}</p>
              )}
              {/* A transaction ID another request has: allowed now, and said so (2026-10-25). */}
              {(() => {
                const id = formData.transaction_id?.trim();
                const other = id && allTransactions.find((t) => String(t.transaction_id ?? '') === id && t.id !== transaction.id);
                return other ? (
                  <p className="text-xs text-amber-700">Same transaction ID as {other.student_code || other.student_name || 'another request'} — it will still be approved.</p>
                ) : null;
              })()}
            </div>

            {isCoManagedWithdrawal && (
              <div className="space-y-2 md:col-span-2">
                <Label className="text-base font-semibold text-orange-700">Attribute Withdrawal To *</Label>
                <Select value={withdrawalMentorId} onValueChange={setWithdrawalMentorId}>
                  <SelectTrigger className="border-orange-300 focus:ring-orange-400">
                    <SelectValue placeholder="Select mentor to attribute withdrawal to" />
                  </SelectTrigger>
                  <SelectContent>
                    {coManagedMentorOptions.map(m => (
                      <SelectItem key={m.id} value={m.id}>{m.name}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <p className="text-xs text-orange-600">This is a co-managed client. Select which mentor's net deposit this withdrawal reduces.</p>
              </div>
            )}

            <div className="space-y-2 md:col-span-2">
              <Label htmlFor="rejection_reason">Rejection Reason</Label>
              <Input
                id="rejection_reason"
                value={formData.rejection_reason}
                onChange={(e) => setFormData({ ...formData, rejection_reason: e.target.value })}
                placeholder="Enter reason if rejecting..."
              />
            </div>

            <div className="space-y-2 md:col-span-2">
              <Label htmlFor="notes">Notes</Label>
              <Textarea
                id="notes"
                value={formData.notes}
                onChange={(e) => setFormData({ ...formData, notes: e.target.value })}
                placeholder="Add any notes..."
                rows={3}
              />
            </div>
          </div>

          {/* How it was paid — each payment with its method, amount and receipt */}
          {paymentsOf(transaction).some(p => p.receipt_url) && (
            <div className="space-y-2">
              <Label>{paymentsOf(transaction).length > 1 ? `Payments (${paymentsOf(transaction).length})` : 'Payment receipt'}</Label>
              <PaymentsList tx={transaction} />
            </div>
          )}

          {/* Receipts from elsewhere — finance's receipt for the invoice a sales-close bonus belongs to (MT5 Approvals) */}
          {extraReceipts?.payments?.length > 0 && (
            <div className="space-y-2">
              <Label>{extraReceipts.payments.length > 1 ? `Receipts (${extraReceipts.payments.length})` : 'Receipt'}</Label>
              <PaymentsList tx={extraReceipts} />
            </div>
          )}

          {/* Commission credited by this transaction — staff, level and amount. */}
          {txCredits.length > 0 && (
            <div className="space-y-2">
              <Label className="text-base font-semibold">Commission Credited</Label>
              <div className="rounded-lg border overflow-hidden">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="bg-gray-50 border-b">
                      <th className="text-left px-3 py-2 font-semibold text-gray-600">Staff</th>
                      <th className="text-center px-3 py-2 font-semibold text-gray-600">Level</th>
                      <th className="text-center px-3 py-2 font-semibold text-gray-600">%</th>
                      <th className="text-right px-3 py-2 font-semibold text-gray-600">Commission</th>
                    </tr>
                  </thead>
                  <tbody>
                    {[...txCredits].sort((a, b) => (a.level || 0) - (b.level || 0)).map((c, i) => (
                      <tr key={c.id || i} className="border-b last:border-0">
                        <td className="px-3 py-2 font-medium text-gray-900">{c.recipient_name || '—'}</td>
                        <td className="px-3 py-2 text-center">L{c.level}</td>
                        <td className="px-3 py-2 text-center text-gray-500">{c.percentage}%</td>
                        <td className={`px-3 py-2 text-right font-bold ${(c.commission_usd || 0) < 0 ? 'text-red-600' : 'text-emerald-700'}`}>
                          ${(c.commission_usd || 0).toFixed(2)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr className="bg-gray-100 border-t-2 font-bold">
                      <td colSpan={3} className="px-3 py-2 text-gray-700">Total ({txCredits.length})</td>
                      <td className="px-3 py-2 text-right text-emerald-700">
                        ${txCredits.reduce((s, c) => s + (c.commission_usd || 0), 0).toFixed(2)}
                      </td>
                    </tr>
                  </tfoot>
                </table>
              </div>
            </div>
          )}
        </div>
          </TabsContent>
          <TabsContent value="payments">
            <StudentPayments studentName={transaction.student_name} fees={courseFees} others={otherRequests} zoho={zoho} loading={loadingZoho} />
          </TabsContent>
        </Tabs>

        <DialogFooter className="flex gap-2">
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="destructive"
            onClick={handleReject}
            className="flex items-center gap-2"
          >
            <XCircle className="h-4 w-4" />
            Reject
          </Button>
          <Button
            onClick={handleApprove}
            disabled={isLoadingStudent || (isCoManagedWithdrawal && !withdrawalMentorId)}
            className="bg-emerald-600 hover:bg-emerald-700 flex items-center gap-2 disabled:opacity-50"
          >
            <CheckCircle className="h-4 w-4" />
            {isLoadingStudent ? 'Loading...' : 'Approve'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}