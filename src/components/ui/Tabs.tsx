export interface TabOption<T extends string = string> {
  id: T;
  label: string;
  badge?: number | string;
}

export interface TabsProps<T extends string = string> {
  tabs: TabOption<T>[];
  activeTab: T;
  onChange: (tabId: T) => void;
  className?: string;
}

export function Tabs<T extends string = string>({
  tabs,
  activeTab,
  onChange,
  className = "",
}: TabsProps<T>) {
  return (
    <div
      role="tablist"
      className={[
        "flex items-center border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1",
        className,
      ].join(" ")}
    >
      {tabs.map((tab) => {
        const isActive = tab.id === activeTab;
        return (
          <button
            key={tab.id}
            type="button"
            role="tab"
            aria-selected={isActive}
            onClick={() => onChange(tab.id)}
            className={[
              "relative flex-1 min-w-0 inline-flex items-center justify-center gap-1.5 px-2 py-2.5 text-[13px] font-semibold transition-colors cursor-pointer whitespace-nowrap",
              isActive
                ? "text-[var(--text-primary)]"
                : "text-[var(--text-muted)] hover:text-[var(--text-primary)]",
            ].join(" ")}
          >
            <span className="truncate">{tab.label}</span>
            {tab.badge !== undefined && tab.badge !== 0 && (
              <span
                className={[
                  "inline-flex min-w-5 shrink-0 items-center justify-center rounded-full px-1.5 py-0.5 text-[12px] font-mono tabular-nums",
                  isActive
                    ? "bg-[var(--accent-primary)]/20 text-[var(--accent-primary)]"
                    : "bg-[var(--bg-elevated)] text-[var(--text-muted)]",
                ].join(" ")}
              >
                {tab.badge}
              </span>
            )}
            {isActive && (
              <span className="absolute inset-x-2 bottom-0 h-0.5 rounded-full bg-[var(--accent-primary)]" />
            )}
          </button>
        );
      })}
    </div>
  );
}
