import { describe, expect, it } from "vitest";
import {
  accountLabel,
  APP_TOOLKIT_VERSIONS,
  profileEmail,
  toolkitOfAction,
} from "./app-toolkits.js";

describe("app toolkits (ADR-0019)", () => {
  it("pins every toolkit's version", () => {
    for (const v of Object.values(APP_TOOLKIT_VERSIONS)) expect(v).toMatch(/^\d{8}_\d{2}$/);
  });

  it("finds the toolkit of an action", () => {
    expect(toolkitOfAction("GMAIL_SEND_EMAIL")?.slug).toBe("gmail");
    expect(toolkitOfAction("MICROSOFT_TEAMS_TEAMS_POST_CHAT_MESSAGE")?.slug).toBe(
      "microsoft_teams",
    );
    expect(toolkitOfAction("OUTLOOK_GET_CALENDAR_VIEW")?.provider).toBe("microsoft");
    expect(toolkitOfAction("NOTION_SEARCH")).toBeUndefined();
  });

  it("reads only the address from a profile", () => {
    expect(profileEmail({ emailAddress: "Priya@Example.com", messagesTotal: 3 })).toBe(
      "priya@example.com",
    );
    expect(
      profileEmail({ response_data: { mail: null, userPrincipalName: "p@example.org" } }),
    ).toBe("p@example.org");
    expect(profileEmail({ mail: "not an address" })).toBeNull();
    expect(profileEmail(undefined)).toBeNull();
  });

  it("labels an account by address, or a stable stand-in", () => {
    expect(accountLabel({ id: "x-1234", toolkit: "gmail", email: "a@example.com" })).toBe(
      "a@example.com",
    );
    expect(accountLabel({ id: "x-1234", toolkit: "outlook", email: null })).toBe(
      "Outlook account 1234",
    );
  });
});
