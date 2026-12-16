import React from "react";

export interface SwitchProps {
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  disabled?: boolean;
  label?: string;
  size?: "sm" | "md";
  id?: string;
  className?: string;
  "aria-label"?: string;
}

export const Switch: React.FC<SwitchProps> = ({
  checked,
  onCheckedChange,
  disabled = false,
  label,
  size = "md",
  id,
  className = "",
  "aria-label": ariaLabel,
}) => {
  const trackSize = size === "sm" ? "h-5 w-9" : "h-6 w-11";
  const thumbSize = size === "sm" ? "h-3.5 w-3.5" : "h-4.5 w-4.5";
  const thumbTranslate =
    size === "sm"
      ? checked
        ? "translate-x-4"
        : "translate-x-0.5"
      : checked
        ? "translate-x-5"
        : "translate-x-0.5";

  return (
    <label
      htmlFor={id}
      className={[
        "inline-flex items-center gap-2 select-none",
        disabled ? "opacity-50 cursor-not-allowed" : "cursor-pointer",
        className,
      ].join(" ")}
    >
      <button
        id={id}
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={ariaLabel ?? label}
        disabled={disabled}
        onClick={() => !disabled && onCheckedChange(!checked)}
        className={[
          "relative inline-flex shrink-0 items-center rounded-full border transition-colors duration-150",
          "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-primary)]",
          trackSize,
          checked
            ? "bg-[var(--accent-primary)] border-transparent"
            : "bg-[var(--bg-elevated)] border-[var(--border-subtle)]",
        ].join(" ")}
      >
        <span
          className={[
            "pointer-events-none inline-block rounded-full bg-white shadow-xs transition-transform duration-150",
            thumbSize,
            thumbTranslate,
          ].join(" ")}
        />
      </button>
      {label ? (
        <span className="text-xs font-medium text-[var(--text-primary)]">
          {label}
        </span>
      ) : null}
    </label>
  );
};
