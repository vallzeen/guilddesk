import { useEffect, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import {
  BellRing,
  Bot,
  ChevronDown,
  FolderPlus,
  Layers3,
  Moon,
  Sun,
  UsersRound,
} from "lucide-react";
import type { ChatGroup, NavPage } from "../shared/protocol";
import { AgentsPage } from "./features/management/AgentsPage";
import { ModelsPage } from "./features/management/ModelsPage";
import { NotificationsPage } from "./features/management/NotificationsPage";
import { UsagePage } from "./features/management/UsagePage";
import { readStored, writeStored } from "./features/management/storage";
import "./App.css";

const navigation: { id: NavPage; label: string; icon: typeof BellRing }[] = [
  { id: "notifications", label: "Notifikasi", icon: BellRing },
  { id: "agents", label: "Agents", icon: Bot },
  { id: "models", label: "Models", icon: Layers3 },
  { id: "usage", label: "Log Usage", icon: UsersRound },
];

const pageTitles: Record<NavPage, { title: string; description: string }> = {
  chat: { title: "Workspace", description: "Kelola ruang kerja multi-agent Anda." },
  notifications: { title: "Notifikasi", description: "Atur kapan dan bagaimana GuildDesk memberi tahu Anda." },
  agents: { title: "Agent", description: "Konfigurasikan peran dan perilaku setiap agent." },
  models: { title: "Model", description: "Kelola provider dan konfigurasi model AI." },
  usage: { title: "Log Usage", description: "Pantau penggunaan token dan estimasi biaya." },
};

function App() {
  const [page, setPage] = useState<NavPage>("agents");
  const [groups, setGroups] = useState<ChatGroup[]>(() => readStored("guilddesk.groups", []));
  const [theme, setTheme] = useState<"dark" | "light">(
    () => readStored("guilddesk.theme", "dark"),
  );
  const [groupError, setGroupError] = useState("");

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    writeStored("guilddesk.theme", theme);
  }, [theme]);

  useEffect(() => writeStored("guilddesk.groups", groups), [groups]);

  async function createGroup() {
    setGroupError("");
    try {
      const selected = await open({ directory: true, multiple: false, title: "Pilih folder grup" });
      if (!selected || Array.isArray(selected)) return;
      const directoryPath = selected;
      const name = directoryPath.replace(/[\\/]+$/, "").split(/[\\/]/).pop() || directoryPath;
      const group: ChatGroup = {
        id: crypto.randomUUID(),
        name,
        directoryPath,
        initials: name.slice(0, 2).toUpperCase(),
        gradientClass: "group-gradient-blue",
        lastMessagePreview: "Grup baru dibuat",
        lastMessageAt: new Date().toISOString(),
        unreadCount: 0,
        executionMode: "safe",
        planApproved: false,
      };
      setGroups((current) => [...current, group]);
    } catch (error) {
      setGroupError(error instanceof Error ? error.message : "Folder tidak dapat dibuka.");
    }
  }

  const heading = pageTitles[page];

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="brand">
          <div className="brand-mark">G</div>
          <div>
            <strong>GuildDesk</strong>
            <span>Multi-agent workspace</span>
          </div>
        </div>

        <button className="workspace-switcher">
          <span className="workspace-avatar">W</span>
          <span className="workspace-name"><strong>Workspace</strong><small>Personal space</small></span>
          <ChevronDown size={16} />
        </button>

        <div className="sidebar-section-title">WORKSPACE</div>
        <nav className="sidebar-nav" aria-label="Navigasi utama">
          {navigation.map(({ id, label, icon: Icon }) => (
            <button
              className={`nav-item ${page === id ? "active" : ""}`}
              key={id}
              onClick={() => setPage(id)}
            >
              <Icon size={17} strokeWidth={1.8} />
              <span>{label}</span>
              {page === id && <span className="nav-indicator" />}
            </button>
          ))}
        </nav>

        <div className="group-heading">
          <span>GRUP PROYEK</span>
          <button className="icon-button compact" onClick={createGroup} aria-label="Tambah grup">
            <FolderPlus size={16} />
          </button>
        </div>
        <div className="group-list">
          {groups.map((group) => (
            <button className="group-item" key={group.id} title={group.directoryPath}>
              <span className="group-icon">{group.initials}</span>
              <span className="group-name">{group.name}</span>
            </button>
          ))}
          {groups.length === 0 && <p className="empty-sidebar">Belum ada grup proyek</p>}
        </div>
        {groupError && <p className="sidebar-error" role="alert">{groupError}</p>}
        <button className="new-group-button" onClick={createGroup}>
          <FolderPlus size={16} /> + Grup Baru
        </button>

        <div className="sidebar-footer">
          <span className="online-dot" />
          <span>Engine lokal</span>
          <span className="connection-label">SIAP</span>
        </div>
      </aside>

      <main className="main-panel">
        <header className="topbar">
          <div className="breadcrumbs"><span>Workspace</span><span className="crumb-slash">/</span><strong>{heading.title}</strong></div>
          <div className="topbar-actions">
            <span className="local-badge"><span className="online-dot" /> Lokal</span>
            <button
              className="icon-button theme-toggle"
              onClick={() => setTheme((current) => current === "dark" ? "light" : "dark")}
              aria-label={`Aktifkan mode ${theme === "dark" ? "terang" : "gelap"}`}
            >
              {theme === "dark" ? <Sun size={17} /> : <Moon size={17} />}
            </button>
            <div className="profile-avatar">A</div>
          </div>
        </header>

        <section className="page-content">
          <div className="page-heading">
            <div>
              <div className="eyebrow">PREFERENSI WORKSPACE</div>
              <h1>{heading.title}</h1>
              <p>{heading.description}</p>
            </div>
            <div className="page-heading-meta"><span className="heading-dot" /> Perubahan tersimpan otomatis</div>
          </div>
          {page === "notifications" && <NotificationsPage />}
          {page === "agents" && <AgentsPage />}
          {page === "models" && <ModelsPage />}
          {page === "usage" && <UsagePage groups={groups} />}
        </section>
      </main>
    </div>
  );
}

export default App;
