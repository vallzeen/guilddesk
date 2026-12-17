import React, { useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { FolderOpen, FolderPlus, PanelLeftClose, Trash2 } from "lucide-react";
import type { ChatGroup } from "../../../shared/protocol";
import { Button, Modal, Tooltip } from "../../components/ui";

export interface GroupListPanelProps {
  groups: ChatGroup[];
  activeGroupId?: string;
  collapsed: boolean;
  width: number;
  isResizing?: boolean;
  onToggleCollapse: () => void;
  onSelectGroup: (groupId: string) => void;
  onCreateGroupFromFolder: (name: string, directoryPath: string) => void;
  onRequestDeleteGroup: (group: ChatGroup) => void;
}

export const GroupListPanel: React.FC<GroupListPanelProps> = ({
  groups,
  activeGroupId,
  collapsed,
  width,
  isResizing = false,
  onToggleCollapse,
  onSelectGroup,
  onCreateGroupFromFolder,
  onRequestDeleteGroup,
}) => {
  const [modalOpen, setModalOpen] = useState(false);
  const [groupName, setGroupName] = useState("");
  const [directoryPath, setDirectoryPath] = useState("");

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
        aria-hidden={collapsed}
        style={{ width: collapsed ? 0 : width }}
        className={[
          "flex h-full shrink-0 flex-col overflow-hidden bg-[var(--bg-surface)]",
          collapsed
            ? "border-r-0 pointer-events-none opacity-0"
            : "border-r border-[var(--border-subtle)] opacity-100",
          isResizing ? "transition-none" : "transition-[width,opacity] duration-200 ease-out",
        ].join(" ")}
      >
        {/* Header */}
        <div className="flex h-14 shrink-0 items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-3.5 min-w-0">
          <h1 className="truncate text-[15px] font-bold tracking-tight text-[var(--text-primary)]">
            Obrolan
          </h1>
          <div className="flex shrink-0 items-center gap-1">
            <Tooltip content="Buat Grup Baru" side="bottom">
              <Button
                variant="primary"
                size="icon"
                onClick={() => void pickDirectory(true)}
                aria-label="Buat Grup Baru"
                className="h-8 w-8"
              >
                <FolderPlus className="h-4 w-4" />
              </Button>
            </Tooltip>
            <Tooltip content="Sembunyikan panel" side="bottom">
              <Button
                variant="ghost"
                size="icon"
                onClick={onToggleCollapse}
                aria-label="Sembunyikan panel obrolan"
                className="h-8 w-8"
              >
                <PanelLeftClose className="h-4 w-4" />
              </Button>
            </Tooltip>
          </div>
        </div>

        {/* Group List */}
        <div className="flex-1 overflow-y-auto p-2 space-y-1 min-w-0">
          {groups.length === 0 ? (
            <div className="flex flex-col items-center justify-center px-3 py-10 text-center">
              <p className="text-[13px] font-medium text-[var(--text-muted)]">
                Belum ada grup proyek.
              </p>
              <p className="mt-1 text-[12px] text-[var(--text-muted)]/80">
                Klik tombol ikon + di atas untuk memilih folder lokal.
              </p>
            </div>
          ) : (
            groups.map((group) => {
              const isActive = group.id === activeGroupId;
              return (
                <div
                  key={group.id}
                  className={[
                    "group/item relative flex items-center rounded-xl transition-colors min-w-0",
                    isActive
                      ? "bg-[var(--bg-elevated)] ring-1 ring-[var(--accent-primary)]/40"
                      : "hover:bg-[var(--bg-elevated)]/60",
                  ].join(" ")}
                >
                  <button
                    type="button"
                    onClick={() => onSelectGroup(group.id)}
                    className="flex flex-1 items-center gap-2.5 px-2.5 py-2.5 pr-9 text-left cursor-pointer min-w-0"
                  >
                    {/* Round gradient avatar with group initials */}
                    <div
                      className={[
                        "flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-gradient-to-br text-[13px] font-bold text-white shadow-xs",
                        group.gradientClass,
                      ].join(" ")}
                    >
                      {group.initials}
                    </div>

                    {/* Group name + last message preview + timestamp + unread badge */}
                    <div className="min-w-0 flex-1">
                      <div className="flex items-baseline justify-between gap-2">
                        <span className="truncate text-[14.5px] font-semibold text-[var(--text-primary)]">
                          {group.name}
                        </span>
                        <span className="shrink-0 text-[12px] text-[var(--text-muted)] font-mono-num">
                          {group.lastMessageAt}
                        </span>
                      </div>

                      <div className="mt-0.5 flex items-center justify-between gap-2">
                        <p className="truncate text-[13px] text-[var(--text-muted)]">
                          {group.lastMessagePreview}
                        </p>
                        {group.unreadCount > 0 && (
                          <span className="inline-flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full bg-[var(--accent-primary)] px-1.5 text-[12px] font-bold text-white font-mono-num">
                            {group.unreadCount > 99 ? "99+" : group.unreadCount}
                          </span>
                        )}
                      </div>
                    </div>
                  </button>

                  <div className="absolute right-1.5 top-1/2 -translate-y-1/2 opacity-0 group-hover/item:opacity-100 focus-within:opacity-100 transition-opacity">
                    <Tooltip content="Hapus proyek dari chat" side="right">
                      <button
                        type="button"
                        aria-label={`Hapus proyek ${group.name} dari chat`}
                        onClick={(e) => {
                          e.stopPropagation();
                          onRequestDeleteGroup(group);
                        }}
                        className="flex h-7 w-7 items-center justify-center rounded-lg text-[var(--text-muted)] hover:bg-[var(--status-danger)]/15 hover:text-[var(--status-danger)] transition-colors cursor-pointer"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </Tooltip>
                  </div>
                </div>
              );
            })
          )}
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
              className="block text-[14px] font-medium text-[var(--text-primary)] mb-1.5"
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
                className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-[14px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] font-mono focus:border-[var(--accent-primary)] focus:outline-none"
              />
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => void pickDirectory(false)}
                className="shrink-0"
              >
                <FolderOpen className="h-4 w-4" />
                <span>Pilih</span>
              </Button>
            </div>
          </div>
          <div>
            <label
              htmlFor="new-group-name"
              className="block text-[14px] font-medium text-[var(--text-primary)] mb-1.5"
            >
              Nama Grup (opsional)
            </label>
            <input
              id="new-group-name"
              type="text"
              value={groupName}
              onChange={(e) => setGroupName(e.target.value)}
              placeholder="Otomatis dari nama direktori jika dikosongkan"
              className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-[14px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-primary)] focus:outline-none"
            />
          </div>
        </form>
      </Modal>
    </>
  );
};
