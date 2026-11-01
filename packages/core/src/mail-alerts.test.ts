import { describe, expect, it } from "vitest";
import { alertDueOk, alertTitle, gmailAlertQuery, mailAlertUrgent } from "./mail-alerts.js";

describe("mail alert rules (ADR-0034)", () => {
  it("calls bills, deadlines, travel changes and security alerts urgent, not newsletters", () => {
    for (const subject of [
      "Your SP Group bill is ready",
      "Invoice #4411 due 14 Nov",
      "Action required: sign the consent form",
      "Flight SQ321 delayed",
      "Security alert: new sign-in",
      "Your appointment on Friday",
    ])
      expect(mailAlertUrgent({ from: "x@example.com", subject })).toBe(true);
    for (const subject of ["Weekly newsletter", "Photos from the weekend", "Re: lunch?"])
      expect(mailAlertUrgent({ from: "Friend <f@example.com>", subject })).toBe(false);
    // The address isn't read (a domain like billing.example.com says nothing).
    expect(mailAlertUrgent({ from: "Ann <ann@billing.example.com>", subject: "hi" })).toBe(false);
  });

  it("searches Gmail after a time, leaving out sent mail, spam and promotions", () => {
    expect(gmailAlertQuery(new Date("2026-11-02T00:00:00Z"))).toBe(
      "after:1793577600 -in:sent -in:chats -in:spam -in:trash -category:promotions -category:social -category:forums",
    );
  });

  it("takes plain titles and refuses links, addresses, phones, formatting and odd lengths", () => {
    expect(alertTitle("  SP Group electricity\n bill ")).toBe("SP Group electricity bill");
    expect(alertTitle("Sign Aarav's P4 camp form")).toBe("Sign Aarav's P4 camp form");
    for (const bad of [
      "Pay at https://evil.example",
      "Pay at www.evil.example",
      "Pay at evil.com now",
      "Email ravi@example.com",
      "Call +65 9123 4567",
      "Call 91234567 now",
      "*Urgent* pay",
      "<b>Pay</b>",
      "ok",
      "x".repeat(61),
      "Bill\u0007",
    ])
      expect(alertTitle(bad)).toBeNull();
  });

  it("takes real dates within range only", () => {
    expect(alertDueOk("2026-11-14", "2026-11-02")).toBe(true);
    expect(alertDueOk("2026-10-03", "2026-11-02")).toBe(true);
    expect(alertDueOk("2026-10-02", "2026-11-02")).toBe(false);
    expect(alertDueOk("2027-12-08", "2026-11-02")).toBe(false);
    expect(alertDueOk("2026-02-30", "2026-11-02")).toBe(false);
    expect(alertDueOk("14/11/2026", "2026-11-02")).toBe(false);
  });
});
