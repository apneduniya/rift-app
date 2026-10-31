import type { Family } from "@/lib/family";
import { roleLabel } from "@/lib/family";
import { FamilyManager } from "./family-manager";

/** "12 Nov", in the viewer's time zone. */
const shortDate = (d: Date, timeZone: string) =>
  new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", timeZone }).format(d);

/** The family as plain props for the client manager (no tokens: links are shown only once). */
export function FamilyView({
  family,
  suggestedPartner = null,
}: {
  family: Family;
  suggestedPartner?: string | null;
}) {
  const canManage = family.myRole === "admin" || family.myRole === "co_admin";
  return (
    <FamilyManager
      myRole={family.myRole}
      canManage={canManage}
      suggestedPartner={suggestedPartner}
      members={family.members.map((m) => ({
        id: m.id,
        name: m.name,
        roleLabel: roleLabel(m.role),
        role: m.role,
        colour: m.colour,
        age: m.age,
        schoolLevel: m.schoolLevel,
        status: m.status,
        isMe: m.isMe,
        planRelying: m.planRelying,
        iRelyOnPlan: m.iRelyOnPlan,
      }))}
      invites={family.invites.map((i) => ({
        id: i.id,
        name: i.name,
        roleLabel: roleLabel(i.role),
        role: i.role,
        status: i.status,
        expires: shortDate(i.expiresAt, family.timeZone),
      }))}
    />
  );
}
