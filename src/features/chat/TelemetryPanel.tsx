import React, { useRef, useState } from "react";
import {
  Activity,
  AlertTriangle,
  Info,
  Minimize2,
  ShieldAlert,
} from "lucide-react";
import type {
  AgentActivityLog,
  AgentContextTelemetry,
  AgentProfileConfig,
  WarningNoteItem,
} from "../../../shared/protocol";
import { AgentAvatar, Badge, Button, Tabs } from "../../components/ui";
import { CORE_AGENT_MAP } from "./constants";

type TelemetryTab = "usage" | "activity" | "warnings";

export interface TelemetryPanelProps {
  contextItems: AgentContextTelemetry[];
  activities: AgentActivityLog[];
  warnings: WarningNoteItem[];
  agentProfiles?: Record<string, AgentProfileConfig>;
  width: number;
  topHeightPct: number;
  isResizing?: boolean;
  onStartVerticalSplitResize: (e: React.PointerEvent<HTMLDivElement>, container: HTMLElement | null) => void;
  onCompact: (agentId?: string) => void;
}

function formatTokens(n: number): string {
  if (n >= 1000) {
    return `${(n / 1000).toFixed(1)}k`;
  }
  return String(n);
}

function formatTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleTimeString("id-ID", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

const ACTIVITY_LABELS: Record<
  AgentActivityLog["status"],
  { label: string; variant: "default" | "primary" | "success" | "warning" }
> = {
  idle: { label: "Idle", variant: "default" },
  thinking: { label: "Thinking", variant: "primary" },
  researching: { label: "Researching", variant: "primary" },
  coding: { label: "Coding", variant: "success" },
  running_cmd: { label: "Terminal", variant: "warning" },
  auditing: { label: "Auditing", variant: "warning" },
};

export const TelemetryPanel: React.FC<TelemetryPanelProps> = ({
  contextItems,
  activities,
  warnings,
  agentProfiles = {},
  width,
  topHeightPct,
  isResizing = false,
  onStartVerticalSplitResize,
  onCompact,
}) => {
  const [activeTab, setActiveTab] = useState<TelemetryTab>("usage");
  const asideRef = useRef<HTMLElement | null>(null);

  const totalUsed = contextItems.reduce((sum, item) => sum + item.usedTokens, 0);
  const totalSystem = contextItems.reduce(
    (sum, item) => sum + item.systemPromptTokens,
    0,
  );
  const totalActive = contextItems.reduce(
    (sum, item) => sum + item.activeContextTokens,
    0,
  );
  const totalBuffer = contextItems.reduce(
    (sum, item) => sum + item.fileBufferTokens,
    0,
  );

  const resolveAgent = (agentId: string) => {
    const profile = agentProfiles[agentId];
    const core = CORE_AGENT_MAP[agentId];
    return {
      displayName: profile?.displayName ?? core?.displayName ?? agentId,
      handle: profile?.handle ?? core?.handle ?? `@${agentId}`,
      role: profile?.role ?? core?.role ?? "custom",
      color: profile?.accentColor ?? core?.colorVar ?? "var(--accent-primary)",
      avatarUrl: profile?.avatarUrl,
      initials: core?.initials,
    };
  };

  return (
    <aside
      ref={asideRef}
      aria-label="Panel Telemetri & Context Window"
      style={{ width }}
      className={[
        "flex h-full shrink-0 flex-col overflow-hidden border-l border-[var(--border-subtle)] bg-[var(--bg-surface)]",
        isResizing ? "transition-none" : "transition-[width] duration-150 ease-out",
      ].join(" ")}
    >
      {/* Top: Context Window Monitor */}
      <section
        style={{ height: `${topHeightPct}%` }}
        className="flex min-h-[150px] shrink-0 flex-col overflow-hidden"
      >
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-3.5 py-2.5 min-w-0">
          <div className="min-w-0">
            <h2 className="truncate text-[14px] font-bold tracking-tight text-[var(--text-primary)]">
              Context Window
            </h2>
            <p className="truncate text-[12.5px] text-[var(--text-muted)] font-mono-num tabular-nums">
              Total {formatTokens(totalUsed)} tokens
            </p>
          </div>
          <Button
            variant="secondary"
            size="xs"
            onClick={() => onCompact()}
            className="h-8 shrink-0 px-2.5 text-[12.5px]"
          >
            <Minimize2 className="h-3.5 w-3.5" />
            <span>Compact</span>
          </Button>
        </div>

        <div className="flex-1 overflow-y-auto px-3.5 py-2.5 space-y-2.5 min-w-0">
          {contextItems.map((item) => {
            const agent = resolveAgent(item.agentId);
            const pct =
              item.maxTokens > 0
                ? Math.min(100, Math.round((item.usedTokens / item.maxTokens) * 100))
                : 0;
            const barColor =
              pct >= 85
                ? "var(--status-danger)"
                : pct >= 65
                  ? "var(--status-warning)"
                  : agent.color;

            return (
              <div key={item.agentId} className="space-y-1.5 min-w-0">
                <div className="flex items-center justify-between gap-2 text-[13px] min-w-0">
                  <div className="flex items-center gap-2 min-w-0">
                    <AgentAvatar
                      avatarUrl={agent.avatarUrl}
                      role={agent.role}
                      accentColor={agent.color}
                      displayName={agent.displayName}
                      initials={agent.initials}
                      size="xs"
                    />
                    <span className="truncate font-medium text-[var(--text-primary)]">
                      {agent.handle}
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0 font-mono-num tabular-nums text-[12.5px] text-[var(--text-muted)]">
                    <span>
                      {formatTokens(item.usedTokens)} /{" "}
                      {formatTokens(item.maxTokens)}
                    </span>
                    <button
                      type="button"
                      onClick={() => onCompact(item.agentId)}
                      title={`Compact konteks ${agent.displayName}`}
                      className="rounded px-1.5 py-0.5 text-[12px] font-medium text-[var(--accent-primary)] hover:bg-[var(--bg-elevated)] cursor-pointer"
                    >
                      Compact
                    </button>
                  </div>
                </div>
                <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--bg-elevated)]">
                  <div
                    style={{ width: `${pct}%`, backgroundColor: barColor }}
                    className="h-full rounded-full transition-all duration-300"
                  />
                </div>
              </div>
            );
          })}
        </div>
      </section>

      {/* Horizontal Splitter between Context Window and Tabs */}
      <div
        role="separator"
        aria-orientation="horizontal"
        aria-label="Ubah tinggi Context Window"
        onPointerDown={(e) => onStartVerticalSplitResize(e, asideRef.current)}
        className="group relative flex h-2 shrink-0 cursor-row-resize items-center justify-center border-y border-[var(--border-subtle)] bg-[var(--bg-canvas)]/50 hover:bg-[var(--accent-primary)]/15 transition-colors select-none touch-none"
      >
        <span className="h-0.5 w-10 rounded-full bg-[var(--border-subtle)] group-hover:bg-[var(--accent-primary)] transition-colors" />
      </div>

      {/* Bottom: 3-Tab Telemetry Panel */}
      <section className="flex flex-1 min-h-0 min-w-0 flex-col overflow-hidden">
        <Tabs<TelemetryTab>
          activeTab={activeTab}
          onChange={setActiveTab}
          tabs={[
            { id: "usage", label: "Token Usage" },
            { id: "activity", label: "Aktivitas", badge: activities.length },
            {
              id: "warnings",
              label: "Peringatan",
              badge: warnings.length,
            },
          ]}
        />

        <div className="flex-1 overflow-y-auto p-3 min-w-0">
          {activeTab === "usage" && (
            <div className="space-y-3">
              <div className="grid grid-cols-3 gap-2">
                <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)]/60 p-2.5 min-w-0">
                  <div className="truncate text-[12px] text-[var(--text-muted)]">
                    System
                  </div>
                  <div className="mt-0.5 truncate text-[13px] font-bold font-mono-num tabular-nums text-[var(--text-primary)]">
                    {formatTokens(totalSystem)}
                  </div>
                </div>
                <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)]/60 p-2.5 min-w-0">
                  <div className="truncate text-[12px] text-[var(--text-muted)]">
                    Aktif
                  </div>
                  <div className="mt-0.5 truncate text-[13px] font-bold font-mono-num tabular-nums text-[var(--text-primary)]">
                    {formatTokens(totalActive)}
                  </div>
                </div>
                <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)]/60 p-2.5 min-w-0">
                  <div className="truncate text-[12px] text-[var(--text-muted)]">
                    Buffer
                  </div>
                  <div className="mt-0.5 truncate text-[13px] font-bold font-mono-num tabular-nums text-[var(--text-primary)]">
                    {formatTokens(totalBuffer)}
                  </div>
                </div>
              </div>

              <div className="space-y-2">
                {contextItems.map((item) => {
                  const agent = resolveAgent(item.agentId);
                  return (
                    <div
                      key={item.agentId}
                      className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 px-3 py-2.5 min-w-0"
                    >
                      <div className="flex items-center justify-between gap-2 text-[13px]">
                        <div className="flex items-center gap-2 min-w-0">
                          <AgentAvatar
                            avatarUrl={agent.avatarUrl}
                            role={agent.role}
                            accentColor={agent.color}
                            displayName={agent.displayName}
                            initials={agent.initials}
                            size="xs"
                          />
                          <span
                            style={{ color: agent.color }}
                            className="truncate font-semibold"
                          >
                            {agent.displayName}
                          </span>
                        </div>
                        <span className="shrink-0 font-mono-num tabular-nums text-[13px] font-semibold text-[var(--text-primary)]">
                          {item.usedTokens.toLocaleString("id-ID")}
                        </span>
                      </div>
                      <div className="mt-1.5 flex items-center justify-between gap-2 text-[12.5px] font-mono-num tabular-nums text-[var(--text-muted)]">
                        <span>Sys {formatTokens(item.systemPromptTokens)}</span>
                        <span>Ctx {formatTokens(item.activeContextTokens)}</span>
                        <span>Buf {formatTokens(item.fileBufferTokens)}</span>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {activeTab === "activity" && (
            <div className="space-y-2">
              {activities.length === 0 ? (
                <div className="flex flex-col items-center justify-center py-8 text-center text-[13px] text-[var(--text-muted)]">
                  <Activity className="mb-2 h-5 w-5 opacity-50" />
                  Belum ada aktivitas agent.
                </div>
              ) : (
                activities.map((act) => {
                  const agent = resolveAgent(act.agentId);
                  const st = ACTIVITY_LABELS[act.status];
                  return (
                    <div
                      key={act.id}
                      className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 p-2.5 min-w-0"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2 min-w-0">
                          <AgentAvatar
                            avatarUrl={agent.avatarUrl}
                            role={agent.role}
                            accentColor={agent.color}
                            displayName={agent.displayName}
                            initials={agent.initials}
                            size="xs"
                          />
                          <span
                            style={{ color: agent.color }}
                            className="truncate text-[13px] font-semibold"
                          >
                            {agent.displayName}
                          </span>
                        </div>
                        <Badge variant={st.variant}>{st.label}</Badge>
                      </div>
                      <p className="mt-1.5 text-[12.5px] leading-snug text-[var(--text-muted)]">
                        {act.detail}
                      </p>
                      <div className="mt-1 text-right text-[12px] font-mono-num tabular-nums text-[var(--text-muted)]">
                        {formatTime(act.updatedAt)}
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          )}

          {activeTab === "warnings" && (
            <div className="space-y-2">
              {warnings.length === 0 ? (
                <div className="flex flex-col items-center justify-center py-8 text-center text-[13px] text-[var(--text-muted)]">
                  <Info className="mb-2 h-5 w-5 opacity-50" />
                  Tidak ada peringatan.
                </div>
              ) : (
                warnings.map((warn) => {
                  const agent = resolveAgent(warn.sourceAgentId);
                  const Icon =
                    warn.severity === "critical"
                      ? ShieldAlert
                      : warn.severity === "warning"
                        ? AlertTriangle
                        : Info;
                  const iconColor =
                    warn.severity === "critical"
                      ? "text-[var(--status-danger)]"
                      : warn.severity === "warning"
                        ? "text-[var(--status-warning)]"
                        : "text-[var(--accent-primary)]";

                  return (
                    <div
                      key={warn.id}
                      className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 p-2.5 min-w-0"
                    >
                      <div className="flex items-start gap-2">
                        <Icon
                          className={[
                            "mt-0.5 h-4 w-4 shrink-0",
                            iconColor,
                          ].join(" ")}
                        />
                        <div className="min-w-0 flex-1">
                          <div className="text-[13px] font-semibold text-[var(--text-primary)] leading-snug">
                            {warn.title}
                          </div>
                          <p className="mt-1 text-[12.5px] leading-snug text-[var(--text-muted)]">
                            {warn.description}
                          </p>
                          <div className="mt-1.5 flex items-center justify-between text-[12px] text-[var(--text-muted)]">
                            <span
                              style={{ color: agent.color }}
                              className="font-mono"
                            >
                              {agent.handle}
                            </span>
                            <span className="font-mono-num tabular-nums">
                              {formatTime(warn.createdAt)}
                            </span>
                          </div>
                        </div>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          )}
        </div>
      </section>
    </aside>
  );
};
