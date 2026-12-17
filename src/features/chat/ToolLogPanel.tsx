import React, { useState } from 'react';
import { PanelRightClose, Wrench } from 'lucide-react';
import type { AgentActivityLog, AgentProfileConfig, ChatMessage } from '../../../shared/protocol';
import { CORE_AGENTS, CORE_AGENT_MAP } from './constants';
import { FileDiffCard, parseToolLogMessage, TerminalExecutionCard } from './MessageStream';

export function ToolLogPanel({ messages, agentProfiles, activities, width, onHide, onTerminalDecision }: {
  messages: ChatMessage[];
  agentProfiles: Record<string, AgentProfileConfig>;
  activities: AgentActivityLog[];
  width: number;
  onHide: () => void;
  onTerminalDecision: (id: string, decision: 'approve' | 'reject') => void;
}) {
  const [filter, setFilter] = useState('all');
  const entries = messages.filter(m => m.senderType !== 'user' && (m.toolLog || m.terminalExecution || m.fileDiffs?.length || parseToolLogMessage(m.content) || (m.senderType === 'system' && !m.fatal)));
  const active = entries.filter(m => m.toolLog?.status === 'running' || m.terminalExecution?.status === 'running').length;
  const filtered = entries.filter(m => filter === 'all' || agentProfiles[m.agentId ?? '']?.role === filter || m.agentId === filter);
  return <aside aria-label="Log Tool" style={{ '--tool-panel-width': `${width}px` } as React.CSSProperties} className="tool-log-panel flex h-full min-h-0 shrink-0 flex-col border-l border-[var(--border-subtle)] bg-[var(--bg-surface)]">
    <header className="flex h-14 shrink-0 items-center gap-2 border-b border-[var(--border-subtle)] px-3">
      <Wrench className="h-4 w-4 text-[var(--text-muted)]" />
      <h2 className="flex-1 text-sm font-semibold">Log Tool <span className="ml-1 text-xs text-[var(--text-muted)]">{entries.length}</span></h2>
      {active > 0 && <span role="status" className="text-[11px] text-[var(--status-success)]">● {active} aktif</span>}
      <button type="button" onClick={onHide} aria-label="Sembunyikan Log Tool" className="rounded p-2 hover:bg-[var(--bg-elevated)]"><PanelRightClose className="h-4 w-4" /></button>
    </header>
    <div aria-label="Filter agent" className="flex shrink-0 flex-wrap gap-1 border-b border-[var(--border-subtle)] p-2">
      <button type="button" aria-pressed={filter === 'all'} onClick={() => setFilter('all')} className={`rounded-md px-2 py-1 text-[11px] ${filter === 'all' ? 'bg-[var(--bg-elevated)] font-bold' : 'text-[var(--text-muted)]'}`}>Semua</button>
      {CORE_AGENTS.map(agent => {
        const profile = Object.values(agentProfiles).find(p => p.role === agent.role);
        const running = activities.some(a => a.agentId === (profile?.id ?? agent.id) && a.status !== 'idle');
        return <button key={agent.id} type="button" aria-pressed={filter === agent.role} onClick={() => setFilter(agent.role)} style={{ color: profile?.accentColor ?? agent.colorVar }} className={`flex items-center gap-1 rounded-md px-2 py-1 text-[11px] ${filter === agent.role ? 'bg-[var(--bg-elevated)] font-bold' : ''}`}>
          <span aria-label={running ? 'berjalan' : undefined} className={`h-1.5 w-1.5 rounded-full bg-current ${running ? 'animate-pulse' : 'opacity-40'}`} />{profile?.displayName ?? agent.displayName}
        </button>;
      })}
    </div>
    <div className="min-h-0 flex-1 space-y-2 overflow-y-auto overscroll-contain p-3">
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
  </aside>;
}
