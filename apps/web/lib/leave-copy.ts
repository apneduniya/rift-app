import type { LeavePreview } from "@rift/db";

/**
 * The leave confirm screen's words (ADR-0021 as built): exactly what happens, from what the
 * database says leaving would do. Pure, so every case is tested.
 */
export interface LeaveScreen {
  title: string;
  lead: string;
  /** What happens, one line each. Empty when they can't leave yet. */
  points: string[];
  /** The confirm button; null when they can't leave yet (`lead` says what to do first). */
  button: string | null;
  /** The co-admin's member id, sent when the owner hands over. */
  newAdmin: string | null;
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export function leaveScreen(p: LeavePreview): LeaveScreen {
  const family = p.familyName?.trim() || "your family";
  if (p.canLeave === "remove_members_first")
    return {
      title: "You run this family",
      lead: `Someone has to run ${family} after you. On Family and access, make someone a co-admin (or invite one), or remove the other members first.`,
      points: [],
      button: null,
      newAdmin: null,
    };

  const points: string[] = [];
  if (p.canLeave === "hand_over" && p.coAdminName)
    points.push(
      p.coAdmins.length > 1
        ? `${p.coAdminName} becomes the owner of ${family}. To pick another co-admin, make them the owner on Family and access first.`
        : `${p.coAdminName} becomes the owner of ${family}.`,
    );
  if (p.closes) {
    points.push(`${family} closes: nobody else in it has an account.`);
    if (p.childProfiles > 0)
      points.push(
        `${plural(p.childProfiles, "child profile", "child profiles")} you manage ${p.childProfiles === 1 ? "is" : "are"} deleted.`,
      );
    points.push("Invitations you haven't used stop working.");
  }
  points.push(
    p.myCalendarItems > 0
      ? `Your accounts and connections stay yours. ${plural(p.myCalendarItems, "item", "items")} from your calendars leave the family's week.`
      : "Your accounts and connections stay yours. Nothing of yours shows on the family's week any more.",
  );
  if (p.mySchoolItems > 0)
    points.push(
      `${plural(p.mySchoolItems, "school item", "school items")} from your email leave${p.mySchoolItems === 1 ? "s" : ""} the School page.`,
    );
  if (p.itemsIOwn > 0)
    points.push(
      `${plural(p.itemsIOwn, "item", "items")} you look after on other people's calendars go back to them.`,
    );
  if (p.sharesPlan)
    points.push(
      p.relying > 0
        ? `Your AI plan stops being shared. ${plural(p.relying, "person", "people")} without a plan of their own will need to connect one; Otie tells them.`
        : "Your AI plan stops being shared with the family.",
    );
  points.push(
    "Your AI plan's sign-in is removed from the family's Otie. Connect it again in your new family.",
  );
  points.push("You're signed out. Next time you sign in, you start a family of your own.");
  points.push(
    p.closes
      ? "Otie tells you in your chat."
      : p.canLeave === "hand_over"
        ? p.others > 1
          ? `Otie tells you, ${p.coAdminName ?? "the new owner"} and the rest of the family in your own chats.`
          : `Otie tells you and ${p.coAdminName ?? "the new owner"} in your own chats.`
        : "Otie tells you, and the family's owner, in your own chats.",
  );

  return {
    title: p.closes ? `Close ${family} and leave?` : `Leave ${family}?`,
    lead:
      p.canLeave === "hand_over"
        ? `You're the owner. Before you leave, ${p.coAdminName ?? "your co-admin"} becomes the owner.`
        : "Here is exactly what happens.",
    points,
    button:
      p.canLeave === "hand_over"
        ? `Make ${p.coAdminName ?? "the co-admin"} the owner and leave`
        : p.closes
          ? "Close the family and leave"
          : `Leave ${family}`,
    newAdmin: p.canLeave === "hand_over" ? p.coAdminMemberId : null,
  };
}

/**
 * The remove confirm screen's line about AI plans: who uses the plan of the person being removed
 * and loses Otie's AI until they connect their own. Empty when nobody does.
 */
export function removalPlanLoss(m: {
  name: string;
  planRelying: number;
  iRelyOnPlan: boolean;
}): string {
  if (m.planRelying <= 0) return "";
  const plan = `${m.name}'s AI plan`;
  if (!m.iRelyOnPlan)
    return m.planRelying === 1
      ? ` 1 person uses ${plan} and loses Otie's AI until they connect a plan of their own.`
      : ` ${m.planRelying} people use ${plan} and lose Otie's AI until they connect a plan of their own.`;
  const others = m.planRelying - 1;
  return others === 0
    ? ` You use ${plan}, so you lose Otie's AI until you connect a plan of your own.`
    : ` You and ${plural(others, "other person", "other people")} use ${plan}, so each of you loses Otie's AI until you connect a plan of your own.`;
}
