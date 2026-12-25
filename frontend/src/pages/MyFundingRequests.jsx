import { localFromUsd } from '@/components/utils/displayCurrency';
import { SentBackNotice } from '@/components/funding/corrections';
import React, { useState, useEffect } from 'react';
import { PageTitle } from '@/components/common/PageHeader';
import { Paged, TablePagination } from '@/components/common/TablePagination';
import { base44 } from "@/api/base44Client";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Plus, TrendingUp, TrendingDown, Banknote, Award, Wallet, Eye, Users, Clock, Filter, X, AlertTriangle } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import FundingRequestForm, { requestMt5Email } from "../components/funding/FundingRequestForm";
import { DeleteFundingButton } from "../components/funding/DeleteFundingRequest";
import { AmountCell, PaidCell, studentInfoOf, sourceOf } from "../components/funding/mt5Cells";
import CourseCommissionSummary from "../components/funding/CourseCommissionSummary";
import NotCreditedYet from "./NotCreditedYet";
import TagChips from "../components/funding/TagChips";
import MeetingByDialog, { MeetingByCell } from "../components/funding/MeetingByDialog";
import { useFinanceLink, WithAccountsBadge, FinanceApprovalNote } from "../components/funding/FinanceApproval";
import {
  canCreateFundingTransaction,
  filterFundingTransactionsByRole,
  isWithAccounts
} from "../components/utils/FundingAccessControl";
import { 
  calculateQuarterlyNetDepositAndCommission,
  getCurrentQuarterLabel,
  isWithinCurrentQuarter,
  getQuarterDateRange
} from "../components/utils/CommissionUtils";
import { filterStudentsByRole } from "../components/utils/StudentAccessControl";
import { getScope, downlineIds } from "../components/utils/roles";
import { getEffectiveUser } from "../components/utils/ImpersonationContext";
import { toast } from "sonner";
import { format } from "date-fns";

// A CS's bonus, in USD and AED: amounts are kept in USD, AED at the fixed 3.67 (the user, 2026-10-03).
const AED_PER_USD = 3.67;
const two = (n) => (n || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
/** A USD figure in AED only, at 3.67 (the user, 2026-10-14: mentors' commission in AED too). */
const aedM = (n) => localFromUsd(n, { decimals: true }); // INR on a Bangalore team (2026-10-14)

/** A request's course first — its course payment's product — then its other tags, each once whatever its case. */
const courseKey = (v) => String(v ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const courseTags = (t) => {
  const out = [];
  for (const v of [t?.course_payment?.product, ...(Array.isArray(t?.tags) ? t.tags : [])]) {
    if (v && !out.some((o) => courseKey(o) === courseKey(v))) out.push(v);
  }
  return out;
};

export default function MyFundingRequests() {
  const [currentUser, setCurrentUser] = useState(null);
  const [meetingByTx, setMeetingByTx] = useState(null);   // "Meeting By" being changed (CS Manager, Super Admin)
  const [showAddDialog, setShowAddDialog] = useState(false);
  // A rejected request being corrected and sent again (FundingRequestForm `from`).
  const [resending, setResending] = useState(null);
  const [activeTab, setActiveTab] = useState(() => {
    const t = new URLSearchParams(typeof window !== 'undefined' ? window.location.search : '').get('tab');
    return t === 'team' || t === 'not_credited' ? t : 'my';
  });
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [filterType, setFilterType] = useState('ALL');
  const [filterStatus, setFilterStatus] = useState('ALL');
  const [filterSearch, setFilterSearch] = useState('');
  // The All CS / Team tab's own search and filters (2026-10-13); ?tab=team&sent_back=1 opens it on the sent-back ones.
  const startParams = new URLSearchParams(typeof window !== 'undefined' ? window.location.search : '');
  const [teamSearch, setTeamSearch] = useState('');
  const [teamType, setTeamType] = useState('ALL');
  const [teamStatus, setTeamStatus] = useState(startParams.get('sent_back') === '1' ? 'SENT_BACK' : 'ALL');
  const [teamCs, setTeamCs] = useState('ALL');
  const [teamFrom, setTeamFrom] = useState('');
  const [teamTo, setTeamTo] = useState('');
  const currentQ = Math.ceil((new Date().getMonth() + 1) / 3);
  const currentYear = new Date().getFullYear();
  const [selectedQuarter, setSelectedQuarter] = useState(currentQ);
  const [selectedYear, setSelectedYear] = useState(currentYear);

  const queryClient = useQueryClient();
  // A deposit Delta Finance's accountants are deciding shows "With accounts".
  const financeOn = useFinanceLink();

  useEffect(() => {
    const fetchUser = async () => {
      const realUser = await base44.auth.me();
      setCurrentUser(getEffectiveUser(realUser));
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

  const { data: users = [] } = useQuery({
    queryKey: ['users'],
    queryFn: () => base44.entities.User.list(),
    // Loaded for whoever has a team view (2026-10-21): their team — the Team tab and the New request's students — is
    // worked out from it. (It was switched off, so a mentor's team came up empty.)
    enabled: !!currentUser && getScope(currentUser) === 'downline',
  });

  const { data: pendingReferrals = [] } = useQuery({
    queryKey: ['my-pending-referrals'],
    queryFn: async () => {
      const all = await base44.entities.MentorReferral.list('-created_at');
      return all.filter(r => r.initiating_mentor_id === currentUser?.id && r.status === 'pending');
    },
    enabled: !!currentUser
  });

  const { data: manualAdjustments = [] } = useQuery({
    queryKey: ['my-manual-adjustments'],
    queryFn: () => base44.entities.ManualCommissionAdjustment.list('-created_date'),
    enabled: !!currentUser,
  });

  // Closed commission ledgers — used to read the previous quarter's held buffer,
  // which carries forward into this quarter's adjusted gross.
  const { data: commissionLedgers = [] } = useQuery({
    queryKey: ['commission-ledgers'],
    queryFn: () => base44.entities.CommissionLedger.list('-created_date'),
    enabled: !!currentUser,
  });

  // NEW level-based commission credits (bonus + deposit) for this staff member.
  // Only theirs, all of them (2026-10-22): the list used to bring the newest 100 of the whole team's, so a chief's or
  // mentor's own fell off the end in a busy team.
  const { data: myCommissionCredits = [] } = useQuery({
    queryKey: ['commission-credits', currentUser?.id],
    queryFn: () => base44.entities.CommissionCredit.filter({ recipient_id: currentUser.id }, '-created_date', 10000),
    enabled: !!currentUser,
  });

  const createMutation = useMutation({
    mutationFn: async (data) => {
      // Refetch current user to ensure we have the latest upline_commission_percentage
      const freshUser = await base44.auth.me();
      const uplinePercentage = parseFloat(freshUser.upline_commission_percentage) || 0;

      // Update the data with fresh percentage
      const updatedData = {
        ...data,
        upline_commission_percentage: uplinePercentage
      };

      console.log('=== CREATING TRANSACTION ===');
      console.log('Logged in user:', freshUser.full_name, '(', freshUser.email, ')');
      console.log('User ID:', freshUser.id);
      console.log('User role:', freshUser.app_role);
      console.log('Raw upline_commission_percentage from DB:', freshUser.upline_commission_percentage);
      console.log('Parsed uplinePercentage:', uplinePercentage);
      console.log('Full freshUser object:', freshUser);
      console.log('Data being submitted:', updatedData);
      console.log('============================');

      return base44.entities.FundingTransaction.create(updatedData);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['funding-transactions'] });
      setShowAddDialog(false);
      toast.success(resending ? 'Corrected and sent again as a new request' : 'Funding request submitted successfully');
      setResending(null);
    },
    onError: (e) => toast.error(e?.message || 'The request could not be sent'),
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

  // Filter transactions based on user role
  const isAssistance = currentUser.app_role === 'assistance';
  // A CS's Commission Summary is their bonus only — no deposit commission (the user, 2026-10-03).
  const isCs = currentUser.app_role === 'cs';
  // A CS Manager (the user, 2026-10-12): raises requests for every student, sees every CS's requests and corrects
  // them — never approves or rejects.
  const isCsManager = currentUser.app_role === 'cs_manager';

  let myTransactions, myStudents, teamTransactions = [];
  
  if (isAssistance && currentUser.assigned_mentor_id) {
    // Assistance users see transactions and students of their assigned mentor
    myTransactions = transactions.filter(t => t.primary_mentor_id === currentUser.assigned_mentor_id);
    myStudents = students.filter(s => s.primary_mentor_id === currentUser.assigned_mentor_id);
    teamTransactions = [];
  } else {
    // "My" transactions = transactions THIS user initiated. When a co-mentor
    // adds a deposit/bonus for someone else's student, only the co-mentor
    // should see it in their personal list — the primary mentor sees it via
    // the Team Funding Requests tab (Team visibility) or via reports.
    // Falls back to primary_mentor_id only for legacy rows that don't have
    // initiating_mentor_id set, matching the commission-attribution rule.
    myTransactions = transactions.filter(t => {
      const attribMentor = t.initiating_mentor_id || t.primary_mentor_id;
      // A CS Manager's own: those they raised, though another CS's student's counts as that CS's.
      return attribMentor === currentUser.id || (isCsManager && t.requested_by_id === currentUser.id);
    });
    // A Chief Mentor or senior / junior mentor: their team's students too (the user, 2026-10-21) — the same team the
    // Team tab shows (roles.js downlineIds: a mentor's whole team).
    const myTeam = getScope(currentUser) === 'downline' ? downlineIds(currentUser.id, users) : null;
    myStudents = isCsManager ? students : students.filter(s => {
      if (s.primary_mentor_id === currentUser.id) return true;
      if (myTeam && (myTeam.has(s.primary_mentor_id) || (s.common_cs || []).some(c => myTeam.has(c?.id)))) return true;
      if (!s.co_mentors_details) return false;
      try {
        const co = Array.isArray(s.co_mentors_details) ? s.co_mentors_details : JSON.parse(s.co_mentors_details);
        return Array.isArray(co) && co.some(m => m.mentor_id === currentUser.id);
      } catch (_) { return false; }
    });

    // Filter TEAM transactions - raised by people on my team (Up Head chain), or
    // where I'm listed as senior mentor, but NOT my own
    if (isCsManager) {
      // Every CS's requests.
      const mine = new Set(myTransactions.map(t => t.id));
      teamTransactions = transactions.filter(t => !mine.has(t.id));
    } else if (getScope(currentUser) === 'downline') {
      const team = downlineIds(currentUser.id, users);
      teamTransactions = transactions.filter(t => {
        const by = t.initiating_mentor_id || t.primary_mentor_id;
        return by !== currentUser.id && (team.has(by) || t.senior_mentor_id === currentUser.id);
      });
    }
  }

  // Raised by somebody else for a student of mine (the user, 2026-12-25: the MT5 Desk raises bonuses for a CS's
  // students, and one sent back never showed here): bonus credits, which earn nobody commission, at every stage, and
  // anything sent back that I may correct — what the sidebar counts (backend fundingCorrections.ts returnedFilter).
  // Listed only: never part of the commission figures below, which are of what I raised.
  const raisedForMine = isAssistance || isCsManager ? [] : (() => {
    const mine = new Set(myTransactions.map(t => t.id));
    return transactions.filter(t => t.primary_mentor_id === currentUser.id && !mine.has(t.id)
      && (!!t.bonus_credit || (t.status === 'PENDING' && !!t.returned?.at)));
  })();
  const raisedForMineIds = new Set(raisedForMine.map(t => t.id));
  const listedTransactions = [...myTransactions, ...raisedForMine];

  // Calculate MY commission
  const selectedQuarterRange = getQuarterDateRange(selectedQuarter, selectedYear);
  const isCurrentQuarter = selectedQuarter === Math.ceil((new Date().getMonth() + 1) / 3) && selectedYear === new Date().getFullYear();
  const commission = calculateQuarterlyNetDepositAndCommission(myTransactions, currentUser, new Date(), selectedQuarterRange);
  const quarterLabel = `Q${selectedQuarter} ${selectedYear}`;

  // NEW level-based commission (from the commission engine), split into Deposit
  // and Bonus so staff can see each clearly. Only THIS staff's own credits, in
  // the selected quarter. Deposit is the quarterly gross (with the $25k/student
  // cap already applied at credit time); Bonus is shown separately.
  const myQuarterCredits = myCommissionCredits.filter(c => {
    if (c.recipient_id !== currentUser.id) return false;
    const d = new Date(c.requested_at || c.created_date);
    return d >= selectedQuarterRange.start && d <= selectedQuarterRange.end;
  });
  // NOT floored at $0 — a withdrawal clawback (deposit earned an earlier quarter)
  // can make this negative and correctly reduce the release this quarter.
  const depositCommission = myQuarterCredits
    .filter(c => c.method === 'deposit' && !c.is_pool)
    .reduce((s, c) => s + (c.commission_usd || 0), 0);
  // Pool shares count (2026-10-22): a junior's and senior's bonus commission is their share of the pool — before, it was
  // left out, so they saw $0 with their money credited.
  const bonusWith = myQuarterCredits.filter(c => c.method === 'bonus_with').reduce((s, c) => s + (c.commission_usd || 0), 0);
  const bonusWithout = myQuarterCredits.filter(c => c.method === 'bonus_without').reduce((s, c) => s + (c.commission_usd || 0), 0);
  const bonusTotal = bonusWith + bonusWithout;
  // Bonus In: the approved Bonus requests this person raised in the quarter, dated as the deposit figures are — not a
  // sales-close bonus credit, which only credits the student's MT5.
  const bonusIn = myTransactions
    .filter(t => t.type === 'BONUS' && t.status === 'APPROVED' && !t.bonus_credit)
    .filter(t => { const d = new Date(t.requested_at || t.created_date); return d >= selectedQuarterRange.start && d <= selectedQuarterRange.end; })
    .reduce((s, t) => s + (t.amount_usd || 0), 0);

  const myAdjustments = manualAdjustments.filter(a => {
    if (a.mentor_id !== currentUser.id) return false;
    // Attribute by effective_date (the quarter the admin chose), not when the
    // row was created. Legacy rows without effective_date fall back to created_date.
    const d = new Date(a.effective_date || a.created_date);
    return d >= selectedQuarterRange.start && d <= selectedQuarterRange.end;
  });
  const adjustmentTotal = myAdjustments.reduce((sum, a) => sum + (a.amount_usd || 0), 0);

  // Last quarter's held buffer (25%) carries forward: it's added into this
  // quarter's adjusted gross, then split 75/25 into Release and Buffer. Read
  // from the previous quarter's closed ledger (0 if that quarter isn't closed).
  const prevQuarterNum = selectedQuarter === 1 ? 4 : selectedQuarter - 1;
  const prevQuarterYear = selectedQuarter === 1 ? selectedYear - 1 : selectedYear;
  const prevLedger = commissionLedgers.find(
    l => l.mentor_id === currentUser.id && l.quarter === `${prevQuarterYear}-Q${prevQuarterNum}`
  );
  const bufferCarriedIn = prevLedger?.commission_buffer_usd || 0;

  // Deposit commission is the new level-based number (not the old flat rate).
  const adjustedGross = depositCommission + adjustmentTotal + bufferCarriedIn;
  const adjustedRelease = adjustedGross * 0.75;
  const adjustedBuffer = adjustedGross * 0.25;

  // Once a quarter is CLOSED (a ledger exists), show the frozen ledger figures
  // instead of the live recompute. This keeps the mentor's summary identical to
  // what was actually finalized — and to the buffer that carries into the next
  // quarter — so the two can never drift apart after closing.
  const closedLedger = commissionLedgers.find(
    l => l.mentor_id === currentUser.id && l.quarter === `${selectedYear}-Q${selectedQuarter}`
  );
  const isClosed = !!closedLedger;
  const view = isClosed
    ? {
        netDeposit: closedLedger.net_deposit_usd ?? 0,
        rawNetDeposit: closedLedger.net_deposit_usd ?? 0,
        rate: closedLedger.commission_rate ?? commission.commissionRate,
        gross: closedLedger.gross_commission_usd ?? 0,
        adjustmentTotal: closedLedger.manual_adjustment_usd ?? 0,
        bufferIn: closedLedger.buffer_carried_in_usd ?? 0,
        adjustedGross: closedLedger.adjusted_gross_commission_usd ?? 0,
        release: closedLedger.commission_release_usd ?? 0,
        buffer: closedLedger.commission_buffer_usd ?? 0,
      }
    : {
        netDeposit: commission.netDepositUsd,
        rawNetDeposit: commission.rawNetDepositUsd,
        rate: commission.commissionRate,
        gross: depositCommission,
        adjustmentTotal,
        bufferIn: bufferCarriedIn,
        adjustedGross,
        release: adjustedRelease,
        buffer: adjustedBuffer,
      };

  // Calculate TEAM commission - each transaction uses its own stored percentage
  const approvedTeamTransactions = teamTransactions.filter(t => {
    if (t.status !== 'APPROVED') return false;
    const d = new Date(t.requested_at || t.created_date);
    return d >= selectedQuarterRange.start && d <= selectedQuarterRange.end;
  });

  // Calculate commission per transaction
  const teamCommissionData = approvedTeamTransactions.map(t => {
    const amount = t.amount_usd || 0;
    const uplinePercentage = parseFloat(t.upline_commission_percentage) || 0;

    // Calculate commission for this specific transaction
    let netDepositImpact = t.type === 'DEPOSIT' ? amount : -amount;
    let grossCommission = (netDepositImpact * uplinePercentage) / 100;

    console.log('Team transaction calc:', {
      transactionId: t.id,
      mentorName: t.primary_mentor_name,
      type: t.type,
      amount,
      uplinePercentage,
      netDepositImpact,
      grossCommission
    });

    return {
      juniorMentorName: t.primary_mentor_name,
      netDeposit: netDepositImpact,
      grossCommission: grossCommission,
      release: grossCommission * 0.75,
      buffer: grossCommission * 0.25
    };
  });

  // Group by mentor for display
  const mentorSummaryMap = new Map();
  teamCommissionData.forEach(data => {
    if (!mentorSummaryMap.has(data.juniorMentorName)) {
      mentorSummaryMap.set(data.juniorMentorName, {
        juniorMentorName: data.juniorMentorName,
        netDeposit: 0,
        grossCommission: 0,
        release: 0,
        buffer: 0
      });
    }
    const summary = mentorSummaryMap.get(data.juniorMentorName);
    summary.netDeposit += data.netDeposit;
    summary.grossCommission += data.grossCommission;
    summary.release += data.release;
    summary.buffer += data.buffer;
  });

  const teamCommissionDataGrouped = Array.from(mentorSummaryMap.values());

  const totalTeamCommission = {
    netDeposit: teamCommissionDataGrouped.reduce((sum, data) => sum + data.netDeposit, 0),
    grossCommission: teamCommissionDataGrouped.reduce((sum, data) => sum + data.grossCommission, 0),
    release: teamCommissionDataGrouped.reduce((sum, data) => sum + data.release, 0),
    buffer: teamCommissionDataGrouped.reduce((sum, data) => sum + data.buffer, 0)
  };

  // Request History rows — pending referrals, then adjustments, then requests —
  // filtered here so the table can show them 25 to a page.
  const filteredTransactions = listedTransactions.filter(t => {
    const d = new Date(t.requested_at || t.created_date);
    if (dateFrom && d < new Date(dateFrom)) return false;
    if (dateTo && d > new Date(dateTo + 'T23:59:59')) return false;
    if (filterType !== 'ALL' && t.type !== filterType) return false;
    if (filterStatus !== 'ALL' && t.status !== filterStatus) return false;
    if (filterSearch) {
      const q = filterSearch.toLowerCase();
      const matches = (v) => v != null && String(v).toLowerCase().includes(q);
      if (!matches(t.student_name) && !matches(t.student_code) && !matches(requestMt5Email(t, students.find(s => s.id === t.student_id)))) return false;
    }
    return true;
  });
  const filteredReferrals = pendingReferrals.filter(r => {
    const d = new Date(r.created_at || r.created_date);
    if (dateFrom && d < new Date(dateFrom)) return false;
    if (dateTo && d > new Date(dateTo + 'T23:59:59')) return false;
    return true;
  });
  const filteredAdjustments = myAdjustments.filter(a => {
    const d = new Date(a.effective_date || a.created_date);
    if (dateFrom && d < new Date(dateFrom)) return false;
    if (dateTo && d > new Date(dateTo + 'T23:59:59')) return false;
    return true;
  });
  // Sent back to correct — by a broker admin or by accounts — first, in red (the user, 2026-10-13).
  // As MT5 Approvals shows a request (components/funding/mt5Cells.jsx): its student and where it came from.
  const rowOf = (t) => ({ ...t, student: studentInfoOf(students.find(s => s.id === t.student_id)), source: sourceOf(t) });
  const originalOf = (t) => (t.amount_currency && t.amount_currency !== 'USD' && t.amount_original ? `${t.amount_currency} ${Number(t.amount_original).toLocaleString('en-US', { maximumFractionDigits: 2 })}` : null);
  const needsCorrection = (t) => (t.status === 'PENDING' && !!t.returned?.at) || (t.status === 'REJECTED' && t.finance_approval?.sent_back && !t.resubmitted_as);
  // …then the latest updated (approved, rejected, corrected, sent again) first.
  const updatedOf = (t) => String(t.updated_date || t.approved_at || t.requested_at || t.created_date || '');
  const byNewest = (a, b) => (needsCorrection(b) ? 1 : 0) - (needsCorrection(a) ? 1 : 0) || updatedOf(b).localeCompare(updatedOf(a));
  filteredTransactions.sort(byNewest);
  const toCorrect = listedTransactions.filter(needsCorrection);
  // …on the first page too.
  // The All CS / Team tab: its search and filters, sent back first, then the latest updated.
  const teamCsOptions = [...new Set(teamTransactions.map(t => t.primary_mentor_name).filter(Boolean))].sort();
  const filteredTeam = teamTransactions.filter(t => {
    const d = new Date(t.requested_at || t.created_date);
    if (teamFrom && d < new Date(teamFrom)) return false;
    if (teamTo && d > new Date(teamTo + 'T23:59:59')) return false;
    if (teamType !== 'ALL' && t.type !== teamType) return false;
    if (teamStatus === 'SENT_BACK' ? !needsCorrection(t) : teamStatus !== 'ALL' && t.status !== teamStatus) return false;
    if (teamCs !== 'ALL' && t.primary_mentor_name !== teamCs) return false;
    if (teamSearch) {
      const q = teamSearch.toLowerCase();
      if (![t.student_name, t.student_code, t.mt5_login, requestMt5Email(t, students.find(s => s.id === t.student_id)), t.transaction_id, t.requested_by_name].some(v => v != null && String(v).toLowerCase().includes(q))) return false;
    }
    return true;
  }).sort(byNewest);
  const teamFiltered = !!(teamSearch || teamType !== 'ALL' || teamStatus !== 'ALL' || teamCs !== 'ALL' || teamFrom || teamTo);
  const historyRows = [...filteredTransactions.filter(needsCorrection), ...filteredReferrals, ...filteredAdjustments, ...filteredTransactions.filter(t => !needsCorrection(t))];
  // Back to page 1 whenever a filter, or the quarter (it picks the adjustments), changes.
  const historyResetKey = [filterSearch, filterType, filterStatus, dateFrom, dateTo, selectedQuarter, selectedYear].join('|');

  const canCreate = canCreateFundingTransaction(currentUser.app_role);
  // Team tab: roles whose visibility is Team (Chief Mentor by default).
  const hasTeamView = isCsManager || getScope(currentUser) === 'downline';

  const getReferralStatusColor = () => 'bg-orange-100 text-orange-800 border-orange-200';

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

  return (
    <div className="min-h-screen bg-gradient-to-br from-gray-50 to-gray-100 p-6">
      <div className="max-w-7xl mx-auto space-y-6">
        {/* Header */}
        <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <PageTitle eyebrow="Funding">Funding Activities</PageTitle>
            <p className="mt-2 max-w-3xl text-sm text-slate-500 sm:text-base">Manage your deposit and withdrawal requests</p>
          </div>
          {canCreate && activeTab === 'my' && (
            <Button onClick={() => { setResending(null); setShowAddDialog(true); }} className="bg-blue-600 hover:bg-blue-700">
              <Plus className="h-4 w-4 mr-2" />
              New Request
            </Button>
          )}
        </div>

        {/* Sent back to correct — red, on top (2026-10-13) */}
        {toCorrect.length > 0 && (
          <div className="flex items-start gap-3 rounded-2xl border border-rose-300 bg-rose-50 px-4 py-3 text-sm text-rose-800">
            <AlertTriangle className="mt-0.5 h-5 w-5 flex-shrink-0 text-rose-600" />
            <div>
              <p className="font-semibold">{toCorrect.length === 1 ? 'A request was sent back to you to correct' : `${toCorrect.length} requests were sent back to you to correct`}</p>
              <p className="text-rose-700">
                {toCorrect.slice(0, 4).map(t => `${t.student_name?.trim() || t.student_code} (${String(t.type || '').toLowerCase()} $${Number(t.amount_usd || 0).toLocaleString('en-US')})`).join(', ')}{toCorrect.length > 4 ? ` and ${toCorrect.length - 4} more` : ''}
                {' '}— they are at the top of your Request History, in red. Correct them and they go straight back.
              </p>
            </div>
          </div>
        )}

        {/* Tabs */}
        <Tabs value={activeTab} onValueChange={setActiveTab} className="w-full">
          <TabsList className="grid w-full max-w-xl" style={{ gridTemplateColumns: `repeat(${1 + (hasTeamView ? 1 : 0) + (isCs || isCsManager ? 1 : 0)}, minmax(0, 1fr))` }}>
            <TabsTrigger value="my">My Funding Requests</TabsTrigger>
            {hasTeamView && (
              <TabsTrigger value="team">{isCsManager ? 'All CS Funding Requests' : 'Team Funding Requests'}</TabsTrigger>
            )}
            {/* Bonus not credited — raised to the broker admins, and what they answered (2026-10-13: its page is gone) */}
            {(isCs || isCsManager) && <TabsTrigger value="not_credited">Not credited</TabsTrigger>}
          </TabsList>

          {/* My Funding Requests Tab */}
          <TabsContent value="my" className="space-y-6">
            {/* Commission Summary - hidden for assistance role */}
            {/* A CS or CS Manager: Course upgradation instead (2026-10-13; components/funding/CourseCommissionSummary.jsx) */}
            {/* Mentors: Course upgradation on top, their deposit and bonus commission below — all in AED (the user, 2026-10-14) */}
            {!isCs && !isCsManager && !isAssistance && <CourseCommissionSummary role={currentUser.app_role} />}
            {(isCs || isCsManager) ? <CourseCommissionSummary isManager={isCsManager} /> : !isAssistance && (<Card className="border-gray-200 bg-gradient-to-br from-blue-50 to-indigo-50">
              <CardHeader className="border-b border-blue-100">
                <div className="flex items-center justify-between flex-wrap gap-3">
                  <CardTitle className="text-xl font-semibold flex items-center gap-2">
                    <Award className="h-5 w-5 text-blue-600" />
                    Commission Summary - {quarterLabel}
                    {isCurrentQuarter && <span className="text-xs font-normal bg-blue-100 text-blue-700 px-2 py-0.5 rounded-full">Current</span>}
                    {isClosed && <span className="text-xs font-normal bg-emerald-100 text-emerald-700 px-2 py-0.5 rounded-full">Closed</span>}
                  </CardTitle>
                  <div className="flex items-center gap-2">
                    <select
                      value={selectedQuarter}
                      onChange={e => setSelectedQuarter(Number(e.target.value))}
                      className="h-8 text-sm border border-input rounded-md px-2 bg-white focus:outline-none focus:ring-1 focus:ring-ring"
                    >
                      <option value={1}>Q1 (Jan–Mar)</option>
                      <option value={2}>Q2 (Apr–Jun)</option>
                      <option value={3}>Q3 (Jul–Sep)</option>
                      <option value={4}>Q4 (Oct–Dec)</option>
                    </select>
                    <select
                      value={selectedYear}
                      onChange={e => setSelectedYear(Number(e.target.value))}
                      className="h-8 text-sm border border-input rounded-md px-2 bg-white focus:outline-none focus:ring-1 focus:ring-ring"
                    >
                      {[currentYear - 2, currentYear - 1, currentYear, currentYear + 1].map(y => (
                        <option key={y} value={y}>{y}</option>
                      ))}
                    </select>
                  </div>
                </div>
              </CardHeader>
              <CardContent className="p-6 space-y-6">
                {/* ── DEPOSIT COMMISSION (quarterly, level-based, with buffer) — not for a CS ── */}
                {!isCs && (
                <div>
                  <div className="flex items-center gap-2 mb-3">
                    <Banknote className="h-4 w-4 text-blue-600" />
                    <h3 className="text-sm font-bold text-blue-800 uppercase tracking-wide">Deposit Commission — Quarterly</h3>
                    <span className="text-xs text-gray-400">released 75% now, 25% held as buffer</span>
                  </div>
                  <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                    <div className="bg-white rounded-lg p-4 border border-blue-100">
                      <div className="flex items-center justify-between mb-2">
                        <p className="text-sm text-gray-600">Net Deposit</p>
                        <Banknote className="h-5 w-5 text-blue-600" />
                      </div>
                      <p className="text-2xl font-bold text-gray-900">{aedM(view.netDeposit)}</p>
                      <p className="text-xs text-gray-500 mt-1">
                        Actual: <span className={view.rawNetDeposit < 0 ? 'text-red-500 font-semibold' : 'text-gray-600'}>{aedM(view.rawNetDeposit)}</span>
                      </p>
                    </div>

                    <div className="bg-white rounded-lg p-4 border border-emerald-100">
                      <div className="flex items-center justify-between mb-2">
                        <p className="text-sm text-gray-600">Deposit Commission</p>
                        <Award className="h-5 w-5 text-emerald-600" />
                      </div>
                      <p className="text-2xl font-bold text-emerald-600">{aedM(view.gross)}</p>
                      <p className="text-xs text-gray-500 mt-1">level-based · capped at {localFromUsd(25000)} ($25k)/client</p>
                    </div>

                    <div className="bg-white rounded-lg p-4 border border-purple-100">
                      <div className="flex items-center justify-between mb-2">
                        <p className="text-sm text-gray-600">Manual Adjustments</p>
                        <Wallet className="h-5 w-5 text-purple-600" />
                      </div>
                      <p className={`text-2xl font-bold ${view.adjustmentTotal >= 0 ? 'text-green-600' : 'text-red-600'}`}>
                        {view.adjustmentTotal >= 0 ? '+' : ''}{aedM(view.adjustmentTotal)}
                      </p>
                      <p className="text-xs text-gray-500 mt-1">{myAdjustments.length} adjustment(s)</p>
                    </div>

                    <div className="bg-white rounded-lg p-4 border border-orange-100">
                      <div className="flex items-center justify-between mb-2">
                        <p className="text-sm text-gray-600">Last Quarter Buffer In</p>
                        <Wallet className="h-5 w-5 text-orange-600" />
                      </div>
                      <p className="text-2xl font-bold text-orange-600">{aedM(view.bufferIn)}</p>
                      <p className="text-xs text-gray-500 mt-1">Carried from Q{prevQuarterNum} {prevQuarterYear}</p>
                    </div>

                    <div className="bg-white rounded-lg p-4 border border-indigo-100">
                      <div className="flex items-center justify-between mb-2">
                        <p className="text-sm text-gray-600">Adjusted Gross</p>
                        <Award className="h-5 w-5 text-indigo-600" />
                      </div>
                      <p className="text-2xl font-bold text-indigo-600">{aedM(view.adjustedGross)}</p>
                      {view.bufferIn > 0 && (
                        <p className="text-xs text-gray-500 mt-1">incl. {aedM(view.bufferIn)} buffer in</p>
                      )}
                    </div>

                    <div className="bg-white rounded-lg p-4 border border-green-100">
                      <div className="flex items-center justify-between mb-2">
                        <p className="text-sm text-gray-600">Release (75%)</p>
                        <Wallet className="h-5 w-5 text-green-600" />
                      </div>
                      <p className="text-2xl font-bold text-green-600">{aedM(view.release)}</p>
                    </div>

                    <div className="bg-white rounded-lg p-4 border border-amber-100">
                      <div className="flex items-center justify-between mb-2">
                        <p className="text-sm text-gray-600">Buffer (25%)</p>
                        <Wallet className="h-5 w-5 text-amber-600" />
                      </div>
                      <p className="text-2xl font-bold text-amber-600">{aedM(view.buffer)}</p>
                    </div>
                  </div>
                </div>
                )}

                {/* ── BONUS COMMISSION (separate, released monthly) — a CS sees what came in and what they earned, in USD and AED ── */}
                <div className={isCs ? '' : 'pt-5 border-t border-blue-100'}>
                  <div className="flex items-center gap-2 mb-3">
                    <Award className="h-4 w-4 text-purple-600" />
                    <h3 className="text-sm font-bold text-purple-800 uppercase tracking-wide">Bonus Commission — Monthly</h3>
                    <span className="text-xs text-gray-400">tracked separately from deposits · released each month</span>
                  </div>
                  {isCs ? (
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    <div className="bg-white rounded-lg p-4 border border-blue-100">
                      <p className="text-sm text-gray-600 mb-2">Bonus In</p>
                      <p className="text-2xl font-bold text-blue-700">{aedM(bonusIn)}</p>
                    </div>
                    <div className="bg-white rounded-lg p-4 border border-purple-100">
                      <p className="text-sm text-gray-600 mb-2">Bonus Commission</p>
                      <p className="text-2xl font-bold text-purple-700">{aedM(bonusTotal)}</p>
                    </div>
                  </div>
                  ) : (
                  <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                    <div className="bg-white rounded-lg p-4 border border-green-100">
                      <p className="text-sm text-gray-600 mb-2">With Bonus</p>
                      <p className="text-2xl font-bold text-green-600">{aedM(bonusWith)}</p>
                    </div>
                    <div className="bg-white rounded-lg p-4 border border-amber-100">
                      <p className="text-sm text-gray-600 mb-2">Without Bonus</p>
                      <p className="text-2xl font-bold text-amber-600">{aedM(bonusWithout)}</p>
                    </div>
                    <div className="bg-white rounded-lg p-4 border border-purple-100">
                      <p className="text-sm text-gray-600 mb-2">Total Bonus</p>
                      <p className="text-2xl font-bold text-purple-700">{aedM(bonusTotal)}</p>
                    </div>
                  </div>
                  )}
                </div>
              </CardContent>
            </Card>)}

            {/* Transactions Table */}
            <Card className="border-gray-200">
              <CardHeader className="border-b border-gray-100">
                <div className="flex flex-col gap-3">
                  <div className="flex items-center justify-between">
                    <CardTitle className="text-lg font-semibold">Request History</CardTitle>
                    {(dateFrom || dateTo || filterType !== 'ALL' || filterStatus !== 'ALL' || filterSearch) && (
                      <Button variant="ghost" size="sm" className="h-8 text-xs text-red-500 hover:text-red-700" onClick={() => { setDateFrom(''); setDateTo(''); setFilterType('ALL'); setFilterStatus('ALL'); setFilterSearch(''); }}>
                        <X className="h-3 w-3 mr-1" /> Clear Filters
                      </Button>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <Filter className="h-4 w-4 text-gray-400 flex-shrink-0" />
                    <Input
                      type="text"
                      placeholder="Search student..."
                      value={filterSearch}
                      onChange={(e) => setFilterSearch(e.target.value)}
                      className="h-8 text-sm w-40"
                    />
                    <select
                      value={filterType}
                      onChange={(e) => setFilterType(e.target.value)}
                      className="h-8 text-sm border border-input rounded-md px-2 bg-transparent focus:outline-none focus:ring-1 focus:ring-ring"
                    >
                      <option value="ALL">All Types</option>
                      <option value="DEPOSIT">Deposit</option>
                      <option value="WITHDRAWAL">Withdrawal</option>
                      <option value="BONUS">Bonus</option>
                    </select>
                    <select
                      value={filterStatus}
                      onChange={(e) => setFilterStatus(e.target.value)}
                      className="h-8 text-sm border border-input rounded-md px-2 bg-transparent focus:outline-none focus:ring-1 focus:ring-ring"
                    >
                      <option value="ALL">All Statuses</option>
                      <option value="PENDING">Pending</option>
                      <option value="APPROVED">Approved</option>
                      <option value="REJECTED">Rejected</option>
                    </select>
                    <Input
                      type="date"
                      value={dateFrom}
                      onChange={(e) => setDateFrom(e.target.value)}
                      className="h-8 text-sm w-36"
                    />
                    <span className="text-gray-400 text-sm">to</span>
                    <Input
                      type="date"
                      value={dateTo}
                      onChange={(e) => setDateTo(e.target.value)}
                      className="h-8 text-sm w-36"
                    />
                  </div>
                </div>
              </CardHeader>
              <CardContent className="p-0">
                <Paged items={historyRows} resetKey={historyResetKey}>{(pageHistory, bar) => (<>
                <div className="overflow-x-auto">
                  <Table>
                    <TableHeader>
                      <TableRow className="bg-gray-50">
                        <TableHead className="font-semibold">Requested</TableHead>
                        <TableHead className="font-semibold">Type</TableHead>
                        <TableHead className="font-semibold">Status</TableHead>
                        <TableHead className="font-semibold">Student</TableHead>
                        <TableHead className="font-semibold">Code</TableHead>
                        <TableHead className="font-semibold">Meeting By</TableHead>
                        <TableHead className="font-semibold">MT5 Login</TableHead>
                        <TableHead className="font-semibold">Amount to credit</TableHead>
                        {!isAssistance && <TableHead className="font-semibold">Commission</TableHead>}
                        <TableHead className="font-semibold">Paid by the student</TableHead>
                        <TableHead className="font-semibold">Product</TableHead>
                        <TableHead className="font-semibold">Rejection Reason</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {(() => {
                        if (filteredTransactions.length === 0 && filteredReferrals.length === 0 && filteredAdjustments.length === 0) {
                          return (
                            <TableRow>
                              <TableCell colSpan={!isAssistance ? 12 : 11} className="text-center py-8 text-gray-500">
                                {(dateFrom || dateTo) ? 'No transactions found for selected date range' : 'No funding requests yet'}
                              </TableCell>
                            </TableRow>
                          );
                        }
                        const onPage = new Set(pageHistory);
                        return (
                          <>
                            {filteredReferrals.filter(r => onPage.has(r)).map((referral) => (
                              <TableRow key={`ref-${referral.id}`} className="hover:bg-orange-50 bg-orange-50/40 transition-colors">
                                <TableCell className="text-sm">
                                  {referral.created_at ? format(new Date(referral.created_at), 'MMM d, yyyy HH:mm') : '-'}
                                </TableCell>
                                <TableCell>
                                  <div className="flex items-center gap-2">
                                    <TrendingUp className="h-4 w-4 text-blue-600" />
                                    <Badge variant="outline" className="bg-blue-100 text-blue-800 border-blue-200">DEPOSIT</Badge>
                                  </div>
                                </TableCell>
                                <TableCell>
                                  <Badge variant="outline" className={getReferralStatusColor()}>
                                    <Clock className="h-3 w-3 mr-1" />
                                    Pending Co-Mgmt Approval
                                  </Badge>
                                </TableCell>
                                <TableCell className="font-medium">{referral.student_name}</TableCell>
                                <TableCell className="font-mono text-sm text-blue-600">{referral.student_code || '-'}</TableCell>
                                <TableCell className="text-sm">{referral.meeting_mentor_name || '-'}</TableCell>
                                <TableCell className="font-mono text-sm">{referral.mt5_login || '-'}</TableCell>
                                <TableCell className="font-semibold text-gray-900">${parseFloat(referral.requested_deposit_amount || 0).toFixed(2)}</TableCell>
                                {!isAssistance && <TableCell className="text-gray-400">-</TableCell>}
                                <TableCell className="text-sm">{referral.payment_method || '-'}</TableCell>
                                <TableCell>-</TableCell>
                                <TableCell>-</TableCell>
                                <TableCell>
                                  {referral.screenshot_url ? (
                                    <a href={referral.screenshot_url} target="_blank" rel="noopener noreferrer" className="text-blue-600 hover:text-blue-800">
                                      <Eye className="h-4 w-4" />
                                    </a>
                                  ) : '-'}
                                </TableCell>
                              </TableRow>
                            ))}
                            {filteredAdjustments.filter(a => onPage.has(a)).map((adj) => (
                              <TableRow key={`adj-${adj.id}`} className="hover:bg-purple-50 bg-purple-50/30 transition-colors">
                                <TableCell className="text-sm">{adj.created_date ? format(new Date(adj.created_date), 'MMM d, yyyy HH:mm') : '-'}</TableCell>
                                <TableCell><Badge variant="outline" className="bg-purple-100 text-purple-800 border-purple-200">ADJUSTMENT</Badge></TableCell>
                                <TableCell>
                                  <Badge variant="outline" className={adj.adjustment_type === 'ADDITION' ? 'bg-green-100 text-green-800 border-green-200' : 'bg-red-100 text-red-800 border-red-200'}>
                                    {adj.adjustment_type}
                                  </Badge>
                                </TableCell>
                                <TableCell className="font-medium">{adj.reason}</TableCell>
                                <TableCell>-</TableCell>
                                <TableCell>-</TableCell>
                                <TableCell>-</TableCell>
                                <TableCell className={`font-semibold ${adj.amount_usd >= 0 ? 'text-green-600' : 'text-red-600'}`}>
                                  {adj.amount_usd >= 0 ? '+' : ''}${adj.amount_usd.toFixed(2)}
                                </TableCell>
                                {!isAssistance && <TableCell>-</TableCell>}
                                <TableCell>-</TableCell>
                                <TableCell>-</TableCell>
                                <TableCell>-</TableCell>
                                <TableCell>-</TableCell>
                              </TableRow>
                            ))}
                            {filteredTransactions.filter(t => onPage.has(t)).map((transaction) => {
                              const commissionEarned = transaction.commission_amount || 0;
                              return (
                                <TableRow key={transaction.id} className={`transition-colors ${needsCorrection(transaction) ? 'bg-rose-50/70 hover:bg-rose-50' : 'hover:bg-gray-50'}`}>
                                  <TableCell className="text-sm">
                                    {transaction.requested_at ? format(new Date(transaction.requested_at), 'MMM d, yyyy HH:mm') : '-'}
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
                                    {isWithAccounts(transaction, financeOn) ? (
                                      <WithAccountsBadge transaction={transaction} />
                                    ) : (
                                      <Badge variant="outline" className={getStatusColor(transaction.status)}>
                                        {transaction.status}
                                      </Badge>
                                    )}
                                      {transaction.already_credited?.at && <div className="mt-1 text-[11px] font-medium text-emerald-700" title={transaction.already_credited.note || ''}>Already credited</div>}
                                    <FinanceApprovalNote transaction={transaction} />
                                  </TableCell>
                                  <TableCell className="font-medium">
                                    {transaction.student_name}
                                    {raisedForMineIds.has(transaction.id) && <div className="mt-0.5 text-[11px] font-normal text-slate-500">Raised by {transaction.requested_by_name || transaction.initiating_mentor_name || 'somebody else'}</div>}
                                  </TableCell>
                                  <TableCell className="font-mono text-sm text-blue-600">{transaction.student_code}</TableCell>
                                  <TableCell className="text-sm"><MeetingByCell transaction={transaction} user={currentUser} onEdit={setMeetingByTx} /></TableCell>
                                  <TableCell className="font-mono text-sm">
                                    {transaction.mt5_login || '-'}
                                    <Mt5EmailLine email={requestMt5Email(transaction, students.find(s => s.id === transaction.student_id))} />
                                  </TableCell>
                                  <TableCell className="whitespace-nowrap"><AmountCell t={rowOf(transaction)} original={originalOf(transaction)} /></TableCell>
                                  {!isAssistance && (
                                    <TableCell className={`font-semibold ${commissionEarned >= 0 ? 'text-green-600' : 'text-red-600'}`}>
                                      {transaction.status === 'APPROVED' ? `$${commissionEarned.toFixed(2)}` : '-'}
                                    </TableCell>
                                  )}
                                  <TableCell className="min-w-[170px] text-xs"><PaidCell t={rowOf(transaction)} title={transaction.student_name} /></TableCell>
                                  <TableCell>
                                    {/* The course paid first (2026-10-23: only the tags showed, and they can differ from it). */}
                                    {courseTags(transaction).length > 0
                                      ? <TagChips tags={courseTags(transaction)} />
                                      : <span className="text-gray-400">-</span>}
                                  </TableCell>
                                  <TableCell className="text-sm">
                                    {transaction.status === 'REJECTED' && transaction.rejection_reason ? (
                                      <span className="text-red-600 font-medium">{transaction.finance_approval?.sent_back ? 'Sent back by accounts — correct it and send it again: ' : ''}{transaction.rejection_reason}</span>
                                    ) : '-'}
                                    {/* Rejected: corrected and sent again as a new request, once (the user, 2026-10-07) */}
                                    {transaction.status === 'REJECTED' && (transaction.resubmitted_as ? (
                                      <div className="mt-1 text-xs font-medium text-emerald-700">Corrected and sent again</div>
                                    ) : (
                                      <Button size="sm" variant="outline" className="mt-1 h-7 px-2 text-xs"
                                        onClick={() => { setResending(transaction); setShowAddDialog(true); }}>
                                        Correct &amp; resend
                                      </Button>
                                    ))}
                                    {transaction.resubmit_of && <div className="mt-1 text-xs text-slate-500">A corrected request, sent again</div>}
                                    {/* Sent back by a broker admin to correct the email or MT5 (2026-10-12) */}
                                    <SentBackNotice tx={transaction} email={students.find(s => s.id === transaction.student_id)?.email} />
                                    {/* Pending or rejected: deleted, with a reason — off Delta Finance too (2026-11-12) */}
                                    <div><DeleteFundingButton tx={transaction} role={currentUser?.app_role} label /></div>
                                  </TableCell>
                                </TableRow>
                              );
                            })}
                          </>
                        );
                      })()}
                    </TableBody>
                  </Table>
                </div>
                <TablePagination {...bar} />
                </>)}</Paged>
              </CardContent>
            </Card>
          </TabsContent>

          {(isCs || isCsManager) && (
            <TabsContent value="not_credited" className="space-y-4"><NotCreditedYet embedded /></TabsContent>
          )}

          {/* Team Funding Requests Tab */}
          {hasTeamView && (
            <TabsContent value="team" className="space-y-6">
              {/* Team Commission Summary — mentors only, not CSs or CS Managers (the user, 2026-10-13) */}
              {!isCs && !isCsManager && (
              <Card className="border-purple-200 bg-gradient-to-br from-purple-50 to-pink-50">
                <CardHeader className="border-b border-purple-100">
                  <div className="flex items-center justify-between flex-wrap gap-3">
                  <CardTitle className="text-xl font-semibold flex items-center gap-2">
                    <Users className="h-5 w-5 text-purple-600" />
                    Team Commission Summary - {quarterLabel}
                    {isCurrentQuarter && <span className="text-xs font-normal bg-purple-100 text-purple-700 px-2 py-0.5 rounded-full">Current</span>}
                  </CardTitle>
                </div>
                </CardHeader>
                <CardContent className="p-6">
                  <div className="grid grid-cols-1 md:grid-cols-4 gap-6">
                    <div className="bg-white rounded-lg p-4 border border-purple-100">
                      <div className="flex items-center justify-between mb-2">
                        <p className="text-sm text-gray-600">Team Net Deposit</p>
                        <Banknote className="h-5 w-5 text-purple-600" />
                      </div>
                      <p className="text-2xl font-bold text-gray-900">
                        {aedM(totalTeamCommission.netDeposit)}
                      </p>
                      <p className="text-xs text-gray-500 mt-1">
                        {teamCommissionDataGrouped.length} junior mentor(s), {approvedTeamTransactions.length} transactions
                      </p>
                    </div>

                    <div className="bg-white rounded-lg p-4 border border-emerald-100">
                      <div className="flex items-center justify-between mb-2">
                        <p className="text-sm text-gray-600">Upline Commission</p>
                        <Award className="h-5 w-5 text-emerald-600" />
                      </div>
                      <p className="text-2xl font-bold text-emerald-600">
                        {aedM(totalTeamCommission.grossCommission)}
                      </p>
                    </div>

                    <div className="bg-white rounded-lg p-4 border border-green-100">
                      <div className="flex items-center justify-between mb-2">
                        <p className="text-sm text-gray-600">Release (75%)</p>
                        <Wallet className="h-5 w-5 text-green-600" />
                      </div>
                      <p className="text-2xl font-bold text-green-600">
                        {aedM(totalTeamCommission.release)}
                      </p>
                    </div>

                    <div className="bg-white rounded-lg p-4 border border-amber-100">
                      <div className="flex items-center justify-between mb-2">
                        <p className="text-sm text-gray-600">Buffer (25%)</p>
                        <Wallet className="h-5 w-5 text-amber-600" />
                      </div>
                      <p className="text-2xl font-bold text-amber-600">
                        {aedM(totalTeamCommission.buffer)}
                      </p>
                    </div>
                  </div>
                </CardContent>
              </Card>
              )}

              {/* Team Transaction History */}
              <Card className="border-gray-200">
                <CardHeader className="border-b border-gray-100">
                  <CardTitle className="text-lg font-semibold">{isCsManager ? 'All CS Request History' : 'Team Request History'}</CardTitle>
                  <div className="mt-3 flex flex-wrap items-center gap-2">
                    <Input value={teamSearch} onChange={(e) => setTeamSearch(e.target.value)} placeholder="Student, code, MT5, transaction…" className="h-9 w-56" />
                    <Select value={teamType} onValueChange={setTeamType}>
                      <SelectTrigger className="h-9 w-36"><SelectValue /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="ALL">All types</SelectItem>
                        <SelectItem value="DEPOSIT">Deposit</SelectItem>
                        <SelectItem value="WITHDRAWAL">Withdrawal</SelectItem>
                        <SelectItem value="BONUS">Bonus</SelectItem>
                      </SelectContent>
                    </Select>
                    <Select value={teamStatus} onValueChange={setTeamStatus}>
                      <SelectTrigger className="h-9 w-44"><SelectValue /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="ALL">All statuses</SelectItem>
                        <SelectItem value="SENT_BACK">Sent back — to correct</SelectItem>
                        <SelectItem value="PENDING">Pending</SelectItem>
                        <SelectItem value="APPROVED">Approved</SelectItem>
                        <SelectItem value="REJECTED">Rejected</SelectItem>
                      </SelectContent>
                    </Select>
                    {teamCsOptions.length > 1 && (
                      <Select value={teamCs} onValueChange={setTeamCs}>
                        <SelectTrigger className="h-9 w-44"><SelectValue /></SelectTrigger>
                        <SelectContent>
                          <SelectItem value="ALL">Every CS</SelectItem>
                          {teamCsOptions.map(n => <SelectItem key={n} value={n}>{n}</SelectItem>)}
                        </SelectContent>
                      </Select>
                    )}
                    <Input type="date" value={teamFrom} onChange={(e) => setTeamFrom(e.target.value)} className="h-9 w-[140px] text-xs" aria-label="From" />
                    <span className="text-xs text-gray-400">to</span>
                    <Input type="date" value={teamTo} onChange={(e) => setTeamTo(e.target.value)} className="h-9 w-[140px] text-xs" aria-label="To" />
                    {teamFiltered && (
                      <Button variant="ghost" size="sm" className="h-9 text-xs" onClick={() => { setTeamSearch(''); setTeamType('ALL'); setTeamStatus('ALL'); setTeamCs('ALL'); setTeamFrom(''); setTeamTo(''); }}>Clear</Button>
                    )}
                    <span className="ml-auto text-xs text-gray-500">{filteredTeam.length} of {teamTransactions.length}{teamTransactions.filter(needsCorrection).length ? ` · ${teamTransactions.filter(needsCorrection).length} sent back` : ''}</span>
                  </div>
                </CardHeader>
                <CardContent className="p-0">
                  <Paged items={filteredTeam} urlKey="team_page" resetKey={[teamSearch, teamType, teamStatus, teamCs, teamFrom, teamTo].join('|')}>{(pageTeamTransactions, bar) => (<>
                  <div className="overflow-x-auto">
                    <Table>
                      <TableHeader>
                        <TableRow className="bg-gray-50">
                          <TableHead className="font-semibold">Requested</TableHead>
                          <TableHead className="font-semibold">Type</TableHead>
                          <TableHead className="font-semibold">Status</TableHead>
                          <TableHead className="font-semibold">Student</TableHead>
                          <TableHead className="font-semibold">Code</TableHead>
                          <TableHead className="font-semibold">Junior Mentor</TableHead>
                          <TableHead className="font-semibold">Meeting By</TableHead>
                          <TableHead className="font-semibold">MT5 Login</TableHead>
                          <TableHead className="font-semibold">Amount to credit</TableHead>
                          <TableHead className="font-semibold">Upline Commission</TableHead>
                          <TableHead className="font-semibold">Paid by the student</TableHead>
                          {isCsManager && <TableHead className="font-semibold">Correct</TableHead>}
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {filteredTeam.length === 0 ? (
                          <TableRow>
                            <TableCell colSpan={isCsManager ? 12 : 11} className="text-center py-8 text-gray-500">
                              No team funding requests yet
                            </TableCell>
                          </TableRow>
                        ) : (
                          pageTeamTransactions.map((transaction) => {
                            const txAmount = transaction.amount_usd || 0;
                            const uplinePercentage = (transaction.upline_commission_percentage || 0) / 100;
                            let uplineCommission = 0;

                            if (transaction.status === 'APPROVED') {
                              uplineCommission = transaction.type === 'DEPOSIT' 
                                ? Math.min(txAmount, 25000) * uplinePercentage 
                                : 0;
                            }

                            return (
                            <TableRow key={transaction.id} className={`transition-colors ${needsCorrection(transaction) ? 'bg-rose-50/70 hover:bg-rose-50' : 'hover:bg-gray-50'}`}>
                              <TableCell className="text-sm">
                                {transaction.requested_at
                                  ? format(new Date(transaction.requested_at), 'MMM d, yyyy HH:mm')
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
                                {isWithAccounts(transaction, financeOn) ? (
                                  <WithAccountsBadge transaction={transaction} />
                                ) : (
                                  <Badge variant="outline" className={getStatusColor(transaction.status)}>
                                    {transaction.status}
                                  </Badge>
                                )}
                                  {transaction.already_credited?.at && <div className="mt-1 text-[11px] font-medium text-emerald-700" title={transaction.already_credited.note || ''}>Already credited</div>}
                                <FinanceApprovalNote transaction={transaction} />
                              </TableCell>
                              <TableCell className="font-medium">{transaction.student_name}</TableCell>
                              <TableCell className="font-mono text-sm text-blue-600">
                                {transaction.student_code}
                              </TableCell>
                              <TableCell className="font-medium text-purple-600">
                                {transaction.primary_mentor_name}
                              </TableCell>
                              <TableCell className="text-sm">
                                <MeetingByCell transaction={transaction} user={currentUser} onEdit={setMeetingByTx} />
                              </TableCell>
                              <TableCell className="font-mono text-sm">
                                {transaction.mt5_login || '-'}
                                <Mt5EmailLine email={requestMt5Email(transaction, students.find(s => s.id === transaction.student_id))} />
                              </TableCell>
                              <TableCell className="whitespace-nowrap"><AmountCell t={rowOf(transaction)} original={originalOf(transaction)} /></TableCell>
                              <TableCell className={`font-semibold ${uplineCommission >= 0 ? 'text-green-600' : 'text-red-600'}`}>
                                {transaction.status === 'APPROVED' 
                                  ? `$${uplineCommission.toFixed(2)} (${transaction.upline_commission_percentage || 0}%)` 
                                  : '-'}
                              </TableCell>
                              <TableCell className="min-w-[170px] text-xs"><PaidCell t={rowOf(transaction)} title={transaction.student_name} /></TableCell>
                              {isCsManager && (
                                <TableCell className="text-sm">
                                  {/* A CS Manager corrects any CS's request: a rejected one sent again, once; one sent back */}
                                  {transaction.status === 'REJECTED' && transaction.rejection_reason && <div className="max-w-[220px] text-xs text-red-600">{transaction.finance_approval?.sent_back ? 'Sent back by accounts — correct it and send it again: ' : ''}{transaction.rejection_reason}</div>}
                                  {transaction.status === 'REJECTED' && (transaction.resubmitted_as ? (
                                    <div className="mt-1 text-xs font-medium text-emerald-700">Corrected and sent again</div>
                                  ) : (
                                    <Button size="sm" variant="outline" className="mt-1 h-7 px-2 text-xs"
                                      onClick={() => { setResending(transaction); setShowAddDialog(true); }}>
                                      Correct &amp; resend
                                    </Button>
                                  ))}
                                  <SentBackNotice tx={transaction} email={students.find(s => s.id === transaction.student_id)?.email} />
                                  <div><DeleteFundingButton tx={transaction} role={currentUser?.app_role} label /></div>
                                  {transaction.status === 'APPROVED' && !transaction.returned?.at && <span className="text-gray-400">-</span>}
                                </TableCell>
                              )}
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
            </TabsContent>
          )}
        </Tabs>

        {/* "Meeting By", changed after the request was made */}
        <MeetingByDialog transaction={meetingByTx} onClose={() => setMeetingByTx(null)} />

        {/* Add Request Dialog */}
        <Dialog open={showAddDialog} onOpenChange={(o) => { setShowAddDialog(o); if (!o) setResending(null); }}>
          <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
            <DialogHeader>
              <DialogTitle>{resending ? 'Correct & send again' : 'New Funding Request'}</DialogTitle>
            </DialogHeader>
            <FundingRequestForm
              key={resending?.id || 'new'}
              from={resending}
              students={myStudents}
              allStudents={students}
              currentUser={currentUser}
              onSubmit={(data) => createMutation.mutate(data)}
              onCancel={() => { setShowAddDialog(false); setResending(null); }}
              isSubmitting={createMutation.isPending}
            />
          </DialogContent>
        </Dialog>
      </div>
    </div>
  );
}
/** The email the request's MT5 account is under (2026-11-10), under its login. */
function Mt5EmailLine({ email }) {
  if (!email) return null;
  return <div className="max-w-[220px] truncate font-sans text-xs text-slate-500" title={`MT5 email: ${email}`}>{email}</div>;
}
