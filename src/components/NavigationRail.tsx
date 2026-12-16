import React from "react";
import {
  BarChart3,
  Bell,
  Bot,
  Cpu,
  MessageSquare,
  Moon,
  Sun,
} from "lucide-react";
import type { NavPage } from "../../shared/protocol";
import { Tooltip } from "./ui";

export type ThemeMode = "dark" | "light";

export interface NavigationRailProps {
  activePage: NavPage;
  onSelectPage: (page: NavPage) => void;
  theme: ThemeMode;
  onToggleTheme: () => void;
  unreadTotal?: number;
}

const NAV_ITEMS: {
  id: NavPage;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
}[] = [
  { id: "chat", label: "Ruang Obrolan", icon: MessageSquare },
  { id: "notifications", label: "Notifikasi", icon: Bell },
  { id: "agents", label: "Agent", icon: Bot },
  { id: "models", label: "Model", icon: Cpu },
  { id: "usage", label: "Log Usage", icon: BarChart3 },
];

export const NavigationRail: React.FC<NavigationRailProps> = ({
  activePage,
  onSelectPage,
  theme,
  onToggleTheme,
  unreadTotal = 0,
}) => {
  return (
    <aside
      aria-label="Navigasi utama"
      className="flex h-full w-16 shrink-0 flex-col items-center justify-between border-r border-[var(--border-subtle)] bg-[var(--bg-surface)] py-3 select-none"
    >
      {/* Top: Logo + 5 vertical navigation buttons */}
      <div className="flex flex-col items-center gap-4">
        {/* Geometric GuildDesk Logo */}
        <Tooltip content="GuildDesk" side="right">
          <button
            type="button"
            onClick={() => onSelectPage("chat")}
            aria-label="GuildDesk"
            className="flex h-10 w-10 items-center justify-center rounded-xl bg-gradient-to-br from-[var(--accent-primary)] to-[var(--accent-secondary)] shadow-md transition-transform hover:scale-105 cursor-pointer"
          >
            <svg
              width="22"
              height="22"
              viewBox="0 0 24 24"
              fill="none"
              xmlns="http://www.w3.org/2000/svg"
              aria-hidden="true"
            >
              <polygon
                points="12,2 21,7 21,17 12,22 3,17 3,7"
                stroke="#ffffff"
                strokeWidth="2"
                strokeLinejoin="round"
                fill="rgba(255,255,255,0.14)"
              />
              <path
                d="M12 7L16.5 9.6V14.8L12 17.4L7.5 14.8V9.6L12 7Z"
                fill="#ffffff"
              />
              <circle cx="12" cy="12.2" r="2" fill="#4a65f2" />
            </svg>
          </button>
        </Tooltip>

        <nav className="flex flex-col items-center gap-1.5">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const isActive = activePage === item.id;
            const showUnread = item.id === "chat" && unreadTotal > 0;

            return (
              <Tooltip key={item.id} content={item.label} side="right">
                <button
                  type="button"
                  onClick={() => onSelectPage(item.id)}
                  aria-label={item.label}
                  aria-current={isActive ? "page" : undefined}
                  className={[
                    "relative flex h-10 w-10 items-center justify-center rounded-xl transition-all duration-150 cursor-pointer",
                    isActive
                      ? "bg-[var(--accent-primary)]/15 text-[var(--accent-primary)]"
                      : "text-[var(--text-muted)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]",
                  ].join(" ")}
                >
                  {isActive && (
                    <span className="absolute -left-3 h-5 w-1 rounded-r-full bg-[var(--accent-primary)]" />
                  )}
                  <Icon className="h-5 w-5" />
                  {showUnread && (
                    <span className="absolute -top-0.5 -right-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-[var(--accent-primary)] px-1 text-[10px] font-bold text-white font-mono-num">
                      {unreadTotal > 9 ? "9+" : unreadTotal}
                    </span>
                  )}
                </button>
              </Tooltip>
            );
          })}
        </nav>
      </div>

      {/* Bottom: Theme Toggle right above User Profile Avatar */}
      <div className="flex flex-col items-center gap-3">
        <Tooltip
          content={
            theme === "dark" ? "Ganti ke Light Mode" : "Ganti ke Dark Mode"
          }
          side="right"
        >
          <button
            type="button"
            onClick={onToggleTheme}
            aria-label={
              theme === "dark" ? "Ganti ke Light Mode" : "Ganti ke Dark Mode"
            }
            className="flex h-9 w-9 items-center justify-center rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:border-[var(--accent-primary)]/50 transition-colors cursor-pointer"
          >
            {theme === "dark" ? (
              <Sun className="h-4 w-4 text-[var(--status-warning)]" />
            ) : (
              <Moon className="h-4 w-4 text-[var(--accent-primary)]" />
            )}
          </button>
        </Tooltip>

        <Tooltip content="Profil Pengguna (Owner)" side="right">
          <div className="relative flex h-9 w-9 items-center justify-center rounded-full bg-gradient-to-br from-[#4a65f2] to-[#553f83] text-xs font-bold text-white ring-2 ring-[var(--border-subtle)]">
            GD
            <span className="absolute right-0 bottom-0 h-2.5 w-2.5 rounded-full border-2 border-[var(--bg-surface)] bg-[var(--status-success)]" />
          </div>
        </Tooltip>
      </div>
    </aside>
  );
};
