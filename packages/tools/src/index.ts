import type { RiftTool } from "./registry.js";
import { toolMap } from "./registry.js";
import { approvalAnswer } from "./tools/approval.js";
import { calendarEvents } from "./tools/apps/calendar.js";
import {
  calendarAddEvent,
  calendarDeleteEvent,
  calendarMoveEvent,
} from "./tools/apps/calendar-write.js";
import { appAccounts, appConnectLink } from "./tools/apps/connect.js";
import { mailDraft, mailRecent, mailSend } from "./tools/apps/mail.js";
import { teamsChats, teamsSendMessage } from "./tools/apps/teams.js";
import { setTimeZone } from "./tools/profile.js";
import { listAdd, listCheck, listShow } from "./tools/lists.js";
import { memoryForget, memorySearch, memoryWrite } from "./tools/memory.js";
import { noteSave, noteSearch } from "./tools/notes.js";
import { pageManage, pagePublish } from "./tools/pages.js";
import { reactToMessage } from "./tools/react.js";
import { profileReport } from "./tools/profile-report.js";
import { routineReport } from "./tools/report.js";
import { routineControl, routineList, routineUpsert } from "./tools/routines.js";
import { reminderCancel, reminderList, reminderSet } from "./tools/reminders.js";
import { sendToUser } from "./tools/send.js";
import { OWN_WA_TOOL, whatsappChatsRead } from "./tools/own-whatsapp.js";
import { familyWeekAskHandover, familyWeekSummary } from "./tools/week.js";
import { PORTAL_NOTICE, schoolPortalRead, vaultLogins } from "./tools/vault.js";
import {
  schoolCalendarLink,
  schoolFileItems,
  schoolMailItems,
  schoolSummary,
} from "./tools/school.js";
import { tripSave, tripSummary } from "./tools/trip.js";
import { calendarSetEventColour } from "./week/colours.js";
import { browseTools } from "./tools/browse.js";
import { taskTools } from "./tools/tasks.js";
import { webPage, webSearch } from "./tools/web.js";

export {
  type AppAccount,
  type AppResult,
  type AppsClient,
  fail,
  ok,
  type ToolContext,
  type ToolResult,
  type TriggerMessage,
  type UnscopedApp,
} from "./context.js";
export {
  actionHash,
  CHAT_ONLY,
  SCHOOL_MAIL_TOOL,
  MAIL_ALERT_TOOL,
  PROFILE_REPORT,
  callTool,
  notAllowed,
  type Prepared,
  type RiftTool,
  riftTool,
  toolMap,
} from "./registry.js";
export {
  answerFromPortal,
  APPROVAL_TTL_MS,
  approveByClick,
  type Covered,
  isExplicitAlways,
  isExplicitYes,
  type PortalAnswer,
  repeatsCard,
  runCovered,
} from "./approvals.js";
export { UNDO_WINDOW_MS, undoAction } from "./actions.js";
export {
  OWN_WA_MAX_CHARS,
  OWN_WA_MAX_MESSAGES,
  OWN_WA_TOOL,
  whatsappChatsRead,
} from "./tools/own-whatsapp.js";
export type { CallOptions, UndoCall } from "./registry.js";
export { formatLocal, toUtc } from "./time.js";
export type { BrowseClient, BrowseOutcome, BrowseRefusal } from "./browse/client.js";
export {
  parseVerdict,
  REVIEW_TIMEOUT_MS,
  type ReviewAnswer,
  reviewInput,
  reviewStepOf,
  type StepReviewer,
  type BrowseTurn,
} from "./browse/review.js";
export { BROWSE_NOTICE, submitCard } from "./tools/browse.js";
export { HELD_AS_REPEAT } from "./tools/send.js";
export { EXA_API_BASE, ExaWeb, type WebClient, type WebPage, type WebResult } from "./web/exa.js";
export {
  type ServiceJob,
  ServiceJobSchema,
  signServiceToken,
  verifyServiceToken,
} from "./service-token.js";
export { refreshFamilyWeek, type RefreshResult, refreshWindow } from "./week/refresh.js";
export {
  refreshSchoolFeeds,
  type SchoolRefreshResult,
  schoolWindow,
  toSchoolItem,
} from "./school/refresh.js";
export {
  type FeedFetch,
  fetchFeed,
  type FetchFeedOptions,
  isBlockedAddress,
} from "./school/fetch.js";
export { type IcsEvent, parseIcs } from "./school/ics.js";
export {
  findSchoolMail,
  mailText,
  SCHOOL_MAIL_PER_RUN,
  type SchoolMail,
  type SchoolMailBatch,
} from "./school/mail.js";
export {
  type AlertMail,
  type AlertMailBatch,
  findAlertMail,
  MAIL_ALERTS_PER_RUN,
} from "./mail/alerts.js";
export {
  readProfileSources,
  SCAN_LIMITS,
  type ScanDigest,
  type ScanEvent,
  type ScanMail,
} from "./profile/read.js";
export { type RunTool, type SyncOutcome, syncHandover } from "./week/handover-sync.js";
export {
  calendarSetEventColour,
  COLOURS_PER_REFRESH,
  nearestGoogleColour,
  OUTLOOK_CATEGORY_PREFIX,
  OUTLOOK_PRESET,
  paintOwnerColours,
} from "./week/colours.js";
export {
  signTurnToken,
  TURN_TOKEN_TTL_SECONDS,
  type TurnClaims,
  TurnClaimsSchema,
  verifyTurnToken,
} from "./turn-token.js";

/** The v1 tool set (ADR-0016 §1 "Native"). */
export const V1_TOOLS: readonly RiftTool[] = [
  sendToUser,
  reactToMessage,
  memoryWrite,
  memorySearch,
  memoryForget,
  reminderSet,
  reminderList,
  reminderCancel,
  listAdd,
  listShow,
  listCheck,
  noteSave,
  noteSearch,
  routineUpsert,
  routineList,
  routineControl,
  routineReport,
  profileReport,
  pagePublish,
  pageManage,
  calendarEvents,
  mailRecent,
  appConnectLink,
  appAccounts,
  calendarAddEvent,
  calendarMoveEvent,
  calendarDeleteEvent,
  mailDraft,
  mailSend,
  teamsChats,
  teamsSendMessage,
  approvalAnswer,
  setTimeZone,
  familyWeekSummary,
  familyWeekAskHandover,
  vaultLogins,
  schoolPortalRead,
  schoolSummary,
  schoolFileItems,
  schoolCalendarLink,
  schoolMailItems,
  tripSummary,
  tripSave,
  whatsappChatsRead,
  webSearch,
  webPage,
  ...browseTools,
  ...taskTools,
] as readonly RiftTool[];

/**
 * The tool set the toolhost offers. `ownWhatsApp: false` is the ops kill switch (ADR-0030 §11,
 * `OWN_WA_READ=0`): the read tool is left out.
 */
export const v1Tools = (opts: { ownWhatsApp?: boolean } = {}) =>
  toolMap(opts.ownWhatsApp === false ? V1_TOOLS.filter((t) => t.name !== OWN_WA_TOOL) : V1_TOOLS);

/**
 * Tools only code-driven jobs run (the toolhost's /jobs), never offered to the model: owner
 * colours on calendars (ADR-0022 as built). They still go through `callTool` and the policy.
 */
export const JOB_TOOLS: readonly RiftTool[] = [calendarSetEventColour] as readonly RiftTool[];
export { PORTAL_NOTICE, schoolPortalRead, vaultLogins };
