import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ArrowDown, PanelRightClose, Wrench } from 'lucide-react';
import type { AgentActivityLog, AgentProfileConfig, ChatMessage } from '../../../shared/protocol';
import { CORE_AGENTS, CORE_AGENT_MAP } from './constants';
import { FileDiffCard, parseToolLogMessage, TerminalExecutionCard } from './MessageStream';

export function ToolLogPanel({ groupId, messages, agentProfiles, activities, width, onHide, onTerminalDecision }: {
  groupId: string | undefined;
  messages: ChatMessage[];
  agentProfiles: Record<string, AgentProfileConfig>;
  activities: AgentActivityLog[];
  width: number;
  onHide: () => void;
  onTerminalDecision: (id: string, decision: 'approve' | 'reject') => void;
}) {
  const [filter, setFilter] = useState('all');
  const [isPinnedToBottom, setIsPinnedToBottom] = useState(true);
  const [unreadLogCount, setUnreadLogCount] = useState(0);
  const scrollRef = useRef<HTMLDivElement>(null);
  const pinnedRef = useRef(true);
  const smoothScrollRef = useRef(false);
  const scrollFrameRef = useRef<number | null>(null);
  const previousRef = useRef<{
    groupId: string | undefined;
    filter: string;
    ids: Set<string>;
    revision: string;
  } | null>(null);
  const entries = useMemo(() => messages.filter(m => m.senderType !== 'user' && (m.toolLog || m.terminalExecution || m.fileDiffs?.length || parseToolLogMessage(m.content) || (m.senderType === 'system' && !m.fatal))), [messages]);
  const active = entries.filter(m => m.toolLog?.status === 'running' || m.terminalExecution?.status === 'running').length;
  const filtered = useMemo(() => entries.filter(m => filter === 'all' || agentProfiles[m.agentId ?? '']?.role === filter || m.agentId === filter), [entries, filter, agentProfiles]);

  useLayoutEffect(() => {
    const previous = previousRef.current;
    const last = filtered[filtered.length - 1];
    // Perubahan tampilan detail tidak termasuk pemicu auto-scroll.
    const revision = JSON.stringify([
      filtered.map(m => [m.id, m.toolLog?.status, m.terminalExecution?.status, parseToolLogMessage(m.content)?.status]),
      last?.content, last?.toolLog, last?.terminalExecution, last?.fileDiffs,
    ]);
    previousRef.current = { groupId, filter, ids: new Set(filtered.map(m => m.id)), revision };

    if (!previous || previous.groupId !== groupId || previous.filter !== filter) {
      if (scrollFrameRef.current !== null) cancelAnimationFrame(scrollFrameRef.current);
      scrollFrameRef.current = null;
      smoothScrollRef.current = false;
      pinnedRef.current = true;
      setIsPinnedToBottom(true);
      setUnreadLogCount(0);
      if (scrollRef.current) scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
      return;
    }

    if (!pinnedRef.current) {
      const added = filtered.filter(m => !previous.ids.has(m.id)).length;
      if (added > 0) setUnreadLogCount(count => count + added);
    }

    if (previous.revision === revision || !pinnedRef.current) return;
    if (scrollFrameRef.current !== null) cancelAnimationFrame(scrollFrameRef.current);
    scrollFrameRef.current = requestAnimationFrame(() => {
      scrollFrameRef.current = null;
      // Periksa kembali karena pengguna bisa menggulir sebelum frame dijalankan.
      if (pinnedRef.current && scrollRef.current) scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    });
  }, [filtered, filter, groupId]);

  useEffect(() => () => {
    if (scrollFrameRef.current !== null) cancelAnimationFrame(scrollFrameRef.current);
  }, []);

  const handleScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    const pinned = el.scrollHeight - el.scrollTop - el.clientHeight <= 60;
    // Event antara selama animasi tombol tidak dianggap sebagai gulir manual.
    if (smoothScrollRef.current && !pinned) return;
    smoothScrollRef.current = false;
    pinnedRef.current = pinned;
    setIsPinnedToBottom(pinned);
    if (pinned) setUnreadLogCount(0);
  };

  const interruptSmoothScroll = () => { smoothScrollRef.current = false; };
  const scrollToLatest = () => {
    const el = scrollRef.current;
    if (!el) return;
    pinnedRef.current = true;
    smoothScrollRef.current = true;
    setIsPinnedToBottom(true);
    setUnreadLogCount(0);
    el.scrollTo({ top: el.scrollHeight, behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' });
  };

  return <aside aria-label="Log Tool" style={{ '--tool-panel-width': `${width}px` } as React.CSSProperties} className="tool-log-panel flex h-full min-h-0 shrink-0 flex-col border-l border-[var(--border-subtle)] bg-[var(--bg-surface)]">
    <header className="tool-log-header">
      <div className="tool-log-heading">
        <span className="tool-log-icon"><Wrench aria-hidden="true" className="h-3.5 w-3.5" /></span>
        <h2>Log Tool</h2>
        <span className="tool-log-count" aria-label={`${entries.length} log`}>{entries.length}</span>
      </div>
      <div className="tool-log-header-actions">
        {active > 0 && <span role="status" aria-label={`${active} tool berjalan`} title={`${active} tool berjalan`} className="tool-log-running" />}
        <button type="button" onClick={onHide} aria-label="Sembunyikan Log Tool" title="Sembunyikan Log Tool" className="tool-log-close"><PanelRightClose aria-hidden="true" className="h-4 w-4" /></button>
      </div>
    </header>
    <div role="group" aria-label="Filter agent" className="tool-log-filters">
      <button type="button" aria-pressed={filter === 'all'} onClick={() => setFilter('all')} className="tool-log-filter">Semua</button>
      {CORE_AGENTS.map(agent => {
        const profile = Object.values(agentProfiles).find(p => p.role === agent.role);
        const running = activities.some(a => a.agentId === (profile?.id ?? agent.id) && a.status !== 'idle');
        return <button key={agent.id} type="button" aria-pressed={filter === agent.role} onClick={() => setFilter(agent.role)} style={{ '--agent-accent': profile?.accentColor ?? agent.colorVar } as React.CSSProperties} title={`${profile?.displayName ?? agent.displayName}${running ? ' · berjalan' : ''}`} className="tool-log-filter">
          <span aria-hidden="true" className="tool-log-filter-dot" />{agent.handle}
        </button>;
      })}
    </div>
    <div className="tool-log-body">
      <div
        ref={scrollRef}
        onScroll={handleScroll}
        onScrollEnd={() => { interruptSmoothScroll(); handleScroll(); }}
        onWheel={interruptSmoothScroll}
        onTouchStart={interruptSmoothScroll}
        onPointerDown={interruptSmoothScroll}
        onKeyDown={interruptSmoothScroll}
        tabIndex={0}
        role="region"
        aria-label="Daftar log tool"
        className="tool-log-list"
      >
        {filtered.length === 0 && <p className="px-3 py-12 text-center text-xs leading-relaxed text-[var(--text-muted)]">Belum ada aktivitas tool{filter !== 'all' ? ' untuk agent ini' : ''}.<br />Hasil tool dan auto-compact akan muncul di sini.</p>}
        {filtered.map(message => {
          const profile = agentProfiles[message.agentId ?? ''];
          const core = CORE_AGENT_MAP[message.agentId ?? ''];
          const log = message.toolLog;
          const legacy = parseToolLogMessage(message.content);
          const status = log?.status ?? message.terminalExecution?.status ?? legacy?.status ?? 'info';
          const label = log?.tool ?? (message.terminalExecution ? 'run_terminal' : message.fileDiffs ? 'file_diff' : legacy?.toolName ?? 'info');
          const color = profile?.accentColor ?? core?.colorVar ?? 'var(--text-muted)';
          return <details key={message.id} open={status === 'running' || status === 'waiting_approval'} className="min-w-0 overflow-hidden rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)]">
            <summary className="cursor-pointer px-3 py-2 text-xs focus-visible:outline-2 focus-visible:outline-[var(--accent-primary)]">
              <span style={{ color }} className="font-semibold">{profile?.displayName ?? core?.displayName ?? message.agentId ?? 'Sistem'}</span>
              <span className="ml-2 font-mono">{label}</span>
              <span className={`ml-2 text-[10px] ${status === 'error' ? 'text-[var(--status-danger)]' : 'text-[var(--text-muted)]'}`}>{status}</span>
              {(log?.target ?? message.terminalExecution?.command ?? legacy?.target) && <span className="mt-1 block truncate font-mono text-[11px] text-[var(--text-muted)]">{log?.target ?? message.terminalExecution?.command ?? legacy?.target}</span>}
              <span className="mt-1 block text-[10px] tabular-nums text-[var(--text-muted)]">{new Date(message.createdAt).toLocaleTimeString('id-ID')} {log?.durationMs !== undefined ? `· ${(log.durationMs / 1000).toFixed(2)} dtk` : ''}</span>
            </summary>
            <div className="max-h-[260px] overflow-auto overscroll-contain border-t border-[var(--border-subtle)] p-2">
              {message.terminalExecution ? <TerminalExecutionCard exec={message.terminalExecution} onDecide={d => onTerminalDecision(message.terminalExecution!.id, d)} /> : message.fileDiffs?.length ? <FileDiffCard diffs={message.fileDiffs} /> : <pre className="whitespace-pre-wrap break-words font-mono text-[11px] leading-relaxed text-[var(--text-muted)] [overflow-wrap:anywhere]">{log?.errorCode ? `${log.errorCode}\n` : ''}{log?.detail ?? legacy?.detailText ?? message.content}</pre>}
            </div>
          </details>;
        })}
      </div>
      {!isPinnedToBottom && <button type="button" className="tool-log-latest" onClick={scrollToLatest}>
        <ArrowDown aria-hidden="true" className="h-3.5 w-3.5" />
        {unreadLogCount > 0 ? `Log baru (${unreadLogCount})` : 'Ke terbaru'}
      </button>}
    </div>
  </aside>;
}
