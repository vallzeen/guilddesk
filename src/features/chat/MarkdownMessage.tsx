import React from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";

function safeHttpUrl(url: string): string {
  const trimmed = url.trim();
  if (/^https?:\/\//i.test(trimmed)) {
    return trimmed;
  }
  return "";
}

export interface MarkdownMessageProps {
  content: string;
}

export const MarkdownMessage: React.FC<MarkdownMessageProps> = ({ content }) => {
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
            return (
              <pre className="chat-md-pre">
                {children}
              </pre>
            );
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
