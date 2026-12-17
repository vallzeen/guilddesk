import React, { useEffect, useRef, useState } from "react";
import {
  Check,
  CheckCheck,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ClipboardList,
  FileCode2,
  FileMinus2,
  FilePlus2,
  Image as ImageIcon,
  Paperclip,
  RotateCcw,
  Terminal,
  Wrench,
  XCircle,
} from "lucide-react";
import type {
  AgentProfileConfig,
  ChatMessage,
  FileDiffSummary,
  PlanProposal,
  TerminalExecution,
} from "../../../shared/protocol";
import { AgentAvatar, Badge, Button } from "../../components/ui";
import { CORE_AGENT_MAP } from "./constants";
import { MarkdownMessage } from "./MarkdownMessage";

export interface MessageStreamProps {
  messages: ChatMessage[];
  agentProfiles?: Record<string, AgentProfileConfig>;
  onPlanDecision: (planId: string, decision: "approve" | "revise") => void;
  onTerminalDecision: (execId: string, decision: "approve" | "reject") => void;
}

interface ParsedToolLog {
  toolName: string;
  target?: string;
  lines?: number;
  status: "ok" | "error" | "rejected";
  detailText: string;
}

export function parseToolLogMessage(content: string): ParsedToolLog | null {
  const match = /^Tool\s+([a-zA-Z0-9_.-]+):\s*([\s\S]+)$/.exec(content.trim());
  if (!match) return null;
  const toolName = match[1];
  const rawPayload = match[2].trim();

  try {
    const parsed = JSON.parse(rawPayload) as Record<string, unknown>;
    const hasError =
      parsed.status === "error" || typeof parsed.error === "string";
    const isRejected =
      parsed.status === "rejected" || parsed.rejected === true;
    const status: ParsedToolLog["status"] = hasError
      ? "error"
      : isRejected
        ? "rejected"
        : "ok";

    const target =
      typeof parsed.target === "string"
        ? parsed.target
        : typeof parsed.path === "string"
          ? parsed.path
          : undefined;

    const lines =
      typeof parsed.lines === "number" && parsed.lines > 0
        ? parsed.lines
        : undefined;

    let detailText: string;
    if (typeof parsed.error === "string") {
      detailText = parsed.error;
    } else if (typeof parsed.preview === "string") {
      detailText = parsed.preview.replace(/\r\n/g, "\n");
    } else if (typeof parsed.content === "string") {
      detailText = parsed.content.replace(/\r\n/g, "\n");
    } else {
      detailText = JSON.stringify(parsed, null, 2);
    }

    return { toolName, target, lines, status, detailText };
  } catch {
    return {
      toolName,
      status: /error|denied|failed/i.test(rawPayload) ? "error" : "ok",
      detailText: rawPayload.replace(/\\r\\n/g, "\n").replace(/\\n/g, "\n"),
    };
  }
}

export const ToolLogCard: React.FC<{ parsed: ParsedToolLog }> = ({ parsed }) => {
  const [expanded, setExpanded] = useState(false);

  const statusLabel =
    parsed.status === "error"
      ? "gagal"
      : parsed.status === "rejected"
        ? "ditolak"
        : "selesai";

  const statusColor =
    parsed.status === "error" || parsed.status === "rejected"
      ? "text-[var(--status-danger)]"
      : "text-[var(--status-success)]";

  return (
    <div className="w-full min-w-0">
      <div className="overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]/90">
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          aria-expanded={expanded}
          className="flex w-full min-w-0 items-center justify-between gap-2 px-3 py-1.5 text-left text-[12px] hover:bg-[var(--bg-elevated)]/60 transition-colors cursor-pointer"
        >
          <div className="flex min-w-0 items-center gap-1.5">
            {expanded ? (
              <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
            ) : (
              <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
            )}
            <Wrench className="h-3.5 w-3.5 shrink-0 text-[var(--accent-primary)]" />
            <span className="shrink-0 font-mono font-semibold text-[var(--text-primary)]">
              {parsed.toolName}
            </span>
            {parsed.target && (
              <>
                <span className="shrink-0 text-[var(--text-muted)]">·</span>
                <span className="truncate font-mono text-[var(--text-muted)]">
                  {parsed.target}
                </span>
              </>
            )}
            {parsed.lines !== undefined && (
              <>
                <span className="shrink-0 text-[var(--text-muted)]">·</span>
                <span className="shrink-0 font-mono tabular-nums text-[var(--text-muted)]">
                  {parsed.lines} baris
                </span>
              </>
            )}
            <span className="shrink-0 text-[var(--text-muted)]">·</span>
            <span className={`shrink-0 font-semibold ${statusColor}`}>
              {statusLabel}
            </span>
          </div>
          <span className="shrink-0 text-[11px] text-[var(--text-muted)]">
            {expanded ? "Tutup" : "Detail"}
          </span>
        </button>

        {expanded && (
          <div className="max-h-[260px] max-w-full overflow-auto border-t border-[var(--border-subtle)] bg-[var(--terminal-bg)] px-3 py-2.5">
            <pre className="m-0 whitespace-pre-wrap break-words font-mono text-[11.5px] leading-relaxed text-[var(--terminal-text)] [overflow-wrap:anywhere]">
              {parsed.detailText}
            </pre>
          </div>
        )}
      </div>
    </div>
  );
};

function formatClock(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleTimeString("id-ID", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

const PlanApprovalCard: React.FC<{
  plan: PlanProposal;
  onDecide: (decision: "approve" | "revise") => void;
}> = ({ plan, onDecide }) => {
  const statusBadge =
    plan.status === "approved" ? (
      <Badge variant="success">Disetujui</Badge>
    ) : plan.status === "revision_requested" ? (
      <Badge variant="warning">Revisi Diminta</Badge>
    ) : (
      <Badge variant="primary">Menunggu Persetujuan</Badge>
    );

  return (
    <div className="mt-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)]/80 p-3">
      <div className="flex items-start justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <ClipboardList className="h-4 w-4 shrink-0 text-[var(--accent-primary)]" />
          <span className="text-xs font-bold text-[var(--text-primary)] truncate">
            {plan.title}
          </span>
        </div>
        {statusBadge}
      </div>

      <ol className="mt-2.5 space-y-1.5">
        {plan.steps.map((step, index) => (
          <li
            key={step.id}
            className="flex items-start gap-2 rounded-lg bg-[var(--bg-surface)]/70 px-2.5 py-1.5 text-xs"
          >
            <span className="mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full border border-[var(--border-subtle)] text-[10px] font-mono-num text-[var(--text-muted)]">
              {step.done ? (
                <Check className="h-3 w-3 text-[var(--status-success)]" />
              ) : (
                index + 1
              )}
            </span>
            <div className="min-w-0 flex-1">
              <p className="text-[var(--text-primary)] leading-snug">
                {step.title}
              </p>
              <span className="text-[11px] font-mono text-[var(--text-muted)]">
                {step.assignedTo}
              </span>
            </div>
          </li>
        ))}
      </ol>

      {plan.status === "pending" && (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <Button
            variant="primary"
            size="xs"
            onClick={() => onDecide("approve")}
          >
            <CheckCircle2 className="h-3.5 w-3.5" />
            <span>Setujui &amp; Mulai Eksekusi</span>
          </Button>
          <Button
            variant="outline"
            size="xs"
            onClick={() => onDecide("revise")}
          >
            <RotateCcw className="h-3.5 w-3.5" />
            <span>Minta Revisi</span>
          </Button>
        </div>
      )}
    </div>
  );
};

export const TerminalExecutionCard: React.FC<{
  exec: TerminalExecution;
  onDecide: (decision: "approve" | "reject") => void;
}> = ({ exec, onDecide }) => {
  const statusMap: Record<
    TerminalExecution["status"],
    { label: string; variant: "warning" | "primary" | "success" | "danger" }
  > = {
    waiting_approval: { label: "Menunggu Izin", variant: "warning" },
    running: { label: "Berjalan", variant: "primary" },
    success: { label: "Selesai", variant: "success" },
    rejected: { label: "Ditolak", variant: "danger" },
    error: { label: "Gagal", variant: "danger" },
  };
  const st = statusMap[exec.status];
  const hasOutput = Boolean(exec.stdout || exec.stderr);
  const isRunning = exec.status === "running";
  const prompt = /^(?:[a-z]:[\\/]|\\\\)/i.test(exec.cwd) ? ">" : "$";

  return (
    <div className="mt-2.5 overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--terminal-bg)] text-[var(--terminal-text)]">
      <div className="flex items-center justify-between gap-2 border-b border-white/10 px-3 py-2">
        <div className="flex items-center gap-2 min-w-0">
          <Terminal className="h-3.5 w-3.5 shrink-0 text-[var(--accent-primary)]" />
          <code className="truncate text-xs font-mono font-medium">
            {prompt} {exec.command}
          </code>
        </div>
        <Badge variant={st.variant}>{st.label}</Badge>
      </div>

      <div className="px-3 py-2 text-[11px] font-mono leading-relaxed max-h-48 overflow-y-auto whitespace-pre-wrap break-words">
        {exec.stdout && <span>{exec.stdout}</span>}
        {!hasOutput && isRunning && (
          <span className="opacity-50">Menunggu output terminal...</span>
        )}
        {!hasOutput && !isRunning && exec.status !== "waiting_approval" && (
          <span className="opacity-50">(tidak ada output)</span>
        )}
        {exec.stderr ? (
          <div className="mt-1 text-[var(--status-danger)]">{exec.stderr}</div>
        ) : null}
      </div>

      {exec.status === "waiting_approval" && (
        <div className="flex items-center justify-between gap-2 border-t border-white/10 bg-white/[0.03] px-3 py-2">
          <span className="truncate text-[11px] font-mono opacity-70">
            cwd: {exec.cwd}
          </span>
          <div className="flex items-center gap-1.5 shrink-0">
            <Button
              variant="success"
              size="xs"
              onClick={() => onDecide("approve")}
            >
              <Check className="h-3.5 w-3.5" />
              <span>Approve</span>
            </Button>
            <Button
              variant="danger"
              size="xs"
              onClick={() => onDecide("reject")}
            >
              <XCircle className="h-3.5 w-3.5" />
              <span>Reject</span>
            </Button>
          </div>
        </div>
      )}
    </div>
  );
};

export const FileDiffCard: React.FC<{ diffs: FileDiffSummary[] }> = ({ diffs }) => {
  const totalAdd = diffs.reduce((acc, d) => acc + d.additions, 0);
  const totalDel = diffs.reduce((acc, d) => acc + d.deletions, 0);

  return (
    <div className="mt-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)]/80 p-3">
      <div className="flex items-center justify-between gap-2 mb-2">
        <span className="text-xs font-bold text-[var(--text-primary)]">
          Ringkasan Perubahan Berkas ({diffs.length})
        </span>
        <div className="flex items-center gap-2 text-[11px] font-mono-num">
          <span className="text-[var(--status-success)]">+{totalAdd}</span>
          <span className="text-[var(--status-danger)]">-{totalDel}</span>
        </div>
      </div>

      <div className="space-y-1">
        {diffs.map((diff) => {
          const Icon =
            diff.action === "created"
              ? FilePlus2
              : diff.action === "deleted"
                ? FileMinus2
                : FileCode2;
          const iconColor =
            diff.action === "created"
              ? "text-[var(--status-success)]"
              : diff.action === "deleted"
                ? "text-[var(--status-danger)]"
                : "text-[var(--accent-primary)]";

          return (
            <div
              key={`${diff.action}-${diff.filePath}`}
              className="flex items-center justify-between gap-2 rounded-lg bg-[var(--bg-surface)]/75 px-2.5 py-1.5 text-xs"
            >
              <div className="flex items-center gap-2 min-w-0">
                <Icon className={["h-3.5 w-3.5 shrink-0", iconColor].join(" ")} />
                <span className="truncate font-mono text-[11px] text-[var(--text-primary)]">
                  {diff.filePath}
                </span>
              </div>
              <div className="flex shrink-0 items-center gap-1.5 text-[11px] font-mono-num">
                {diff.additions > 0 && (
                  <span className="text-[var(--status-success)]">
                    +{diff.additions}
                  </span>
                )}
                {diff.deletions > 0 && (
                  <span className="text-[var(--status-danger)]">
                    -{diff.deletions}
                  </span>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
};

export const MessageStream: React.FC<MessageStreamProps> = ({
  messages,
  agentProfiles = {},
  onPlanDecision,
  onTerminalDecision,
}) => {
  const bottomRef = useRef<HTMLDivElement | null>(null);
  const visibleMessages = messages.filter(msg => {
    if (msg.senderType === 'user') return true;
    if (msg.terminalExecution) return msg.terminalExecution.status === 'waiting_approval';
    if (msg.toolLog || parseToolLogMessage(msg.content)) return false;
    if (msg.fileDiffs?.length) return false;
    if (msg.senderType === 'system') return msg.fatal || /^(?:Gagal merespons:|Operation failed|.*(?:fatal|tidak dapat melanjutkan))/i.test(msg.content);
    return Boolean(msg.content.trim() || msg.isStreaming || msg.planProposal?.status === 'pending');
  });

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages.length]);

  return (
    <div className="flex-1 overflow-y-auto bg-[var(--bg-canvas)] px-4 py-4 space-y-3.5">
      {visibleMessages.length === 0 ? (
        <div className="flex h-full flex-col items-center justify-center text-center px-6">
          <p className="text-sm font-semibold text-[var(--text-primary)]">
            Belum ada percakapan di grup ini
          </p>
          <p className="mt-1 text-xs text-[var(--text-muted)] max-w-sm">
            Ketik pesan dan gunakan <code className="font-mono">@lead</code> atau{" "}
            <code className="font-mono">@all</code> untuk mulai berkolaborasi
            dengan 7 agent GuildDesk.
          </p>
        </div>
      ) : (
        visibleMessages.map((msg) => {
          if (msg.senderType === "system") {
            return (
              <div key={msg.id} className="flex justify-center min-w-0">
                <span className="max-w-full rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-1 text-[11px] text-[var(--text-muted)] [overflow-wrap:anywhere]">
                  {msg.content}
                </span>
              </div>
            );
          }

          if (msg.senderType === "user") {
            return (
              <div key={msg.id} className="flex justify-end">
                <div className="max-w-[78%] rounded-2xl rounded-tr-sm bg-[var(--bg-bubble-user)] px-3.5 py-2.5 text-[var(--text-primary)] shadow-xs">
                  <p className="whitespace-pre-wrap break-words text-[13px] leading-relaxed">
                    {msg.content}
                  </p>

                  {msg.attachments.length > 0 && (
                    <div className="mt-2 flex flex-wrap gap-1.5">
                      {msg.attachments.map((att) => (
                        <span
                          key={att.id}
                          className="inline-flex items-center gap-1 rounded-md bg-black/15 px-2 py-1 text-[11px]"
                        >
                          {att.isImage ? (
                            <ImageIcon className="h-3 w-3" />
                          ) : (
                            <Paperclip className="h-3 w-3" />
                          )}
                          <span className="max-w-[160px] truncate">
                            {att.name}
                          </span>
                        </span>
                      ))}
                    </div>
                  )}

                  {/* Bottom-right timestamp + double check */}
                  <div className="mt-1.5 flex items-center justify-end gap-1 text-[10px] text-[var(--text-muted)] font-mono-num">
                    <span>{formatClock(msg.createdAt)}</span>
                    <CheckCheck className="h-3.5 w-3.5 text-[var(--accent-primary)]" />
                  </div>
                </div>
              </div>
            );
          }

          const profile = msg.agentId ? agentProfiles[msg.agentId] : undefined;
          const agent = msg.agentId ? CORE_AGENT_MAP[msg.agentId] : undefined;
          const agentColor =
            profile?.accentColor ?? agent?.colorVar ?? "var(--accent-primary)";
          const agentName =
            profile?.displayName ?? agent?.displayName ?? msg.agentId ?? "Agent";
          const agentHandle = profile?.handle ?? agent?.handle;
          const agentRole = profile?.role ?? agent?.role ?? "custom";
          const agentInitials = agent?.initials ?? "AG";

          return (
            <div key={msg.id} className="flex items-start gap-2.5">
              <div className="mt-0.5 shrink-0">
                <AgentAvatar
                  avatarUrl={profile?.avatarUrl}
                  role={agentRole}
                  accentColor={agentColor}
                  displayName={agentName}
                  initials={agentInitials}
                  size="md"
                />
              </div>

              <div style={{ '--agent-accent': agentColor } as React.CSSProperties} className="agent-bubble max-w-[90%] sm:max-w-[82%] min-w-0 overflow-hidden rounded-2xl rounded-tl-sm px-3.5 py-2.5 shadow-xs">
                {/* Colored Agent Name Header */}
                <div className="flex items-center justify-between gap-2 mb-1">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <span
                      style={{ color: agentColor }}
                      className="truncate text-xs font-bold"
                    >
                      {agentName}
                    </span>
                    {agentHandle && (
                      <span className="shrink-0 text-[10px] font-mono text-[var(--text-muted)]">
                        {agentHandle}
                      </span>
                    )}
                  </div>
                  {msg.isStreaming && (
                    <span className="inline-flex shrink-0 items-center gap-1 text-[10px] text-[var(--accent-primary)]">
                      <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-[var(--accent-primary)]" />
                      mengetik...
                    </span>
                  )}
                </div>

                {/* Message content (Safe Markdown + optional handoff badge) */}
                {(() => {
                  const handoffMatch = /\n*→ diserahkan ke (@[\w-]+)\s*$/.exec(
                    msg.content,
                  );
                  const bodyText = handoffMatch
                    ? msg.content.slice(0, handoffMatch.index).trimEnd()
                    : msg.content;
                  const handoffTarget = handoffMatch?.[1];
                  return (
                    <>
                      {bodyText && <MarkdownMessage content={bodyText} />}
                      {handoffTarget && (
                        <div className="mt-2">
                          <span style={{ color: agentColor, borderColor: 'color-mix(in srgb, var(--agent-accent) 32%, transparent)', background: 'color-mix(in srgb, var(--agent-accent) 10%, transparent)' }} className="inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11.5px] font-medium">
                            <span>→ diserahkan ke</span>
                            <span className="font-mono font-semibold">
                              {handoffTarget}
                            </span>
                          </span>
                        </div>
                      )}
                    </>
                  );
                })()}

                {/* Plan Approval Gate Card */}
                {msg.planProposal?.status === 'pending' && (
                  <PlanApprovalCard
                    plan={msg.planProposal}
                    onDecide={(decision) =>
                      onPlanDecision(msg.planProposal!.id, decision)
                    }
                  />
                )}

                {/* Terminal Execution Card */}
                {msg.terminalExecution && (
                  <TerminalExecutionCard
                    exec={msg.terminalExecution}
                    onDecide={(decision) =>
                      onTerminalDecision(msg.terminalExecution!.id, decision)
                    }
                  />
                )}

                {/* Bottom-right timestamp */}
                <div className="mt-1.5 flex items-center justify-end gap-2 text-[10px] text-[var(--text-muted)] font-mono-num">
                  {msg.tokenUsage && !msg.terminalExecution && <TokenFooter usage={msg.tokenUsage} />}
                  <span>{formatClock(msg.createdAt)}</span>
                </div>
              </div>
            </div>
          );
        })
      )}
      <div ref={bottomRef} />
    </div>
  );
};

const number = (value: number) => value >= 1000 ? `${(value / 1000).toFixed(1)}k` : String(value);

function TokenFooter({ usage }: { usage: NonNullable<ChatMessage['tokenUsage']> }) {
  const occupancy = usage.lastRequest ? usage.lastRequest.promptTokens + usage.lastRequest.outputTokens : usage.total;
  const detail = `${usage.estimated ? 'Estimasi • ' : ''}Sys: ${usage.system} · Ctx: ${usage.context} · Buf: ${usage.buffer} · Output: ${usage.output} · Total: ${usage.total} (akumulasi pesan) · contextWindow: ${usage.contextWindow} · ${(occupancy / Math.max(1, usage.contextWindow) * 100).toFixed(1)}% (${usage.lastRequest ? 'konteks request terakhir' : 'akumulasi pesan'})`;
  return <details className="relative text-right">
    <summary title={detail} className="cursor-pointer list-none rounded px-1 hover:bg-[var(--bg-elevated)] focus-visible:outline-2 focus-visible:outline-[var(--agent-accent)]">{usage.estimated ? '~' : ''}{number(usage.total)} token</summary>
    <div role="note" className="mt-1 max-w-64 rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2 text-left text-[11px] leading-relaxed">{detail}</div>
  </details>;
}
