import { stat, readFile } from "node:fs/promises";
import { join, normalize, sep } from "node:path";
import { config } from "./config";
import { json, notFound, corsPreflight } from "./lib/response";
import { handleRegister, handleLogin, handleMe, handleChangePassword } from "./auth/routes";
import { handleSso } from "./auth/sso";
import { DEMO_PREFIX, demoDoor } from "./demo/inside";
import { handlePortalService } from "./portal/service";
import { handleFinanceStudents } from "./finance/students";
import { handleFinanceStudentLookup } from "./finance/studentLookup";
import { handleFundingDecision } from "./finance/funding";
import { handleFinanceFundingDeleted } from "./finance/fundingDelete";
import { handleFeeUpdate } from "./finance/feeUpdates";
import {
  handleFinanceCsCommission, handleFinanceCsCommissionApprove, handleFinanceCsCommissionSplitPool, handleFinanceCsCommissionUnapprove,
  handleFinanceCsCommissionStop, handleFinanceCsCommissionResume, handleFinanceCsCommissionAdjustmentAdd, handleFinanceCsCommissionAdjustmentRemove,
} from "./finance/csCommission";
import { handleReceiptFile } from "./finance/receiptFile";
import { handleLmsStudents } from "./lms/students";
import { handleLmsStudentCs } from "./lms/studentCs";
import { handleLmsMerge, handleLmsMergePreview, handleLmsMergeUndo } from "./students/lmsMergeLink";
import { handleLmsMentorMeetings } from "./lms/mentorMeetings";
import {
  listEntity, filterEntity, getEntityById, createEntity,
  bulkCreateEntity, updateEntity, deleteEntity,
} from "./entities/crud";
import {
  handleUploadFile, handleSendEmail, handleSendSMS,
  handleInvokeLLM, handleGenerateImage, handleExtractDataFromUploadedFile,
} from "./integrations/core";
import { invokeFunction, listFunctions } from "./functions/index";
import { handleReminderOpen } from "./functions/followupReminders";
import { handleProgramConfirm } from "./students/programNotices";
import { streamRecording } from "./students/calls";
import { streamWhatsAppMedia } from "./functions/whatsapp";
import { handleCsTv, handleCsTvVoice, handleCsTvVoicePlan } from "./functions/csTv";
import { handleMentorTv } from "./functions/mentorTv";

/**
 * Main HTTP router. The API is namespaced under /api.
 *   POST   /api/auth/register
 *   POST   /api/auth/login
 *   GET    /api/auth/me
 *   POST   /api/auth/change-password
 *
 *   GET    /api/entities/:entity                  (list, query: order, limit, skip)
 *   POST   /api/entities/:entity/filter           (filter: body { query, order, limit, skip })
 *   GET    /api/entities/:entity/:id              (get by id)
 *   POST   /api/entities/:entity                  (create)
 *   POST   /api/entities/:entity/bulk             (bulk create)
 *   PATCH  /api/entities/:entity/:id              (update)
 *   DELETE /api/entities/:entity/:id              (delete)
 *
 *   POST   /api/functions/:name                   (invoke custom function)
 *   POST   /api/integrations/UploadFile           (multipart upload)
 *   POST   /api/integrations/SendEmail | SendSMS | InvokeLLM | GenerateImage | ExtractDataFromUploadedFile
 *
 *   GET    /api/reminders/open/:token             (reminder email button → portal)
 *   GET    /api/calls/recording?…                 (call recording, signed link)
 *   GET    /api/receipts/file?url=…               (a payment receipt's file, for the viewer)
 *   GET    /uploads/:filename                     (static file)
 *   GET    /health
 */
export async function route(req: Request): Promise<Response> {
  if (req.method === "OPTIONS") return corsPreflight();
  const url = new URL(req.url);
  const path = url.pathname;

  // The demo (demo/inside.ts): handed whole to its own copy of this server, on made-up data.
  if (path.startsWith(`${DEMO_PREFIX}/`)) return demoDoor(req);

  if (path === "/health") return json({ ok: true, time: new Date().toISOString() });

  // ---- Auth ----
  if (path === "/api/auth/register" && req.method === "POST") return handleRegister(req);
  if (path === "/api/auth/login" && req.method === "POST") return handleLogin(req);
  if (path === "/api/auth/me" && req.method === "GET") return handleMe(req);
  if (path === "/api/auth/change-password" && req.method === "POST") return handleChangePassword(req);
  // Signing in from the Root portal with the one-time token it hands over.
  if (path === "/api/auth/sso" && req.method === "POST") return handleSso(req);

  // ---- The CS TV board for the office screens: no sign-in, a secret in the link (functions/csTv.ts) ----
  if (path === "/api/public/cs-tv" && req.method === "GET") return handleCsTv(req);
  // The Mentors TV (2026-11-17): mentors' revenue — course payments after their meetings — for Root's Mentors TV.
  if (path === "/api/public/mentor-tv" && req.method === "GET") return handleMentorTv(req);
  // The board's payments in the user's own voice (2026-10-26; functions/csTv.ts, lib/voice.ts).
  if (path === "/api/public/cs-tv/voice" && req.method === "GET") return handleCsTvVoice(req);
  // The owner's own recordings, as a list to play (2026-10-26; R2 — functions/voiceRecordings.ts).
  if (path === "/api/public/cs-tv/voice-plan" && req.method === "GET") return handleCsTvVoicePlan(req);

  // ---- The Root portal asking about roles and people (shared secret) ----
  if (path.startsWith("/api/v1/service/")) return handlePortalService(req, path.slice("/api/v1/service".length));

  // ---- Delta finance sending a new Delta LMS student (its own shared secret) ----
  if (path === "/api/v1/integrations/finance/students" && req.method === "POST") return handleFinanceStudents(req);
  // ---- …and asking who looks after the students it sent, for the sales CRMs (the same secret) ----
  if (path === "/api/v1/integrations/finance/students/lookup" && req.method === "POST") return handleFinanceStudentLookup(req);
  // ---- Delta finance's decision on a deposit request it was sent (the same secret) ----
  if (path === "/api/v1/integrations/finance/funding-decisions" && req.method === "POST") return handleFundingDecision(req);
  // A pending or rejected request deleted in Delta Finance: deleted here too (2026-11-12).
  if (path === "/api/v1/integrations/finance/funding-deleted" && req.method === "POST") return handleFinanceFundingDeleted(req);
  // ---- Delta finance: an enrolment's money changed — paid, balance, next due date (the same secret) ----
  if (path === "/api/v1/integrations/finance/fee-updates" && req.method === "POST") return handleFeeUpdate(req);
  // ---- Delta finance's CS commission page: each period's commission, and its Finance step (the same secret) ----
  if (path === "/api/v1/integrations/finance/cs-commission" && req.method === "POST") return handleFinanceCsCommission(req);
  if (path === "/api/v1/integrations/finance/cs-commission/approve" && req.method === "POST") return handleFinanceCsCommissionApprove(req);
  if (path === "/api/v1/integrations/finance/cs-commission/unapprove" && req.method === "POST") return handleFinanceCsCommissionUnapprove(req);
  if (path === "/api/v1/integrations/finance/cs-commission/split-pool" && req.method === "POST") return handleFinanceCsCommissionSplitPool(req);
  // …someone's commission counting stopped and resumed, and amounts added or deducted on a period (2026-11-13).
  if (path === "/api/v1/integrations/finance/cs-commission/stop" && req.method === "POST") return handleFinanceCsCommissionStop(req);
  if (path === "/api/v1/integrations/finance/cs-commission/resume" && req.method === "POST") return handleFinanceCsCommissionResume(req);
  if (path === "/api/v1/integrations/finance/cs-commission/adjustments/add" && req.method === "POST") return handleFinanceCsCommissionAdjustmentAdd(req);
  if (path === "/api/v1/integrations/finance/cs-commission/adjustments/remove" && req.method === "POST") return handleFinanceCsCommissionAdjustmentRemove(req);
  // ---- The Delta LMS sending every other new student (its own shared secret) ----
  if (path === "/api/v1/integrations/lms/students" && req.method === "POST") return handleLmsStudents(req);
  // ---- …and asking, now, who looks after one of them (the same secret) ----
  if (path === "/api/v1/integrations/lms/student-cs" && req.method === "POST") return handleLmsStudentCs(req);
  // Merges between the LMS and here (students/lmsMergeLink.ts): who two LMS accounts are here, merge them here, undo.
  if (path === "/api/v1/integrations/lms/merge/preview" && req.method === "POST") return handleLmsMergePreview(req);
  if (path === "/api/v1/integrations/lms/merge" && req.method === "POST") return handleLmsMerge(req);
  if (path === "/api/v1/integrations/lms/merge/undo" && req.method === "POST") return handleLmsMergeUndo(req);
  // ---- …and its admin's Meeting requests / Meetings done pages, as the mentor signed in there (the same secret) ----
  if (path === "/api/v1/integrations/lms/mentor-meetings" && req.method === "POST") return handleLmsMentorMeetings(req);

  // ---- The button in a follow-up reminder email: noted as seen, then on to the portal ----
  const reminderOpen = path.match(/^\/api\/reminders\/open\/([A-Za-z0-9_-]{16,64})$/);
  if (reminderOpen && req.method === "GET") return handleReminderOpen(reminderOpen[1]);

  // ---- A program email's Confirm my seat page (GET shows the button, POST confirms) ----
  const programConfirm = path.match(/^\/api\/programs\/confirm\/([A-Za-z0-9_-]{16,64})$/);
  if (programConfirm && (req.method === "GET" || req.method === "POST")) return handleProgramConfirm(req, programConfirm[1]);

  // ---- A call recording, played from 3CX on a short-lived signed link (getCallRecording) ----
  if (path === "/api/calls/recording" && req.method === "GET") return streamRecording(req, url);
  // ---- A photo or file from a WhatsApp chat, on a short-lived signed link ----
  if (path === "/api/whatsapp/media" && req.method === "GET") return streamWhatsAppMedia(url, req);
  // ---- A payment receipt's file from R2, for the receipt viewer (HEIC photos; gone or not) ----
  if (path === "/api/receipts/file" && req.method === "GET") return handleReceiptFile(req, url);

  // ---- Entities ----
  const entityMatch = path.match(/^\/api\/entities\/([A-Za-z0-9_]+)(?:\/([^/]+))?$/);
  if (entityMatch) {
    const [, entityName, segment] = entityMatch;
    if (!segment) {
      if (req.method === "GET") return listEntity(req, entityName);
      if (req.method === "POST") return createEntity(req, entityName);
    } else if (segment === "filter" && req.method === "POST") {
      return filterEntity(req, entityName);
    } else if (segment === "bulk" && req.method === "POST") {
      return bulkCreateEntity(req, entityName);
    } else {
      if (req.method === "GET") return getEntityById(req, entityName, segment);
      if (req.method === "PATCH" || req.method === "PUT") return updateEntity(req, entityName, segment);
      if (req.method === "DELETE") return deleteEntity(req, entityName, segment);
    }
    return notFound();
  }

  // ---- Functions ----
  const fnMatch = path.match(/^\/api\/functions\/([A-Za-z0-9_]+)$/);
  if (fnMatch) {
    if (req.method !== "POST") return notFound();
    return invokeFunction(req, fnMatch[1]);
  }
  if (path === "/api/functions" && req.method === "GET") {
    return json({ functions: listFunctions() });
  }

  // ---- Integrations ----
  if (path === "/api/integrations/UploadFile" && req.method === "POST") return handleUploadFile(req);
  if (path === "/api/integrations/SendEmail" && req.method === "POST") return handleSendEmail(req);
  if (path === "/api/integrations/SendSMS" && req.method === "POST") return handleSendSMS(req);
  if (path === "/api/integrations/InvokeLLM" && req.method === "POST") return handleInvokeLLM(req);
  if (path === "/api/integrations/GenerateImage" && req.method === "POST") return handleGenerateImage(req);
  if (path === "/api/integrations/ExtractDataFromUploadedFile" && req.method === "POST") return handleExtractDataFromUploadedFile(req);

  // ---- Static uploads ----
  if (path.startsWith("/uploads/") && req.method === "GET") {
    const rel = path.replace(/^\/uploads\//, "");
    // Prevent path traversal
    if (rel.includes("..") || rel.includes("\0")) return notFound();
    const full = normalize(join(config.uploadDir, rel));
    const root = normalize(config.uploadDir);
    if (!full.startsWith(root + sep) && full !== root) return notFound();
    try {
      const st = await stat(full);
      if (!st.isFile()) return notFound();
      const body = await readFile(full);
      return new Response(body);
    } catch {
      return notFound();
    }
  }

  return notFound();
}
