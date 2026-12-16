import React from "react";

export type BadgeVariant =
  | "default"
  | "primary"
  | "success"
  | "warning"
  | "danger"
  | "outline";

export interface BadgeProps extends React.HTMLAttributes<HTMLSpanElement> {
  variant?: BadgeVariant;
}

const variantClasses: Record<BadgeVariant, string> = {
  default:
    "bg-[var(--bg-elevated)] text-[var(--text-muted)] border border-[var(--border-subtle)]",
  primary:
    "bg-[var(--accent-primary)]/15 text-[var(--accent-primary)] border border-[var(--accent-primary)]/30",
  success:
    "bg-[var(--status-success)]/15 text-[var(--status-success)] border border-[var(--status-success)]/30",
  warning:
    "bg-[var(--status-warning)]/15 text-[var(--status-warning)] border border-[var(--status-warning)]/30",
  danger:
    "bg-[var(--status-danger)]/15 text-[var(--status-danger)] border border-[var(--status-danger)]/30",
  outline:
    "bg-transparent text-[var(--text-primary)] border border-[var(--border-subtle)]",
};

export const Badge: React.FC<BadgeProps> = ({
  variant = "default",
  className = "",
  children,
  ...props
}) => {
  return (
    <span
      className={[
        "inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium leading-tight tabular-nums",
        variantClasses[variant],
        className,
      ].join(" ")}
      {...props}
    >
      {children}
    </span>
  );
};
