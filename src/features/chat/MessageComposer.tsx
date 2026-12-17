import React, { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Image as ImageIcon, Paperclip, Send, X } from "lucide-react";
import type { AttachmentItem } from "../../../shared/protocol";
import { Button, Tooltip } from "../../components/ui";
import { MENTION_OPTIONS } from "./constants";

const MAX_COMPOSER_HEIGHT = 140;

export interface MessageComposerProps {
  onSend: (
    content: string,
    mentions: string[],
    attachments: AttachmentItem[],
  ) => void;
  disabled?: boolean;
}

function extractMentions(text: string): string[] {
  const validHandles = new Set(MENTION_OPTIONS.map((m) => m.handle));
  const matches = text.match(/@[a-zA-Z0-9_-]+/g) ?? [];
  const unique: string[] = [];
  for (const m of matches) {
    const lower = m.toLowerCase();
    if (validHandles.has(lower) && !unique.includes(lower)) {
      unique.push(lower);
    }
  }
  return unique;
}

export const MessageComposer: React.FC<MessageComposerProps> = ({
  onSend,
  disabled = false,
}) => {
  const [text, setText] = useState("");
  const [attachments, setAttachments] = useState<AttachmentItem[]>([]);
  const [mentionQuery, setMentionQuery] = useState<string | null>(null);
  const [mentionStartIndex, setMentionStartIndex] = useState<number>(-1);
  const [selectedIndex, setSelectedIndex] = useState(0);

  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const adjustTextareaHeight = useCallback(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    const nextHeight = Math.min(el.scrollHeight, MAX_COMPOSER_HEIGHT);
    el.style.height = `${nextHeight}px`;
    el.style.overflowY =
      el.scrollHeight > MAX_COMPOSER_HEIGHT ? "auto" : "hidden";
  }, []);

  useLayoutEffect(() => {
    adjustTextareaHeight();
  }, [text, adjustTextareaHeight]);

  const filteredMentions = useMemo(() => {
    if (mentionQuery === null) return [];
    const q = mentionQuery.toLowerCase();
    return MENTION_OPTIONS.filter(
      (opt) =>
        opt.handle.slice(1).toLowerCase().includes(q) ||
        opt.label.toLowerCase().includes(q),
    );
  }, [mentionQuery]);

  const showPopup = mentionQuery !== null && filteredMentions.length > 0;

  const updateMentionState = (value: string, cursorPos: number) => {
    const beforeCursor = value.slice(0, cursorPos);
    const match = beforeCursor.match(/(?:^|\s)@([a-zA-Z0-9_-]*)$/);
    if (match) {
      const query = match[1] ?? "";
      const atIdx = beforeCursor.lastIndexOf("@");
      setMentionQuery(query);
      setMentionStartIndex(atIdx);
      setSelectedIndex(0);
    } else {
      setMentionQuery(null);
      setMentionStartIndex(-1);
    }
  };

  const insertMention = (handle: string) => {
    if (mentionStartIndex < 0) return;
    const cursorPos = textareaRef.current?.selectionStart ?? text.length;
    const before = text.slice(0, mentionStartIndex);
    const after = text.slice(cursorPos);
    const nextText = `${before}${handle} ${after}`;
    const nextCursor = before.length + handle.length + 1;

    setText(nextText);
    setMentionQuery(null);
    setMentionStartIndex(-1);

    requestAnimationFrame(() => {
      if (textareaRef.current) {
        textareaRef.current.focus();
        textareaRef.current.setSelectionRange(nextCursor, nextCursor);
      }
    });
  };

  const handleSubmit = () => {
    const trimmed = text.trim();
    if (!trimmed && attachments.length === 0) return;
    const mentions = extractMentions(trimmed);
    onSend(trimmed, mentions, attachments);
    setText("");
    setAttachments([]);
    setMentionQuery(null);
    setMentionStartIndex(-1);
    if (textareaRef.current) {
      textareaRef.current.style.height = "auto";
      textareaRef.current.style.overflowY = "hidden";
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (showPopup) {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setSelectedIndex((prev) => (prev + 1) % filteredMentions.length);
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        setSelectedIndex(
          (prev) =>
            (prev - 1 + filteredMentions.length) % filteredMentions.length,
        );
        return;
      }
      if (e.key === "Enter" || e.key === "Tab") {
        e.preventDefault();
        const chosen = filteredMentions[selectedIndex];
        if (chosen) insertMention(chosen.handle);
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        setMentionQuery(null);
        setMentionStartIndex(-1);
        return;
      }
    }

    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      handleSubmit();
    }
  };

  const handleFilePick = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files || files.length === 0) return;
    const nextItems: AttachmentItem[] = Array.from(files).map((file, idx) => ({
      id: `att-${Date.now()}-${idx}`,
      name: file.name,
      mimeType: file.type || "application/octet-stream",
      localPath: file.name,
      isImage: file.type.startsWith("image/"),
    }));
    setAttachments((prev) => [...prev, ...nextItems]);
    e.target.value = "";
  };

  const removeAttachment = (id: string) => {
    setAttachments((prev) => prev.filter((item) => item.id !== id));
  };

  return (
    <div className="relative shrink-0 border-t border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 py-3">
      {/* @ Mention Autocomplete Popup */}
      {showPopup && (
        <div
          role="listbox"
          aria-label="Pilih agent untuk di-mention"
          className="absolute bottom-full left-4 right-4 mb-2 max-w-sm overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] shadow-xl z-30"
        >
          <div className="border-b border-[var(--border-subtle)] bg-[var(--bg-elevated)]/60 px-3 py-1.5 text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
            Mention Agent
          </div>
          <div className="max-h-60 overflow-y-auto p-1">
            {filteredMentions.map((opt, idx) => {
              const active = idx === selectedIndex;
              return (
                <button
                  key={opt.handle}
                  type="button"
                  role="option"
                  aria-selected={active}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    insertMention(opt.handle);
                  }}
                  onMouseEnter={() => setSelectedIndex(idx)}
                  className={[
                    "w-full flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors cursor-pointer",
                    active
                      ? "bg-[var(--accent-primary)]/15 text-[var(--text-primary)]"
                      : "text-[var(--text-primary)] hover:bg-[var(--bg-elevated)]",
                  ].join(" ")}
                >
                  <span
                    style={{ backgroundColor: opt.color }}
                    className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[9px] font-bold text-white"
                  >
                    {opt.initials}
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <span className="text-xs font-mono font-semibold text-[var(--accent-primary)]">
                        {opt.handle}
                      </span>
                      <span className="truncate text-xs font-medium text-[var(--text-primary)]">
                        {opt.label}
                      </span>
                    </div>
                    <p className="truncate text-[10px] text-[var(--text-muted)]">
                      {opt.description}
                    </p>
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Pending attachments preview */}
      {attachments.length > 0 && (
        <div className="mb-2 flex flex-wrap gap-1.5">
          {attachments.map((att) => (
            <span
              key={att.id}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2 py-1 text-[11px] text-[var(--text-primary)]"
            >
              {att.isImage ? (
                <ImageIcon className="h-3.5 w-3.5 text-[var(--accent-primary)]" />
              ) : (
                <Paperclip className="h-3.5 w-3.5 text-[var(--text-muted)]" />
              )}
              <span className="max-w-[160px] truncate">{att.name}</span>
              <button
                type="button"
                onClick={() => removeAttachment(att.id)}
                aria-label={`Hapus lampiran ${att.name}`}
                className="text-[var(--text-muted)] hover:text-[var(--status-danger)] cursor-pointer"
              >
                <X className="h-3 w-3" />
              </button>
            </span>
          ))}
        </div>
      )}

      {/* Input row */}
      <div className="flex items-end gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-2 focus-within:border-[var(--accent-primary)] transition-colors">
        <input
          ref={fileInputRef}
          type="file"
          multiple
          onChange={handleFilePick}
          className="hidden"
          aria-hidden="true"
        />

        <Tooltip content="Lampirkan file atau gambar" side="top">
          <Button
            variant="ghost"
            size="icon"
            onClick={() => fileInputRef.current?.click()}
            disabled={disabled}
            aria-label="Lampirkan file atau gambar"
            className="h-8 w-8 shrink-0"
          >
            <Paperclip className="h-4 w-4" />
          </Button>
        </Tooltip>

        <textarea
          ref={textareaRef}
          rows={1}
          value={text}
          disabled={disabled}
          onChange={(e) => {
            const val = e.target.value;
            setText(val);
            updateMentionState(val, e.target.selectionStart ?? val.length);
          }}
          onClick={(e) => {
            const target = e.currentTarget;
            updateMentionState(
              target.value,
              target.selectionStart ?? target.value.length,
            );
          }}
          onKeyDown={handleKeyDown}
          placeholder="Ketik pesan... gunakan @ untuk menyebut agent (@all, @lead, @coder)"
          style={{ maxHeight: `${MAX_COMPOSER_HEIGHT}px` }}
          className="min-h-[32px] flex-1 resize-none bg-transparent py-1 text-[13px] leading-relaxed text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none overflow-y-hidden"
        />

        <Button
          variant="primary"
          size="sm"
          onClick={handleSubmit}
          disabled={disabled || (!text.trim() && attachments.length === 0)}
          aria-label="Kirim pesan"
          className="h-8 shrink-0 px-3"
        >
          <Send className="h-3.5 w-3.5" />
          <span>Kirim</span>
        </Button>
      </div>
    </div>
  );
};
