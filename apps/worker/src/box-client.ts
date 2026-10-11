/**
 * Talks to a box agent (ADR-0016 §2). In local development that is one box agent on this
 * machine; in production the box manager resolves the user's Boat machine first (§6a).
 */
export interface BoxEndpoint {
  url: string;
  token: string;
}

export interface BoxTurnRequest {
  provider: "claude" | "codex";
  turnId: string;
  prompt: string;
  mode: "queue" | "steer";
  cwd: string;
  resumeId?: string;
  mcp: { url: string; turnToken: string };
  allowedTools: string[];
  maxTurns: number;
  wallClockMs: number;
}

/** What the worker keeps from a turn's event stream: never the content, only the outcome. */
export interface BoxTurnOutcome {
  status: "success" | "error" | "interrupted";
  errorCode?: string;
  sessionId?: string;
  toolCalls: string[];
}

interface WireEvent {
  type: string;
  subtype?: string;
  code?: string;
  sessionId?: string;
  name?: string;
}

export async function runBoxTurn(
  box: BoxEndpoint,
  request: BoxTurnRequest,
  fetchImpl: typeof fetch = fetch,
): Promise<BoxTurnOutcome> {
  const res = await fetchImpl(`${box.url}/turn`, {
    method: "POST",
    headers: { authorization: `Bearer ${box.token}`, "content-type": "application/json" },
    body: JSON.stringify(request),
  });
  if (!res.ok || !res.body)
    return { status: "error", errorCode: `http_${res.status}`, toolCalls: [] };

  const outcome: BoxTurnOutcome = { status: "error", errorCode: "no_result", toolCalls: [] };
  const decoder = new TextDecoder();
  let buffer = "";
  for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
    buffer += decoder.decode(chunk, { stream: true });
    let nl = buffer.indexOf("\n");
    while (nl >= 0) {
      const line = buffer.slice(0, nl).trim();
      buffer = buffer.slice(nl + 1);
      if (line) apply(outcome, JSON.parse(line) as WireEvent);
      nl = buffer.indexOf("\n");
    }
  }
  return outcome;
}

function apply(outcome: BoxTurnOutcome, e: WireEvent): void {
  if (e.type === "session_init" && e.sessionId) outcome.sessionId = e.sessionId;
  else if (e.type === "tool_call" && e.name) outcome.toolCalls.push(e.name);
  else if (e.type === "result") {
    outcome.status =
      e.subtype === "success" ? "success" : e.subtype === "interrupted" ? "interrupted" : "error";
    delete outcome.errorCode;
  } else if (e.type === "error") {
    outcome.status = "error";
    outcome.errorCode = e.code ?? "error";
  }
}
