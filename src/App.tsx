import React, { useCallback, useEffect, useMemo, useState } from "react";
import { BarChart3, Bell, Bot, Cpu, Radio } from "lucide-react";
import type {
  AgentActivityLog,
  AgentContextTelemetry,
  AttachmentItem,
  ChatGroup,
  ChatMessage,
  EngineWsEvent,
  ExecutionMode,
  NavPage,
  WarningNoteItem,
} from "../shared/protocol";
import { NavigationRail, type ThemeMode } from "./components/NavigationRail";
import { Badge } from "./components/ui";
import { ChatWorkspace } from "./features/chat/ChatWorkspace";
import {
  GROUP_GRADIENTS,
  INITIAL_ACTIVITIES,
  INITIAL_CONTEXT_TELEMETRY,
  INITIAL_GROUPS,
  INITIAL_MESSAGES,
  INITIAL_WARNINGS,
  computeInitials,
} from "./features/chat/constants";
import { useGuildSocket } from "./lib/useGuildSocket";

const THEME_STORAGE_KEY = "guilddesk-theme";

function getInitialTheme(): ThemeMode {
  try {
    const saved = window.localStorage.getItem(THEME_STORAGE_KEY);
    if (saved === "light" || saved === "dark") return saved;
  } catch {
    // ignore storage errors
  }
  return "dark";
}

const MANAGEMENT_PLACEHOLDERS: Record<
  Exclude<NavPage, "chat">,
  {
    title: string;
    description: string;
    icon: React.ComponentType<{ className?: string }>;
  }
> = {
  notifications: {
    title: "Pengaturan Notifikasi",
    description:
      "Kelola suara notifikasi, volume, dan pemicu peringatan saat agent membalas atau membutuhkan persetujuan.",
    icon: Bell,
  },
  agents: {
    title: "Manajemen Agent",
    description:
      "Konfigurasi profil 7 core agents, custom agents, system prompt, warna identitas, dan tingkat reasoning.",
    icon: Bot,
  },
  models: {
    title: "Provider & Model AI",
    description:
      "Atur endpoint API, kunci akses, batas RPM/TPM, ukuran context window, dan pengujian latensi model.",
    icon: Cpu,
  },
  usage: {
    title: "Log Usage & Biaya",
    description:
      "Pantau riwayat pemakaian token prompt, completion, reasoning, dan estimasi biaya lintas grup & agent.",
    icon: BarChart3,
  },
};

export function App() {
  const [theme, setTheme] = useState<ThemeMode>(getInitialTheme);
  const [activePage, setActivePage] = useState<NavPage>("chat");

  const [groups, setGroups] = useState<ChatGroup[]>(INITIAL_GROUPS);
  const [activeGroupId, setActiveGroupId] = useState<string>(
    INITIAL_GROUPS[0].id,
  );
  const [messagesByGroup, setMessagesByGroup] =
    useState<Record<string, ChatMessage[]>>(INITIAL_MESSAGES);
  const [contextByGroup, setContextByGroup] = useState<
    Record<string, AgentContextTelemetry[]>
  >({
    [INITIAL_GROUPS[0].id]: INITIAL_CONTEXT_TELEMETRY,
  });
  const [activitiesByGroup, setActivitiesByGroup] = useState<
    Record<string, AgentActivityLog[]>
  >({
    [INITIAL_GROUPS[0].id]: INITIAL_ACTIVITIES,
  });
  const [warningsByGroup, setWarningsByGroup] = useState<
    Record<string, WarningNoteItem[]>
  >({
    [INITIAL_GROUPS[0].id]: INITIAL_WARNINGS,
  });

  useEffect(() => {
    document.documentElement.setAttribute("data-theme", theme);
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, theme);
    } catch {
      // ignore storage errors
    }
  }, [theme]);

  const handleEngineEvent = useCallback(
    (event: EngineWsEvent) => {
      switch (event.type) {
        case "message:upsert": {
          const msg = event.message;
          setMessagesByGroup((prev) => {
            const list = prev[msg.groupId] ?? [];
            const exists = list.some((m) => m.id === msg.id);
            const nextList = exists
              ? list.map((m) => (m.id === msg.id ? msg : m))
              : [...list, msg];
            return { ...prev, [msg.groupId]: nextList };
          });
          setGroups((prev) =>
            prev.map((g) => {
              if (g.id !== msg.groupId) return g;
              const clock = new Date(msg.createdAt).toLocaleTimeString("id-ID", {
                hour: "2-digit",
                minute: "2-digit",
                hour12: false,
              });
              return {
                ...g,
                lastMessagePreview: msg.content || g.lastMessagePreview,
                lastMessageAt: clock,
                unreadCount:
                  g.id === activeGroupId ? 0 : g.unreadCount + 1,
              };
            }),
          );
          break;
        }

        case "message:chunk": {
          setMessagesByGroup((prev) => {
            const list = prev[event.groupId] ?? [];
            const nextList = list.map((m) =>
              m.id === event.messageId
                ? { ...m, content: m.content + event.delta, isStreaming: true }
                : m,
            );
            return { ...prev, [event.groupId]: nextList };
          });
          break;
        }

        case "terminal:output": {
          setMessagesByGroup((prev) => {
            const list = prev[event.groupId] ?? [];
            const nextList = list.map((m) => {
              if (
                !m.terminalExecution ||
                m.terminalExecution.id !== event.execId
              ) {
                return m;
              }
              return {
                ...m,
                terminalExecution: {
                  ...m.terminalExecution,
                  stdout:
                    event.stream === "stdout"
                      ? m.terminalExecution.stdout + event.chunk
                      : m.terminalExecution.stdout,
                  stderr:
                    event.stream === "stderr"
                      ? m.terminalExecution.stderr + event.chunk
                      : m.terminalExecution.stderr,
                },
              };
            });
            return { ...prev, [event.groupId]: nextList };
          });
          break;
        }

        case "telemetry:context": {
          setContextByGroup((prev) => ({
            ...prev,
            [event.groupId]: event.items,
          }));
          break;
        }

        case "telemetry:activity": {
          const item = event.item;
          setActivitiesByGroup((prev) => {
            const list = prev[item.groupId] ?? [];
            const filtered = list.filter((a) => a.id !== item.id);
            return {
              ...prev,
              [item.groupId]: [item, ...filtered].slice(0, 50),
            };
          });
          break;
        }

        case "telemetry:warning": {
          const item = event.item;
          setWarningsByGroup((prev) => {
            const list = prev[item.groupId] ?? [];
            const filtered = list.filter((w) => w.id !== item.id);
            return {
              ...prev,
              [item.groupId]: [item, ...filtered].slice(0, 50),
            };
          });
          break;
        }

        case "model:test_result":
        case "notify:sound":
          break;
      }
    },
    [activeGroupId],
  );

  const { status: wsStatus, sendEvent } = useGuildSocket({
    url: "ws://localhost:47821",
    onEvent: handleEngineEvent,
  });

  const activeGroup = useMemo(
    () => groups.find((g) => g.id === activeGroupId) ?? groups[0],
    [groups, activeGroupId],
  );

  const unreadTotal = useMemo(
    () => groups.reduce((acc, g) => acc + g.unreadCount, 0),
    [groups],
  );

  const handleSelectGroup = (groupId: string) => {
    setActiveGroupId(groupId);
    setGroups((prev) =>
      prev.map((g) => (g.id === groupId ? { ...g, unreadCount: 0 } : g)),
    );
  };

  const handleCreateGroupFromFolder = (name: string, directoryPath: string) => {
    const newId = `grp-${Date.now()}`;
    const gradientClass =
      GROUP_GRADIENTS[groups.length % GROUP_GRADIENTS.length];
    const nowClock = new Date().toLocaleTimeString("id-ID", {
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    });

    const newGroup: ChatGroup = {
      id: newId,
      name,
      directoryPath,
      initials: computeInitials(name),
      gradientClass,
      lastMessagePreview: "Grup siap digunakan. Mention @lead untuk memulai.",
      lastMessageAt: nowClock,
      unreadCount: 0,
      executionMode: "safe",
      planApproved: false,
    };

    setGroups((prev) => [newGroup, ...prev]);
    setActiveGroupId(newId);
    setMessagesByGroup((prev) => ({
      ...prev,
      [newId]: [
        {
          id: `sys-${Date.now()}`,
          groupId: newId,
          senderType: "system",
          content: `Ruang obrolan "${name}" dibuat. 7 core agents siap berkolaborasi.`,
          mentions: [],
          attachments: [],
          createdAt: new Date().toISOString(),
        },
      ],
    }));
    setContextByGroup((prev) => ({
      ...prev,
      [newId]: INITIAL_CONTEXT_TELEMETRY.map((item) => ({
        ...item,
        usedTokens: item.systemPromptTokens,
        activeContextTokens: 0,
        fileBufferTokens: 0,
      })),
    }));
  };

  const handleSendMessage = (
    content: string,
    mentions: string[],
    attachments: AttachmentItem[],
  ) => {
    const nowIso = new Date().toISOString();
    const nowClock = new Date(nowIso).toLocaleTimeString("id-ID", {
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    });

    const userMsg: ChatMessage = {
      id: `user-${Date.now()}`,
      groupId: activeGroup.id,
      senderType: "user",
      content,
      mentions,
      attachments,
      createdAt: nowIso,
    };

    setMessagesByGroup((prev) => ({
      ...prev,
      [activeGroup.id]: [...(prev[activeGroup.id] ?? []), userMsg],
    }));

    setGroups((prev) =>
      prev.map((g) =>
        g.id === activeGroup.id
          ? {
              ...g,
              lastMessagePreview:
                content || `${attachments.length} lampiran dikirim`,
              lastMessageAt: nowClock,
            }
          : g,
      ),
    );

    sendEvent({
      type: "chat:send",
      groupId: activeGroup.id,
      content,
      mentions,
      attachments,
    });
  };

  const handleChangeMode = (mode: ExecutionMode) => {
    setGroups((prev) =>
      prev.map((g) =>
        g.id === activeGroup.id ? { ...g, executionMode: mode } : g,
      ),
    );
    sendEvent({
      type: "group:set_mode",
      groupId: activeGroup.id,
      mode,
    });
  };

  const handleStop = () => {
    sendEvent({
      type: "chat:stop",
      groupId: activeGroup.id,
    });
    setMessagesByGroup((prev) => ({
      ...prev,
      [activeGroup.id]: [
        ...(prev[activeGroup.id] ?? []).map((m) =>
          m.isStreaming ? { ...m, isStreaming: false } : m,
        ),
        {
          id: `sys-stop-${Date.now()}`,
          groupId: activeGroup.id,
          senderType: "system",
          content: "Eksekusi agent dihentikan oleh pengguna.",
          mentions: [],
          attachments: [],
          createdAt: new Date().toISOString(),
        },
      ],
    }));
  };

  const handlePlanDecision = (
    planId: string,
    decision: "approve" | "revise",
  ) => {
    setMessagesByGroup((prev) => ({
      ...prev,
      [activeGroup.id]: (prev[activeGroup.id] ?? []).map((m) =>
        m.planProposal?.id === planId
          ? {
              ...m,
              planProposal: {
                ...m.planProposal,
                status:
                  decision === "approve" ? "approved" : "revision_requested",
              },
            }
          : m,
      ),
    }));

    if (decision === "approve") {
      setGroups((prev) =>
        prev.map((g) =>
          g.id === activeGroup.id ? { ...g, planApproved: true } : g,
        ),
      );
    }

    sendEvent({
      type: "plan:decide",
      groupId: activeGroup.id,
      planId,
      decision,
    });
  };

  const handleTerminalDecision = (
    execId: string,
    decision: "approve" | "reject",
  ) => {
    setMessagesByGroup((prev) => ({
      ...prev,
      [activeGroup.id]: (prev[activeGroup.id] ?? []).map((m) =>
        m.terminalExecution?.id === execId
          ? {
              ...m,
              terminalExecution: {
                ...m.terminalExecution,
                status: decision === "approve" ? "running" : "rejected",
              },
            }
          : m,
      ),
    }));

    sendEvent({
      type: "terminal:decide",
      groupId: activeGroup.id,
      execId,
      decision,
    });
  };

  const handleCompactContext = (agentId?: string) => {
    sendEvent({
      type: "context:compact",
      groupId: activeGroup.id,
      agentId,
    });

    setContextByGroup((prev) => {
      const current = prev[activeGroup.id] ?? INITIAL_CONTEXT_TELEMETRY;
      const compacted = current.map((item) => {
        if (agentId && item.agentId !== agentId) return item;
        const nextActive = Math.round(item.activeContextTokens * 0.45);
        const nextBuffer = Math.round(item.fileBufferTokens * 0.35);
        return {
          ...item,
          activeContextTokens: nextActive,
          fileBufferTokens: nextBuffer,
          usedTokens: item.systemPromptTokens + nextActive + nextBuffer,
        };
      });
      return { ...prev, [activeGroup.id]: compacted };
    });
  };

  const activeMessages = messagesByGroup[activeGroup.id] ?? [];
  const activeContext =
    contextByGroup[activeGroup.id] ?? INITIAL_CONTEXT_TELEMETRY;
  const activeActivities = activitiesByGroup[activeGroup.id] ?? [];
  const activeWarnings = warningsByGroup[activeGroup.id] ?? [];

  return (
    <div className="flex h-screen w-screen overflow-hidden bg-[var(--bg-canvas)] text-[var(--text-primary)]">
      {/* Far-left 64px Navigation Rail */}
      <NavigationRail
        activePage={activePage}
        onSelectPage={setActivePage}
        theme={theme}
        onToggleTheme={() =>
          setTheme((prev) => (prev === "dark" ? "light" : "dark"))
        }
        unreadTotal={unreadTotal}
      />

      {/* Active Workspace */}
      {activePage === "chat" ? (
        <ChatWorkspace
          groups={groups}
          activeGroup={activeGroup}
          messages={activeMessages}
          contextItems={activeContext}
          activities={activeActivities}
          warnings={activeWarnings}
          onSelectGroup={handleSelectGroup}
          onCreateGroupFromFolder={handleCreateGroupFromFolder}
          onSendMessage={handleSendMessage}
          onChangeMode={handleChangeMode}
          onStop={handleStop}
          onPlanDecision={handlePlanDecision}
          onTerminalDecision={handleTerminalDecision}
          onCompactContext={handleCompactContext}
        />
      ) : (
        (() => {
          const meta = MANAGEMENT_PLACEHOLDERS[activePage];
          const Icon = meta.icon;
          return (
            <main className="flex flex-1 flex-col items-center justify-center bg-[var(--bg-canvas)] p-8">
              <div className="w-full max-w-md rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-6 text-center shadow-sm">
                <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-[var(--accent-primary)]/15 text-[var(--accent-primary)]">
                  <Icon className="h-6 w-6" />
                </div>
                <h1 className="mt-4 text-base font-bold text-[var(--text-primary)]">
                  {meta.title}
                </h1>
                <p className="mt-1.5 text-xs leading-relaxed text-[var(--text-muted)]">
                  {meta.description}
                </p>
                <div className="mt-4 flex items-center justify-center gap-2">
                  <Badge variant="outline">
                    Siap diintegrasikan dari branch feat/ui-management-pages
                  </Badge>
                </div>
                <div className="mt-4 flex items-center justify-center gap-1.5 text-[11px] font-mono text-[var(--text-muted)]">
                  <Radio
                    className={[
                      "h-3.5 w-3.5",
                      wsStatus === "connected"
                        ? "text-[var(--status-success)]"
                        : wsStatus === "connecting"
                          ? "text-[var(--status-warning)]"
                          : "text-[var(--text-muted)]",
                    ].join(" ")}
                  />
                  <span>ws://localhost:47821 ({wsStatus})</span>
                </div>
              </div>
            </main>
          );
        })()
      )}
    </div>
  );
}

export default App;
