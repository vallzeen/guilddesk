import { useEffect, useMemo, useState } from "react";
import {
  Activity,
  Check,
  CircleAlert,
  Cpu,
  Eye,
  EyeOff,
  KeyRound,
  RefreshCw,
  RotateCw,
  Search,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import type {
  ApiProtocolFormat,
  ClientWsEvent,
  DiscoveredModelItem,
  EngineWsEvent,
  ModelProviderConfig,
  ReasoningLevel,
} from "../../../shared/protocol";
import {
  deleteModel,
  discoverProviderModels,
  ENGINE_WS_URL,
  fetchModels,
  saveModelsBatch,
  upsertModel,
} from "../../lib/engineApi";
import { createId, readStored, writeStored } from "./storage";

const LEVELS: ReasoningLevel[] = ["off", "low", "medium", "high"];

type DiscoveryFilter = "all" | "free" | "reasoning" | "ctx128k";

const PROTOCOL_PRESETS: {
  label: string;
  apiProtocol: ApiProtocolFormat;
  providerAdapter: string;
}[] = [
  {
    label: "OpenAI-Compatible",
    apiProtocol: "openai-chat",
    providerAdapter: "aisdk:@opencode/ai/providers/openai-compatible/chat",
  },
  {
    label: "OpenAI Responses",
    apiProtocol: "openai-responses",
    providerAdapter: "aisdk:@opencode/ai/providers/openai-compatible/responses",
  },
  {
    label: "Anthropic",
    apiProtocol: "anthropic",
    providerAdapter: "aisdk:@ai-sdk/anthropic",
  },
  {
    label: "Google",
    apiProtocol: "google",
    providerAdapter: "aisdk:@ai-sdk/google",
  },
  {
    label: "OpenAI",
    apiProtocol: "openai-chat",
    providerAdapter: "aisdk:@ai-sdk/openai",
  },
];

function inferProtocolFromAdapter(
  adapter: string,
  fallback: ApiProtocolFormat = "openai-chat",
): ApiProtocolFormat {
  const lower = adapter.toLowerCase();
  if (lower.includes("/responses") || lower.includes("responses")) {
    return "openai-responses";
  }
  if (lower.includes("anthropic")) return "anthropic";
  if (lower.includes("google") || lower.includes("gemini")) return "google";
  if (lower.includes("chat") || lower.includes("openai")) return "openai-chat";
  return fallback;
}

function protocolBadgeLabel(protocol?: ApiProtocolFormat): string {
  switch (protocol) {
    case "openai-responses":
      return "Responses API";
    case "anthropic":
      return "Anthropic";
    case "google":
      return "Google";
    default:
      return "Chat Completions";
  }
}

function formatContext(tokens: number): string {
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(1)}M ctx`;
  if (tokens >= 1_000) return `${Math.round(tokens / 1_000)}K ctx`;
  return `${tokens} ctx`;
}

function normalizeBaseUrl(url: string): string {
  return url.trim().replace(/\/+$/, "");
}

interface TestModelResult {
  ok: boolean;
  latencyMs: number;
  error?: string;
  detectedProtocol?: ApiProtocolFormat;
  detectedAdapter?: string;
}

function testModel(
  config: ModelProviderConfig,
  endpoint: string,
  onResult: (result: TestModelResult) => void,
): () => void {
  let settled = false;
  const started = performance.now();
  let socket: WebSocket;
  const finish = (result: TestModelResult) => {
    if (settled) return;
    settled = true;
    window.clearTimeout(timeout);
    onResult(result);
    socket.close();
  };
  const timeout = window.setTimeout(
    () =>
      finish({
        ok: false,
        latencyMs: Math.round(performance.now() - started),
        error: "Waktu uji habis. Periksa koneksi engine lokal.",
      }),
    10000,
  );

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
          finish({
            ok: event.ok,
            latencyMs: event.latencyMs,
            error: event.error,
            detectedProtocol: event.detectedProtocol,
            detectedAdapter: event.detectedAdapter,
          });
        }
      } catch {
        // Ignore unrelated frames
      }
    });
    socket.addEventListener("error", () =>
      finish({
        ok: false,
        latencyMs: Math.round(performance.now() - started),
        error: `Tidak dapat terhubung ke ${endpoint}`,
      }),
    );
    socket.addEventListener("close", () => {
      if (!settled) {
        finish({
          ok: false,
          latencyMs: Math.round(performance.now() - started),
          error: "Engine menutup koneksi sebelum mengirim hasil.",
        });
      }
    });
  } catch (error) {
    window.clearTimeout(timeout);
    onResult({
      ok: false,
      latencyMs: 0,
      error: error instanceof Error ? error.message : "URL WebSocket tidak valid.",
    });
  }
  return () => {
    window.clearTimeout(timeout);
    if (socket && socket.readyState < WebSocket.CLOSING) socket.close();
  };
}

export function ModelsPage() {
  const [models, setModels] = useState<ModelProviderConfig[]>(() =>
    readStored("guilddesk.models", []),
  );
  const [engineUrl] = useState<string>(() => {
    const saved = readStored<string>("guilddesk.engineUrl", ENGINE_WS_URL);
    return saved === "ws://127.0.0.1:8765" ? ENGINE_WS_URL : saved;
  });

  // Provider discovery form state (3 core inputs)
  const [providerName, setProviderName] = useState("");
  const [baseUrl, setBaseUrl] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [showApiKey, setShowApiKey] = useState(false);
  const [discovering, setDiscovering] = useState(false);
  const [syncingGroupKey, setSyncingGroupKey] = useState("");
  const [errorMsg, setErrorMsg] = useState("");
  const [successMsg, setSuccessMsg] = useState("");

  // Discovery modal state
  const [discoveryModal, setDiscoveryModal] = useState<{
    providerName: string;
    baseUrl: string;
    apiKey: string;
    apiProtocol: ApiProtocolFormat;
    providerAdapter: string;
    items: DiscoveredModelItem[];
  } | null>(null);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [searchQuery, setSearchQuery] = useState("");
  const [activeFilter, setActiveFilter] = useState<DiscoveryFilter>("all");
  const [quickEditId, setQuickEditId] = useState<string | null>(null);
  const [savingBatch, setSavingBatch] = useState(false);

  // Single-model edit & test state
  const [editing, setEditing] = useState<ModelProviderConfig | null>(null);
  const [showEditKey, setShowEditKey] = useState(false);
  const [testingId, setTestingId] = useState("");

  useEffect(() => {
    let active = true;
    void fetchModels().then((remote) => {
      if (!active || !remote) return;
      if (remote.length > 0) {
        setModels(remote);
      } else {
        const local = readStored<ModelProviderConfig[]>("guilddesk.models", []);
        if (local.length > 0) void saveModelsBatch(local);
      }
    });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => writeStored("guilddesk.models", models), [models]);

  async function runDiscovery(
    targetProviderName: string,
    targetBaseUrl: string,
    targetApiKey: string,
    groupKey?: string,
  ) {
    const cleanName = targetProviderName.trim() || "Custom Provider";
    const cleanUrl = normalizeBaseUrl(targetBaseUrl);
    if (!cleanUrl) {
      setErrorMsg("Base URL wajib diisi untuk mengambil daftar model.");
      return;
    }

    setErrorMsg("");
    setSuccessMsg("");
    if (groupKey) setSyncingGroupKey(groupKey);
    else setDiscovering(true);

    const res = await discoverProviderModels({
      providerName: cleanName,
      baseUrl: cleanUrl,
      apiKey: targetApiKey,
    });

    setDiscovering(false);
    setSyncingGroupKey("");

    if (!res.ok || !res.models) {
      setErrorMsg(res.error ?? "Gagal mengambil daftar model dari provider.");
      return;
    }

    if (res.models.length === 0) {
      setErrorMsg("Provider tidak mengembalikan daftar model.");
      return;
    }

    // Pre-select models that are already saved for this baseUrl
    const existingModelsForUrl = models.filter(
      (m) => normalizeBaseUrl(m.baseUrl) === cleanUrl,
    );
    const existingForUrl = new Set(existingModelsForUrl.map((m) => m.modelId));
    const defaultProtocol = existingModelsForUrl[0]?.apiProtocol ?? "openai-chat";
    const defaultAdapter =
      existingModelsForUrl[0]?.providerAdapter ??
      "aisdk:@opencode/ai/providers/openai-compatible/chat";

    setDiscoveryModal({
      providerName: cleanName,
      baseUrl: cleanUrl,
      apiKey: targetApiKey,
      apiProtocol: defaultProtocol,
      providerAdapter: defaultAdapter,
      items: res.models,
    });
    setSelectedIds(existingForUrl);
    setSearchQuery("");
    setActiveFilter("all");
    setQuickEditId(null);
  }

  const filteredDiscovered = useMemo(() => {
    if (!discoveryModal) return [];
    const q = searchQuery.trim().toLowerCase();
    return discoveryModal.items.filter((item) => {
      if (
        q &&
        !item.modelId.toLowerCase().includes(q) &&
        !item.displayName.toLowerCase().includes(q)
      ) {
        return false;
      }
      if (activeFilter === "free" && !item.isFree) return false;
      if (
        activeFilter === "reasoning" &&
        !item.supportedReasoning.some((lvl) => lvl !== "off")
      ) {
        return false;
      }
      if (activeFilter === "ctx128k" && item.contextWindow < 128_000) {
        return false;
      }
      return true;
    });
  }, [discoveryModal, searchQuery, activeFilter]);

  function toggleSelect(modelId: string) {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(modelId)) next.delete(modelId);
      else next.add(modelId);
      return next;
    });
  }

  function selectAllFiltered() {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      for (const item of filteredDiscovered) next.add(item.modelId);
      return next;
    });
  }

  function resetSelection() {
    setSelectedIds(new Set());
  }

  function updateDiscoveredItem(
    modelId: string,
    patch: Partial<DiscoveredModelItem>,
  ) {
    setDiscoveryModal((current) => {
      if (!current) return current;
      return {
        ...current,
        items: current.items.map((item) =>
          item.modelId === modelId ? { ...item, ...patch } : item,
        ),
      };
    });
  }

  async function saveSelectedDiscovered() {
    if (!discoveryModal || selectedIds.size === 0) return;
    setSavingBatch(true);
    setErrorMsg("");

    const selectedItems = discoveryModal.items.filter((item) =>
      selectedIds.has(item.modelId),
    );
    const cleanUrl = normalizeBaseUrl(discoveryModal.baseUrl);

    const configsToSave: ModelProviderConfig[] = selectedItems.map((item) => {
      const existing = models.find(
        (m) =>
          normalizeBaseUrl(m.baseUrl) === cleanUrl &&
          m.modelId === item.modelId,
      );
      return {
        id: existing?.id ?? createId("model"),
        label: item.displayName || item.modelId,
        providerName: discoveryModal.providerName,
        baseUrl: cleanUrl,
        apiKey: discoveryModal.apiKey,
        modelId: item.modelId,
        apiProtocol: item.apiProtocol ?? discoveryModal.apiProtocol,
        providerAdapter: item.providerAdapter || discoveryModal.providerAdapter.trim(),
        supportedReasoning: item.supportedReasoning,
        contextWindow: item.contextWindow,
        ...(item.rateLimitRpm !== undefined
          ? { rateLimitRpm: item.rateLimitRpm }
          : {}),
        ...(item.tokenLimitTpm !== undefined
          ? { tokenLimitTpm: item.tokenLimitTpm }
          : {}),
        lastTestStatus: existing?.lastTestStatus ?? "untested",
        ...(existing?.lastLatencyMs !== undefined
          ? { lastLatencyMs: existing.lastLatencyMs }
          : {}),
      };
    });

    await saveModelsBatch(configsToSave);

    setModels((current) => {
      const map = new Map(current.map((m) => [m.id, m]));
      for (const cfg of configsToSave) {
        map.set(cfg.id, cfg);
      }
      return [...map.values()];
    });

    setSavingBatch(false);
    setSuccessMsg(
      `${configsToSave.length} model dari ${discoveryModal.providerName} berhasil disimpan.`,
    );
    setDiscoveryModal(null);
  }

  function saveEditedModel() {
    if (!editing) return;
    if (!editing.label.trim() || !editing.baseUrl.trim() || !editing.modelId.trim()) {
      setErrorMsg("Label, Base URL, dan Model ID wajib diisi.");
      return;
    }
    const modelToSave = {
      ...editing,
      baseUrl: normalizeBaseUrl(editing.baseUrl),
    };
    setModels((current) =>
      current.some(({ id }) => id === modelToSave.id)
        ? current.map((model) => (model.id === modelToSave.id ? modelToSave : model))
        : [...current, modelToSave],
    );
    void upsertModel(modelToSave);
    setEditing(null);
    setErrorMsg("");
  }

  function runTest(model: ModelProviderConfig) {
    setTestingId(model.id);
    setErrorMsg("");
    setSuccessMsg("");
    testModel(model, engineUrl, (result) => {
      const updated: ModelProviderConfig = {
        ...model,
        ...(result.detectedProtocol ? { apiProtocol: result.detectedProtocol } : {}),
        ...(result.detectedAdapter ? { providerAdapter: result.detectedAdapter } : {}),
        lastTestStatus: result.ok ? "ok" : "error",
        lastLatencyMs: result.latencyMs,
      };
      setModels((current) =>
        current.map((item) => (item.id === model.id ? updated : item)),
      );
      void upsertModel(updated);
      setTestingId("");
      if (result.error) {
        setErrorMsg(result.error);
      } else if (result.detectedProtocol) {
        setSuccessMsg(
          `Terhubung (Otomatis disesuaikan ke ${protocolBadgeLabel(result.detectedProtocol)})`,
        );
      }
    });
  }

  const groupedProviders = useMemo(() => {
    const groups = new Map<
      string,
      {
        key: string;
        providerName: string;
        baseUrl: string;
        apiKey: string;
        models: ModelProviderConfig[];
      }
    >();
    for (const model of models) {
      const cleanUrl = normalizeBaseUrl(model.baseUrl);
      const name = model.providerName?.trim() || model.label || cleanUrl;
      const key = `${name.toLowerCase()}::${cleanUrl.toLowerCase()}`;
      const existing = groups.get(key);
      if (existing) {
        existing.models.push(model);
        if (!existing.apiKey && model.apiKey) existing.apiKey = model.apiKey;
      } else {
        groups.set(key, {
          key,
          providerName: name,
          baseUrl: cleanUrl,
          apiKey: model.apiKey,
          models: [model],
        });
      }
    }
    return [...groups.values()];
  }, [models]);

  return (
    <div className="models-page">
      {/* Provider Auto-Discovery Form */}
      <section className="panel provider-discover-card">
        <div className="panel-heading">
          <div className="panel-icon blue">
            <Sparkles size={18} />
          </div>
          <div>
            <h2>Tambah atau Sinkronkan Provider</h2>
            <p>
              Masukkan nama provider, Base URL, dan API Key untuk mengambil
              daftar seluruh model beserta context window &amp; dukungan reasoning secara otomatis.
            </p>
          </div>
        </div>

        <form
          className="provider-discover-grid"
          onSubmit={(e) => {
            e.preventDefault();
            void runDiscovery(providerName, baseUrl, apiKey);
          }}
        >
          <label className="form-field">
            <span>Nama Provider</span>
            <input
              value={providerName}
              onChange={(e) => setProviderName(e.target.value)}
              placeholder="Contoh: OpenRouter, DeepSeek, Custom Router"
            />
          </label>

          <label className="form-field">
            <span>Base URL</span>
            <input
              required
              value={baseUrl}
              onChange={(e) => setBaseUrl(e.target.value)}
              placeholder="https://openrouter.ai/api/v1"
            />
          </label>

          <label className="form-field">
            <span>API Key</span>
            <span className="secret-input">
              <input
                type={showApiKey ? "text" : "password"}
                autoComplete="new-password"
                value={apiKey}
                onChange={(e) => setApiKey(e.target.value)}
                placeholder="sk-..."
              />
              <button
                type="button"
                className="icon-button compact"
                onClick={() => setShowApiKey((v) => !v)}
                aria-label={showApiKey ? "Sembunyikan API Key" : "Tampilkan API Key"}
              >
                {showApiKey ? <EyeOff size={16} /> : <Eye size={16} />}
              </button>
            </span>
          </label>

          <div className="provider-discover-actions">
            <button
              type="submit"
              className="button-primary"
              disabled={discovering || !baseUrl.trim()}
            >
              {discovering ? (
                <RotateCw size={16} className="spin" />
              ) : (
                <Search size={16} />
              )}
              <span>{discovering ? "Mengambil Daftar Model..." : "Ambil Daftar Model"}</span>
            </button>
          </div>
        </form>
      </section>

      {errorMsg && (
        <div className="inline-notice error-notice" role="alert">
          <CircleAlert size={16} />
          <span>{errorMsg}</span>
          <button
            className="icon-button compact"
            onClick={() => setErrorMsg("")}
            aria-label="Tutup pesan error"
          >
            <X size={15} />
          </button>
        </div>
      )}

      {successMsg && (
        <div className="inline-notice success-notice" role="status">
          <Check size={16} />
          <span>{successMsg}</span>
          <button
            className="icon-button compact"
            onClick={() => setSuccessMsg("")}
            aria-label="Tutup pesan sukses"
          >
            <X size={15} />
          </button>
        </div>
      )}

      {/* Saved Models Grouped by Provider */}
      {groupedProviders.length === 0 ? (
        <div className="empty-state panel">
          <div className="empty-state-icon">
            <KeyRound size={22} />
          </div>
          <h3>Belum ada model tersimpan</h3>
          <p>
            Isi form provider di atas lalu klik <strong>Ambil Daftar Model</strong> untuk
            memilih model yang ingin digunakan oleh agent GuildDesk.
          </p>
        </div>
      ) : (
        <div className="provider-groups-list">
          {groupedProviders.map((group) => (
            <section className="panel provider-group-section" key={group.key}>
              <div className="provider-group-header">
                <div className="provider-group-meta">
                  <div className="provider-mark">
                    <Cpu size={18} />
                  </div>
                  <div className="min-w-0">
                    <h3>{group.providerName}</h3>
                    <p>{group.baseUrl}</p>
                  </div>
                  <span className="provider-count-pill">
                    {group.models.length} model
                  </span>
                </div>

                <button
                  type="button"
                  className="button-secondary"
                  disabled={syncingGroupKey === group.key}
                  onClick={() =>
                    void runDiscovery(
                      group.providerName,
                      group.baseUrl,
                      group.apiKey,
                      group.key,
                    )
                  }
                >
                  <RefreshCw
                    size={15}
                    className={syncingGroupKey === group.key ? "spin" : ""}
                  />
                  <span>
                    {syncingGroupKey === group.key
                      ? "Menyinkronkan..."
                      : "Sinkronkan Ulang"}
                  </span>
                </button>
              </div>

              <div className="model-list">
                {group.models.map((model) => (
                  <article className="model-card" key={model.id}>
                    <div className="model-card-header">
                      <div className="model-card-title">
                        <div className="model-title-row">
                          <span className="provider-label">{model.label}</span>
                          <span
                            className={`meta-pill ${
                              model.apiProtocol === "openai-responses"
                                ? "pill-reasoning"
                                : model.apiProtocol === "anthropic"
                                  ? "pill-api"
                                  : model.apiProtocol === "google"
                                    ? "pill-free"
                                    : "pill-ctx"
                            }`}
                          >
                            {protocolBadgeLabel(model.apiProtocol)}
                          </span>
                        </div>
                        <h4 className="model-id-code">{model.modelId}</h4>
                      </div>
                      <div
                        className={`connection-status ${
                          model.lastTestStatus === "ok"
                            ? "status-ok"
                            : model.lastTestStatus === "error"
                              ? "status-error"
                              : ""
                        }`}
                      >
                        <span />
                        {model.lastTestStatus === "ok"
                          ? "Aktif"
                          : model.lastTestStatus === "error"
                            ? "Gagal"
                            : "Belum diuji"}
                        {model.lastLatencyMs !== undefined &&
                          model.lastTestStatus === "ok" && (
                            <small>{model.lastLatencyMs} ms</small>
                          )}
                      </div>
                      <button
                        className="icon-button"
                        aria-label="Hapus model"
                        onClick={() => {
                          if (
                            window.confirm(
                              `Hapus konfigurasi ${model.label} (${model.modelId})?`,
                            )
                          ) {
                            setModels((current) =>
                              current.filter(({ id }) => id !== model.id),
                            );
                            void deleteModel(model.id);
                          }
                        }}
                      >
                        <Trash2 size={16} />
                      </button>
                    </div>

                    <div className="model-metrics">
                      <div>
                        <span>CONTEXT WINDOW</span>
                        <strong>
                          {formatContext(model.contextWindow)}{" "}
                          <small>({model.contextWindow.toLocaleString("id-ID")})</small>
                        </strong>
                      </div>
                      <div>
                        <span>RATE LIMIT</span>
                        <strong>
                          {model.rateLimitRpm?.toLocaleString("id-ID") ?? "—"}{" "}
                          <small>req/min</small>
                        </strong>
                      </div>
                      <div>
                        <span>TOKEN LIMIT</span>
                        <strong>
                          {model.tokenLimitTpm?.toLocaleString("id-ID") ?? "—"}{" "}
                          <small>tok/min</small>
                        </strong>
                      </div>
                      <div>
                        <span>REASONING</span>
                        <strong>
                          {model.supportedReasoning.length
                            ? model.supportedReasoning.join(", ")
                            : "off"}
                        </strong>
                      </div>
                    </div>

                    <div className="model-card-actions">
                      <button
                        className="button-secondary"
                        disabled={testingId === model.id}
                        onClick={() => runTest(model)}
                      >
                        {testingId === model.id ? (
                          <RotateCw size={15} className="spin" />
                        ) : (
                          <Activity size={15} />
                        )}
                        <span>
                          {testingId === model.id ? "Menguji..." : "Uji Koneksi"}
                        </span>
                      </button>
                      <button
                        className="text-button"
                        onClick={() => {
                          setEditing({ ...model });
                          setShowEditKey(false);
                          setErrorMsg("");
                        }}
                      >
                        Edit konfigurasi
                      </button>
                    </div>
                  </article>
                ))}
              </div>
            </section>
          ))}
        </div>
      )}

      {/* Discovery Filter & Selection Modal */}
      {discoveryModal && (
        <div
          className="modal-backdrop"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setDiscoveryModal(null);
          }}
        >
          <section
            className="discovery-modal panel"
            role="dialog"
            aria-modal="true"
            aria-labelledby="discovery-modal-title"
          >
            <div className="modal-heading">
              <div>
                <div className="eyebrow">AUTO-DISCOVERY MODEL</div>
                <h2 id="discovery-modal-title">
                  {discoveryModal.providerName} — {discoveryModal.items.length} model ditemukan
                </h2>
                <p className="discovery-subtitle">{discoveryModal.baseUrl}</p>
              </div>
              <button
                className="icon-button"
                onClick={() => setDiscoveryModal(null)}
                aria-label="Tutup"
              >
                <X size={18} />
              </button>
            </div>

            {/* Default API Protocol / SDK Adapter for Discovered Models */}
            <div className="protocol-selector-box">
              <label className="form-field">
                <span>
                  API Protocol / SDK Adapter Default{" "}
                  <strong className="protocol-inline-badge">
                    ({protocolBadgeLabel(discoveryModal.apiProtocol)})
                  </strong>
                </span>
                <input
                  className="font-mono"
                  value={discoveryModal.providerAdapter}
                  placeholder="aisdk:@opencode/ai/providers/openai-compatible/responses"
                  onChange={(e) => {
                    const nextAdapter = e.target.value;
                    setDiscoveryModal((current) =>
                      current
                        ? {
                            ...current,
                            providerAdapter: nextAdapter,
                            apiProtocol: inferProtocolFromAdapter(
                              nextAdapter,
                              current.apiProtocol,
                            ),
                          }
                        : current,
                    );
                  }}
                />
              </label>
              <div className="protocol-preset-row">
                {PROTOCOL_PRESETS.map((preset) => {
                  const isActive =
                    discoveryModal.providerAdapter === preset.providerAdapter;
                  return (
                    <button
                      key={preset.label}
                      type="button"
                      className={`filter-chip ${isActive ? "is-active" : ""}`}
                      onClick={() =>
                        setDiscoveryModal((current) =>
                          current
                            ? {
                                ...current,
                                apiProtocol: preset.apiProtocol,
                                providerAdapter: preset.providerAdapter,
                                items: current.items.map((item) => ({
                                  ...item,
                                  apiProtocol: preset.apiProtocol,
                                  providerAdapter: preset.providerAdapter,
                                })),
                              }
                            : current,
                        )
                      }
                    >
                      {preset.label}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Search & Quick Filter Chips */}
            <div className="discovery-controls">
              <div className="discovery-search">
                <Search size={16} />
                <input
                  autoFocus
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Cari model berdasarkan ID atau nama..."
                />
              </div>

              <div className="discovery-chips-row">
                <div className="discovery-chips">
                  {(
                    [
                      { id: "all", label: "Semua" },
                      { id: "free", label: "Gratis (:free)" },
                      { id: "reasoning", label: "Mendukung Reasoning" },
                      { id: "ctx128k", label: "Konteks >= 128k" },
                    ] as const
                  ).map((chip) => (
                    <button
                      key={chip.id}
                      type="button"
                      className={`filter-chip ${activeFilter === chip.id ? "is-active" : ""}`}
                      onClick={() => setActiveFilter(chip.id)}
                    >
                      {chip.label}
                    </button>
                  ))}
                </div>

                <div className="discovery-bulk-actions">
                  <button
                    type="button"
                    className="text-button"
                    onClick={selectAllFiltered}
                  >
                    Pilih Semua (Hasil Filter)
                  </button>
                  <button
                    type="button"
                    className="text-button"
                    onClick={resetSelection}
                  >
                    Reset Pilihan
                  </button>
                </div>
              </div>
            </div>

            {/* Discovered Models List */}
            <div className="discovery-list">
              {filteredDiscovered.length === 0 ? (
                <div className="discovery-empty">
                  Tidak ada model yang cocok dengan filter pencarian.
                </div>
              ) : (
                filteredDiscovered.map((item) => {
                  const isChecked = selectedIds.has(item.modelId);
                  const isEditingRow = quickEditId === item.modelId;
                  const supportsReasoning = item.supportedReasoning.some(
                    (lvl) => lvl !== "off",
                  );

                  return (
                    <div
                      key={item.modelId}
                      className={`discovery-row ${isChecked ? "is-checked" : ""}`}
                    >
                      <div className="discovery-row-main">
                        <label className="discovery-checkbox-label">
                          <input
                            type="checkbox"
                            className="checkbox"
                            checked={isChecked}
                            onChange={() => toggleSelect(item.modelId)}
                          />
                          <div className="discovery-model-info">
                            <div className="discovery-model-name">
                              <strong>{item.displayName}</strong>
                              {item.isFree && (
                                <span className="meta-pill pill-free">Gratis</span>
                              )}
                              <span
                                className={`meta-pill ${
                                  item.metadataSource === "api"
                                    ? "pill-api"
                                    : "pill-inferred"
                                }`}
                              >
                                {item.metadataSource === "api" ? "API" : "Inferred"}
                              </span>
                            </div>
                            <div className="discovery-model-id">{item.modelId}</div>
                          </div>
                        </label>

                        <div className="discovery-badges">
                          <span
                            className={`meta-pill ${
                              item.apiProtocol === "openai-responses"
                                ? "pill-reasoning"
                                : item.apiProtocol === "anthropic"
                                  ? "pill-api"
                                  : item.apiProtocol === "google"
                                    ? "pill-free"
                                    : "pill-ctx"
                            }`}
                          >
                            {protocolBadgeLabel(item.apiProtocol)}
                          </span>
                          <span className="meta-pill pill-ctx">
                            {formatContext(item.contextWindow)}
                          </span>
                          <span
                            className={`meta-pill ${
                              supportsReasoning ? "pill-reasoning" : "pill-neutral"
                            }`}
                          >
                            {supportsReasoning
                              ? `Reasoning: ${item.supportedReasoning.filter((l) => l !== "off").join("/")}`
                              : "Reasoning: off"}
                          </span>
                          {(item.rateLimitRpm || item.tokenLimitTpm) && (
                            <span className="meta-pill pill-neutral">
                              {item.rateLimitRpm ? `${item.rateLimitRpm} RPM` : ""}
                              {item.rateLimitRpm && item.tokenLimitTpm ? " · " : ""}
                              {item.tokenLimitTpm
                                ? `${item.tokenLimitTpm.toLocaleString("id-ID")} TPM`
                                : ""}
                            </span>
                          )}
                          <button
                            type="button"
                            className={`icon-button compact ${isEditingRow ? "is-active" : ""}`}
                            title="Sesuaikan metadata model"
                            aria-label="Sesuaikan metadata model"
                            onClick={() =>
                              setQuickEditId(isEditingRow ? null : item.modelId)
                            }
                          >
                            <SlidersHorizontal size={15} />
                          </button>
                        </div>
                      </div>

                      {isEditingRow && (
                        <div className="discovery-quick-edit">
                          <label className="form-field">
                            <span>Context Window</span>
                            <input
                              type="number"
                              min="1"
                              value={item.contextWindow}
                              onChange={(e) =>
                                updateDiscoveredItem(item.modelId, {
                                  contextWindow: Math.max(1, Number(e.target.value)),
                                })
                              }
                            />
                          </label>
                          <label className="form-field">
                            <span>Rate Limit (RPM)</span>
                            <input
                              type="number"
                              min="0"
                              value={item.rateLimitRpm ?? ""}
                              onChange={(e) =>
                                updateDiscoveredItem(item.modelId, {
                                  rateLimitRpm: e.target.value
                                    ? Number(e.target.value)
                                    : undefined,
                                })
                              }
                            />
                          </label>
                          <label className="form-field">
                            <span>Token Limit (TPM)</span>
                            <input
                              type="number"
                              min="0"
                              value={item.tokenLimitTpm ?? ""}
                              onChange={(e) =>
                                updateDiscoveredItem(item.modelId, {
                                  tokenLimitTpm: e.target.value
                                    ? Number(e.target.value)
                                    : undefined,
                                })
                              }
                            />
                          </label>
                          <fieldset className="reasoning-field full-field">
                            <legend>Reasoning Levels</legend>
                            {LEVELS.map((lvl) => (
                              <label key={lvl}>
                                <input
                                  type="checkbox"
                                  className="checkbox"
                                  checked={item.supportedReasoning.includes(lvl)}
                                  onChange={(e) =>
                                    updateDiscoveredItem(item.modelId, {
                                      supportedReasoning: e.target.checked
                                        ? [...item.supportedReasoning, lvl]
                                        : item.supportedReasoning.filter((x) => x !== lvl),
                                    })
                                  }
                                />
                                {lvl}
                              </label>
                            ))}
                          </fieldset>
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </div>

            <div className="modal-actions discovery-footer">
              <span className="discovery-selected-count">
                <strong>{selectedIds.size}</strong> model terpilih dari{" "}
                {filteredDiscovered.length} tampil
              </span>
              <div className="discovery-footer-btns">
                <button
                  type="button"
                  className="button-secondary"
                  onClick={() => setDiscoveryModal(null)}
                >
                  Batal
                </button>
                <button
                  type="button"
                  className="button-primary"
                  disabled={selectedIds.size === 0 || savingBatch}
                  onClick={() => void saveSelectedDiscovered()}
                >
                  <Check size={16} />
                  <span>
                    {savingBatch
                      ? "Menyimpan..."
                      : `Simpan Model Terpilih (${selectedIds.size})`}
                  </span>
                </button>
              </div>
            </div>
          </section>
        </div>
      )}

      {/* Single Model Edit Modal */}
      {editing && (
        <div
          className="modal-backdrop"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) setEditing(null);
          }}
        >
          <section
            className="model-modal panel"
            role="dialog"
            aria-modal="true"
            aria-labelledby="model-modal-title"
          >
            <div className="modal-heading">
              <div>
                <div className="eyebrow">KONFIGURASI MODEL</div>
                <h2 id="model-modal-title">Edit model</h2>
              </div>
              <button
                className="icon-button"
                onClick={() => setEditing(null)}
                aria-label="Tutup"
              >
                <X size={18} />
              </button>
            </div>
            <div className="model-form-grid">
              <label className="form-field">
                <span>Nama Provider</span>
                <input
                  value={editing.providerName ?? ""}
                  placeholder="Contoh: OpenRouter"
                  onChange={(event) =>
                    setEditing({ ...editing, providerName: event.target.value })
                  }
                />
              </label>
              <label className="form-field">
                <span>Label Model</span>
                <input
                  autoFocus
                  value={editing.label}
                  onChange={(event) =>
                    setEditing({ ...editing, label: event.target.value })
                  }
                />
              </label>
              <label className="form-field">
                <span>Model ID</span>
                <input
                  value={editing.modelId}
                  onChange={(event) =>
                    setEditing({ ...editing, modelId: event.target.value })
                  }
                />
              </label>
              <label className="form-field">
                <span>Context Window (token)</span>
                <input
                  type="number"
                  min="1"
                  value={editing.contextWindow}
                  onChange={(event) =>
                    setEditing({
                      ...editing,
                      contextWindow: Number(event.target.value),
                    })
                  }
                />
              </label>
              <label className="form-field full-field">
                <span>Base URL</span>
                <input
                  value={editing.baseUrl}
                  onChange={(event) =>
                    setEditing({ ...editing, baseUrl: event.target.value })
                  }
                />
              </label>
              <label className="form-field full-field">
                <span>API Key</span>
                <span className="secret-input">
                  <input
                    type={showEditKey ? "text" : "password"}
                    autoComplete="new-password"
                    value={editing.apiKey}
                    onChange={(event) =>
                      setEditing({ ...editing, apiKey: event.target.value })
                    }
                  />
                  <button
                    type="button"
                    className="icon-button compact"
                    onClick={() => setShowEditKey((v) => !v)}
                    aria-label={
                      showEditKey ? "Sembunyikan API key" : "Tampilkan API key"
                    }
                  >
                    {showEditKey ? <EyeOff size={16} /> : <Eye size={16} />}
                  </button>
                </span>
              </label>
              <label className="form-field full-field">
                <span>
                  API Protocol / SDK Adapter{" "}
                  <strong className="protocol-inline-badge">
                    ({protocolBadgeLabel(editing.apiProtocol)})
                  </strong>
                </span>
                <input
                  className="font-mono"
                  value={editing.providerAdapter ?? ""}
                  placeholder="aisdk:@opencode/ai/providers/openai-compatible/responses"
                  onChange={(event) => {
                    const nextAdapter = event.target.value;
                    setEditing({
                      ...editing,
                      providerAdapter: nextAdapter,
                      apiProtocol: inferProtocolFromAdapter(
                        nextAdapter,
                        editing.apiProtocol ?? "openai-chat",
                      ),
                    });
                  }}
                />
              </label>
              <div className="protocol-preset-row full-field">
                {PROTOCOL_PRESETS.map((preset) => {
                  const isActive =
                    editing.providerAdapter === preset.providerAdapter;
                  return (
                    <button
                      key={preset.label}
                      type="button"
                      className={`filter-chip ${isActive ? "is-active" : ""}`}
                      onClick={() =>
                        setEditing({
                          ...editing,
                          apiProtocol: preset.apiProtocol,
                          providerAdapter: preset.providerAdapter,
                        })
                      }
                    >
                      {preset.label}
                    </button>
                  );
                })}
              </div>
              <label className="form-field">
                <span>Rate Limit (req/min)</span>
                <input
                  type="number"
                  min="0"
                  value={editing.rateLimitRpm ?? ""}
                  onChange={(event) =>
                    setEditing({
                      ...editing,
                      rateLimitRpm: event.target.value
                        ? Number(event.target.value)
                        : undefined,
                    })
                  }
                />
              </label>
              <label className="form-field">
                <span>Token Limit (token/min)</span>
                <input
                  type="number"
                  min="0"
                  value={editing.tokenLimitTpm ?? ""}
                  onChange={(event) =>
                    setEditing({
                      ...editing,
                      tokenLimitTpm: event.target.value
                        ? Number(event.target.value)
                        : undefined,
                    })
                  }
                />
              </label>
              <fieldset className="reasoning-field full-field">
                <legend>Supported Reasoning Levels</legend>
                {LEVELS.map((level) => (
                  <label key={level}>
                    <input
                      className="checkbox"
                      type="checkbox"
                      checked={editing.supportedReasoning.includes(level)}
                      onChange={(event) =>
                        setEditing({
                          ...editing,
                          supportedReasoning: event.target.checked
                            ? [...editing.supportedReasoning, level]
                            : editing.supportedReasoning.filter(
                                (item) => item !== level,
                              ),
                        })
                      }
                    />
                    {level}
                  </label>
                ))}
              </fieldset>
            </div>
            <div className="modal-actions">
              <button
                className="button-secondary"
                onClick={() => setEditing(null)}
              >
                Batal
              </button>
              <button className="button-primary" onClick={saveEditedModel}>
                <Check size={15} /> Simpan model
              </button>
            </div>
          </section>
        </div>
      )}
    </div>
  );
}
