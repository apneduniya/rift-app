import type { Person } from "../shared/model.js";
import { initials } from "./format.js";

export function Avatar({
  person,
  group,
  size = 40,
}: {
  person?: Person;
  group?: string;
  size?: number;
}) {
  const label = person ? (person.isRift ? "R" : initials(person.name)) : "👪";
  const background = person ? (person.isRift ? "#008069" : person.color) : "#8696a0";
  return (
    <span
      className="avatar"
      style={{ width: size, height: size, background, fontSize: size * 0.4 }}
      title={person?.name ?? group}
    >
      {label}
    </span>
  );
}
