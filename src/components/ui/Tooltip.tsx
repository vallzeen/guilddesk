import React, { useState } from "react";

export type TooltipSide = "top" | "bottom" | "left" | "right";

export interface TooltipProps {
  content: React.ReactNode;
  side?: TooltipSide;
  children: React.ReactNode;
  className?: string;
}

const sideClasses: Record<TooltipSide, string> = {
  top: "bottom-full left-1/2 -translate-x-1/2 mb-2",
  bottom: "top-full left-1/2 -translate-x-1/2 mt-2",
  left: "right-full top-1/2 -translate-y-1/2 mr-2",
  right: "left-full top-1/2 -translate-y-1/2 ml-2",
};

export const Tooltip: React.FC<TooltipProps> = ({
  content,
  side = "top",
  children,
  className = "",
}) => {
  const [visible, setVisible] = useState(false);

  return (
    <span
      className={["relative inline-flex items-center", className].join(" ")}
      onMouseEnter={() => setVisible(true)}
      onMouseLeave={() => setVisible(false)}
      onFocus={() => setVisible(true)}
      onBlur={() => setVisible(false)}
    >
      {children}
      {visible && content ? (
        <span
          role="tooltip"
          className={[
            "pointer-events-none absolute z-50 whitespace-nowrap rounded-lg border border-[var(--border-subtle)]",
            "bg-[var(--bg-elevated)] px-2.5 py-1.5 text-[11px] font-medium text-[var(--text-primary)] shadow-lg",
            sideClasses[side],
          ].join(" ")}
        >
          {content}
        </span>
      ) : null}
    </span>
  );
};
