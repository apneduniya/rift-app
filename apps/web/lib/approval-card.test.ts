import { v1Tools } from "@rift/tools";
import { describe, expect, it } from "vitest";
import { cardParts } from "./approval-card";

/** The Approvals page's rows come from the card the chat showed (fictional addresses). */
describe("approval card parts", () => {
  it("splits a mail card into subject, rows and the exact text, as mail_send renders it", () => {
    const card =
      v1Tools()
        .get("mail_send")
        ?.card?.({
          account: "maya@example.com",
          toolkit: "gmail",
          to: ["coach.tan@swim.example.com"],
          cc: ["arjun@example.com"],
          bcc: [],
          subject: "Aarav on Thursday",
          body: "Hi Coach Tan,\n\nAarav will miss swim on Thursday.\nThanks, Maya",
        } as never) ?? "";
    expect(cardParts(card, "email.send")).toEqual({
      label: "Send mail",
      title: "Aarav on Thursday",
      rows: [
        ["From", "maya@example.com"],
        ["To", "coach.tan@swim.example.com"],
        ["Cc", "arjun@example.com"],
        ["Subject", "Aarav on Thursday"],
      ],
      quote: "Hi Coach Tan,\n\nAarav will miss swim on Thursday.\nThanks, Maya",
    });
  });

  it("keeps a one-line card as the title and never drops a line", () => {
    expect(
      cardParts(
        "📅 Add “PTM” on Fri 23 Oct, 4 pm to maya@example.com's calendar and invite Ms Lim?",
        "calendar.invite",
      ),
    ).toEqual({
      label: "Invite people",
      title: "Add “PTM” on Fri 23 Oct, 4 pm to maya@example.com's calendar and invite Ms Lim",
      rows: [],
      quote: null,
    });
    const odd = cardParts("🔁 Something\nno label here\nKey: after text", "whatsapp.send");
    expect(odd.title).toBe("Something");
    expect(odd.quote).toBe("no label here\nKey: after text");
  });
});
