import { useEffect, useMemo, useState } from "react";
import { Bot, Check, ChevronDown, Plus, Upload, UserRound } from "lucide-react";
import type { AgentProfileConfig, CoreAgentRole, ModelProviderConfig, ReasoningLevel } from "../../../shared/protocol";
import { fetchAgents, fetchModels, upsertAgent } from "../../lib/engineApi";
import { createId, readStored, writeStored } from "./storage";

const coreAgents: { role: CoreAgentRole; handle: `@${string}`; name: string; color: string; summary: string }[] = [
  { role: "lead", handle: "@lead", name: "Lead", color: "var(--agent-lead)", summary: "Orkestrasi & koordinasi" },
  { role: "product", handle: "@product", name: "Product", color: "var(--agent-product)", summary: "Persyaratan & strategi produk" },
  { role: "research", handle: "@research", name: "Research", color: "var(--agent-research)", summary: "Riset & pengumpulan konteks" },
  { role: "frontend", handle: "@frontend", name: "Frontend", color: "var(--agent-frontend)", summary: "Antarmuka & pengalaman pengguna" },
  { role: "coder", handle: "@coder", name: "Coder", color: "var(--agent-coder)", summary: "Implementasi & rekayasa perangkat lunak" },
  { role: "security", handle: "@security", name: "Security", color: "var(--agent-security)", summary: "Analisis risiko & keamanan" },
  { role: "reviewer", handle: "@reviewer", name: "Reviewer", color: "var(--agent-reviewer)", summary: "Review kode & kualitas" },
];

function makeDefaultAgents(): AgentProfileConfig[] {
  return coreAgents.map((agent) => ({
    id: agent.role,
    role: agent.role,
    handle: agent.handle,
    displayName: agent.name,
    accentColor: agent.color,
    systemPrompt: "",
    modelConfigId: "",
    reasoningLevel: "medium",
    enabled: true,
  }));
}

export function AgentsPage() {
  const [agents, setAgents] = useState<AgentProfileConfig[]>(() => readStored("guilddesk.agents", makeDefaultAgents()));
  const [models, setModels] = useState<ModelProviderConfig[]>(() => readStored("guilddesk.models", []));
  const [editing, setEditing] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    let active = true;
    void Promise.all([fetchAgents(), fetchModels()]).then(([remoteAgents, remoteModels]) => {
      if (!active) return;
      if (remoteAgents && remoteAgents.length > 0) setAgents(remoteAgents);
      if (remoteModels && remoteModels.length > 0) setModels(remoteModels);
    });
    return () => { active = false; };
  }, []);

  useEffect(() => writeStored("guilddesk.agents", agents), [agents]);

  const sortedAgents = useMemo(() => [
    ...coreAgents.map(({ role }) => agents.find((agent) => agent.role === role)).filter((agent): agent is AgentProfileConfig => Boolean(agent)),
    ...agents.filter((agent) => agent.role === "custom"),
  ], [agents]);

  function updateAgent(id: string, patch: Partial<AgentProfileConfig>) {
    setAgents((current) => {
      const next = current.map((agent) => agent.id === id ? { ...agent, ...patch } : agent);
      const updated = next.find((agent) => agent.id === id);
      if (updated) void upsertAgent(updated);
      return next;
    });
    setSaved(false);
  }

  function addCustomAgent() {
    const id = createId("custom-agent");
    const custom: AgentProfileConfig = {
      id,
      role: "custom",
      handle: `@custom-${agents.filter((agent) => agent.role === "custom").length + 1}`,
      displayName: "Agent Kustom",
      accentColor: "var(--accent-primary)",
      systemPrompt: "",
      modelConfigId: "",
      reasoningLevel: "medium",
      enabled: true,
    };
    setAgents((current) => [...current, custom]);
    void upsertAgent(custom);
    setEditing(id);
  }

  return (
    <div className="agents-page">
      <div className="management-toolbar">
        <div className="toolbar-copy"><span className="toolbar-icon"><Bot size={17} /></span><span>{sortedAgents.length} agent terkonfigurasi <i /> {sortedAgents.filter((agent) => agent.enabled).length} aktif</span></div>
        <button className="button-primary" onClick={addCustomAgent}><Plus size={16} /> Tambah agent</button>
      </div>
      {models.length === 0 && <div className="inline-notice"><span>i</span> Tambahkan konfigurasi model terlebih dahulu agar dapat menghubungkannya ke agent.</div>}
      <div className="agents-grid">
        {sortedAgents.map((agent) => {
          const core = coreAgents.find(({ role }) => role === agent.role);
          const selectedModel = models.find(({ id }) => id === agent.modelConfigId);
          const allowedLevels = selectedModel?.supportedReasoning ?? ["off", "low", "medium", "high"];
          const avatarInputId = `avatar-${agent.id}`;
          return (
            <article className={`agent-card ${agent.enabled ? "" : "agent-disabled"}`} key={agent.id}>
              <div className="agent-card-top">
                <div className="agent-avatar-wrap">
                  {agent.avatarUrl
                    ? <img className="agent-avatar" src={agent.avatarUrl} alt={`${agent.displayName} avatar`} />
                    : <span className="agent-avatar agent-avatar-fallback" style={{ "--agent-color": agent.accentColor } as React.CSSProperties}>{agent.displayName.trim().slice(0, 1).toUpperCase() || <UserRound size={19} />}</span>}
                  <label htmlFor={avatarInputId} className="avatar-upload" title="Unggah avatar"><Upload size={12} /></label>
                  <input id={avatarInputId} type="file" accept="image/*" className="visually-hidden" onChange={(event) => {
                    const file = event.currentTarget.files?.[0];
                    if (!file) return;
                    const reader = new FileReader();
                    reader.onload = () => {
                      if (typeof reader.result === "string") updateAgent(agent.id, { avatarUrl: reader.result });
                    };
                    reader.onerror = () => console.error("Unable to read agent avatar", reader.error);
                    reader.readAsDataURL(file);
                  }} />
                </div>
                <div className="agent-title" style={{ "--agent-color": agent.accentColor } as React.CSSProperties}>
                  <div className="agent-handle">{agent.handle}</div>
                  <h3>{agent.displayName}</h3>
                  <p>{core?.summary ?? "Agent dengan instruksi kustom"}</p>
                </div>
                <label className="switch agent-switch" title={agent.enabled ? "Nonaktifkan agent" : "Aktifkan agent"}>
                  <input type="checkbox" checked={agent.enabled} onChange={(event) => updateAgent(agent.id, { enabled: event.target.checked })} />
                  <span className="switch-track" />
                </label>
              </div>
              <div className="agent-fields">
                <label className="form-field">
                  <span>Nama tampilan</span>
                  <input value={agent.displayName} onChange={(event) => updateAgent(agent.id, { displayName: event.target.value })} />
                </label>
                <label className="form-field">
                  <span>Model</span>
                  <span className="select-wrap"><select value={agent.modelConfigId} onChange={(event) => {
                    const model = models.find(({ id }) => id === event.target.value);
                    updateAgent(agent.id, { modelConfigId: event.target.value, reasoningLevel: model?.supportedReasoning.includes(agent.reasoningLevel) ? agent.reasoningLevel : (model?.supportedReasoning[0] ?? "off") });
                  }}>
                    <option value="">Pilih model</option>
                    {models.map((model) => <option value={model.id} key={model.id}>{model.label} · {model.modelId}</option>)}
                  </select><ChevronDown size={14} /></span>
                </label>
                <label className="form-field">
                  <span>Reasoning level</span>
                  <span className="select-wrap"><select value={agent.reasoningLevel} onChange={(event) => updateAgent(agent.id, { reasoningLevel: event.target.value as ReasoningLevel })}>
                    {selectedModel && allowedLevels.length === 0 && <option value={agent.reasoningLevel}>Tidak didukung</option>}
                    {(["off", "low", "medium", "high"] as ReasoningLevel[]).filter((level) => allowedLevels.includes(level)).map((level) => <option value={level} key={level}>{level[0].toUpperCase() + level.slice(1)}</option>)}
                  </select><ChevronDown size={14} /></span>
                </label>
                <button className={`instructions-toggle ${editing === agent.id ? "is-open" : ""}`} onClick={() => setEditing((current) => current === agent.id ? null : agent.id)}>
                  <span>Custom System Instructions</span><ChevronDown size={15} />
                </button>
                {editing === agent.id && <label className="form-field prompt-field">
                  <textarea rows={4} value={agent.systemPrompt} placeholder="Tambahkan instruksi khusus untuk agent ini..." onChange={(event) => updateAgent(agent.id, { systemPrompt: event.target.value })} />
                  <small>Instruksi ini ditambahkan ke system prompt agent.</small>
                </label>}
              </div>
            </article>
          );
        })}
      </div>
      <div className="save-status"><span className="heading-dot" /> {saved ? "Konfigurasi agent tersimpan" : "Perubahan tersimpan otomatis"}<button className="text-button" onClick={() => setSaved(true)}><Check size={14} /> Selesai</button></div>
    </div>
  );
}
