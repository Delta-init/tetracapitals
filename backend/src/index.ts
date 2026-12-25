import { isDemoChild } from "./demo/child"; // first: in the demo's own process it closes every way out
import { demoEntry, stopDemo } from "./demo/inside";
import { demoRoute } from "./demo/session";
import { config } from "./config";
import { connectDb, ensureIndexes, closeDb } from "./db";
import { route } from "./router";
import { error as errorResponse } from "./lib/response";
import { startFinanceFundingWorker } from "./finance/funding";
import { startInactivityWorker } from "./students/inactivity";
import { startReminderWorker } from "./students/followupReminders";
import { startUpgradeLmsWorker } from "./courses/upgradeLms";
import { startTimeReminderWorker } from "./students/followupTimeReminders";
import { startOnboardingAlertWorker } from "./students/onboardingAlerts";
import { startBonusVerifyAlertWorker } from "./students/bonusVerifyAlerts";
import { startCallSyncWorker } from "./students/calls";
import { startWhatsApp } from "./whatsapp/service";
import { startLmsEnrolmentWorker } from "./students/lmsEnrolment";
import { startLmsActivityWorker } from "./students/lmsActivity";
import { startLmsCsWorker } from "./students/lmsCs";
import { startMergeLinkWorker } from "./students/lmsMergeLink";
import { startMentorScheduleWorker } from "./students/mentorScheduleAlerts";
import { startMeetingOutcomeWorker } from "./students/meetingOutcomes";
import { startSalesCloseCommissionWorker } from "./functions/salesCloseCommission";
import { startGuestReminderWorker } from "./students/programNotices";
import { startRemindersWorker } from "./students/reminderWorker";
import { startMeetingRequestWorker } from "./functions/meetingRequests";
import { startMeetingStatusWorker } from "./functions/meetingStatus";
import { startPaymentVerifyWorker } from "./functions/paymentVerification";
import { startLiveNotJoinedPushWorker } from "./students/liveNotJoinedPush";
import { callLms } from "./lib/lms";
import { ensureSalesRole } from "./students/closedBy";
import { ensureMt5DeskRole, startMt5CallReminderWorker } from "./students/mt5Calls";

async function main() {
  await connectDb();
  await ensureIndexes();
  // The Sales role (the students they closed, to read) — made by code that knows its "closed" scope.
  await ensureSalesRole();
  // The MT5 Desk (calls new students for their MT5 account, sees nothing else) — locked down like the Sales role.
  await ensureMt5DeskRole();
  console.log(`[student-tracker] MongoDB connected: ${config.mongoDb}`);
  // The demo's own copy of this server (demo/inside.ts): made-up data, this machine alone, and none of the workers below.
  const demo = isDemoChild();
  if (demo) await (await import("./demo/seed")).seedDemo();
  else demoEntry(import.meta.path);

  const server = Bun.serve({
    port: config.port,
    ...(demo ? { hostname: "127.0.0.1" } : {}),
    async fetch(req) {
      try {
        return await (demo ? demoRoute(req, route) : route(req));
      } catch (err) {
        console.error("[handler error]", err);
        const msg = err instanceof Error ? err.message : "Internal server error";
        return errorResponse(msg, 500);
      }
    },
  });
  console.log(`[student-tracker] API listening on http://localhost:${server.port}`);
  if (demo) return;
  // New deposit requests to Delta finance for approval, retried until it has them.
  startFinanceFundingWorker();
  // Students held by a CS with no approved deposit for 90 days move team (off until switched on).
  startInactivityWorker();
  // Follow-up reminder emails, 10:00 UAE each day (FOLLOWUP_REMINDERS=off to keep a server out of it).
  startReminderWorker();
  // The CS balance reminders (students/balanceReminders.ts) are no longer started (2026-10-13): they were about the
  // instalments of courses a sales CRM closed, which that CRM's salesperson now follows up; finance still emails the student.
  // Course upgrades: their LMS modules open as they are paid (finance-approved), tried again until the LMS takes it (COURSE_LMS_SYNC=off).
  startUpgradeLmsWorker();
  // A follow-up with a time: its CS reminded 15 minutes before and at it, every minute (also off with FOLLOWUP_REMINDERS=off).
  startTimeReminderWorker();
  // MT5 calls: the desk person 15 minutes before and at the time (students/mt5Calls.ts).
  startMt5CallReminderWorker();
  // New students from finance not onboarded 6 hours on: their leaders and the Super Admins told (ONBOARDING_ALERTS=off to keep a server out of it).
  startOnboardingAlertWorker();
  // Program guests (no LMS account): each class's Google Meet link ~30 minutes before, every 5 minutes (PROGRAM_NOTICES=off stops it).
  startGuestReminderWorker((id) => callLms(`/programs/${id}`, { verb: "find the program" }));
  startBonusVerifyAlertWorker();
  // Calls with students (and their recordings) from 3CX, every minute — once THREECX_* is set.
  startCallSyncWorker();
  // Each CS's linked WhatsApp, back after a restart (WHATSAPP=off to keep a server out of it).
  startWhatsApp();
  // Enrolled = has a Delta LMS account, checked every hour (LMS_ENROLMENT_SYNC=off to keep a server out of it).
  startLmsEnrolmentWorker();
  // LMS support tickets and class assignments, told to the student's CS every 2 minutes (LMS_ACTIVITY=off to keep a server out of it).
  startLmsActivityWorker();
  // Each student's CS and CS team, told to the LMS for its admin every 10 minutes (LMS_CS_SYNC=off to keep a server out of it).
  startLmsCsWorker();
  // Merges the LMS could not be told of yet (students/lmsMergeLink.ts), tried again every minute (MERGE_LMS_SYNC=off).
  startMergeLinkWorker();
  // Each mentor told of sessions booked with them, moved or cancelled, and 30 minutes before (MENTOR_SCHEDULE_ALERTS=off).
  startMentorScheduleWorker();
  // How student meetings went (the mentor's form, kept in the LMS) onto the students every 2 minutes.
  startMeetingOutcomeWorker();
  // Sales closes of MSNR, DQMP, DGMP and DSLP (from Root): their meeting mentor, Chiefs and loyalty credited every 10
  // minutes — once switched on by scripts/sales-close-commission-backfill.ts --apply (SALES_CLOSE_COMMISSION=off).
  startSalesCloseCommissionWorker();
  // Everyone's own reminders: the bell, a push and the chime 15 minutes before and at the time, every 30 seconds (REMINDERS=off).
  startRemindersWorker();
  // A meeting request waiting 4 hours: its CS and the CS Managers reminded once (MEETING_REQUEST_REMINDERS=off).
  startMeetingRequestWorker();
  // 10 minutes after a student meeting starts, its CS says what became of it (MEETING_STATUS_CHECKS=off).
  startMeetingStatusWorker();
  // A mentor's payment plan unverified 24 hours: the CS and CS Managers reminded once (PAYMENT_VERIFY_REMINDERS=off).
  startPaymentVerifyWorker();
  // Booked a live LMS class and not joined 5 minutes in: a push to whoever sees them on Not joined yet, every minute (LIVE_NOT_JOINED_PUSH=off).
  startLiveNotJoinedPushWorker();
}

const shutdown = async (signal: string) => {
  console.log(`\n[student-tracker] ${signal} received, shutting down...`);
  stopDemo();
  await closeDb();
  process.exit(0);
};
process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));

main().catch((err) => {
  console.error("[startup failed]", err);
  process.exit(1);
});
