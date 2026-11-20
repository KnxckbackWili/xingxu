import type { CSSProperties } from "react";

const personnelHues = new Map([
  ["谭京鸿", 221], ["孙晓杰", 24], ["陆晨", 151], ["陈新杰", 270],
  ["方国梁", 335], ["朱航宇", 187], ["江鑫", 49],
]);
export const usualPersonnelNames = [...personnelHues.keys()];

function personHue(name: string): number {
  const preset = personnelHues.get(name);
  if (preset !== undefined) return preset;
  let hash = 2166136261;
  for (const char of name) hash = Math.imul(hash ^ char.codePointAt(0)!, 16777619);
  return (hash >>> 0) * 360 / 2 ** 32;
}

export function personColor(name: string): string {
  return `hsl(${personHue(name)} 68% 36%)`;
}

export function PersonBadge({ name, count }: { name: string; count?: number }) {
  return <span className="person-badge" style={{"--agv-person-hue": personHue(name)} as CSSProperties}>
    <span>{name}</span>
    {count !== undefined && <b>{count} 个</b>}
  </span>;
}

export function PersonAvatar({
  name,
  large = false,
}: {
  name?: string | null;
  large?: boolean;
}) {
  const label = (name ?? "").trim();
  // Chinese names read best by their last character; Latin names by their first letter.
  const initial = !label
    ? "?"
    : /[一-鿿]/.test(label)
      ? label.slice(-1)
      : label[0].toUpperCase();
  return (
    <span
      className={`person-avatar${large ? " is-lg" : ""}`}
      style={{
        background: label ? personColor(label) : "var(--agv-text-secondary)",
      }}
      aria-hidden="true"
    >
      {initial}
    </span>
  );
}

export default function Person({
  name,
  fallback = "—",
}: {
  name?: string | null;
  fallback?: string;
}) {
  if (!name) return <>{fallback}</>;
  return (
    <span className="person">
      <PersonAvatar name={name} />
      <span className="person-name">{name}</span>
    </span>
  );
}
