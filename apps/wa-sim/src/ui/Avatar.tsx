import type { Person } from "../shared/model.js";
import { initials } from "./format.js";
import otieAvatar from "./otie-avatar.svg";

export function Avatar({
  person,
  group,
  size = 40,
}: {
  person?: Person;
  group?: string;
  size?: number;
}) {
  if (person?.isRift)
    return (
      <img
        className="avatar"
        src={otieAvatar}
        alt=""
        width={size}
        height={size}
        style={{ width: size, height: size }}
        title={person.name}
      />
    );
  const label = person ? initials(person.name) : "👪";
  const background = person ? person.color : "#8696a0";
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
