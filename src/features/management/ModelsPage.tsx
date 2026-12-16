import { useEffect, useState } from "react";
import { Activity, Check, CircleAlert, Eye, EyeOff, KeyRound, Plus, RotateCw, Trash2, X } from "lucide-react";
import type { ClientWsEvent, EngineWsEvent, ModelProviderConfig, ReasoningLevel } from "../../../shared/protocol";
import { deleteModel, ENGINE_WS_URL, fetchModels, upsertModel } from "../../lib/engineApi";
import { createId, readStored, writeStored } from "./storage";

const levels: ReasoningLevel[] = ["off", "low", "medium", "high"];
const emptyModel = (): ModelProviderConfig => ({
  id: createId("model"),
  label: "",
  baseUrl: "",
  apiKey: "",
  modelId: "",
  supportedReasoning: ["low", "medium", "high"],
  contextWindow: 128000,
  rateLimitRpm: 60,
  tokenLimitTpm: 100000,
  lastTestStatus: "untested",
});

function testModel(config: ModelProviderConfig, endpoint: string, onResult: (result: { ok: boolean; latencyMs: number; error?: string }) => void): () => void {
  let settled = false;
  const started = performance.now();
  let socket: WebSocket;
  const finish = (result: { ok: boolean; latencyMs: number; error?: string }) => {
    if (settled) return;
    settled = true;
    window.clearTimeout(timeout);
    onResult(result);
    socket.close();
  };
  const timeout = window.setTimeout(() => finish({ ok: false, latencyMs: Math.round(performance.now() - started), error: "Waktu uji habis. Periksa koneksi engine lokal." }), 10000);

  try {
    socket = new WebSocket(endpoint);
    socket.addEventListener("open", () => {
      const event: ClientWsEvent = { type: "model:test", config };
      socket.send(JSON.stringify(event));
    });
    socket.addEventListener("message", (message) => {
      try {
        const event = JSON.parse(String(message.data)) as EngineWsEvent;
        if (event.type === "model:test_result" && event.configId === config.id) {
          finish({ ok: event.ok, latencyMs: event.latencyMs, error: event.error });
        }
      } catch {
        // Ignore unrelated or malformed engine events while waiting for the matching result.
      }
    });
    socket.addEventListener("error", () => finish({ ok: false, latencyMs: Math.round(performance.now() - started), error: `Tidak dapat terhubung ke ${endpoint}` }));
    socket.addEventListener("close", () => {
      if (!settled) finish({ ok: false, latencyMs: Math.round(performance.now() - started), error: "Engine menutup koneksi sebelum mengirim hasil." });
    });
  } catch (error) {
    window.clearTimeout(timeout);
    onResult({ ok: false, latencyMs: 0, error: error instanceof Error ? error.message : "URL WebSocket tidak valid." });
  }
  return () => {
    window.clearTimeout(timeout);
    if (socket && socket.readyState < WebSocket.CLOSING) socket.close();
  };
}

export function ModelsPage() {
  const [models, setModels] = useState<ModelProviderConfig[]>(() => readStored("guilddesk.models", []));
  const [engineUrl, setEngineUrl] = useState<string>(() => {
    const saved = readStored<string>("guilddesk.engineUrl", ENGINE_WS_URL);
    return saved === "ws://127.0.0.1:8765" ? ENGINE_WS_URL : saved;
  });
  const [editing, setEditing] = useState<ModelProviderConfig | null>(null);
  const [showKey, setShowKey] = useState(false);
  const [testingId, setTestingId] = useState("");
  const [testError, setTestError] = useState("");

  useEffect(() => {
    let active = true;
    void fetchModels().then((remote) => {
      if (!active || !remote) return;
      if (remote.length > 0) {
        setModels(remote);
      } else {
        const local = readStored<ModelProviderConfig[]>("guilddesk.models", []);
        for (const item of local) {
          void upsertModel(item);
        }
      }
    });
    return () => { active = false; };
  }, []);

  useEffect(() => writeStored("guilddesk.models", models), [models]);
  useEffect(() => writeStored("guilddesk.engineUrl", engineUrl), [engineUrl]);

  function saveModel() {
    if (!editing) return;
    if (!editing.label.trim() || !editing.baseUrl.trim() || !editing.modelId.trim()) {
      setTestError("Label, Base URL, dan Model ID wajib diisi.");
      return;
    }
    const modelToSave = editing;
    setModels((current) => current.some(({ id }) => id === modelToSave.id)
      ? current.map((model) => model.id === modelToSave.id ? modelToSave : model)
      : [...current, modelToSave]);
    void upsertModel(modelToSave);
    setEditing(null);
    setTestError("");
  }

  function runTest(model: ModelProviderConfig) {
    setTestingId(model.id);
    setTestError("");
    testModel(model, engineUrl, (result) => {
      const updated: ModelProviderConfig = {
        ...model,
        lastTestStatus: result.ok ? "ok" : "error",
        lastLatencyMs: result.latencyMs,
      };
      setModels((current) => current.map((item) => item.id === model.id ? updated : item));
      void upsertModel(updated);
      setTestingId("");
      setTestError(result.error ?? "");
    });
  }

  return (
    <div className="models-page">
      <div className="management-toolbar">
        <div className="toolbar-copy"><span className="toolbar-icon green"><Activity size={17} /></span><span>Provider OpenAI-compatible <i /> {models.length} model tersimpan</span></div>
        <button className="button-primary" onClick={() => { setEditing(emptyModel()); setShowKey(false); setTestError(""); }}><Plus size={16} /> Tambah model</button>
      </div>
      <div className="engine-endpoint panel">
        <div><strong>Engine WebSocket</strong><small>Endpoint untuk menguji konfigurasi provider</small></div>
        <input aria-label="Engine WebSocket URL" value={engineUrl} onChange={(event) => setEngineUrl(event.target.value)} />
      </div>
      {testError && <div className="inline-notice error-notice"><CircleAlert size={16} /> {testError}<button className="icon-button compact" onClick={() => setTestError("")} aria-label="Tutup"><X size={15} /></button></div>}
      {models.length === 0 ? (
        <div className="empty-state panel"><div className="empty-state-icon"><KeyRound size={22} /></div><h3>Belum ada model</h3><p>Tambahkan provider OpenAI-compatible untuk menghubungkan agent ke model pilihan Anda.</p><button className="button-primary" onClick={() => setEditing(emptyModel())}><Plus size={16} /> Tambah model pertama</button></div>
      ) : (
        <div className="model-list">
          {models.map((model) => (
            <article className="model-card panel" key={model.id}>
              <div className="model-card-header">
                <div className="provider-mark"><LayersMark /></div>
                <div className="model-card-title"><div className="provider-label">{model.label}</div><h3>{model.modelId}</h3><p>{model.baseUrl}</p></div>
                <div className={`connection-status ${model.lastTestStatus === "ok" ? "status-ok" : model.lastTestStatus === "error" ? "status-error" : ""}`}><span />{model.lastTestStatus === "ok" ? "Aktif" : model.lastTestStatus === "error" ? "Gagal" : "Belum diuji"}{model.lastLatencyMs !== undefined && model.lastTestStatus === "ok" && <small>{model.lastLatencyMs} ms</small>}</div>
                <button className="icon-button" aria-label="Hapus model" onClick={() => {
                  if (window.confirm(`Hapus konfigurasi ${model.label}?`)) {
                    setModels((current) => current.filter(({ id }) => id !== model.id));
                    void deleteModel(model.id);
                  }
                }}><Trash2 size={16} /></button>
              </div>
              <div className="model-metrics">
                <div><span>CONTEXT WINDOW</span><strong>{model.contextWindow.toLocaleString()} <small>tokens</small></strong></div>
                <div><span>RATE LIMIT</span><strong>{model.rateLimitRpm?.toLocaleString() ?? "—"} <small>req/min</small></strong></div>
                <div><span>TOKEN LIMIT</span><strong>{model.tokenLimitTpm?.toLocaleString() ?? "—"} <small>tok/min</small></strong></div>
                <div><span>REASONING</span><strong>{model.supportedReasoning.length ? model.supportedReasoning.join(", ") : "Tidak didukung"}</strong></div>
              </div>
              <div className="model-card-actions">
                <button className="button-secondary" disabled={testingId === model.id} onClick={() => runTest(model)}>{testingId === model.id ? <RotateCw size={15} className="spin" /> : <Activity size={15} />} {testingId === model.id ? "Menguji..." : "Uji Koneksi"}</button>
                <button className="text-button" onClick={() => { setEditing({ ...model }); setShowKey(false); setTestError(""); }}>Edit konfigurasi</button>
              </div>
            </article>
          ))}
        </div>
      )}
      {editing && <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) setEditing(null); }}>
        <section className="model-modal panel" role="dialog" aria-modal="true" aria-labelledby="model-modal-title">
          <div className="modal-heading"><div><div className="eyebrow">PROVIDER OPENAI-COMPATIBLE</div><h2 id="model-modal-title">{models.some(({ id }) => id === editing.id) ? "Edit model" : "Tambah model"}</h2></div><button className="icon-button" onClick={() => setEditing(null)} aria-label="Tutup"><X size={18} /></button></div>
          <div className="model-form-grid">
            <label className="form-field"><span>Label provider</span><input autoFocus value={editing.label} placeholder="Contoh: OpenAI Production" onChange={(event) => setEditing({ ...editing, label: event.target.value })} /></label>
            <label className="form-field"><span>Model ID</span><input value={editing.modelId} placeholder="gpt-4.1" onChange={(event) => setEditing({ ...editing, modelId: event.target.value })} /></label>
            <label className="form-field full-field"><span>Base URL</span><input value={editing.baseUrl} placeholder="https://api.openai.com/v1" onChange={(event) => setEditing({ ...editing, baseUrl: event.target.value })} /></label>
            <label className="form-field full-field"><span>API Key</span><span className="secret-input"><input type={showKey ? "text" : "password"} autoComplete="new-password" value={editing.apiKey} placeholder="sk-..." onChange={(event) => setEditing({ ...editing, apiKey: event.target.value })} /><button type="button" className="icon-button compact" onClick={() => setShowKey((current) => !current)} aria-label={showKey ? "Sembunyikan API key" : "Tampilkan API key"}>{showKey ? <EyeOff size={16} /> : <Eye size={16} />}</button></span></label>
            <label className="form-field"><span>Context Window (token)</span><input type="number" min="1" value={editing.contextWindow} onChange={(event) => setEditing({ ...editing, contextWindow: Number(event.target.value) })} /></label>
            <label className="form-field"><span>Rate Limit (req/min)</span><input type="number" min="0" value={editing.rateLimitRpm ?? ""} onChange={(event) => setEditing({ ...editing, rateLimitRpm: event.target.value ? Number(event.target.value) : undefined })} /></label>
            <label className="form-field"><span>Token Limit (token/min)</span><input type="number" min="0" value={editing.tokenLimitTpm ?? ""} onChange={(event) => setEditing({ ...editing, tokenLimitTpm: event.target.value ? Number(event.target.value) : undefined })} /></label>
            <fieldset className="reasoning-field full-field"><legend>Supported Reasoning Levels</legend>
              {levels.map((level) => <label key={level}><input className="checkbox" type="checkbox" checked={editing.supportedReasoning.includes(level)} onChange={(event) => setEditing({ ...editing, supportedReasoning: event.target.checked ? [...editing.supportedReasoning, level] : editing.supportedReasoning.filter((item) => item !== level) })} />{level}</label>)}
            </fieldset>
          </div>
          {testError && <p className="form-error" role="alert">{testError}</p>}
          <div className="modal-actions"><button className="button-secondary" onClick={() => setEditing(null)}>Batal</button><button className="button-primary" onClick={saveModel}><Check size={15} /> Simpan model</button></div>
        </section>
      </div>}
    </div>
  );
}

function LayersMark() {
  return <span className="layers-mark"><span /><span /><span /></span>;
}
