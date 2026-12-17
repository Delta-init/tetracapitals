import { localFromUsd } from '@/components/utils/displayCurrency';
import React, { useState, useEffect } from 'react';
import PageHeader from '@/components/common/PageHeader';
import { Paged, TablePagination } from '@/components/common/TablePagination';
import StatsCard from '@/components/dashboard/StatsCard';
import { Clock as PendingIcon, CheckCircle2 as ApprovedIcon, XCircle as RejectedIcon, DollarSign as AmountIcon } from 'lucide-react';
import { base44 } from "@/api/base44Client";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Search, TrendingUp, TrendingDown, Eye, Edit, Plus, Upload, Download, CheckSquare, XSquare, Trash2, Award } from "lucide-react";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import ProcessFundingDialog from "../components/funding/ProcessFundingDialog.jsx";
import AddTransactionDialog from "../components/funding/AddTransactionDialog";
import BulkImportDialog from "../components/funding/BulkImportDialog";
import TagChips from "../components/funding/TagChips";
import MeetingByDialog, { MeetingByCell } from "../components/funding/MeetingByDialog";
import { 
  canProcessFundingTransaction,
  canCreateFundingTransaction,
  filterFundingTransactionsByRole,
  isWithAccounts,
  canDecideFunding
} from "../components/utils/FundingAccessControl";
import { useFinanceLink, WithAccountsBadge, FinanceApprovalNote } from "../components/funding/FinanceApproval";
import { toast } from "sonner";
import { format } from "date-fns";
import { logAction } from "../components/utils/AuditLogger";
import { methodsOf, methodsText } from "../components/funding/payments";
import { AED_PER_USD, USD_PER_INR, requestMt5Email } from "../components/funding/FundingRequestForm";
import { AmountCell, PaidCell, InvoiceCell, SourceCell, studentInfoOf, sourceOf, bonusUsdOf, receivedOf, paidLines, paidText as paidLineText, invoicesOf, sourceLabel } from "../components/funding/mt5Cells";
import { CopyText } from "../components/funding/corrections";
import { DeleteFundingButton } from "../components/funding/DeleteFundingRequest";

export default function FundingRequests() {
  const [currentUser, setCurrentUser] = useState(null);
  const [meetingByTx, setMeetingByTx] = useState(null);   // "Meeting By" being changed (CS Manager, Super Admin)
  const [filterStatus, setFilterStatus] = useState('all');
  const [filterType, setFilterType] = useState('all');
  const [filterDateFrom, setFilterDateFrom] = useState('');
  const [filterDateTo, setFilterDateTo] = useState('');
  const [filterMentor, setFilterMentor] = useState('all');
  const [filterPaymentMethod, setFilterPaymentMethod] = useState('all');
  const [filterTag, setFilterTag] = useState('all');
  const [searchTerm, setSearchTerm] = useState('');
  const [showBulkUpdateDialog, setShowBulkUpdateDialog] = useState(false);
  const [bulkUpdatePaymentMethod, setBulkUpdatePaymentMethod] = useState('');
  const [showBulkDeleteDialog, setShowBulkDeleteDialog] = useState(false);
  const [selectedTransaction, setSelectedTransaction] = useState(null);
  const [showProcessDialog, setShowProcessDialog] = useState(false);
  const [showAddDialog, setShowAddDialog] = useState(false);
  const [showBulkImportDialog, setShowBulkImportDialog] = useState(false);
  const [selectedIds, setSelectedIds] = useState([]);
  const [isBulkProcessing, setIsBulkProcessing] = useState(false);
  const [creditsTx, setCreditsTx] = useState(null); // transaction whose commission breakdown is open

  const queryClient = useQueryClient();
  // New bonuses are approved by Delta Finance's accountants first (deposits sent
  // there before 2026-10-10 too): while they have one it shows "With accounts"
  // here, and cannot be approved or rejected.
  const financeOn = useFinanceLink();
  const withAccounts = (t) => isWithAccounts(t, financeOn);

  useEffect(() => {
    const fetchUser = async () => {
      const user = await base44.auth.me();
      setCurrentUser(user);
    };
    fetchUser();
  }, []);

  const { data: transactions = [] } = useQuery({
    queryKey: ['funding-transactions'],
    queryFn: () => base44.entities.FundingTransaction.list('-requested_at'),
    enabled: !!currentUser
  });

  const { data: students = [] } = useQuery({
    queryKey: ['students'],
    queryFn: () => base44.entities.Student.list(),
    enabled: !!currentUser
  });

  const { data: users = [], isLoading: usersLoading } = useQuery({
    queryKey: ['all-users-funding'],
    queryFn: async () => {
      const res = await base44.functions.invoke('getAllUsers', {});
      return res.data?.users || [];
    },
    enabled: !!currentUser
  });

  const { data: tagCatalog = [] } = useQuery({
    queryKey: ['transaction-tags-catalog'],
    queryFn: () => base44.entities.TransactionTag.list('name'),
    enabled: !!currentUser,
  });

  // Commission credits — used to show who got paid for a clicked transaction.
  const { data: allCredits = [] } = useQuery({
    queryKey: ['commission-credits'],
    queryFn: () => base44.entities.CommissionCredit.list('-created_date'),
    enabled: !!currentUser,
  });
  const txCredits = creditsTx ? allCredits.filter(c => c.transaction_id === creditsTx.id) : [];

  const updateMutation = useMutation({
    mutationFn: async ({ id, data }) => {
      const result = await base44.entities.FundingTransaction.update(id, data);
      const action = data.status === 'APPROVED' ? 'approve_funding_transaction' : 'reject_funding_transaction';
      await logAction(action, 'FundingTransaction', id, `${data.status} transaction for ${data.student_name}`, null, data);
      // Level-wise commission: credit each level up the Up Head chain on approval
      // (bonus and deposit both flow through the engine using the initiator's plan).
      if (data.status === 'APPROVED' && ['BONUS', 'DEPOSIT', 'WITHDRAWAL'].includes(result?.type)) {
        try { await base44.functions.invoke('creditCommission', { transaction_id: id }); }
        catch (e) { console.error('commission credit failed', e); }
      }
      return result;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['funding-transactions'] });
      queryClient.invalidateQueries({ queryKey: ['students'] });
      setShowProcessDialog(false);
      setSelectedTransaction(null);
      toast.success('Transaction processed successfully');
    }
  });

  const createMutation = useMutation({
    mutationFn: async (data) => {
      const user = await base44.auth.me();
      const result = await base44.entities.FundingTransaction.create({
        ...data,
        initiating_mentor_id: data.type === 'WITHDRAWAL'
          ? data.primary_mentor_id
          : (data.initiating_mentor_id || user.id),
        initiating_mentor_name: data.type === 'WITHDRAWAL'
          ? data.primary_mentor_name
          : (data.initiating_mentor_name || user.full_name),
        requested_by_id: user.id,
        requested_by_name: user.full_name,
        requested_at: new Date().toISOString()
      });
      await logAction('create_funding_transaction', 'FundingTransaction', result.id, `Created ${data.type} for ${data.student_name}`, null, data);
      return result;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['funding-transactions'] });
      setShowAddDialog(false);
      toast.success('Transaction created successfully');
    }
  });

  const bulkCreateMutation = useMutation({
    mutationFn: async (transactions) => {
      const user = await base44.auth.me();
      const transactionsWithMeta = transactions.map(t => ({
        ...t,
        initiating_mentor_id: t.initiating_mentor_id || user.id,
        initiating_mentor_name: t.initiating_mentor_name || user.full_name,
        requested_by_id: user.id,
        requested_by_name: user.full_name,
        requested_at: new Date().toISOString()
      }));
      const result = await base44.entities.FundingTransaction.bulkCreate(transactionsWithMeta);
      await logAction('bulk_import_transactions', 'FundingTransaction', null, `Imported ${transactions.length} transactions`, null, { count: transactions.length });
      return result;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['funding-transactions'] });
      setShowBulkImportDialog(false);
    }
  });

  if (!currentUser) {
    return (
      <div className="flex items-center justify-center h-screen">
        <div className="text-center">
          <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-blue-600 mx-auto" />
          <p className="mt-4 text-gray-600">Loading...</p>
        </div>
      </div>
    );
  }

  // Filter transactions
  let filteredTransactions = filterFundingTransactionsByRole(currentUser, transactions, students, users);

  // Apply filters
  if (filterStatus !== 'all') {
    filteredTransactions = filteredTransactions.filter(t => t.status === filterStatus);
  }
  if (filterType !== 'all') {
    filteredTransactions = filteredTransactions.filter(t => t.type === filterType);
  }
  if (filterMentor !== 'all') {
    filteredTransactions = filteredTransactions.filter(t => {
      const initiatingName = t.initiating_mentor_name;
      const primaryName = t.primary_mentor_name;
      return initiatingName ? initiatingName === filterMentor : primaryName === filterMentor;
    });
  }
  if (filterPaymentMethod !== 'all') {
    // Any of its payments' methods — part by card and part in cash is under both.
    filteredTransactions = filteredTransactions.filter(t => methodsOf(t).includes(filterPaymentMethod));
  }
  if (filterTag !== 'all') {
    filteredTransactions = filteredTransactions.filter(t => Array.isArray(t.tags) && t.tags.includes(filterTag));
  }
  if (filterDateFrom) {
    const from = new Date(filterDateFrom);
    filteredTransactions = filteredTransactions.filter(t => {
      const d = new Date(t.requested_at || t.created_date);
      return d >= from;
    });
  }
  if (filterDateTo) {
    const to = new Date(filterDateTo + 'T23:59:59');
    filteredTransactions = filteredTransactions.filter(t => {
      const d = new Date(t.requested_at || t.created_date);
      return d <= to;
    });
  }
  if (searchTerm) {
    const lowerSearch = searchTerm.toLowerCase();
    // Coerce each field to a string before lowercasing — imported docs may
    // have numeric mt5_login / transaction_id values that would otherwise
    // throw .toLowerCase is not a function and blank the page.
    const has = (v) => v != null && String(v).toLowerCase().includes(lowerSearch);
    filteredTransactions = filteredTransactions.filter(t => {
      const student = students.find(s => s.id === t.student_id);
      return has(t.student_name) ||
        has(t.student_code) ||
        has(t.mt5_login) ||
        has(t.transaction_id) ||
        has(t.user_id) ||
        has(t.meeting_mentor_name) ||
        has(student?.email) ||
        // …or the MT5 email it went on (2026-11-10)
        has(requestMt5Email(t, student));
    });
  }

  // The table shows 25 to a page — back to page 1 whenever the search or a filter changes.
  const pageResetKey = [searchTerm, filterStatus, filterType, filterMentor, filterPaymentMethod, filterTag, filterDateFrom, filterDateTo].join('|');

  // Get unique mentors for filter
  const uniqueMentors = [...new Set(transactions.map(t => t.primary_mentor_name))].filter(Boolean);
  
  // Get unique payment methods for filter
  const uniquePaymentMethods = [...new Set(transactions.flatMap(t => methodsOf(t)))].filter(Boolean).sort();

  const canProcess = canProcessFundingTransaction(currentUser.app_role);
  const canCreate = canCreateFundingTransaction(currentUser.app_role);
  const isBackendAdmin = ['broker_admin', 'super_admin', 'admin'].includes(currentUser.app_role);

  const handleProcess = (transaction) => {
    setSelectedTransaction(transaction);
    setShowProcessDialog(true);
  };

  const handleProcessSubmit = (formData) => {
    const updatedData = {
      ...formData,
      approved_by_id: currentUser.id,
      approved_by_name: currentUser.full_name,
      approved_at: new Date().toISOString()
    };
    
    updateMutation.mutate({
      id: selectedTransaction.id,
      data: updatedData
    });
  };

  // Bulk approval handlers
  const pendingTransactions = filteredTransactions.filter(t => t.status === 'PENDING' && !withAccounts(t));
  const selectedPendingIds = selectedIds.filter(id => 
    pendingTransactions.some(t => t.id === id)
  );

  const handleSelectAll = (checked) => {
    if (checked) {
      setSelectedIds(pendingTransactions.map(t => t.id));
    } else {
      setSelectedIds([]);
    }
  };

  const handleSelectOne = (id, checked) => {
    if (checked) {
      setSelectedIds(prev => [...prev, id]);
    } else {
      setSelectedIds(prev => prev.filter(i => i !== id));
    }
  };

  const handleBulkApprove = async () => {
    if (selectedPendingIds.length === 0) {
      toast.error('No pending transactions selected');
      return;
    }

    setIsBulkProcessing(true);
    try {
      const updatePromises = selectedPendingIds.map(async (id) => {
        const transaction = transactions.find(t => t.id === id);
        await base44.entities.FundingTransaction.update(id, {
          status: 'APPROVED',
          approved_by_id: currentUser.id,
          approved_by_name: currentUser.full_name,
          approved_at: new Date().toISOString()
        });
        await logAction('approve_funding_transaction', 'FundingTransaction', id, 
          `Bulk approved transaction for ${transaction?.student_name}`, null, { status: 'APPROVED' });
        
        // Auto-upgrade Level 1 student to Level 2 on first approved deposit
        if (transaction?.type === 'DEPOSIT') {
          const student = students.find(s => s.id === transaction.student_id);
          if (student?.student_level === 'LEVEL_1') {
            const prevApproved = transactions.filter(
              t => t.student_id === transaction.student_id && t.type === 'DEPOSIT' && t.status === 'APPROVED' && t.id !== id
            );
            if (prevApproved.length === 0) {
              await base44.entities.Student.update(transaction.student_id, { student_level: 'LEVEL_2' });
            }
          }
        }
      });

      await Promise.all(updatePromises);
      queryClient.invalidateQueries({ queryKey: ['funding-transactions'] });
      queryClient.invalidateQueries({ queryKey: ['students'] });
      setSelectedIds([]);
      toast.success(`Successfully approved ${selectedPendingIds.length} transactions`);
    } catch (error) {
      toast.error('Failed to bulk approve transactions');
    } finally {
      setIsBulkProcessing(false);
    }
  };

  const handleBulkReject = async () => {
    if (selectedPendingIds.length === 0) {
      toast.error('No pending transactions selected');
      return;
    }

    setIsBulkProcessing(true);
    try {
      const updatePromises = selectedPendingIds.map(id => {
        const transaction = transactions.find(t => t.id === id);
        return base44.entities.FundingTransaction.update(id, {
          status: 'REJECTED',
          approved_by_id: currentUser.id,
          approved_by_name: currentUser.full_name,
          approved_at: new Date().toISOString(),
          notes: 'Bulk rejected'
        }).then(() => 
          logAction('reject_funding_transaction', 'FundingTransaction', id, 
            `Bulk rejected transaction for ${transaction?.student_name}`, null, { status: 'REJECTED' })
        );
      });

      await Promise.all(updatePromises);
      queryClient.invalidateQueries({ queryKey: ['funding-transactions'] });
      setSelectedIds([]);
      toast.success(`Successfully rejected ${selectedPendingIds.length} transactions`);
    } catch (error) {
      toast.error('Failed to bulk reject transactions');
    } finally {
      setIsBulkProcessing(false);
    }
  };

  // Bulk update payment method (super_admin only)
  const handleBulkUpdatePaymentMethod = async () => {
    if (selectedIds.length === 0) {
      toast.error('No transactions selected');
      return;
    }
    if (!bulkUpdatePaymentMethod) {
      toast.error('Please select a payment method');
      return;
    }

    setIsBulkProcessing(true);
    try {
      const updatePromises = selectedIds.map(id => {
        const transaction = transactions.find(t => t.id === id);
        return base44.entities.FundingTransaction.update(id, {
          payment_method: bulkUpdatePaymentMethod
        }).then(() => 
          logAction('update_funding_transaction', 'FundingTransaction', id, 
            `Bulk updated payment method to ${bulkUpdatePaymentMethod} for ${transaction?.student_name}`, 
            { payment_method: transaction?.payment_method }, 
            { payment_method: bulkUpdatePaymentMethod })
        );
      });

      await Promise.all(updatePromises);
      queryClient.invalidateQueries({ queryKey: ['funding-transactions'] });
      setSelectedIds([]);
      setShowBulkUpdateDialog(false);
      setBulkUpdatePaymentMethod('');
      toast.success(`Successfully updated payment method for ${selectedIds.length} transactions`);
    } catch (error) {
      toast.error('Failed to bulk update payment method');
    } finally {
      setIsBulkProcessing(false);
    }
  };

  // Bulk delete (super_admin only)
  const handleBulkDelete = async () => {
    if (selectedIds.length === 0) {
      toast.error('No transactions selected');
      return;
    }

    // Deposits with the accountants are rejected there, not deleted here.
    const deletable = selectedIds.filter(id => !withAccounts(transactions.find(t => t.id === id)));
    const kept = selectedIds.length - deletable.length;
    if (deletable.length === 0) {
      toast.error('Those are with Delta Finance for approval — they are rejected there, not deleted');
      return;
    }

    setIsBulkProcessing(true);
    try {
      const deletePromises = deletable.map(id => {
        const transaction = transactions.find(t => t.id === id);
        return base44.entities.FundingTransaction.delete(id).then(() => 
          logAction('delete_funding_transaction', 'FundingTransaction', id, 
            `Deleted transaction for ${transaction?.student_name}`, transaction, null)
        );
      });

      await Promise.all(deletePromises);
      queryClient.invalidateQueries({ queryKey: ['funding-transactions'] });
      setSelectedIds([]);
      setShowBulkDeleteDialog(false);
      toast.success(`Successfully deleted ${deletable.length} transactions` +
        (kept ? ` — ${kept} left alone, being with Delta Finance for approval` : ''));
    } catch (error) {
      toast.error('Failed to bulk delete transactions');
    } finally {
      setIsBulkProcessing(false);
    }
  };

  const getStatusColor = (status) => {
    switch (status) {
      case 'PENDING': return 'bg-amber-100 text-amber-800 border-amber-200';
      case 'APPROVED': return 'bg-emerald-100 text-emerald-800 border-emerald-200';
      case 'REJECTED': return 'bg-red-100 text-red-800 border-red-200';
      default: return 'bg-gray-100 text-gray-800 border-gray-200';
    }
  };

  const getTypeColor = (type) => {
    return type === 'DEPOSIT'
      ? 'bg-blue-100 text-blue-800 border-blue-200'
      : 'bg-purple-100 text-purple-800 border-purple-200';
  };

  const handleExportFundingRequests = () => {
    if (filteredTransactions.length === 0) {
      toast.error('No transactions to export');
      return;
    }

    const escapeCSV = (value) => {
      if (value === null || value === undefined) return '';
      const stringValue = String(value);
      if (stringValue.includes(',') || stringValue.includes('"') || stringValue.includes('\n')) {
        return `"${stringValue.replace(/"/g, '""')}"`;
      }
      return stringValue;
    };

    // Collected (AED), a plain number for Excel (the user, 2026-11-01): what a direct request says was paid, else the
    // counsellor's collection on the invoice (finance's paid when none) — at the fixed rates; empty for a deposit or
    // withdrawal, and when nothing was collected.
    const toAed = (n, cur) => (Number(n) || 0) * (cur === 'USD' ? AED_PER_USD : cur === 'INR' ? USD_PER_INR * AED_PER_USD : 1);
    const collectedAedOf = (row) => {
      if (row.type !== 'BONUS' || row.bonus_credit === 'course_upgrade') return '';
      const cp = row.course_payment;
      let aed = 0;
      if (receivedOf(row)) {
        aed = Number(cp?.paid_today_aed) > 0 ? Number(cp.paid_today_aed)
          : Number(row.amount_aed) > 0 ? Number(row.amount_aed) : toAed(row.amount_original, row.amount_currency || 'AED');
      } else {
        aed = invoicesOf(row).reduce((sum, f) => sum + toAed(f.collected ?? f.paid, f.currency || 'AED'), 0);
      }
      return aed > 0 ? aed.toFixed(2) : '';
    };

    const csvContent = [
      ['Requested Date', 'Type', 'Status', 'Student Name', 'Student Email', 'MT5 Email', 'Student Code', 'CS', 'Added By', 'Meeting Conducted By', 'MT5 Login', 'Amount to credit USD', 'Paid by the student', 'Collected (AED)', 'Payment Method', 'Tags', 'Finance invoice', 'From', 'Transaction ID', 'Approved By', 'Approved Date', 'Notes'].join(','),
      ...filteredTransactions.map(t => {
        const student = students.find(s => s.id === t.student_id);
        // Tags are stored as a string array; join with "; " so they fit in one CSV cell.
        const tagsStr = Array.isArray(t.tags) ? t.tags.join('; ') : '';
        const row = { ...t, student: studentInfoOf(student), source: sourceOf(t) };
        const got = receivedOf(row);
        const paidText = got ? `Received ${got.received}${got.method ? ` · ${got.method}` : ''}${got.inAed ? ` (≈ ${got.inAed})` : ''}${got.balance ? ` · balance ${got.balance}` : ''}` : paidLines(row).map(paidLineText).join('; ');
        return [
          escapeCSV(t.requested_at ? format(new Date(t.requested_at), 'yyyy-MM-dd HH:mm') : ''),
          escapeCSV(t.type || ''),
          escapeCSV(t.status || ''),
          escapeCSV(t.student_name || ''),
          escapeCSV(student?.email || ''),
          escapeCSV(requestMt5Email(t, student)),
          escapeCSV(t.student_code || ''),
          escapeCSV(t.primary_mentor_name || ''),
          escapeCSV(t.initiating_mentor_name || t.requested_by_name || ''),
          escapeCSV(t.meeting_mentor_name || ''),
          escapeCSV(t.mt5_login || ''),
          escapeCSV(bonusUsdOf(row).toFixed(2)),
          escapeCSV(paidText),
          escapeCSV(collectedAedOf(row)),
          escapeCSV(methodsText(t)),
          escapeCSV(tagsStr),
          escapeCSV([t.sales_close?.invoice_number, ...(row.student?.invoices || []).map(f => f.invoice_number)].filter(Boolean).filter((v, i, a) => a.indexOf(v) === i).join(' ')),
          escapeCSV(sourceLabel(row)),
          escapeCSV(t.transaction_id || ''),
          escapeCSV(t.approved_by_name || ''),
          escapeCSV(t.approved_at ? format(new Date(t.approved_at), 'yyyy-MM-dd HH:mm') : ''),
          escapeCSV(t.notes || '')
        ].join(',');
      })
    ].join('\n');

    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `funding_requests_export_${format(new Date(), 'yyyy-MM-dd')}.csv`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
    toast.success(`Exported ${filteredTransactions.length} funding requests successfully`);
  };

  // Calculate summary stats
  const pendingCount = filteredTransactions.filter(t => t.status === 'PENDING').length;
  const approvedCount = filteredTransactions.filter(t => t.status === 'APPROVED').length;
  const rejectedCount = filteredTransactions.filter(t => t.status === 'REJECTED').length;
  const totalPendingAmount = filteredTransactions
    .filter(t => t.status === 'PENDING')
    .reduce((sum, t) => sum + (t.amount_usd || 0), 0);

  return (
    <div className="min-h-screen bg-gradient-to-br from-gray-50 to-gray-100 p-6">
      <div className="w-full space-y-6">
        {/* Header */}
        <PageHeader
          eyebrow="Funding"
          title="Funding Requests"
          description="Review and process deposit and withdrawal requests"
          actions={<>
            <Button onClick={handleExportFundingRequests} variant="outline" className="border-green-600 text-green-600 hover:bg-green-50">
              <Download className="h-4 w-4 mr-2" />
              Export
            </Button>
            {isBackendAdmin && (
              <>
                <Button onClick={() => setShowAddDialog(true)} className="bg-blue-600 hover:bg-blue-700">
                  <Plus className="h-4 w-4 mr-2" />
                  Add Transaction
                </Button>
                <Button onClick={() => setShowBulkImportDialog(true)} variant="outline">
                  <Upload className="h-4 w-4 mr-2" />
                  Bulk Import
                </Button>
              </>
            )}
          </>}
        />

        {/* Stats Summary */}
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <StatsCard title="Pending Requests" value={pendingCount} icon={PendingIcon} color="amber" trend="Awaiting review" delay={0.05} />
          <StatsCard title="Approved" value={approvedCount} icon={ApprovedIcon} color="emerald" delay={0.12} />
          <StatsCard title="Rejected" value={rejectedCount} icon={RejectedIcon} color="red" delay={0.19} />
          <StatsCard title="Pending Amount" value={`$${totalPendingAmount.toFixed(2)}`} trend={localFromUsd(totalPendingAmount, { decimals: true })} icon={AmountIcon} color="cyan" delay={0.26} />
        </div>

        {/* Filters */}
        <Card className="border-gray-200">
          <CardHeader className="border-b border-slate-100 py-4">
            <CardTitle className="text-base font-semibold text-brand-navy">Filters</CardTitle>
          </CardHeader>
          <CardContent className="p-4">
            <div className="flex flex-col gap-3">
              {/* Top row: filters left, search right */}
              <div className="flex flex-col md:flex-row md:items-center gap-3">
                <div className="flex flex-wrap items-center gap-3 flex-1">

              {/* Status Filter */}
              <Tabs value={filterStatus} onValueChange={setFilterStatus}>
                <TabsList>
                  <TabsTrigger value="all">All</TabsTrigger>
                  <TabsTrigger value="PENDING">Pending</TabsTrigger>
                  <TabsTrigger value="APPROVED">Approved</TabsTrigger>
                  <TabsTrigger value="REJECTED">Rejected</TabsTrigger>
                </TabsList>
              </Tabs>

              {/* Type Filter */}
              <Select value={filterType} onValueChange={setFilterType}>
                <SelectTrigger className="w-40">
                  <SelectValue placeholder="Type" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All Types</SelectItem>
                  <SelectItem value="DEPOSIT">Deposit</SelectItem>
                  <SelectItem value="WITHDRAWAL">Withdrawal</SelectItem>
                  <SelectItem value="BONUS">Bonus</SelectItem>
                </SelectContent>
              </Select>

              {/* Mentor Filter */}
              <Select value={filterMentor} onValueChange={setFilterMentor}>
                <SelectTrigger className="w-48">
                  <SelectValue placeholder="Mentor" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All Mentors</SelectItem>
                  {uniqueMentors.map((mentor) => (
                    <SelectItem key={mentor} value={mentor}>
                      {mentor}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>

              {/* Date Range Filter */}
              <div className="flex items-center gap-2">
                <Input
                  type="date"
                  value={filterDateFrom}
                  onChange={e => setFilterDateFrom(e.target.value)}
                  className="w-38 h-9 text-sm"
                  placeholder="From"
                />
                <span className="text-gray-400 text-sm">–</span>
                <Input
                  type="date"
                  value={filterDateTo}
                  onChange={e => setFilterDateTo(e.target.value)}
                  className="w-38 h-9 text-sm"
                  placeholder="To"
                />
                {(filterDateFrom || filterDateTo) && (
                  <Button variant="ghost" size="sm" onClick={() => { setFilterDateFrom(''); setFilterDateTo(''); }} className="text-gray-400 hover:text-gray-600 px-2">✕</Button>
                )}
              </div>

              {/* Payment Method Filter */}
              {['super_admin', 'broker_admin'].includes(currentUser.app_role) && (
                <Select value={filterPaymentMethod} onValueChange={setFilterPaymentMethod}>
                  <SelectTrigger className="w-48">
                    <SelectValue placeholder="Payment Method" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">All Payment Methods</SelectItem>
                    {uniquePaymentMethods.map((method) => (
                      <SelectItem key={method} value={method}>
                        {method}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}

              {/* Tag Filter (admin-managed list from TransactionTag) */}
              {tagCatalog.length > 0 && (
                <Select value={filterTag} onValueChange={setFilterTag}>
                  <SelectTrigger className="w-44">
                    <SelectValue placeholder="Tag" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">All Tags</SelectItem>
                    {tagCatalog.filter(t => t.active !== false).map((t) => (
                      <SelectItem key={t.id} value={t.name}>
                        <span className="inline-flex items-center gap-2">
                          {t.color && <span className="inline-block w-2.5 h-2.5 rounded-full" style={{ backgroundColor: t.color }} />}
                          {t.name}
                        </span>
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
                </div>

                {/* Search - top right */}
                <div className="md:w-72 w-full">
                  <div className="relative">
                    <Search className="absolute left-3 top-1/2 transform -translate-y-1/2 h-4 w-4 text-gray-400" />
                    <Input
                      placeholder="Search student, code, MT5, txn ID..."
                      value={searchTerm}
                      onChange={(e) => setSearchTerm(e.target.value)}
                      className="pl-10"
                    />
                  </div>
                </div>
              </div>
            </div>
          </CardContent>
        </Card>

        {/* Transactions Table */}
        <Card className="border-gray-200">
          <CardHeader className="border-b border-gray-100 bg-slate-50/70">
            <div className="flex items-center justify-between">
              <CardTitle className="text-lg font-semibold tracking-tight">Funding Requests</CardTitle>
              {/* Bulk Action Buttons */}
              {['super_admin', 'broker_admin'].includes(currentUser.app_role) && selectedPendingIds.length > 0 && (
                <div className="flex items-center gap-2">
                  <span className="text-sm text-gray-600">{selectedPendingIds.length} selected</span>
                  {selectedPendingIds.length < pendingTransactions.length && (
                    <button type="button" className="text-sm font-medium text-blue-600 hover:underline" onClick={() => handleSelectAll(true)}>
                      Select all {pendingTransactions.length} pending
                    </button>
                  )}
                  <button type="button" className="text-sm text-gray-500 hover:underline" onClick={() => setSelectedIds([])}>Clear</button>
                  <Button
                    size="sm"
                    onClick={handleBulkApprove}
                    disabled={isBulkProcessing}
                    className="bg-emerald-600 hover:bg-emerald-700"
                  >
                    <CheckSquare className="h-4 w-4 mr-1" />
                    Bulk Approve
                  </Button>
                  <Button
                    size="sm"
                    variant="destructive"
                    onClick={handleBulkReject}
                    disabled={isBulkProcessing}
                  >
                    <XSquare className="h-4 w-4 mr-1" />
                    Bulk Reject
                  </Button>
                </div>
              )}
              {/* Bulk Update Payment Method & Delete - Super Admin Only */}
              {currentUser.app_role === 'super_admin' && selectedIds.length > 0 && (
                <div className="flex items-center gap-2">
                  <span className="text-sm text-gray-600">{selectedIds.length} selected</span>
                  {selectedIds.length < filteredTransactions.length && (
                    <button type="button" className="text-sm font-medium text-blue-600 hover:underline" onClick={() => setSelectedIds(filteredTransactions.map(t => t.id))}>
                      Select all {filteredTransactions.length}
                    </button>
                  )}
                  <Button
                    size="sm"
                    onClick={() => setShowBulkUpdateDialog(true)}
                    disabled={isBulkProcessing}
                    variant="outline"
                    className="border-purple-600 text-purple-600 hover:bg-purple-50"
                  >
                    <Edit className="h-4 w-4 mr-1" />
                    Bulk Update Payment
                  </Button>
                  <Button
                    size="sm"
                    onClick={() => setShowBulkDeleteDialog(true)}
                    disabled={isBulkProcessing}
                    variant="destructive"
                  >
                    <Trash2 className="h-4 w-4 mr-1" />
                    Bulk Delete
                  </Button>
                </div>
              )}
            </div>
          </CardHeader>
          <CardContent className="p-0">
            <Paged items={filteredTransactions} resetKey={pageResetKey}>{(pageTransactions, bar) => (<>
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow className="bg-gray-50">
                    {['super_admin', 'broker_admin'].includes(currentUser.app_role) && (
                      <TableHead className="w-12">
                        {(() => {
                          // Ticks this page's rows; "Select all N" above the table takes in the other pages.
                          const pageIds = (currentUser.app_role === 'super_admin'
                            ? pageTransactions
                            : pageTransactions.filter(t => t.status === 'PENDING' && !withAccounts(t))).map(t => t.id);
                          return (
                            <Checkbox
                              checked={pageIds.length > 0 && pageIds.every(id => selectedIds.includes(id))}
                              onCheckedChange={(checked) => setSelectedIds(prev => (checked
                                ? [...new Set([...prev, ...pageIds])]
                                : prev.filter(id => !pageIds.includes(id))))}
                              disabled={pageIds.length === 0}
                            />
                          );
                        })()}
                      </TableHead>
                    )}
                    <TableHead className="font-semibold">Requested</TableHead>
                    <TableHead className="font-semibold">Type</TableHead>
                    <TableHead className="font-semibold">Status</TableHead>
                    <TableHead className="font-semibold">Student</TableHead>
                    <TableHead className="font-semibold">CS</TableHead>
                    <TableHead className="font-semibold">Added By</TableHead>
                    <TableHead className="font-semibold">Meeting By</TableHead>
                    <TableHead className="font-semibold">MT5 Login</TableHead>
                    <TableHead className="font-semibold">Amount to credit</TableHead>
                    <TableHead className="font-semibold">Paid by the student</TableHead>
                    <TableHead className="font-semibold">Product</TableHead>
                    <TableHead className="font-semibold">Finance invoice</TableHead>
                    <TableHead className="font-semibold">From</TableHead>
                    <TableHead className="font-semibold">Txn ID</TableHead>
                    <TableHead className="font-semibold">Approved By</TableHead>
                    <TableHead className="font-semibold">Rejection Reason</TableHead>
                    <TableHead className="font-semibold text-right">Actions</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {filteredTransactions.length === 0 ? (
                    <TableRow>
                      <TableCell colSpan={['super_admin', 'broker_admin'].includes(currentUser.app_role) ? 17 : 16} className="text-center py-8 text-gray-500">
                        No funding requests found
                      </TableCell>
                    </TableRow>
                  ) : (
                    pageTransactions.map((transaction) => {
                      const student = students.find(s => s.id === transaction.student_id);
                      // As MT5 Approvals' rows (components/funding/mt5Cells.jsx): the student and where it came from.
                      const row = { ...transaction, student: studentInfoOf(student), source: sourceOf(transaction) };

                      return (
                      <TableRow key={transaction.id} className="hover:bg-gray-50 transition-colors">
                        {['super_admin', 'broker_admin'].includes(currentUser.app_role) && (
                          <TableCell>
                            {currentUser.app_role === 'super_admin' ? (
                              <Checkbox
                                checked={selectedIds.includes(transaction.id)}
                                onCheckedChange={(checked) => handleSelectOne(transaction.id, checked)}
                              />
                            ) : (
                              transaction.status === 'PENDING' && !withAccounts(transaction) && (
                                <Checkbox
                                  checked={selectedIds.includes(transaction.id)}
                                  onCheckedChange={(checked) => handleSelectOne(transaction.id, checked)}
                                />
                              )
                            )}
                          </TableCell>
                        )}
                        <TableCell className="text-sm">
                          {transaction.requested_at
                            ? format(new Date(transaction.requested_at), 'MMM d, HH:mm')
                            : '-'}
                        </TableCell>
                        <TableCell>
                          <div className="flex items-center gap-2">
                            {transaction.type === 'DEPOSIT' ? (
                              <TrendingUp className="h-4 w-4 text-blue-600" />
                            ) : (
                              <TrendingDown className="h-4 w-4 text-purple-600" />
                            )}
                            <Badge variant="outline" className={getTypeColor(transaction.type)}>
                              {transaction.type}
                            </Badge>
                          </div>
                        </TableCell>
                        <TableCell>
                          {withAccounts(transaction) ? (
                            <WithAccountsBadge transaction={transaction} />
                          ) : (
                            <Badge variant="outline" className={getStatusColor(transaction.status)}>
                              {transaction.status}
                            </Badge>
                          )}
                          <FinanceApprovalNote transaction={transaction} />
                        </TableCell>
                        <TableCell className="min-w-[200px]">
                          <div className="font-medium text-slate-900">{transaction.student_name}</div>
                          <div className="font-mono text-xs text-slate-400">
                            {transaction.student_code}
                            {student?.student_level && <span className="ml-1.5 font-sans">· {student.student_level === 'LEVEL_2' ? 'Level 2' : 'Level 1'}</span>}
                          </div>
                          <CopyText text={student?.email} className="mt-0.5" />
                        </TableCell>
                        <TableCell className="whitespace-nowrap text-sm">
                          <div className="text-slate-700">{transaction.primary_mentor_name || <span className="text-slate-400">No CS</span>}</div>
                          {student?.team_name && <div className="text-xs text-slate-400">{student.team_name}</div>}
                        </TableCell>
                        <TableCell className="text-sm">
                          {transaction.initiating_mentor_name ? (
                            <>
                              {transaction.initiating_mentor_name}
                              {transaction.initiating_mentor_id === transaction.primary_mentor_id && <span className="text-xs text-gray-500 block">(Primary)</span>}
                              {transaction.initiating_mentor_id === transaction.senior_mentor_id && <span className="text-xs text-gray-500 block">(Senior)</span>}
                            </>
                          ) : '-'}
                        </TableCell>
                        <TableCell className="text-sm">
                          <MeetingByCell transaction={transaction} user={currentUser} onEdit={setMeetingByTx} />
                        </TableCell>
                        <TableCell className="font-mono text-sm">
                          {transaction.mt5_login || '-'}
                          {/* The email the MT5 account is under (2026-11-10): the request's, else the student's MT5 or LMS email */}
                          <div className="font-sans" title="MT5 email">
                            <CopyText text={requestMt5Email(transaction, student)} className="mt-0.5" />
                          </div>
                        </TableCell>
                        <TableCell className="whitespace-nowrap">
                          <AmountCell t={row} original={transaction.amount_currency && transaction.amount_currency !== 'USD' && transaction.amount_original ? `${transaction.amount_currency} ${Number(transaction.amount_original).toLocaleString('en-US', { maximumFractionDigits: 2 })}` : null} />
                        </TableCell>
                        <TableCell className="min-w-[180px] text-xs">
                          <PaidCell t={row} title={transaction.student_name} />
                        </TableCell>
                        <TableCell>
                          {transaction.tags && transaction.tags.length > 0
                            ? <TagChips tags={transaction.tags} />
                            : <span className="text-gray-400">-</span>}
                        </TableCell>
                        <TableCell className="min-w-[150px] text-xs"><InvoiceCell t={row} /></TableCell>
                        <TableCell className="whitespace-nowrap"><SourceCell t={row} /></TableCell>
                        <TableCell className="text-sm font-mono">
                          {transaction.transaction_id || '-'}
                        </TableCell>
                        <TableCell className="text-sm">
                          {transaction.approved_by_name ? (
                            <div>
                              <p className="font-medium">{transaction.approved_by_name}</p>
                              {transaction.approved_at && (
                                <p className="text-xs text-gray-500">
                                  {format(new Date(transaction.approved_at), 'MMM d, HH:mm')}
                                </p>
                              )}
                            </div>
                          ) : (
                            '-'
                          )}
                        </TableCell>
                        <TableCell className="text-sm">
                          {transaction.status === 'REJECTED' && transaction.rejection_reason ? (
                            <span className="text-red-600 font-medium">{transaction.finance_approval?.sent_back ? 'Sent back by accounts — correct it and send it again: ' : ''}{transaction.rejection_reason}</span>
                          ) : '-'}
                        </TableCell>
                        <TableCell className="text-right">
                          <div className="flex justify-end gap-2">
                            {transaction.screenshot_url && (
                              <a
                                href={transaction.screenshot_url}
                                target="_blank"
                                rel="noopener noreferrer"
                              >
                                <Button size="sm" variant="ghost" className="h-8 w-8 p-0">
                                  <Eye className="h-4 w-4" />
                                </Button>
                              </a>
                            )}
                            {canProcess && withAccounts(transaction) && (
                              <span className="self-center text-xs text-sky-700 whitespace-nowrap">Waiting for accounts</span>
                            )}
                            {canDecideFunding(transaction, currentUser.app_role) && transaction.status === 'PENDING' && !withAccounts(transaction) && (
                              <Button
                                size="sm"
                                variant="ghost"
                                onClick={() => handleProcess(transaction)}
                                className="h-8 w-8 p-0"
                                >
                                <Edit className="h-4 w-4" />
                              </Button>
                            )}
                            {/* View who got commission credited for this transaction */}
                            <Button
                              size="sm"
                              variant="ghost"
                              onClick={(e) => { e.stopPropagation(); setCreditsTx(transaction); }}
                              className="h-8 w-8 p-0 text-emerald-600 hover:text-emerald-700 hover:bg-emerald-50"
                              title="View commission credited"
                            >
                              <Award className="h-4 w-4" />
                            </Button>
                            {/* Pending or rejected: deleted, with a reason — off Delta Finance too (2026-11-12) */}
                            <DeleteFundingButton tx={transaction} role={currentUser.app_role} />
                          </div>
                        </TableCell>
                      </TableRow>
                      );
                    })
                  )}
                </TableBody>
              </Table>
            </div>
            <TablePagination {...bar} />
            </>)}</Paged>
          </CardContent>
        </Card>

        {/* Process Dialog */}
        <ProcessFundingDialog
          transaction={selectedTransaction}
          currentUser={currentUser}
          open={showProcessDialog}
          onClose={() => {
            setShowProcessDialog(false);
            setSelectedTransaction(null);
          }}
          onProcess={handleProcessSubmit}
        />

        {/* "Meeting By", changed after the request was made */}
        <MeetingByDialog transaction={meetingByTx} onClose={() => setMeetingByTx(null)} />

        {/* Commission credited breakdown for a clicked transaction */}
        <Dialog open={!!creditsTx} onOpenChange={(o) => { if (!o) setCreditsTx(null); }}>
          <DialogContent className="max-w-lg">
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2">
                <Award className="h-5 w-5 text-emerald-600" />
                Commission Credited
              </DialogTitle>
            </DialogHeader>
            {creditsTx && (
              <div className="space-y-3">
                <div className="text-sm text-gray-600 bg-gray-50 rounded-lg p-3">
                  <span className="font-medium text-gray-900">{creditsTx.student_name}</span> · {creditsTx.type} · ${(creditsTx.amount_usd || 0).toFixed(2)}
                  {creditsTx.transaction_id && <span className="ml-2 font-mono text-xs text-gray-400">Txn {creditsTx.transaction_id}</span>}
                </div>
                {txCredits.length === 0 ? (
                  <p className="py-6 text-center text-sm text-gray-400">
                    No commission credited for this transaction{creditsTx.status !== 'APPROVED' ? ' — it isn’t approved yet.' : '.'}
                  </p>
                ) : (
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
                          <tr key={c.id || i} className="border-b last:border-0 hover:bg-gray-50">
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
                )}
              </div>
            )}
          </DialogContent>
        </Dialog>

        {/* Add Transaction Dialog */}
        <AddTransactionDialog
          open={showAddDialog}
          onClose={() => setShowAddDialog(false)}
          onSubmit={(data) => createMutation.mutate(data)}
          students={students}
          isSubmitting={createMutation.isPending}
        />

        {/* Bulk Import Dialog */}
        <BulkImportDialog
          open={showBulkImportDialog}
          onClose={() => setShowBulkImportDialog(false)}
          onImport={(transactions) => bulkCreateMutation.mutate(transactions)}
          students={students}
          users={users}
        />

        {/* Bulk Update Payment Method Dialog - Super Admin Only */}
        <Dialog open={showBulkUpdateDialog} onOpenChange={setShowBulkUpdateDialog}>
          <DialogContent className="max-w-md">
            <DialogHeader>
              <DialogTitle>Bulk Update Payment Method</DialogTitle>
            </DialogHeader>
            <div className="space-y-4">
              <p className="text-sm text-gray-600">
                Update payment method for {selectedIds.length} selected transaction(s)
              </p>
              <div className="space-y-2">
                <Label>New Payment Method</Label>
                <Select value={bulkUpdatePaymentMethod} onValueChange={setBulkUpdatePaymentMethod}>
                  <SelectTrigger>
                    <SelectValue placeholder="Select payment method" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="AED TRANSFER">AED TRANSFER</SelectItem>
                    <SelectItem value="UPI">UPI</SelectItem>
                    <SelectItem value="CARD PAYMENT">CARD PAYMENT</SelectItem>
                    {/* POS and Razorpay (the owner, 2026-11-13) */}
                    <SelectItem value="POS">POS</SelectItem>
                    <SelectItem value="USDT">USDT</SelectItem>
                    <SelectItem value="INR TRANSFER">INR TRANSFER</SelectItem>
                    <SelectItem value="Razorpay">Razorpay</SelectItem>
                    {/* Tamara KSA (2026-11-17) */}
                    <SelectItem value="Tamara KSA">Tamara KSA</SelectItem>
                    {/* Miles Wallet (2026-12-08) */}
                    <SelectItem value="Miles Wallet">Miles Wallet</SelectItem>
                    {/* Tabby DGO (2026-11-18) */}
                    <SelectItem value="Tabby DGO">Tabby DGO</SelectItem>
                    <SelectItem value="Cash deposit">Cash deposit</SelectItem>
                    <SelectItem value="Cash Withdrawal">Cash Withdrawal</SelectItem>
                    <SelectItem value="Bank Withdrawal">Bank Withdrawal</SelectItem>
                    <SelectItem value="Other">Other</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="flex justify-end gap-2 pt-4">
                <Button variant="outline" onClick={() => setShowBulkUpdateDialog(false)}>
                  Cancel
                </Button>
                <Button 
                  onClick={handleBulkUpdatePaymentMethod}
                  disabled={isBulkProcessing || !bulkUpdatePaymentMethod}
                  className="bg-purple-600 hover:bg-purple-700"
                >
                  {isBulkProcessing ? 'Updating...' : 'Update'}
                </Button>
              </div>
            </div>
          </DialogContent>
        </Dialog>

        {/* Bulk Delete Dialog - Super Admin Only */}
        <Dialog open={showBulkDeleteDialog} onOpenChange={setShowBulkDeleteDialog}>
          <DialogContent className="max-w-md">
            <DialogHeader>
              <DialogTitle>Confirm Bulk Delete</DialogTitle>
            </DialogHeader>
            <div className="space-y-4">
              <p className="text-sm text-gray-600">
                Are you sure you want to delete {selectedIds.length} selected transaction(s)? This action cannot be undone.
              </p>
              <div className="flex justify-end gap-2 pt-4">
                <Button variant="outline" onClick={() => setShowBulkDeleteDialog(false)}>
                  Cancel
                </Button>
                <Button 
                  onClick={handleBulkDelete}
                  disabled={isBulkProcessing}
                  variant="destructive"
                >
                  {isBulkProcessing ? 'Deleting...' : 'Delete'}
                </Button>
              </div>
            </div>
          </DialogContent>
        </Dialog>
      </div>
    </div>
  );
}