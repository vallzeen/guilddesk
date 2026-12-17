import React from "react";
import { Eraser, PanelLeftOpen, PanelRightOpen, Square, Trash2 } from "lucide-react";
import type {
  AgentProfileConfig,
  ChatGroup,
  ExecutionMode,
} from "../../../shared/protocol";
import { AgentAvatar, Button, Switch, Tooltip } from "../../components/ui";
import { CORE_AGENTS } from "./constants";

export interface ChatHeaderProps {
  group: ChatGroup;
  agentProfiles?: Record<string, AgentProfileConfig>;
  sidebarCollapsed: boolean;
  onExpandSidebar: () => void;
  onChangeMode: (mode: ExecutionMode) => void;
  onStop: () => void;
  onClearChat: () => void;
  onRequestDeleteGroup: (group: ChatGroup) => void;
  logsHidden: boolean;
  onToggleLogs: () => void;
}

export const ChatHeader: React.FC<ChatHeaderProps> = ({
  group,
  agentProfiles = {},
  sidebarCollapsed,
  onExpandSidebar,
  onChangeMode,
  onStop,
  onClearChat,
  onRequestDeleteGroup,
  logsHidden,
  onToggleLogs,
}) => {
  const isAutoRun = group.executionMode === "auto";

  return (
    <header className="flex h-[var(--chat-header-height)] shrink-0 items-center justify-between gap-3 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4">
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
          {CORE_AGENTS.map((agent) => {
            const profile = agentProfiles[agent.id];
            const displayName = profile?.displayName ?? agent.displayName;
            const handle = profile?.handle ?? agent.handle;
            const accentColor = profile?.accentColor ?? agent.colorVar;
            return (
              <Tooltip
                key={agent.id}
                side="bottom"
                content={
                  <div className="flex flex-col">
                    <span className="font-semibold text-[var(--text-primary)]">
                      {displayName} ({handle})
                    </span>
                    <span className="text-[11px] text-[var(--text-muted)]">
                      {agent.roleTitle}
                    </span>
                  </div>
                }
              >
                <div
                  className="rounded-full border-2 border-[var(--bg-surface)] transition-transform hover:z-10 hover:scale-110 cursor-default"
                  aria-label={`${displayName} - ${agent.roleTitle}`}
                >
                  <AgentAvatar
                    avatarUrl={profile?.avatarUrl}
                    role={agent.role}
                    accentColor={accentColor}
                    displayName={displayName}
                    initials={agent.initials}
                    size="sm"
                  />
                </div>
              </Tooltip>
            );
          })}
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

          <Tooltip content="Bersihkan Chat (hapus isi pesan saja)" side="bottom">
            <Button
              variant="ghost"
              size="icon"
              onClick={onClearChat}
              aria-label="Bersihkan Chat"
              className="h-8 w-8 text-[var(--text-muted)] hover:text-[var(--text-primary)]"
            >
              <Eraser className="h-4 w-4" />
            </Button>
          </Tooltip>

          <Tooltip content="Hapus proyek dari chat" side="bottom">
            <Button
              variant="ghost"
              size="icon"
              onClick={() => onRequestDeleteGroup(group)}
              aria-label="Hapus proyek dari chat"
              className="h-8 w-8 text-[var(--text-muted)] hover:text-[var(--status-danger)]"
            >
              <Trash2 className="h-4 w-4" />
            </Button>
          </Tooltip>

          <Button
            variant="danger"
            size="sm"
            onClick={onStop}
            disabled={group.runStatus !== 'running'}
            className="px-2.5 font-semibold"
          >
            <Square className="h-3 w-3 fill-current" />
            <span>Stop</span>
          </Button>
          <Button variant="ghost" size="icon" onClick={onToggleLogs} aria-label={logsHidden ? 'Tampilkan Log Tool' : 'Sembunyikan Log Tool'} aria-expanded={!logsHidden} className="h-8 w-8"><PanelRightOpen className="h-4 w-4" /></Button>
        </div>
      </div>
    </header>
  );
};
