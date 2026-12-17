import React, { useMemo, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import {
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  FileCode2,
  FileText,
} from "lucide-react";

const LONG_CODE_LINE_THRESHOLD = 6;
const LONG_TEXT_LINE_THRESHOLD = 10;

function safeHttpUrl(url: string): string {
  const trimmed = url.trim();
  if (/^https?:\/\//i.test(trimmed)) {
    return trimmed;
  }
  return "";
}

function extractTextFromChildren(node: React.ReactNode): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(extractTextFromChildren).join("");
  if (React.isValidElement<{ children?: React.ReactNode }>(node)) {
    return extractTextFromChildren(node.props.children);
  }
  return "";
}

function detectFilenameFromLine(line: string): string | undefined {
  const cleaned = line
    .replace(/^#+\s*/, "")
    .replace(/^(?:file|berkas|path)\s*:\s*/i, "")
    .replace(/^[*_`"'•\-\d.\s]+/, "")
    .replace(/[*_`":\s]+$/, "")
    .trim();
  if (!cleaned || cleaned.length > 100 || /\s{2,}/.test(cleaned)) return undefined;
  const match = /([a-zA-Z0-9_./\\-]+\.[a-zA-Z0-9]{1,10})$/.exec(cleaned);
  return match?.[1];
}

function detectFilenameFromCodeComment(code: string): string | undefined {
  const firstLine = code.split(/\r?\n/, 1)[0]?.trim() ?? "";
  const commentMatch =
    /^(?:\/\/|#|\/\*|<!--)\s*(?:file\s*:\s*)?([a-zA-Z0-9_./\\-]+\.[a-zA-Z0-9]{1,10})\s*(?:\*\/|-->)?$/.exec(
      firstLine,
    );
  return commentMatch?.[1];
}

interface FenceMetadata {
  language?: string;
  filename?: string;
}

function extractFenceMetadata(markdown: string): FenceMetadata[] {
  const lines = markdown.split(/\r?\n/);
  const result: FenceMetadata[] = [];
  let inFence = false;
  let fenceChar = "";

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";
    const trimmed = line.trim();
    const fenceMatch = /^(`{3,}|~{3,})(.*)$/.exec(trimmed);
    if (fenceMatch) {
      const marker = fenceMatch[1] ?? "```";
      if (!inFence) {
        inFence = true;
        fenceChar = marker[0] ?? "`";
        const info = (fenceMatch[2] ?? "").trim();
        let language: string | undefined;
        let filename: string | undefined;

        const titleMatch = /(?:title|file|filename)=["']?([^"'\s]+)["']?/i.exec(info);
        if (titleMatch?.[1]) filename = titleMatch[1];

        const firstToken = info.split(/\s+/)[0] ?? "";
        if (firstToken.includes(":")) {
          const [lang, file] = firstToken.split(":", 2);
          if (lang) language = lang.toUpperCase();
          if (file && !filename) filename = file;
        } else if (firstToken) {
          language = firstToken.toUpperCase();
        }

        if (!filename) {
          for (let j = i - 1; j >= Math.max(0, i - 2); j--) {
            const prev = lines[j]?.trim() ?? "";
            if (!prev) continue;
            const found = detectFilenameFromLine(prev);
            if (found) {
              filename = found;
              break;
            }
          }
        }

        result.push({ language, filename });
      } else if (marker[0] === fenceChar) {
        inFence = false;
        fenceChar = "";
      }
    }
  }
  return result;
}

const CollapsibleCodeCard: React.FC<{
  code: string;
  language?: string;
  filename?: string;
}> = ({ code, language, filename }) => {
  const [expanded, setExpanded] = useState(false);
  const [copied, setCopied] = useState(false);

  const normalized = code.replace(/\n$/, "");
  const lineCount = normalized ? normalized.split(/\r?\n/).length : 0;
  const resolvedTitle =
    filename ||
    detectFilenameFromCodeComment(normalized) ||
    (language ? `Cuplikan Kode · ${language}` : "Cuplikan Kode");

  const handleCopy = (e: React.MouseEvent) => {
    e.stopPropagation();
    void navigator.clipboard?.writeText(normalized).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    });
  };

  if (lineCount <= LONG_CODE_LINE_THRESHOLD) {
    return (
      <div className="chat-md-short-code-wrap">
        <button
          type="button"
          onClick={handleCopy}
          title="Salin kode"
          className="chat-md-copy-mini"
        >
          {copied ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
          <span>{copied ? "Tersalin" : "Salin"}</span>
        </button>
        <pre className="chat-md-pre">
          <code>{normalized}</code>
        </pre>
      </div>
    );
  }

  return (
    <div className="chat-code-card">
      <div
        role="button"
        tabIndex={0}
        aria-expanded={expanded}
        onClick={() => setExpanded((v) => !v)}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            setExpanded((v) => !v);
          }
        }}
        className="chat-code-card-header"
      >
        <div className="chat-code-card-title">
          {expanded ? (
            <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
          ) : (
            <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
          )}
          <FileCode2 className="h-3.5 w-3.5 shrink-0 text-[var(--accent-primary)]" />
          <span className="truncate font-mono font-semibold text-[var(--text-primary)]">
            {resolvedTitle}
          </span>
          <span className="shrink-0 rounded-full bg-[var(--bg-elevated)] px-2 py-0.5 text-[11px] font-mono tabular-nums text-[var(--text-muted)]">
            {lineCount} baris
          </span>
        </div>

        <div className="chat-code-card-actions">
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setExpanded((v) => !v);
            }}
            className="chat-code-btn"
          >
            {expanded ? "Tutup" : "Lihat"}
          </button>
          <button
            type="button"
            onClick={handleCopy}
            className="chat-code-btn"
          >
            {copied ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
            <span>{copied ? "Tersalin" : "Salin"}</span>
          </button>
        </div>
      </div>

      {expanded && (
        <div className="chat-code-card-body">
          <pre className="m-0 font-mono text-[12px] leading-relaxed text-[var(--terminal-text)] whitespace-pre">
            <code>{normalized}</code>
          </pre>
        </div>
      )}
    </div>
  );
};

const CollapsibleTextCard: React.FC<{
  text: string;
  children: React.ReactNode;
}> = ({ text, children }) => {
  const [expanded, setExpanded] = useState(false);
  const lines = text.split(/\r?\n/).filter((l) => l.trim().length > 0);
  const firstLine = (lines[0] ?? "Detail teks").trim().slice(0, 90);
  const lineCount = text.split(/\r?\n/).length;

  return (
    <div className="chat-code-card">
      <button
        type="button"
        aria-expanded={expanded}
        onClick={() => setExpanded((v) => !v)}
        className="chat-code-card-header w-full text-left"
      >
        <div className="chat-code-card-title">
          {expanded ? (
            <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
          ) : (
            <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
          )}
          <FileText className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
          <span className="truncate text-[12.5px] font-medium text-[var(--text-primary)]">
            {firstLine}
          </span>
          <span className="shrink-0 rounded-full bg-[var(--bg-elevated)] px-2 py-0.5 text-[11px] font-mono tabular-nums text-[var(--text-muted)]">
            {lineCount} baris
          </span>
        </div>
        <span className="chat-code-btn shrink-0">
          {expanded ? "Tutup" : "Tampilkan detail"}
        </span>
      </button>

      {expanded && (
        <div className="chat-text-card-body">
          {children}
        </div>
      )}
    </div>
  );
};

export interface MarkdownMessageProps {
  content: string;
}

export const MarkdownMessage: React.FC<MarkdownMessageProps> = ({ content }) => {
  const fenceMeta = useMemo(() => extractFenceMetadata(content), [content]);
  let fenceCursor = 0;

  return (
    <div className="chat-markdown min-w-0 max-w-full [overflow-wrap:anywhere] text-[13px] leading-relaxed text-[var(--text-primary)]">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        urlTransform={safeHttpUrl}
        components={{
          a({ href, children }) {
            const safeHref = href ? safeHttpUrl(href) : "";
            if (!safeHref) {
              return <span className="underline decoration-dotted">{children}</span>;
            }
            return (
              <a
                href={safeHref}
                target="_blank"
                rel="noopener noreferrer"
                className="text-[var(--accent-primary)] underline underline-offset-2 hover:opacity-85"
              >
                {children}
              </a>
            );
          },
          pre({ children }) {
            const meta = fenceMeta[fenceCursor];
            fenceCursor += 1;

            let codeText = "";
            let langFromClass: string | undefined;
            if (React.isValidElement<{ className?: string; children?: React.ReactNode }>(children)) {
              codeText = extractTextFromChildren(children.props.children);
              const cls = children.props.className ?? "";
              const m = /language-([^\s:]+)(?::([^\s]+))?/.exec(cls);
              if (m?.[1]) langFromClass = m[1].toUpperCase();
              const fileFromClass = m?.[2];
              return (
                <CollapsibleCodeCard
                  code={codeText}
                  language={meta?.language ?? langFromClass}
                  filename={meta?.filename ?? fileFromClass}
                />
              );
            }
            codeText = extractTextFromChildren(children);
            return (
              <CollapsibleCodeCard
                code={codeText}
                language={meta?.language}
                filename={meta?.filename}
              />
            );
          },
          p({ children }) {
            const raw = extractTextFromChildren(children);
            const lineCount = raw.split(/\r?\n/).length;
            if (lineCount > LONG_TEXT_LINE_THRESHOLD) {
              return (
                <CollapsibleTextCard text={raw}>
                  <p className="whitespace-pre-wrap">{children}</p>
                </CollapsibleTextCard>
              );
            }
            return <p>{children}</p>;
          },
          blockquote({ children }) {
            const raw = extractTextFromChildren(children);
            const lineCount = raw.split(/\r?\n/).length;
            if (lineCount > LONG_TEXT_LINE_THRESHOLD) {
              return (
                <CollapsibleTextCard text={raw}>
                  <blockquote>{children}</blockquote>
                </CollapsibleTextCard>
              );
            }
            return <blockquote>{children}</blockquote>;
          },
          code({ className, children, ...props }) {
            const isBlock = Boolean(className?.includes("language-"));
            if (isBlock) {
              return (
                <code className={className} {...props}>
                  {children}
                </code>
              );
            }
            return (
              <code className="chat-md-inline-code" {...props}>
                {children}
              </code>
            );
          },
          table({ children }) {
            return (
              <div className="chat-md-table-wrap">
                <table>{children}</table>
              </div>
            );
          },
        }}
      >
        {content}
      </ReactMarkdown>
    </div>
  );
};
