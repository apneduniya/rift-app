import { Check, CheckCheck } from "lucide-react";
import type { Message } from "../shared/model.js";
import { aggregateTick } from "./format.js";

/** ✓ sent, ✓✓ delivered, blue ✓✓ read. */
export function Ticks({ message }: { message: Message }) {
  const status = aggregateTick(message);
  const Icon = status === "sent" ? Check : CheckCheck;
  return (
    <span className={`ticks ${status}`} title={status} aria-label={status}>
      <Icon size={16} strokeWidth={2.2} aria-hidden />
    </span>
  );
}
