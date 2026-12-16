import React, { useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { FolderOpen, PanelLeftClose, Plus } from "lucide-react";
import type { ChatGroup } from "../../../shared/protocol";
import { Button, Modal, Tooltip } from "../../components/ui";

export interface GroupListPanelProps {
  groups: ChatGroup[];
  activeGroupId: string;
  collapsed: boolean;
  onToggleCollapse: () => void;
  onSelectGroup: (groupId: string) => void;
  onCreateGroupFromFolder: (name: string, directoryPath: string) => void;
}

export const GroupListPanel: React.FC<GroupListPanelProps> = ({
  groups,
  activeGroupId,
  collapsed,
  onToggleCollapse,
  onSelectGroup,
  onCreateGroupFromFolder,
}) => {
  const [modalOpen, setModalOpen] = useState(false);
  const [groupName, setGroupName] = useState("");
  const [directoryPath, setDirectoryPath] = useState("");

  if (collapsed) {
    return null;
  }

  const pickDirectory = async (createImmediately: boolean) => {
    try {
      const selected = await open({
        directory: true,
        multiple: false,
        title: "Pilih folder proyek untuk grup baru",
      });
      if (!selected || Array.isArray(selected)) return;
      const derivedName =
        selected.replace(/[\\/]+$/, "").split(/[\\/]/).filter(Boolean).pop() ||
        "Grup Baru";
      if (createImmediately) {
        onCreateGroupFromFolder(derivedName, selected);
      } else {
        setDirectoryPath(selected);
        if (!groupName.trim()) setGroupName(derivedName);
      }
    } catch {
      if (createImmediately) {
        setModalOpen(true);
      }
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedPath = directoryPath.trim();
    if (!trimmedPath) return;
    const derivedName =
      groupName.trim() ||
      trimmedPath.split(/[\\/]/).filter(Boolean).pop() ||
      "Grup Baru";
    onCreateGroupFromFolder(derivedName, trimmedPath);
    setGroupName("");
    setDirectoryPath("");
    setModalOpen(false);
  };

  return (
    <>
      <section
        aria-label="Daftar Obrolan"
        className="flex h-full w-[250px] shrink-0 flex-col border-r border-[var(--border-subtle)] bg-[var(--bg-surface)]"
      >
        {/* Header */}
        <div className="flex h-14 shrink-0 items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-3.5">
          <h1 className="text-sm font-bold tracking-tight text-[var(--text-primary)]">
            Obrolan
          </h1>
          <div className="flex items-center gap-1">
            <Button
              variant="primary"
              size="xs"
              onClick={() => void pickDirectory(true)}
              className="px-2"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>Grup Baru</span>
            </Button>
            <Tooltip content="Sembunyikan panel" side="bottom">
              <Button
                variant="ghost"
                size="icon"
                onClick={onToggleCollapse}
                aria-label="Sembunyikan panel obrolan"
                className="h-7 w-7"
              >
                <PanelLeftClose className="h-4 w-4" />
              </Button>
            </Tooltip>
          </div>
        </div>

        {/* Group List — Messenger style, NO folder icons, NO git branch labels */}
        <div className="flex-1 overflow-y-auto p-2 space-y-1">
          {groups.map((group) => {
            const isActive = group.id === activeGroupId;
            return (
              <button
                key={group.id}
                type="button"
                onClick={() => onSelectGroup(group.id)}
                className={[
                  "w-full flex items-center gap-2.5 rounded-xl px-2.5 py-2.5 text-left transition-colors cursor-pointer",
                  isActive
                    ? "bg-[var(--bg-elevated)] ring-1 ring-[var(--accent-primary)]/40"
                    : "hover:bg-[var(--bg-elevated)]/60",
                ].join(" ")}
              >
                {/* Round gradient avatar with group initials */}
                <div
                  className={[
                    "flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-gradient-to-br text-xs font-bold text-white shadow-xs",
                    group.gradientClass,
                  ].join(" ")}
                >
                  {group.initials}
                </div>

                {/* Group name + last message preview + timestamp + unread badge */}
                <div className="min-w-0 flex-1">
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="truncate text-[13px] font-semibold text-[var(--text-primary)]">
                      {group.name}
                    </span>
                    <span className="shrink-0 text-[10px] text-[var(--text-muted)] font-mono-num">
                      {group.lastMessageAt}
                    </span>
                  </div>

                  <div className="mt-0.5 flex items-center justify-between gap-2">
                    <p className="truncate text-xs text-[var(--text-muted)]">
                      {group.lastMessagePreview}
                    </p>
                    {group.unreadCount > 0 && (
                      <span className="inline-flex h-4 min-w-4 shrink-0 items-center justify-center rounded-full bg-[var(--accent-primary)] px-1 text-[10px] font-bold text-white font-mono-num">
                        {group.unreadCount > 99 ? "99+" : group.unreadCount}
                      </span>
                    )}
                  </div>
                </div>
              </button>
            );
          })}
        </div>
      </section>

      <Modal
        open={modalOpen}
        onClose={() => setModalOpen(false)}
        title="Buat Grup Baru"
        description="Hubungkan direktori proyek lokal menjadi ruang obrolan tim agent."
        footer={
          <>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setModalOpen(false)}
            >
              Batal
            </Button>
            <Button
              variant="primary"
              size="sm"
              onClick={handleSubmit}
              disabled={!directoryPath.trim()}
            >
              Buat Grup
            </Button>
          </>
        }
      >
        <form onSubmit={handleSubmit} className="space-y-3.5">
          <div>
            <label
              htmlFor="new-group-path"
              className="block text-xs font-medium text-[var(--text-primary)] mb-1.5"
            >
              Lokasi Direktori Lokal
            </label>
            <div className="flex items-center gap-2">
              <input
                id="new-group-path"
                type="text"
                required
                value={directoryPath}
                onChange={(e) => setDirectoryPath(e.target.value)}
                placeholder="Contoh: D:/Projects/my-app"
                className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] font-mono focus:border-[var(--accent-primary)] focus:outline-none"
              />
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => void pickDirectory(false)}
                className="shrink-0"
              >
                <FolderOpen className="h-3.5 w-3.5" />
                <span>Pilih</span>
              </Button>
            </div>
          </div>
          <div>
            <label
              htmlFor="new-group-name"
              className="block text-xs font-medium text-[var(--text-primary)] mb-1.5"
            >
              Nama Grup (opsional)
            </label>
            <input
              id="new-group-name"
              type="text"
              value={groupName}
              onChange={(e) => setGroupName(e.target.value)}
              placeholder="Otomatis dari nama direktori jika dikosongkan"
              className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-primary)] focus:outline-none"
            />
          </div>
        </form>
      </Modal>
    </>
  );
};
