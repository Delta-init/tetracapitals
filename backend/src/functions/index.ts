import { json, notFound, forbidden, unauthorized } from "../lib/response";
import { getAuthUser } from "../auth/middleware";
import { getAllUsers } from "./getAllUsers";
import { updateUser } from "./updateUser";
import { createUser } from "./createUser";
import { getNextStudentCode } from "./getNextStudentCode";
import { releaseDailyPayout } from "./releaseDailyPayout";
import { resetUserPassword } from "./resetUserPassword";
import { setUserStatus } from "./setUserStatus";
import { masterEditTransaction, masterDeleteTransaction, masterBulkEditTransactions } from "./masterEditTransaction";
import { setFundingMeetingMentor } from "./fundingMeetingMentor";
import { deleteFundingRequest } from "../finance/fundingDelete";
import { wipeData } from "./wipeData";
import { getReportsData } from "./getReportsData";
import { getMentorCommissions } from "./getMentorCommissions";
import { generateQuarterlyLedgers } from "./generateQuarterlyLedgers";
import { autoCloseResolvedTickets, checkTicketEscalation, sendTicketNotification } from "./tickets";
import { createReferralRequest, processReferralResponse, processWithdrawal, updateCoMentorContribution } from "./referrals";
import { creditCommission } from "./creditCommission";
import { releaseCommission } from "./releaseCommission";
import { approveCommissionPeriod } from "./approveCommissionPeriod";
import { distributeDepositPool } from "./distributeDepositPool";
import { searchStudents } from "./searchStudents";
import { getStudentHistory } from "./getStudentHistory";
import { reassignStudents } from "./reassignStudents";
import { getStudentMoves } from "./getStudentMoves";
import { findDuplicateStudents, previewStudentMerge, mergeStudentRecords, getStudentMerges, undoStudentMerge, dismissDuplicateGroup } from "./studentMerge";
import { getFollowups, createFollowup, logFollowup, addFollowupNote, getFollowupTeams } from "./studentFollowups";
import { getReminderLog, resendReminder, runRemindersNow, sendTestReminder } from "./followupReminders";
import { getCalls, getCallRecording, syncCallsNow, testThreecx, getClickToCall, callStudent, getMyCallState, hangUpMyCall } from "./studentCalls";
import { getTransferPeople, transferStudent } from "./studentTransfer";
import { getDashboardTotals } from "./dashboardTotals";
import { getLmsExams, getStudentLmsExams } from "./lmsExams";
import { previewCourseLms } from "./lmsPreview";
import { sendFundingBack, correctFundingRequest, setFundingTransactionId } from "./fundingCorrections";
import { getMoneyReport, getFundingRequestReport, getBonusReport, getCommissionReport, getReportFilters } from "./reports";
import { getLedgerBreakdown } from "./commissionLedgerBreakdown";
import { getDashboardCsPending, getDashboardCsReport, getDashboardMentorPending } from "./dashboardPending";
import { getMyReminders, getStudentReminders, saveReminder, setReminderDone, deleteReminder, getTeamReminders, getReminderTeamScope } from "./reminders";
import { getStudentWorkflow, getStudentWorkflowStudents } from "./studentWorkflow";
import { getMt5Needs, listMt5CallsFn, listMt5Desk, getStudentMt5Calls, bookMt5CallFn, saveMt5CallOutcome, editMt5CallOutcome, getMt5CallBonus, raiseMt5CallBonusFn, planMt5Timetable, bookMt5Timetable } from "./mt5Calls";
import { isMt5Desk } from "../students/mt5Calls";
import { setEnrolment, setStudentPriority, getLmsEnrolment, syncLmsEnrolmentNow } from "./studentEnrolment";
import { updateStudentDetails } from "./studentDetails";
import { getOnboardingDraft, setOnboarding } from "./studentOnboarding";
import { getNotOnboarded } from "./notOnboarded";
import { getBalancePayments, recordBalancePayment } from "./balancePayments";
import { resubmitSalesBonus } from "./salesBonus";
import { getBonusApprovals } from "./bonusApprovals";
import { getCoursePriceList, saveCoursePriceList, getStudentCourses, setStudentCourses, startCourseUpgrade, cancelCourseUpgrade, listCourseUpgrades, recordCoursePayment, getUpgradeLmsPlan, applyUpgradeLms, listCoursePaymentRequests } from "./courseUpgrades";
import { getStudentClasses } from "./lmsClasses";
import { getStudentLmsSupport, getLmsSupportTickets, getLmsSupportTicketCount, answerLmsTicket, resolveLmsTicket } from "./lmsSupport";
import {
  getLmsEnrolmentRequests, getLmsEnrolmentRequestCount, getLmsEnrolmentRequest, getLmsEnrolmentDocument,
  approveLmsEnrolmentRequest, rejectLmsEnrolmentRequest, viewStudentInLms, createStudentLoginLink, createClassJoinLink, sendClassJoinLink, assignLmsApplicant,
} from "./lmsEnrolmentRequests";
import { getSalesBonusToSend, sendSalesBonusCredit } from "./salesBonusSend";
import { getCreditRequestOptions, raiseCreditRequest, listCreditRequests, decideCreditRequest, getStudentCreditedBonuses, getStudentBonusHistory } from "./creditRequests";
import { getCourseCommissionSummary } from "./courseCommissionSummary";
import { getLiveNotJoined } from "./liveNotJoined";
import { getCsLeaderboard } from "./csLeaderboard";
import { getMyCurrency } from "./myCurrency";
import { getMyWallet } from "./myWallet";
import { removeStudentMt5, setPrimaryMt5 } from "./studentMt5";
import { markNotStudent, unmarkNotStudent, listNotStudents } from "./notStudent";
import { getStudentEmails, getStudentEmail } from "./studentEmails";
import { getMessageLogs, getMessageLogEmail, getStudentLmsWhatsApp } from "./messageLogs";
import { getInstructorReviews, getInstructorReviewList, getInstructorReviewFeed } from "./instructorReviews";
import { getMentorReport, getMentorReportDetails, getMentorLeaderboard } from "./mentorReport";
import { getMyKpis, getTeamKpis, getMentorKpis, requestKpiCorrection } from "./mentorKpis";
import { getPendingMeetingOutcomes, getMeetingOutcomeOptions, saveMeetingOutcome, getStudentMeetingOutcomes, getMeetingsDone, getMeetingsReport, getStudentMeetings, getPaymentMeetings } from "./meetingOutcomes";
import { getMeetingCommissions } from "./meetingCommissions";
import { getLoyaltyCommissionRules, saveLoyaltyCommissionRule, deleteLoyaltyCommissionRule } from "./loyaltyCommission";
import { getCommissionPlanSummary } from "./commissionPlanSummary";
import { getVoiceRecordings, saveVoiceRecording, deleteVoiceRecording } from "./voiceRecordings";
import { getCsTvExtras, addCsTvExtra, removeCsTvExtra } from "./csTvExtras";
import { getCsTvLink } from "./csTv";
import { getLmsCourseAccess, giveLmsCourses, setLmsModuleAccess } from "./lmsCourseAccess";
import { getClassCompletions } from "./classCompletions";
import { getMyTeamCsIds } from "./myTeam";
import { getStudentZohoInvoices, listZohoInvoices, getZohoInvoiceOptions, linkZohoInvoice, getStudentInvoicesForLink, listFinanceInvoices } from "./zohoInvoices";
import { getStudentLmsCourses } from "./lmsCourses";
import { getStudentTags, setStudentTag } from "./studentTags";
import { getPushConfig, savePushSubscription, deletePushSubscription, sendTestPush } from "./push";
import { getNavCounts, markStudentSeen } from "./navCounts";
import { getTabbyLinks, createTabbyLink, cancelTabbyLink } from "./tabbyLinks";
import { getPaymentLinks, requestPaymentLink, approvePaymentLink, rejectPaymentLink, cancelPaymentLinkRequest, retryPaymentLink } from "./paymentLinks";
import { listStudents, getStudentListOptions, findStudentByEmail, getStudentBonusPending, getStudentFacets } from "./studentsList";
import { listStudentLogs, listStudentLogHistory, listTransactions } from "./pagedLists";
import {
  getWhatsAppStatus, connectWhatsApp, disconnectWhatsApp, getWhatsAppChats, getWhatsAppMessages, markWhatsAppRead,
  sendWhatsApp, sendWhatsAppFile, linkWhatsAppChat, getStudentWhatsApp, getWhatsAppUnread,
  getWhatsAppSavedMessages, saveWhatsAppSavedMessage, deleteWhatsAppSavedMessage,
} from "./whatsapp";
import { listPrograms, searchProgramStudents, createProgram, changeProgramStudents, rescheduleProgram, stopProgram, resendProgramNotice, setProgramResponse, getProgramAudiences, addProgramGuestToLms } from "./programs";
import { getMeetingStatusChecks, answerMeetingStatus } from "./meetingStatus";
import { getPaymentVerifications, verifyMeetingPayment, getPaymentVerifyCount } from "./paymentVerification";
import { createMeetingRequest, listMeetingRequests, getMeetingRequestReview, getMeetingRequestsWaiting, decideMeetingRequest, escalateMeetingRequest, cancelMeetingRequest, searchMeetingStudents, getStudentMeetingHistory } from "./meetingRequests";
import { getMentorSchedule, getMentorClass, bookMentorMeeting, getMentorMeeting, updateMentorMeeting, cancelMentorMeeting, markMentorTimeOff, removeMentorTimeOff } from "./mentorCalendar";
import { getInactivityTransfer, setInactivityTransfer, runInactivityTransfer } from "./inactivityTransfer";
import { financeFundingConfigured } from "../finance/funding";
import { seesClosedOnly, salesMayCall, SALES_READ_ONLY } from "../students/closedBy";
import type { AuthUser } from "../auth/middleware";

type AuthedHandler = (req: Request, user: AuthUser) => Promise<Response>;
type AnonHandler = (req: Request) => Promise<Response>;

const AUTHED: Record<string, AuthedHandler> = {
  getAllUsers,
  reassignStudents,
  // Duplicate students merged into one (2026-11-12, students/merge.ts): Super Admin, CS Manager.
  findDuplicateStudents,
  previewStudentMerge,
  mergeStudents: mergeStudentRecords,
  getStudentMerges,
  undoStudentMerge,
  dismissDuplicateGroup,
  getStudentMoves,
  getFollowups,
  createFollowup,
  logFollowup,
  addFollowupNote,
  getFollowupTeams,
  getReminderLog,
  resendReminder,
  runRemindersNow,
  sendTestReminder,
  getCalls,
  getCallRecording,
  syncCallsNow,
  testThreecx,
  getClickToCall,
  callStudent,
  getMyCallState,
  hangUpMyCall,
  getMentorSchedule,
  listPrograms,
  searchProgramStudents,
  createProgram,
  changeProgramStudents,
  rescheduleProgram,
  stopProgram,
  resendProgramNotice,
  setProgramResponse,
  getMentorClass,
  bookMentorMeeting,
  createMeetingRequest,
  getMeetingStatusChecks,
  getPaymentVerifications,
  verifyMeetingPayment,
  getPaymentVerifyCount,
  answerMeetingStatus,
  listMeetingRequests,
  getMeetingRequestsWaiting,
  getMeetingRequestReview,
  decideMeetingRequest,
  escalateMeetingRequest,
  cancelMeetingRequest,
  searchMeetingStudents,
  getStudentMeetingHistory,
  getMentorMeeting,
  updateMentorMeeting,
  cancelMentorMeeting,
  markMentorTimeOff,
  removeMentorTimeOff,
  setEnrolment,
  setStudentPriority,
  getTransferPeople,
  transferStudent,
  getDashboardTotals,
  getLmsExams,
  getStudentLmsExams,
  previewCourseLms,
  sendFundingBack,
  correctFundingRequest,
  // An approved request's transaction ID corrected on MT5 Approvals (broker admin, Super Admin)
  setFundingTransactionId,
  getMoneyReport,
  getFundingRequestReport,
  getBonusReport,
  getCommissionReport,
  getReportFilters,
  // What is behind a quarterly commission ledger on Commission Reports (2026-10-27)
  getLedgerBreakdown,
  // The Dashboard's CS pending, CS report and mentors pending (2026-10-28)
  getDashboardCsPending,
  getDashboardCsReport,
  getDashboardMentorPending,
  // Everyone's reminders, the Reminders page (2026-10-28)
  getMyReminders,
  getStudentReminders,
  saveReminder,
  setReminderDone,
  deleteReminder,
  getTeamReminders,
  getReminderTeamScope,
  // The student workflow chart, and the students behind a box (2026-10-20)
  getStudentWorkflow,
  getStudentWorkflowStudents,
  // MT5 calls (2026-12-13): the CS books, the MT5 Desk calls and fills in the account (students/mt5Calls.ts).
  getMt5Needs,
  listMt5Calls: listMt5CallsFn,
  listMt5Desk,
  getStudentMt5Calls,
  bookMt5Call: bookMt5CallFn,
  saveMt5CallOutcome,
  editMt5CallOutcome,
  getMt5CallBonus,
  raiseMt5CallBonus: raiseMt5CallBonusFn,
  // The Needs-a-call students on the MT5 Desk's day, in one go (2026-12-25).
  planMt5Timetable,
  bookMt5Timetable,
  updateStudentDetails,
  getOnboardingDraft,
  setOnboarding,
  getNotOnboarded,
  // Balance payments: what students still owe on finance's courses, and the next payment recorded (balancePayments.ts)
  getBalancePayments,
  recordBalancePayment,
  resubmitSalesBonus,
  getBonusApprovals,
  // CSE course upgrades: the price list, a student's courses, starting one (courseUpgrades.ts)
  getCoursePriceList,
  saveCoursePriceList,
  getStudentCourses,
  setStudentCourses,
  startCourseUpgrade,
  cancelCourseUpgrade,
  listCourseUpgrades,
  recordCoursePayment,
  getUpgradeLmsPlan,
  applyUpgradeLms,
  getLmsEnrolment,
  syncLmsEnrolmentNow,
  getStudentClasses,
  getStudentLmsSupport,
  getLmsSupportTickets,
  getLmsSupportTicketCount,
  getClassCompletions,
  getMyTeamCsIds,
  // Zoho Books invoices 2024–2026 (zohoInvoices.ts)
  getStudentZohoInvoices,
  listZohoInvoices,
  getZohoInvoiceOptions,
  linkZohoInvoice,
  getStudentInvoicesForLink,
  listFinanceInvoices,
  answerLmsTicket,
  resolveLmsTicket,
  // LMS enrolment requests, decided here (lmsEnrolmentRequests.ts)
  getLmsEnrolmentRequests,
  getLmsEnrolmentRequestCount,
  getLmsEnrolmentRequest,
  getLmsEnrolmentDocument,
  approveLmsEnrolmentRequest,
  rejectLmsEnrolmentRequest,
  // …and given to a CS when nobody's yet (CS Manager, Super Admin)
  assignLmsApplicant,
  // A sales-close bonus sent for credit from its Bonus pending badge (salesBonusSend.ts)
  getSalesBonusToSend,
  sendSalesBonusCredit,
  // Bonus not credited yet — raised to the broker admins, answered on their page (creditRequests.ts)
  getCreditRequestOptions,
  raiseCreditRequest,
  listCreditRequests,
  decideCreditRequest,
  getStudentCreditedBonuses,
  getStudentBonusHistory,
  // A CS's / CS Manager's course upgradation summary on Funding Activities (courseCommissionSummary.ts)
  getCourseCommissionSummary,
  getLiveNotJoined,
  // The CS and team leaderboards (csLeaderboard.ts)
  getCsLeaderboard,
  getMyCurrency,
  getMyWallet,
  removeStudentMt5,
  setPrimaryMt5,
  markNotStudent,
  getStudentEmails,
  getMessageLogs,
  getMessageLogEmail,
  getStudentLmsWhatsApp,
  getInstructorReviews,
  getMentorReport,
  getMentorReportDetails,
  // The mentors' leaderboard, every mentor (2026-10-28)
  getMentorLeaderboard,
  // My KPIs: mentor KPIs worked out in Root, shown view only — own, or a Chief's / CS Manager's / admin's reach (2026-11-09)
  getMyKpis,
  getTeamKpis,
  getMentorKpis,
  requestKpiCorrection,
  getPendingMeetingOutcomes,
  getMeetingOutcomeOptions,
  saveMeetingOutcome,
  getStudentMeetingOutcomes,
  getMeetingsDone,
  // Meetings done → Meeting commission tab (2026-11-10)
  getMeetingCommissions,
  // Loyalty commission: a course's own people and % on every payment for it (2026-12-05)
  getLoyaltyCommissionRules,
  saveLoyaltyCommissionRule,
  deleteLoyaltyCommissionRule,
  // The plans as they pay — Commission Plans' "How it pays" cards (2026-12-07)
  getCommissionPlanSummary,
  getPaymentMeetings,
  getMeetingsReport,
  getStudentMeetings,
  getVoiceRecordings,
  saveVoiceRecording,
  deleteVoiceRecording,
  getCsTvExtras,
  addCsTvExtra,
  removeCsTvExtra,
  getCsTvLink,
  getInstructorReviewList,
  getInstructorReviewFeed,
  getStudentEmail,
  getProgramAudiences,
  addProgramGuestToLms,
  unmarkNotStudent,
  listNotStudents,
  // The bonus course payments, on the Course Upgrades page (courseUpgrades.ts)
  listCoursePaymentRequests,
  // A student's own LMS, read-only — from LMS Requests and the student page
  viewStudentInLms,
  createStudentLoginLink,
  createClassJoinLink,
  sendClassJoinLink,
  // Their LMS courses: put on Forex courses, modules opened or locked (lmsCourseAccess.ts)
  getLmsCourseAccess,
  giveLmsCourses,
  setLmsModuleAccess,
  getStudentLmsCourses,
  getStudentTags,
  setStudentTag,
  getPushConfig,
  savePushSubscription,
  deletePushSubscription,
  sendTestPush,
  getNavCounts,
  markStudentSeen,
  getTabbyLinks,
  createTabbyLink,
  cancelTabbyLink,
  getPaymentLinks,
  requestPaymentLink,
  approvePaymentLink,
  rejectPaymentLink,
  cancelPaymentLinkRequest,
  retryPaymentLink,
  listStudents,
  getStudentFacets,
  getStudentListOptions,
  findStudentByEmail,
  getStudentBonusPending,
  listStudentLogs,
  listStudentLogHistory,
  listTransactions,
  getWhatsAppStatus,
  connectWhatsApp,
  disconnectWhatsApp,
  getWhatsAppChats,
  getWhatsAppMessages,
  markWhatsAppRead,
  sendWhatsApp,
  sendWhatsAppFile,
  getWhatsAppSavedMessages,
  saveWhatsAppSavedMessage,
  deleteWhatsAppSavedMessage,
  linkWhatsAppChat,
  getStudentWhatsApp,
  getWhatsAppUnread,
  getInactivityTransfer,
  setInactivityTransfer,
  runInactivityTransfer,
  updateUser,
  createUser,
  getReportsData,
  getMentorCommissions,
  sendTicketNotification,
  createReferralRequest,
  processReferralResponse,
  processWithdrawal,
  updateCoMentorContribution,
  getNextStudentCode,
  releaseDailyPayout,
  resetUserPassword,
  setUserStatus,
  masterEditTransaction,
  masterDeleteTransaction,
  deleteFundingRequest,
  masterBulkEditTransactions,
  setFundingMeetingMentor,
  creditCommission,
  releaseCommission,
  approveCommissionPeriod,
  distributeDepositPool,
  searchStudents,
  getStudentHistory,
  // Whether new deposits go to Delta finance for approval — the pages follow the server's switch.
  getFinanceLink: async () => json({ depositsToFinance: financeFundingConfigured() }),
  wipeData,
};

// Functions that should still require auth but accept no body of interest.
const AUTHED_NOBODY: Record<string, () => Promise<Response>> = {
  generateQuarterlyLedgers,
  autoCloseResolvedTickets,
  checkTicketEscalation,
};

/** What the MT5 Desk may call besides the Sales role's reads: how its calls went, and its own WhatsApp. */
const MT5_DESK_MAY_CALL = new Set([
  "saveMt5CallOutcome", "editMt5CallOutcome", "getMt5CallBonus", "raiseMt5CallBonus",
  "connectWhatsApp", "disconnectWhatsApp", "markWhatsAppRead", "sendWhatsApp", "sendWhatsAppFile",
  "saveWhatsAppSavedMessage", "deleteWhatsAppSavedMessage",
]);

export async function invokeFunction(req: Request, name: string): Promise<Response> {
  if (AUTHED[name]) {
    const user = await getAuthUser(req);
    if (!user) return unauthorized();
    // The Sales role reads (students/closedBy.ts) — whatever a function would otherwise let anyone signed in do.
    // The MT5 Desk (students/mt5Calls.ts) is locked down the same way, and may besides say how its calls went.
    // Its own WhatsApp too (2026-12-18): link it, send from it, mark chats read, keep saved messages.
    if (!salesMayCall(name) && !(isMt5Desk(user) && MT5_DESK_MAY_CALL.has(name)) && (await seesClosedOnly(user))) return forbidden(SALES_READ_ONLY);
    return AUTHED[name](req, user);
  }
  if (AUTHED_NOBODY[name]) {
    const user = await getAuthUser(req);
    if (!user) return unauthorized();
    // Only admins may trigger maintenance/cron functions ad-hoc.
    if (!["super_admin", "admin", "broker_admin", "academic_head", "finance_admin"].includes(user.app_role)) {
      return forbidden();
    }
    return AUTHED_NOBODY[name]();
  }
  return notFound(`Unknown function '${name}'`);
}

export function listFunctions(): string[] {
  return [...Object.keys(AUTHED), ...Object.keys(AUTHED_NOBODY)];
}
