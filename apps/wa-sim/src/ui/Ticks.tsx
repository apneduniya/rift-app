import type { Message } from "../shared/model.js";
import { aggregateTick } from "./format.js";

/** ✓ sent, ✓✓ delivered, blue ✓✓ read. */
export function Ticks({ message }: { message: Message }) {
  const status = aggregateTick(message);
  return (
    <span className={`ticks ${status}`} title={status} aria-label={status}>
      {status === "sent" ? "✓" : "✓✓"}
    </span>
  );
}
