import type { SimData } from "../shared/model.js";
import { SimState } from "./state.js";

export const EMPTY: SimData = { version: 1, people: [], chats: [], messages: [], media: [] };

/**
 * First-run data: three fictional people on +999 numbers plus Otie, and a family group with Priya,
 * Arjun and Otie. Ravi has never written to Otie, which makes him the reply-first probe target.
 */
export function seed(state: SimState): void {
  const priya = state.createPerson("Priya", { phone: "+99910000001" });
  const arjun = state.createPerson("Arjun", { phone: "+99910000002" });
  state.createPerson("Ravi (driver)", { phone: "+99910000003" });
  state.createGroup(priya.id, "Family", [arjun.id, state.riftId]);
}
