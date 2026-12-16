import React, { useState } from "react";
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
  WarningNoteItem,
} from "../../../shared/protocol";
import { Badge, Button, Tabs } from "../../components/ui";
import { CORE_AGENT_MAP } from "./constants";

type TelemetryTab = "usage" | "activity" | "warnings";

export interface TelemetryPanelProps {
  contextItems: AgentContextTelemetry[];
  activities: AgentActivityLog[];
  warnings: WarningNoteItem[];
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
  onCompact,
}) => {
  const [activeTab, setActiveTab] = useState<TelemetryTab>("usage");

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

  return (
    <aside
      aria-label="Panel Telemetri & Context Window"
      className="flex h-full w-[290px] shrink-0 flex-col border-l border-[var(--border-subtle)] bg-[var(--bg-surface)]"
    >
      {/* Top 38%: Context Window Monitor */}
      <section className="flex h-[38%] min-h-[210px] flex-col border-b border-[var(--border-subtle)]">
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-3.5 py-2.5">
          <div>
            <h2 className="text-xs font-bold tracking-tight text-[var(--text-primary)]">
              Context Window
            </h2>
            <p className="text-[10px] text-[var(--text-muted)] font-mono-num">
              Total {formatTokens(totalUsed)} tokens
            </p>
          </div>
          <Button
            variant="secondary"
            size="xs"
            onClick={() => onCompact()}
            className="h-7 px-2 text-[11px]"
          >
            <Minimize2 className="h-3 w-3" />
            <span>Compact</span>
          </Button>
        </div>

        <div className="flex-1 overflow-y-auto px-3.5 py-2.5 space-y-2.5">
          {contextItems.map((item) => {
            const agent = CORE_AGENT_MAP[item.agentId];
            const pct =
              item.maxTokens > 0
                ? Math.min(100, Math.round((item.usedTokens / item.maxTokens) * 100))
                : 0;
            const barColor =
              pct >= 85
                ? "var(--status-danger)"
                : pct >= 65
                  ? "var(--status-warning)"
                  : agent?.colorVar ?? "var(--accent-primary)";

            return (
              <div key={item.agentId} className="space-y-1">
                <div className="flex items-center justify-between gap-2 text-[11px]">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <span
                      style={{
                        backgroundColor:
                          agent?.colorVar ?? "var(--accent-primary)",
                      }}
                      className="h-2 w-2 shrink-0 rounded-full"
                    />
                    <span className="truncate font-medium text-[var(--text-primary)]">
                      {agent?.handle ?? `@${item.agentId}`}
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0 font-mono-num text-[10px] text-[var(--text-muted)]">
                    <span>
                      {formatTokens(item.usedTokens)} /{" "}
                      {formatTokens(item.maxTokens)}
                    </span>
                    <button
                      type="button"
                      onClick={() => onCompact(item.agentId)}
                      title={`Compact konteks ${agent?.displayName ?? item.agentId}`}
                      className="rounded px-1 py-0.5 text-[9px] text-[var(--accent-primary)] hover:bg-[var(--bg-elevated)] cursor-pointer"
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

      {/* Bottom 62%: 3-Tab Telemetry Panel */}
      <section className="flex flex-1 min-h-0 flex-col">
        <Tabs<TelemetryTab>
          activeTab={activeTab}
          onChange={setActiveTab}
          tabs={[
            { id: "usage", label: "Token Usage" },
            { id: "activity", label: "Aktivitas", badge: activities.length },
            {
              id: "warnings",
              label: "Catatan/Peringatan",
              badge: warnings.length,
            },
          ]}
        />

        <div className="flex-1 overflow-y-auto p-3">
          {activeTab === "usage" && (
            <div className="space-y-3">
              <div className="grid grid-cols-3 gap-1.5">
                <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)]/60 p-2">
                  <div className="text-[10px] text-[var(--text-muted)]">
                    System
                  </div>
                  <div className="mt-0.5 text-xs font-bold font-mono-num text-[var(--text-primary)]">
                    {formatTokens(totalSystem)}
                  </div>
                </div>
                <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)]/60 p-2">
                  <div className="text-[10px] text-[var(--text-muted)]">
                    Aktif
                  </div>
                  <div className="mt-0.5 text-xs font-bold font-mono-num text-[var(--text-primary)]">
                    {formatTokens(totalActive)}
                  </div>
                </div>
                <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)]/60 p-2">
                  <div className="text-[10px] text-[var(--text-muted)]">
                    File Buffer
                  </div>
                  <div className="mt-0.5 text-xs font-bold font-mono-num text-[var(--text-primary)]">
                    {formatTokens(totalBuffer)}
                  </div>
                </div>
              </div>

              <div className="space-y-1.5">
                {contextItems.map((item) => {
                  const agent = CORE_AGENT_MAP[item.agentId];
                  return (
                    <div
                      key={item.agentId}
                      className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 px-2.5 py-2"
                    >
                      <div className="flex items-center justify-between text-[11px]">
                        <span
                          style={{
                            color: agent?.colorVar ?? "var(--text-primary)",
                          }}
                          className="font-semibold"
                        >
                          {agent?.displayName ?? item.agentId}
                        </span>
                        <span className="font-mono-num text-[11px] font-semibold text-[var(--text-primary)]">
                          {item.usedTokens.toLocaleString("id-ID")}
                        </span>
                      </div>
                      <div className="mt-1 flex items-center justify-between text-[10px] font-mono-num text-[var(--text-muted)]">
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
                <div className="flex flex-col items-center justify-center py-8 text-center text-xs text-[var(--text-muted)]">
                  <Activity className="mb-2 h-5 w-5 opacity-50" />
                  Belum ada aktivitas agent.
                </div>
              ) : (
                activities.map((act) => {
                  const agent = CORE_AGENT_MAP[act.agentId];
                  const st = ACTIVITY_LABELS[act.status];
                  return (
                    <div
                      key={act.id}
                      className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 p-2.5"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span
                          style={{
                            color: agent?.colorVar ?? "var(--text-primary)",
                          }}
                          className="truncate text-[11px] font-semibold"
                        >
                          {agent?.displayName ?? act.agentId}
                        </span>
                        <Badge variant={st.variant}>{st.label}</Badge>
                      </div>
                      <p className="mt-1 text-[11px] leading-snug text-[var(--text-muted)]">
                        {act.detail}
                      </p>
                      <div className="mt-1 text-right text-[10px] font-mono-num text-[var(--text-muted)]">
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
                <div className="flex flex-col items-center justify-center py-8 text-center text-xs text-[var(--text-muted)]">
                  <Info className="mb-2 h-5 w-5 opacity-50" />
                  Tidak ada catatan atau peringatan.
                </div>
              ) : (
                warnings.map((warn) => {
                  const agent = CORE_AGENT_MAP[warn.sourceAgentId];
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
                      className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 p-2.5"
                    >
                      <div className="flex items-start gap-2">
                        <Icon
                          className={[
                            "mt-0.5 h-3.5 w-3.5 shrink-0",
                            iconColor,
                          ].join(" ")}
                        />
                        <div className="min-w-0 flex-1">
                          <div className="text-[11px] font-semibold text-[var(--text-primary)] leading-snug">
                            {warn.title}
                          </div>
                          <p className="mt-1 text-[11px] leading-snug text-[var(--text-muted)]">
                            {warn.description}
                          </p>
                          <div className="mt-1.5 flex items-center justify-between text-[10px] text-[var(--text-muted)]">
                            <span
                              style={{
                                color: agent?.colorVar ?? "var(--text-muted)",
                              }}
                              className="font-mono"
                            >
                              {agent?.handle ?? `@${warn.sourceAgentId}`}
                            </span>
                            <span className="font-mono-num">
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
