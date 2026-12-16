import { useEffect, useMemo, useState } from "react";
import { Activity, CalendarDays, Coins, Download, Layers3, MessageSquareText, Sparkles } from "lucide-react";
import type { AgentProfileConfig, ChatGroup, ModelProviderConfig, UsageFilterParams, UsageLogRecord } from "../../../shared/protocol";
import { fetchAgents, fetchModels, fetchUsage } from "../../lib/engineApi";
import { readStored } from "./storage";

interface UsagePageProps {
  groups: ChatGroup[];
}

const dayMs = 24 * 60 * 60 * 1000;

function makeDefaultRange() {
  const end = new Date();
  const start = new Date(end.getTime() - 13 * dayMs);
  return { startDate: start.toISOString().slice(0, 10), endDate: end.toISOString().slice(0, 10) };
}

function compactNumber(value: number): string {
  return new Intl.NumberFormat("id-ID", { notation: value > 9999 ? "compact" : "standard", maximumFractionDigits: 1 }).format(value);
}

export function UsagePage({ groups }: UsagePageProps) {
  const [records, setRecords] = useState<UsageLogRecord[]>(() => readStored("guilddesk.usage", []));
  const [agents, setAgents] = useState<AgentProfileConfig[]>(() => readStored("guilddesk.agents", []));
  const [models, setModels] = useState<ModelProviderConfig[]>(() => readStored("guilddesk.models", []));
  const [range, setRange] = useState(makeDefaultRange);
  const [filters, setFilters] = useState<UsageFilterParams>({});

  useEffect(() => {
    let active = true;
    void Promise.all([
      fetchUsage({ startDate: range.startDate, endDate: range.endDate, ...filters }),
      fetchAgents(),
      fetchModels(),
    ]).then(([remoteUsage, remoteAgents, remoteModels]) => {
      if (!active) return;
      if (remoteUsage) setRecords(remoteUsage);
      if (remoteAgents) setAgents(remoteAgents);
      if (remoteModels) setModels(remoteModels);
    });
    return () => { active = false; };
  }, [range.startDate, range.endDate, filters.groupId, filters.agentId, filters.modelId]);

  const filtered = useMemo(() => records.filter((record) => {
    const date = record.createdAt.slice(0, 10);
    return date >= range.startDate && date <= range.endDate
      && (!filters.groupId || record.groupId === filters.groupId)
      && (!filters.agentId || record.agentId === filters.agentId)
      && (!filters.modelId || record.modelId === filters.modelId);
  }), [records, range, filters]);

  const totals = useMemo(() => filtered.reduce((summary, record) => ({
    prompt: summary.prompt + record.promptTokens,
    completion: summary.completion + record.completionTokens,
    reasoning: summary.reasoning + record.reasoningTokens,
    cost: summary.cost + record.estimatedCostIdr,
  }), { prompt: 0, completion: 0, reasoning: 0, cost: 0 }), [filtered]);

  const dailyUsage = useMemo(() => {
    const days = Math.max(1, Math.min(60, Math.round((new Date(`${range.endDate}T00:00:00`).getTime() - new Date(`${range.startDate}T00:00:00`).getTime()) / dayMs) + 1));
    const result = Array.from({ length: days }, (_, index) => {
      const date = new Date(new Date(`${range.startDate}T00:00:00`).getTime() + index * dayMs);
      return { date, label: date.toLocaleDateString("id-ID", { day: "numeric", month: "short" }), total: 0, prompt: 0, completion: 0 };
    });
    const byDate = new Map(result.map((item) => [item.date.toISOString().slice(0, 10), item]));
    filtered.forEach((record) => {
      const day = byDate.get(record.createdAt.slice(0, 10));
      if (day) {
        day.total += record.promptTokens + record.completionTokens + record.reasoningTokens;
        day.prompt += record.promptTokens;
        day.completion += record.completionTokens;
      }
    });
    return result;
  }, [filtered, range]);

  const agentUsage = useMemo(() => {
    const totalsByAgent = new Map<string, number>();
    filtered.forEach((record) => totalsByAgent.set(record.agentId, (totalsByAgent.get(record.agentId) ?? 0) + record.promptTokens + record.completionTokens + record.reasoningTokens));
    return [...totalsByAgent.entries()].map(([id, total]) => ({
      id,
      label: agents.find((agent) => agent.id === id)?.displayName ?? id,
      total,
      color: agents.find((agent) => agent.id === id)?.accentColor ?? "var(--accent-primary)",
    })).sort((a, b) => b.total - a.total).slice(0, 6);
  }, [filtered, agents]);

  const maxDaily = Math.max(1, ...dailyUsage.map((day) => day.total));
  const maxAgent = Math.max(1, ...agentUsage.map((item) => item.total));
  const chartWidth = 720;
  const chartHeight = 208;
  const linePoints = dailyUsage.map((day, index) => {
    const x = dailyUsage.length <= 1 ? chartWidth / 2 : 20 + index * ((chartWidth - 40) / (dailyUsage.length - 1));
    return `${x},${chartHeight - 14 - (day.total / maxDaily) * (chartHeight - 38)}`;
  }).join(" ");

  function exportCsv() {
    const headers = ["createdAt", "groupId", "agentId", "modelId", "promptTokens", "completionTokens", "reasoningTokens", "estimatedCostIdr"];
    const rows = filtered.map((record) => headers.map((header) => JSON.stringify(record[header as keyof UsageLogRecord] ?? "")).join(","));
    const blob = new Blob([[headers.join(","), ...rows].join("\r\n")], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = "guilddesk-usage.csv";
    anchor.click();
    URL.revokeObjectURL(url);
  }

  return (
    <div className="usage-page">
      <div className="usage-toolbar panel">
        <div className="date-range">
          <CalendarDays size={16} />
          <label><span>Dari</span><input aria-label="Tanggal mulai" type="date" value={range.startDate} max={range.endDate} onChange={(event) => setRange((current) => ({ ...current, startDate: event.target.value }))} /></label>
          <span className="date-separator">—</span>
          <label><span>Sampai</span><input aria-label="Tanggal akhir" type="date" value={range.endDate} min={range.startDate} onChange={(event) => setRange((current) => ({ ...current, endDate: event.target.value }))} /></label>
        </div>
        <div className="usage-filters">
          <select aria-label="Filter grup" value={filters.groupId ?? ""} onChange={(event) => setFilters((current) => ({ ...current, groupId: event.target.value || undefined }))}>
            <option value="">Semua grup</option>{groups.map((group) => <option value={group.id} key={group.id}>{group.name}</option>)}
          </select>
          <select aria-label="Filter agent" value={filters.agentId ?? ""} onChange={(event) => setFilters((current) => ({ ...current, agentId: event.target.value || undefined }))}>
            <option value="">Semua agent</option>{agents.map((agent) => <option value={agent.id} key={agent.id}>{agent.displayName}</option>)}
          </select>
          <select aria-label="Filter model" value={filters.modelId ?? ""} onChange={(event) => setFilters((current) => ({ ...current, modelId: event.target.value || undefined }))}>
            <option value="">Semua model</option>{models.map((model) => <option value={model.modelId} key={model.id}>{model.label} · {model.modelId}</option>)}
          </select>
        </div>
        <button className="button-secondary export-button" onClick={exportCsv}><Download size={15} /> Ekspor CSV</button>
      </div>

      <div className="usage-summary-grid">
        <SummaryCard icon={<Layers3 size={17} />} label="TOTAL TOKEN" value={compactNumber(totals.prompt + totals.completion + totals.reasoning)} detail={`${filtered.length} permintaan tercatat`} tone="blue" />
        <SummaryCard icon={<MessageSquareText size={17} />} label="PROMPT TOKENS" value={compactNumber(totals.prompt)} detail="Token input" tone="purple" />
        <SummaryCard icon={<Sparkles size={17} />} label="COMPLETION + REASONING" value={compactNumber(totals.completion + totals.reasoning)} detail={`${compactNumber(totals.completion)} completion · ${compactNumber(totals.reasoning)} reasoning`} tone="green" />
        <SummaryCard icon={<Coins size={17} />} label="ESTIMASI BIAYA" value={`Rp ${totals.cost.toLocaleString("id-ID")}`} detail="Akumulasi dari log lokal" tone="orange" />
      </div>

      <div className="usage-charts-grid">
        <section className="panel chart-panel daily-chart-panel">
          <div className="chart-heading"><div><div className="eyebrow">AKTIVITAS</div><h2>Penggunaan token</h2></div><div className="chart-legend"><span><i className="legend-total" />Total token</span></div></div>
          <div className="chart-summary"><strong>{compactNumber(totals.prompt + totals.completion + totals.reasoning)}</strong><span> token dalam periode ini</span></div>
          {filtered.length ? <div className="line-chart-wrap">
            <div className="chart-y-labels"><span>{compactNumber(maxDaily)}</span><span>{compactNumber(maxDaily / 2)}</span><span>0</span></div>
            <svg viewBox={`0 0 ${chartWidth} ${chartHeight}`} preserveAspectRatio="none" role="img" aria-label="Grafik penggunaan token per hari">
              <defs><linearGradient id="usage-fill" x1="0" x2="0" y1="0" y2="1"><stop offset="0%" stopColor="var(--accent-primary)" stopOpacity=".25" /><stop offset="100%" stopColor="var(--accent-primary)" stopOpacity="0" /></linearGradient></defs>
              <line x1="20" x2={chartWidth - 20} y1={chartHeight - 14} y2={chartHeight - 14} className="chart-gridline" />
              <line x1="20" x2={chartWidth - 20} y1={chartHeight / 2} y2={chartHeight / 2} className="chart-gridline" />
              <polygon points={`20,${chartHeight - 14} ${linePoints} ${chartWidth - 20},${chartHeight - 14}`} fill="url(#usage-fill)" />
              <polyline points={linePoints} fill="none" className="usage-line" />
              {dailyUsage.map((day, index) => {
                const x = dailyUsage.length <= 1 ? chartWidth / 2 : 20 + index * ((chartWidth - 40) / (dailyUsage.length - 1));
                const y = chartHeight - 14 - (day.total / maxDaily) * (chartHeight - 38);
                return <circle key={day.label + index} cx={x} cy={y} r={day.total ? 3.5 : 2.5} className="usage-point"><title>{day.label}: {day.total.toLocaleString("id-ID")} token</title></circle>;
              })}
            </svg>
            <div className="chart-x-labels">{dailyUsage.filter((_, index) => index === 0 || index === dailyUsage.length - 1 || index % Math.ceil(dailyUsage.length / 5) === 0).map((day, index) => <span key={index}>{day.label}</span>)}</div>
          </div> : <EmptyChart />}
        </section>
        <section className="panel chart-panel agent-chart-panel">
          <div className="chart-heading"><div><div className="eyebrow">DISTRIBUSI</div><h2>Penggunaan per agent</h2></div><span className="chart-period">Periode aktif</span></div>
          {agentUsage.length ? <div className="agent-bars">
            {agentUsage.map((item) => <div className="agent-bar-row" key={item.id}>
              <div className="agent-bar-label"><span>{item.label}</span><strong>{compactNumber(item.total)}</strong></div>
              <div className="agent-bar-track"><span style={{ width: `${Math.max(3, item.total / maxAgent * 100)}%`, "--bar-color": item.color } as React.CSSProperties} /></div>
            </div>)}
          </div> : <EmptyChart />}
        </section>
      </div>

      <section className="panel usage-table-panel">
        <div className="chart-heading"><div><div className="eyebrow">RIWAYAT</div><h2>Permintaan terbaru</h2></div><span className="record-count">{filtered.length} catatan</span></div>
        {filtered.length ? <div className="usage-table-scroll"><table><thead><tr><th>WAKTU</th><th>GRUP</th><th>AGENT</th><th>MODEL</th><th>PROMPT</th><th>COMPLETION</th><th>REASONING</th><th>BIAYA</th></tr></thead><tbody>
          {[...filtered].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 10).map((record) => <tr key={record.id}>
            <td>{new Date(record.createdAt).toLocaleString("id-ID", { dateStyle: "medium", timeStyle: "short" })}</td>
            <td>{groups.find(({ id }) => id === record.groupId)?.name ?? "—"}</td>
            <td>{agents.find(({ id }) => id === record.agentId)?.displayName ?? record.agentId}</td>
            <td>{models.find(({ modelId }) => modelId === record.modelId)?.label ?? record.modelId}</td>
            <td>{record.promptTokens.toLocaleString("id-ID")}</td><td>{record.completionTokens.toLocaleString("id-ID")}</td><td>{record.reasoningTokens.toLocaleString("id-ID")}</td><td>Rp {record.estimatedCostIdr.toLocaleString("id-ID")}</td>
          </tr>)}
        </tbody></table></div> : <div className="table-empty"><Activity size={19} /><span>Belum ada log usage untuk filter dan rentang tanggal ini.</span><small>Log akan muncul setelah engine mencatat permintaan model.</small></div>}
      </section>
      <p className="usage-footnote">Data penggunaan ditampilkan dari log lokal engine. Estimasi biaya bergantung pada konfigurasi provider.</p>
    </div>
  );
}

function SummaryCard({ icon, label, value, detail, tone }: { icon: React.ReactNode; label: string; value: string; detail: string; tone: string }) {
  return <article className="panel summary-card"><div className={`summary-icon ${tone}`}>{icon}</div><span className="summary-label">{label}</span><strong className="summary-value">{value}</strong><small>{detail}</small></article>;
}

function EmptyChart() {
  return <div className="chart-empty"><Activity size={19} /><span>Belum ada data pada periode ini</span><small>Grafik akan terisi setelah ada permintaan model.</small></div>;
}
