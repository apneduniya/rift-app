import { describe, expect, it } from "vitest";
import {
  clockText,
  hasCardNumber,
  hideCardNumbers,
  isBooking,
  moneyText,
  toMinor,
  TRIP_NEXT,
  tripDates,
  tripItemKey,
  tripSpent,
} from "./trip.js";

describe("Trip page helpers (ADR-0029)", () => {
  it("writes dates as the family says them", () => {
    expect(tripDates("2026-12-12", "2026-12-14")).toBe("Sat 12 to Mon 14 Dec");
    expect(tripDates("2026-12-30", "2027-01-02")).toBe("Wed 30 Dec to Sat 2 Jan");
    expect(tripDates("2026-12-12", null)).toBe("Sat 12 Dec");
    expect(tripDates(null, null)).toBeNull();
    expect(clockText("08:40")).toBe("8:40am");
    expect(clockText("19:00")).toBe("7pm");
    expect(clockText("00:05")).toBe("12:05am");
  });

  it("formats money and converts amounts", () => {
    expect(moneyText(82_800, "SGD")).toBe("S$828");
    expect(moneyText(6_050, "MYR")).toBe("RM 60.50");
    expect(moneyText(240_000, "SGD")).toBe("S$2,400");
    expect(moneyText(12_000, "JPY")).toBe("JPY 120");
    expect(toMinor(60.5)).toBe(6_050);
    expect(toMinor(-1)).toBeNull();
  });

  it("counts booked prices in the budget's currency only", () => {
    const s = tripSpent(
      [
        { status: "booked", priceMinor: 82_800, currency: "SGD" },
        { status: "planned", priceMinor: 68_400, currency: "SGD" },
        { status: "cancelled", priceMinor: 10_000, currency: "SGD" },
        { status: "booked", priceMinor: 6_000, currency: "MYR" },
        { status: "free", priceMinor: null, currency: null },
      ],
      "SGD",
    );
    expect(s).toEqual({ bookedMinor: 82_800, plannedMinor: 68_400, other: 1 });
  });

  it("keys items by reference, else by day and title", () => {
    expect(tripItemKey({ kind: "flight", title: "SQ to Penang", reference: " K7QX2P " })).toBe(
      "flight|ref|k7qx2p",
    );
    expect(tripItemKey({ kind: "activity", title: "Penang  Hill", day: "2026-12-13" })).toBe(
      "activity|2026-12-13|penang hill",
    );
    expect(isBooking("stay")).toBe(true);
    expect(isBooking("meal")).toBe(false);
  });

  it("spots card numbers, not references or phone-length numbers", () => {
    expect(hasCardNumber("card 4242 4242 4242 4242")).toBe(true);
    expect(hasCardNumber("4242-4242-4242-4242")).toBe(true);
    expect(hasCardNumber("Ref K7QX2P, flight SQ 106 at 8:40")).toBe(false);
    expect(hasCardNumber("+65 9000 0000")).toBe(false);
    // An e-ticket number (13 digits) that fails the Luhn check is kept.
    expect(hasCardNumber("E-ticket 6181234567890")).toBe(false);
  });

  it("hides card numbers in the saved text, keeping the last four (Adarsh, 2026-10-22)", () => {
    expect(hideCardNumbers("Paid with 4242 4242 4242 4242, ref K7QX2P")).toBe(
      "Paid with •••• 4242, ref K7QX2P",
    );
    expect(hideCardNumbers("card 4242-4242-4242-4242")).toBe("card •••• 4242");
    // Not a card number: kept as it is.
    expect(hideCardNumbers("E-ticket 6181234567890, +65 9000 0000")).toBe(
      "E-ticket 6181234567890, +65 9000 0000",
    );
  });

  it("allows only a UUID as the return page", () => {
    expect(TRIP_NEXT.test("trip-0199a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b")).toBe(true);
    expect(TRIP_NEXT.test("trip-penang")).toBe(false);
    expect(TRIP_NEXT.test("trip-https://example.com")).toBe(false);
  });
});
