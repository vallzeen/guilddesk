import { useCallback, useEffect, useMemo, useState } from "react";
import { Radio } from "lucide-react";
import type {
  AgentActivityLog,
  AgentContextTelemetry,
  AgentProfileConfig,
  AttachmentItem,
  ChatGroup,
  ChatMessage,
  EngineWsEvent,
  ExecutionMode,
  NavPage,
  WarningNoteItem,
} from "../shared/protocol";
import { NavigationRail, type ThemeMode } from "./components/NavigationRail";
import { ChatWorkspace } from "./features/chat/ChatWorkspace";
import {
  GROUP_GRADIENTS,
  computeInitials,
  createZeroContextTelemetry,
} from "./features/chat/constants";
import { AgentsPage } from "./features/management/AgentsPage";
import { ModelsPage } from "./features/management/ModelsPage";
import {
  DEFAULT_NOTIFICATION_SETTINGS,
  NotificationsPage,
  playNotification,
} from "./features/management/NotificationsPage";
import { readStored } from "./features/management/storage";
import { UsagePage } from "./features/management/UsagePage";
import {
  clearGroupMessages,
  deleteGroupFromChat,
  ENGINE_WS_URL,
  fetchAgents,
  fetchGroupMessages,
  fetchGroups,
  fetchGroupWarnings,
  upsertGroup,
} from "./lib/engineApi";
import { useGuildSocket } from "./lib/useGuildSocket";
import "./App.css";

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

const PAGE_META: Record<
  Exclude<NavPage, "chat">,
  { title: string; description: string }
> = {
  notifications: {
    title: "Notifikasi",
    description:
      "Atur kapan dan bagaimana GuildDesk memberi tahu Anda saat agent membalas atau membutuhkan persetujuan.",
  },
  agents: {
    title: "Agent",
    description:
      "Konfigurasikan peran, model, warna identitas, dan perilaku 7 core agents serta custom agents.",
  },
  models: {
    title: "Model",
    description:
      "Kelola provider, endpoint API, batas RPM/TPM, dan konfigurasi model AI.",
  },
  usage: {
    title: "Log Usage",
    description:
      "Pantau penggunaan token prompt, completion, reasoning, dan estimasi biaya.",
  },
};

export function App() {
  const [theme, setTheme] = useState<ThemeMode>(getInitialTheme);
  const [activePage, setActivePage] = useState<NavPage>("chat");

  const [groups, setGroups] = useState<ChatGroup[]>([]);
  const [activeGroupId, setActiveGroupId] = useState<string>("");
  const [messagesByGroup, setMessagesByGroup] =
    useState<Record<string, ChatMessage[]>>({});
  const [contextByGroup, setContextByGroup] = useState<
    Record<string, AgentContextTelemetry[]>
  >({});
  const [activitiesByGroup, setActivitiesByGroup] = useState<
    Record<string, AgentActivityLog[]>
  >({});
  const [warningsByGroup, setWarningsByGroup] = useState<
    Record<string, WarningNoteItem[]>
  >({});
  const [agentProfiles, setAgentProfiles] = useState<
    Record<string, AgentProfileConfig>
  >(() => {
    const stored = readStored<AgentProfileConfig[]>("guilddesk.agents", []);
    return Object.fromEntries(stored.map((a) => [a.id, a]));
  });

  useEffect(() => {
    document.documentElement.setAttribute("data-theme", theme);
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, theme);
    } catch {
      // ignore storage errors
    }
  }, [theme]);

  const removeGroupFromState = useCallback((groupId: string) => {
    setGroups((prev) => {
      const remaining = prev.filter((g) => g.id !== groupId);
      setActiveGroupId((current) =>
        current === groupId ? (remaining[0]?.id ?? "") : current,
      );
      return remaining;
    });
    setMessagesByGroup((prev) => {
      const { [groupId]: _removed, ...rest } = prev;
      return rest;
    });
    setContextByGroup((prev) => {
      const { [groupId]: _removed, ...rest } = prev;
      return rest;
    });
    setActivitiesByGroup((prev) => {
      const { [groupId]: _removed, ...rest } = prev;
      return rest;
    });
    setWarningsByGroup((prev) => {
      const { [groupId]: _removed, ...rest } = prev;
      return rest;
    });
  }, []);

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

        case "message:delete": {
          setMessagesByGroup((prev) => {
            const list = prev[event.groupId] ?? [];
            return {
              ...prev,
              [event.groupId]: list.filter((m) => m.id !== event.messageId),
            };
          });
          break;
        }

        case "chat:cleared": {
          setMessagesByGroup((prev) => ({
            ...prev,
            [event.groupId]: [],
          }));
          setContextByGroup((prev) => ({
            ...prev,
            [event.groupId]: createZeroContextTelemetry(),
          }));
          setActivitiesByGroup((prev) => ({
            ...prev,
            [event.groupId]: [],
          }));
          setGroups((prev) =>
            prev.map((g) =>
              g.id === event.groupId
                ? {
                    ...g,
                    planApproved: false,
                    lastMessagePreview: "Obrolan dibersihkan",
                    unreadCount: 0,
                  }
                : g,
            ),
          );
          break;
        }

        case "group:deleted": {
          removeGroupFromState(event.groupId);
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
          setContextByGroup((prev) => {
            const base = prev[event.groupId] ?? createZeroContextTelemetry();
            const map = new Map(base.map((item) => [item.agentId, item]));
            for (const incoming of event.items) {
              map.set(incoming.agentId, incoming);
            }
            return {
              ...prev,
              [event.groupId]: [...map.values()],
            };
          });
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
          break;

        case "notify:sound": {
          const settings = readStored(
            "guilddesk.notifications",
            DEFAULT_NOTIFICATION_SETTINGS,
          );
          if (!settings.enabled) break;
          if (
            (event.reason === "agent_reply" && settings.notifyOnAgentReply) ||
            (event.reason === "approval_required" &&
              settings.notifyOnApprovalNeeded)
          ) {
            playNotification(settings);
          }
          break;
        }
      }
    },
    [activeGroupId, removeGroupFromState],
  );

  const { status: wsStatus, sendEvent } = useGuildSocket({
    url: ENGINE_WS_URL,
    onEvent: handleEngineEvent,
  });

  useEffect(() => {
    let active = true;
    void fetchGroups().then((remoteGroups) => {
      if (!active || !remoteGroups) return;
      setGroups(remoteGroups);
      setActiveGroupId((current) =>
        remoteGroups.some((g) => g.id === current)
          ? current
          : (remoteGroups[0]?.id ?? ""),
      );
    });
    void fetchAgents().then((remoteAgents) => {
      if (!active || !remoteAgents || remoteAgents.length === 0) return;
      setAgentProfiles(Object.fromEntries(remoteAgents.map((a) => [a.id, a])));
    });
    return () => {
      active = false;
    };
  }, [wsStatus]);

  useEffect(() => {
    const onAgentsUpdated = (evt: Event) => {
      const detail = (evt as CustomEvent<AgentProfileConfig[]>).detail;
      if (Array.isArray(detail)) {
        setAgentProfiles(Object.fromEntries(detail.map((a) => [a.id, a])));
      }
    };
    window.addEventListener("guilddesk:agents-updated", onAgentsUpdated);
    return () => {
      window.removeEventListener("guilddesk:agents-updated", onAgentsUpdated);
    };
  }, []);

  useEffect(() => {
    if (!activeGroupId) return;
    let active = true;
    void Promise.all([
      fetchGroupMessages(activeGroupId),
      fetchGroupWarnings(activeGroupId),
    ]).then(([remoteMessages, remoteWarnings]) => {
      if (!active) return;
      if (remoteMessages && remoteMessages.length > 0) {
        setMessagesByGroup((prev) => ({
          ...prev,
          [activeGroupId]: remoteMessages,
        }));
      }
      if (remoteWarnings && remoteWarnings.length > 0) {
        setWarningsByGroup((prev) => ({
          ...prev,
          [activeGroupId]: remoteWarnings,
        }));
      }
    });
    return () => {
      active = false;
    };
  }, [activeGroupId, wsStatus]);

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
    void upsertGroup(newGroup);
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
      [newId]: createZeroContextTelemetry(),
    }));
  };

  const handleSendMessage = (
    content: string,
    mentions: string[],
    attachments: AttachmentItem[],
  ) => {
    if (!activeGroup) return;
    const nowIso = new Date().toISOString();
    const nowClock = new Date(nowIso).toLocaleTimeString("id-ID", {
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    });

    const clientMessageId = crypto.randomUUID();
    const userMsg: ChatMessage = {
      id: clientMessageId,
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
      clientMessageId,
      content,
      mentions,
      attachments,
    });
  };

  const handleChangeMode = (mode: ExecutionMode) => {
    if (!activeGroup) return;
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
    if (!activeGroup) return;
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

  const handleClearChat = () => {
    if (!activeGroup) return;
    if (
      !window.confirm(
        `Bersihkan seluruh riwayat obrolan di grup "${activeGroup.name}"?`,
      )
    ) {
      return;
    }
    const groupId = activeGroup.id;
    const sent = sendEvent({ type: "chat:clear", groupId });
    if (!sent) {
      void clearGroupMessages(groupId);
    }
    setMessagesByGroup((prev) => ({ ...prev, [groupId]: [] }));
    setContextByGroup((prev) => ({
      ...prev,
      [groupId]: createZeroContextTelemetry(),
    }));
    setActivitiesByGroup((prev) => ({ ...prev, [groupId]: [] }));
    setGroups((prev) =>
      prev.map((g) =>
        g.id === groupId
          ? {
              ...g,
              planApproved: false,
              lastMessagePreview: "Obrolan dibersihkan",
              unreadCount: 0,
            }
          : g,
      ),
    );
  };

  const handleDeleteGroup = (groupId: string) => {
    const sent = sendEvent({ type: "group:delete", groupId });
    if (!sent) {
      void deleteGroupFromChat(groupId);
    }
    removeGroupFromState(groupId);
  };

  const handlePlanDecision = (
    planId: string,
    decision: "approve" | "revise",
  ) => {
    if (!activeGroup) return;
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
    if (!activeGroup) return;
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
    if (!activeGroup) return;
    sendEvent({
      type: "context:compact",
      groupId: activeGroup.id,
      agentId,
    });
  };

  const zeroContext = useMemo(() => createZeroContextTelemetry(), []);
  const activeMessages = activeGroup ? (messagesByGroup[activeGroup.id] ?? []) : [];
  const activeContext = activeGroup
    ? (contextByGroup[activeGroup.id] ?? zeroContext)
    : zeroContext;
  const activeActivities = activeGroup ? (activitiesByGroup[activeGroup.id] ?? []) : [];
  const activeWarnings = activeGroup ? (warningsByGroup[activeGroup.id] ?? []) : [];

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
          agentProfiles={agentProfiles}
          onSelectGroup={handleSelectGroup}
          onCreateGroupFromFolder={handleCreateGroupFromFolder}
          onSendMessage={handleSendMessage}
          onChangeMode={handleChangeMode}
          onStop={handleStop}
          onClearChat={handleClearChat}
          onDeleteGroup={handleDeleteGroup}
          onPlanDecision={handlePlanDecision}
          onTerminalDecision={handleTerminalDecision}
          onCompactContext={handleCompactContext}
        />
      ) : (
        <main className="main-panel flex-1 overflow-y-auto">
          <header className="topbar">
            <div className="breadcrumbs">
              <span>Workspace</span>
              <span className="crumb-slash">/</span>
              <strong>{PAGE_META[activePage].title}</strong>
            </div>
            <div className="topbar-actions">
              <span className="local-badge">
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
                <span>Engine ({wsStatus})</span>
              </span>
            </div>
          </header>

          <section className="page-content">
            <div className="page-heading">
              <div>
                <div className="eyebrow">PREFERENSI WORKSPACE</div>
                <h1>{PAGE_META[activePage].title}</h1>
                <p>{PAGE_META[activePage].description}</p>
              </div>
              <div className="page-heading-meta">
                <span className="heading-dot" /> Perubahan tersimpan otomatis
              </div>
            </div>
            {activePage === "notifications" && <NotificationsPage />}
            {activePage === "agents" && <AgentsPage />}
            {activePage === "models" && <ModelsPage />}
            {activePage === "usage" && <UsagePage groups={groups} />}
          </section>
        </main>
      )}
    </div>
  );
}

export default App;
