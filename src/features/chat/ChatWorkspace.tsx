import React, { useCallback, useEffect, useState } from "react";
import { FolderPlus, PanelLeftOpen } from "lucide-react";
import type {
  AgentActivityLog,
  AgentContextTelemetry,
  AgentProfileConfig,
  AttachmentItem,
  ChatGroup,
  ChatMessage,
  ExecutionMode,
  WarningNoteItem,
} from "../../../shared/protocol";
import { Button, Modal, Tooltip } from "../../components/ui";
import { GroupListPanel } from "./GroupListPanel";
import { ChatHeader } from "./ChatHeader";
import { MessageStream } from "./MessageStream";
import { MessageComposer } from "./MessageComposer";
import { TelemetryPanel } from "./TelemetryPanel";

const LEFT_WIDTH_KEY = "guilddesk.layout.leftWidth";
const RIGHT_WIDTH_KEY = "guilddesk.layout.rightWidth";
const TELEMETRY_TOP_KEY = "guilddesk.layout.telemetryTopPct";

const MIN_LEFT = 200;
const MAX_LEFT = 360;
const DEFAULT_LEFT = 260;

const MIN_RIGHT = 260;
const MAX_RIGHT = 460;
const DEFAULT_RIGHT = 310;

const MIN_TOP_PCT = 25;
const MAX_TOP_PCT = 65;
const DEFAULT_TOP_PCT = 40;

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function readNumber(key: string, fallback: number, min: number, max: number): number {
  try {
    const raw = window.localStorage.getItem(key);
    if (raw === null) return fallback;
    const parsed = Number(raw);
    return Number.isFinite(parsed) ? clamp(parsed, min, max) : fallback;
  } catch {
    return fallback;
  }
}

export interface ChatWorkspaceProps {
  groups: ChatGroup[];
  activeGroup?: ChatGroup;
  messages: ChatMessage[];
  contextItems: AgentContextTelemetry[];
  activities: AgentActivityLog[];
  warnings: WarningNoteItem[];
  agentProfiles: Record<string, AgentProfileConfig>;
  onSelectGroup: (groupId: string) => void;
  onCreateGroupFromFolder: (name: string, directoryPath: string) => void;
  onSendMessage: (
    content: string,
    mentions: string[],
    attachments: AttachmentItem[],
  ) => void;
  onChangeMode: (mode: ExecutionMode) => void;
  onStop: () => void;
  onClearChat: () => void;
  onDeleteGroup: (groupId: string) => void;
  onPlanDecision: (planId: string, decision: "approve" | "revise") => void;
  onTerminalDecision: (execId: string, decision: "approve" | "reject") => void;
  onCompactContext: (agentId?: string) => void;
}

export const ChatWorkspace: React.FC<ChatWorkspaceProps> = ({
  groups,
  activeGroup,
  messages,
  contextItems,
  activities,
  warnings,
  agentProfiles,
  onSelectGroup,
  onCreateGroupFromFolder,
  onSendMessage,
  onChangeMode,
  onStop,
  onClearChat,
  onDeleteGroup,
  onPlanDecision,
  onTerminalDecision,
  onCompactContext,
}) => {
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [groupPendingDelete, setGroupPendingDelete] = useState<ChatGroup | null>(null);
  const [leftWidth, setLeftWidth] = useState(() =>
    readNumber(LEFT_WIDTH_KEY, DEFAULT_LEFT, MIN_LEFT, MAX_LEFT),
  );
  const [rightWidth, setRightWidth] = useState(() =>
    readNumber(RIGHT_WIDTH_KEY, DEFAULT_RIGHT, MIN_RIGHT, MAX_RIGHT),
  );
  const [telemetryTopPct, setTelemetryTopPct] = useState(() =>
    readNumber(TELEMETRY_TOP_KEY, DEFAULT_TOP_PCT, MIN_TOP_PCT, MAX_TOP_PCT),
  );
  const [activeDrag, setActiveDrag] = useState<null | "left" | "right" | "telemetry">(null);

  useEffect(() => {
    try {
      window.localStorage.setItem(LEFT_WIDTH_KEY, String(Math.round(leftWidth)));
    } catch {
      // ignore storage errors
    }
  }, [leftWidth]);

  useEffect(() => {
    try {
      window.localStorage.setItem(RIGHT_WIDTH_KEY, String(Math.round(rightWidth)));
    } catch {
      // ignore storage errors
    }
  }, [rightWidth]);

  useEffect(() => {
    try {
      window.localStorage.setItem(TELEMETRY_TOP_KEY, String(Math.round(telemetryTopPct)));
    } catch {
      // ignore storage errors
    }
  }, [telemetryTopPct]);

  const startLeftResize = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      e.preventDefault();
      const startX = e.clientX;
      const startWidth = leftWidth;
      setActiveDrag("left");
      document.body.style.cursor = "col-resize";
      document.body.style.userSelect = "none";

      const onMove = (moveEvent: PointerEvent) => {
        const next = clamp(startWidth + (moveEvent.clientX - startX), MIN_LEFT, MAX_LEFT);
        setLeftWidth(next);
      };
      const onUp = () => {
        setActiveDrag(null);
        document.body.style.cursor = "";
        document.body.style.userSelect = "";
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
      };
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
    },
    [leftWidth],
  );

  const startRightResize = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      e.preventDefault();
      const startX = e.clientX;
      const startWidth = rightWidth;
      setActiveDrag("right");
      document.body.style.cursor = "col-resize";
      document.body.style.userSelect = "none";

      const onMove = (moveEvent: PointerEvent) => {
        const next = clamp(startWidth - (moveEvent.clientX - startX), MIN_RIGHT, MAX_RIGHT);
        setRightWidth(next);
      };
      const onUp = () => {
        setActiveDrag(null);
        document.body.style.cursor = "";
        document.body.style.userSelect = "";
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
      };
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
    },
    [rightWidth],
  );

  const startTelemetryVerticalResize = useCallback(
    (e: React.PointerEvent<HTMLDivElement>, container: HTMLElement | null) => {
      if (!container) return;
      e.preventDefault();
      const rect = container.getBoundingClientRect();
      if (rect.height <= 0) return;
      setActiveDrag("telemetry");
      document.body.style.cursor = "row-resize";
      document.body.style.userSelect = "none";

      const onMove = (moveEvent: PointerEvent) => {
        const pct = ((moveEvent.clientY - rect.top) / rect.height) * 100;
        setTelemetryTopPct(clamp(pct, MIN_TOP_PCT, MAX_TOP_PCT));
      };
      const onUp = () => {
        setActiveDrag(null);
        document.body.style.cursor = "";
        document.body.style.userSelect = "";
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
      };
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
    },
    [],
  );

  return (
    <div className="flex h-full min-w-0 flex-1 overflow-hidden">
      {/* Left Column (Resizable 200-360px, Collapsible) */}
      <GroupListPanel
        groups={groups}
        activeGroupId={activeGroup?.id}
        collapsed={sidebarCollapsed}
        width={leftWidth}
        isResizing={activeDrag === "left"}
        onToggleCollapse={() => setSidebarCollapsed(true)}
        onSelectGroup={onSelectGroup}
        onCreateGroupFromFolder={onCreateGroupFromFolder}
        onRequestDeleteGroup={setGroupPendingDelete}
      />

      {/* Vertical Splitter: Left GroupList <-> Center Chat */}
      {!sidebarCollapsed && (
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label="Ubah lebar panel daftar obrolan"
          onPointerDown={startLeftResize}
          className={[
            "group relative z-10 flex w-1.5 shrink-0 cursor-col-resize items-center justify-center bg-transparent hover:bg-[var(--accent-primary)]/20 transition-colors select-none touch-none",
            activeDrag === "left" ? "bg-[var(--accent-primary)]/30" : "",
          ].join(" ")}
        >
          <span className="h-10 w-0.5 rounded-full bg-transparent group-hover:bg-[var(--accent-primary)] transition-colors" />
        </div>
      )}

      {/* Center Column (flex-1) */}
      <main className="flex h-full min-w-0 flex-1 flex-col overflow-hidden bg-[var(--bg-canvas)]">
        {activeGroup ? (
          <>
            <ChatHeader
              group={activeGroup}
              agentProfiles={agentProfiles}
              sidebarCollapsed={sidebarCollapsed}
              onExpandSidebar={() => setSidebarCollapsed(false)}
              onChangeMode={onChangeMode}
              onStop={onStop}
              onClearChat={onClearChat}
              onRequestDeleteGroup={setGroupPendingDelete}
            />

            <MessageStream
              messages={messages}
              agentProfiles={agentProfiles}
              onPlanDecision={onPlanDecision}
              onTerminalDecision={onTerminalDecision}
            />

            <MessageComposer onSend={onSendMessage} />
          </>
        ) : (
          <div className="flex h-full flex-col">
            {sidebarCollapsed && (
              <div className="flex h-14 shrink-0 items-center border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4">
                <Tooltip content="Tampilkan daftar obrolan" side="bottom">
                  <Button
                    variant="ghost"
                    size="icon"
                    onClick={() => setSidebarCollapsed(false)}
                    aria-label="Tampilkan daftar obrolan"
                    className="h-8 w-8"
                  >
                    <PanelLeftOpen className="h-4 w-4" />
                  </Button>
                </Tooltip>
              </div>
            )}
            <div className="flex flex-1 flex-col items-center justify-center px-8 text-center">
              <div className="flex h-14 w-14 items-center justify-center rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--accent-primary)] shadow-sm">
                <FolderPlus className="h-7 w-7" />
              </div>
              <h2 className="mt-4 text-[18px] font-bold text-[var(--text-primary)]">
                Belum Ada Grup Proyek
              </h2>
              <p className="mt-2 max-w-md text-[14px] leading-relaxed text-[var(--text-muted)]">
                Mulai ruang obrolan tim multi-agent dengan menekan tombol ikon{" "}
                <span className="inline-flex items-center rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 py-0.5 font-semibold text-[var(--text-primary)]">
                  +
                </span>{" "}
                di header panel <strong>Obrolan</strong> sebelah kiri untuk memilih folder proyek lokal Anda.
              </p>
            </div>
          </div>
        )}
      </main>

      {/* Vertical Splitter: Center Chat <-> Right Telemetry */}
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label="Ubah lebar panel telemetri"
        onPointerDown={startRightResize}
        className={[
          "group relative z-10 flex w-1.5 shrink-0 cursor-col-resize items-center justify-center bg-transparent hover:bg-[var(--accent-primary)]/20 transition-colors select-none touch-none",
          activeDrag === "right" ? "bg-[var(--accent-primary)]/30" : "",
        ].join(" ")}
      >
        <span className="h-10 w-0.5 rounded-full bg-transparent group-hover:bg-[var(--accent-primary)] transition-colors" />
      </div>

      {/* Right Column (Resizable 260-460px, Split Top/Bottom 25%-65%) */}
      <TelemetryPanel
        contextItems={contextItems}
        activities={activities}
        warnings={warnings}
        agentProfiles={agentProfiles}
        width={rightWidth}
        topHeightPct={telemetryTopPct}
        isResizing={activeDrag === "right" || activeDrag === "telemetry"}
        onStartVerticalSplitResize={startTelemetryVerticalResize}
        onCompact={onCompactContext}
      />

      {/* Confirmation Modal: Hapus Proyek dari Chat (NEVER deletes disk files) */}
      <Modal
        open={groupPendingDelete !== null}
        onClose={() => setGroupPendingDelete(null)}
        title={
          groupPendingDelete
            ? `Hapus proyek "${groupPendingDelete.name}" dari chat?`
            : "Hapus proyek dari chat?"
        }
        footer={
          <>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setGroupPendingDelete(null)}
            >
              Batal
            </Button>
            <Button
              variant="danger"
              size="sm"
              onClick={() => {
                if (groupPendingDelete) {
                  onDeleteGroup(groupPendingDelete.id);
                  setGroupPendingDelete(null);
                }
              }}
            >
              Hapus dari Chat
            </Button>
          </>
        }
      >
        <div className="space-y-3 text-[13.5px] leading-relaxed text-[var(--text-muted)]">
          <p className="text-[var(--text-primary)]">
            Grup ini dan seluruh riwayat obrolannya akan dihapus dari GuildDesk.
            File dan folder proyek di komputermu <strong>TIDAK</strong> akan dihapus.
          </p>
          {groupPendingDelete?.directoryPath && (
            <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-[12px] font-mono text-[var(--text-muted)] break-all">
              Tetap utuh di disk: {groupPendingDelete.directoryPath}
            </div>
          )}
        </div>
      </Modal>
    </div>
  );
};
