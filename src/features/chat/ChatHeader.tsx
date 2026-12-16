import React from "react";
import { PanelLeftOpen, Square } from "lucide-react";
import type { ChatGroup, ExecutionMode } from "../../../shared/protocol";
import { Button, Switch, Tooltip } from "../../components/ui";
import { CORE_AGENTS } from "./constants";

export interface ChatHeaderProps {
  group: ChatGroup;
  sidebarCollapsed: boolean;
  onExpandSidebar: () => void;
  onChangeMode: (mode: ExecutionMode) => void;
  onStop: () => void;
}

export const ChatHeader: React.FC<ChatHeaderProps> = ({
  group,
  sidebarCollapsed,
  onExpandSidebar,
  onChangeMode,
  onStop,
}) => {
  const isAutoRun = group.executionMode === "auto";

  return (
    <header className="flex h-14 shrink-0 items-center justify-between gap-3 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4">
      {/* Left: Expand button (when collapsed) + Group avatar + Group name + "7 agents aktif" */}
      <div className="flex min-w-0 items-center gap-2.5">
        {sidebarCollapsed && (
          <Tooltip content="Tampilkan daftar obrolan" side="bottom">
            <Button
              variant="ghost"
              size="icon"
              onClick={onExpandSidebar}
              aria-label="Tampilkan daftar obrolan"
              className="h-8 w-8 shrink-0"
            >
              <PanelLeftOpen className="h-4 w-4" />
            </Button>
          </Tooltip>
        )}

        <div
          className={[
            "flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-gradient-to-br text-xs font-bold text-white shadow-xs",
            group.gradientClass,
          ].join(" ")}
        >
          {group.initials}
        </div>

        <div className="min-w-0">
          <h2 className="truncate text-sm font-bold leading-tight text-[var(--text-primary)]">
            {group.name}
          </h2>
          <div className="flex items-center gap-1.5 text-[11px] text-[var(--text-muted)]">
            <span className="h-1.5 w-1.5 rounded-full bg-[var(--status-success)]" />
            <span>7 agents aktif</span>
          </div>
        </div>
      </div>

      {/* Right: 7 circular agent avatars ONLY (hover shows name/role) + Safe Mode / Auto-Run switch + red Stop button */}
      <div className="flex shrink-0 items-center gap-3">
        <div
          className="flex items-center -space-x-1.5"
          aria-label="Daftar 7 agent aktif"
        >
          {CORE_AGENTS.map((agent) => (
            <Tooltip
              key={agent.id}
              side="bottom"
              content={
                <div className="flex flex-col">
                  <span className="font-semibold text-[var(--text-primary)]">
                    {agent.displayName} ({agent.handle})
                  </span>
                  <span className="text-[10px] text-[var(--text-muted)]">
                    {agent.roleTitle}
                  </span>
                </div>
              }
            >
              <div
                style={{ backgroundColor: agent.colorVar }}
                className="flex h-7 w-7 items-center justify-center rounded-full border-2 border-[var(--bg-surface)] text-[10px] font-bold text-white shadow-xs transition-transform hover:z-10 hover:scale-110 cursor-default select-none"
                aria-label={`${agent.displayName} - ${agent.roleTitle}`}
              >
                {agent.initials}
              </div>
            </Tooltip>
          ))}
        </div>

        <div className="h-5 w-px bg-[var(--border-subtle)]" />

        <div className="flex items-center gap-2">
          <Tooltip
            side="bottom"
            content={
              isAutoRun
                ? "Auto-Run aktif: perintah dieksekusi otomatis"
                : "Safe Mode aktif: butuh persetujuan sebelum eksekusi"
            }
          >
            <div className="flex items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)]/60 px-2.5 py-1">
              <span
                className={[
                  "text-[11px] font-semibold transition-colors",
                  !isAutoRun
                    ? "text-[var(--text-primary)]"
                    : "text-[var(--text-muted)]",
                ].join(" ")}
              >
                Safe Mode
              </span>
              <Switch
                size="sm"
                checked={isAutoRun}
                onCheckedChange={(checked) =>
                  onChangeMode(checked ? "auto" : "safe")
                }
                aria-label="Toggle Safe Mode atau Auto-Run"
              />
              <span
                className={[
                  "text-[11px] font-semibold transition-colors",
                  isAutoRun
                    ? "text-[var(--accent-primary)]"
                    : "text-[var(--text-muted)]",
                ].join(" ")}
              >
                Auto-Run
              </span>
            </div>
          </Tooltip>

          <Button
            variant="danger"
            size="sm"
            onClick={onStop}
            className="px-2.5 font-semibold"
          >
            <Square className="h-3 w-3 fill-current" />
            <span>Stop</span>
          </Button>
        </div>
      </div>
    </header>
  );
};
