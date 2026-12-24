import type { ReactNode } from "react";

type EmptyStateProps = {
  art?: ReactNode;
  /** One dry line. */
  line: string;
  /** One action. */
  action?: ReactNode;
};

export function EmptyState({ art, line, action }: EmptyStateProps) {
  return (
    <div className="empty-state">
      {art && <div className="empty-state-art">{art}</div>}
      <p>{line}</p>
      {action}
    </div>
  );
}

type SkeletonProps = { width?: string; height?: string; ratio?: string };

/** Holds a place on a first load only. Anything the app already has shows at once. */
export function Skeleton({ width = "100%", height, ratio }: SkeletonProps) {
  return <span className="skeleton" aria-hidden="true" style={{ width, height, aspectRatio: ratio }} />;
}
