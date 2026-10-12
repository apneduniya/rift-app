import type { RiftTool } from "./registry.js";
import { toolMap } from "./registry.js";
import { appConnectLink, calendarEvents, mailRecent } from "./tools/apps.js";
import { setTimeZone } from "./tools/profile.js";
import { listAdd, listCheck, listShow } from "./tools/lists.js";
import { memoryForget, memorySearch, memoryWrite } from "./tools/memory.js";
import { noteSave, noteSearch } from "./tools/notes.js";
import { pageManage, pagePublish } from "./tools/pages.js";
import { reactToMessage } from "./tools/react.js";
import { routineReport } from "./tools/report.js";
import { routineControl, routineList, routineUpsert } from "./tools/routines.js";
import { reminderCancel, reminderList, reminderSet } from "./tools/reminders.js";
import { sendToUser } from "./tools/send.js";

export {
  type AppsClient,
  fail,
  ok,
  type ToolContext,
  type ToolResult,
  type TriggerMessage,
} from "./context.js";
export { actionHash, CHAT_ONLY, callTool, type RiftTool, riftTool, toolMap } from "./registry.js";
export { formatLocal, toUtc } from "./time.js";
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
  pagePublish,
  pageManage,
  calendarEvents,
  mailRecent,
  appConnectLink,
  setTimeZone,
] as readonly RiftTool[];

export const v1Tools = () => toolMap(V1_TOOLS);
