import type { SparkStatus } from "../../../src/hub/engine.ts";
import { Icon, type IconName } from "../icons.tsx";

const STATUS: Record<SparkStatus, { word: string; tone?: string; icon: IconName }> = {
  captured: { word: "Captured", tone: "info", icon: "file" },
  handed_off: { word: "Handed off", tone: "success", icon: "send" },
  dropped: { word: "Dropped", icon: "x" },
};

/** A Spark's status word (sparks spec: Captured / Handed off / Dropped). */
export function sparkStatusWord(status: SparkStatus): string {
  return STATUS[status].word;
}

export function SparkStatusBadge({ status }: { status: SparkStatus }) {
  const s = STATUS[status];
  return (
    <span className="hh-badge" data-tone={s.tone}>
      <Icon name={s.icon} /> {s.word}
    </span>
  );
}

/** A project root by its folder name (`…/hermes-hub` → `hermes-hub`), or "No project". */
export function projectFolder(root: string | null): string {
  if (!root) return "No project";
  return root.split("/").filter(Boolean).at(-1) ?? root;
}
