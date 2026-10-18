import "server-only";
import { after } from "next/server";
import { boxes } from "./boxes";

/**
 * After someone leaves the family or is removed (ADR-0021 as built): once the response is sent,
 * the box manager removes their sign-in from the household box if it is running. Best effort:
 * the removal is queued in the database already, and the box manager's sweep or the box's next
 * start does it otherwise. Never starts a box.
 */
export function removeSignInsAfter(boxId: string | null): void {
  if (!boxId) return;
  after(async () => {
    await boxes()
      .removeSignIns(boxId)
      .catch(() => 0);
  });
}
