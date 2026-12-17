import type {
  AgentProfileConfig,
  ChatGroup,
  ChatMessage,
  DiscoveredModelItem,
  ModelProviderConfig,
  NotificationSettings,
  UsageFilterParams,
  UsageLogRecord,
  WarningNoteItem,
} from "../../shared/protocol";
import { fetchEngineWithRetry } from "./engineConnection";

export const ENGINE_HTTP_URL = "http://127.0.0.1:47821";
export const ENGINE_WS_URL = "ws://127.0.0.1:47821/ws";

async function requestJson<T>(
  path: string,
  init?: RequestInit,
): Promise<T | null> {
  try {
    const response = await fetchEngineWithRetry(`${ENGINE_HTTP_URL}${path}`, {
      ...init,
      headers: {
        ...(init?.body ? { "content-type": "application/json" } : {}),
        ...(init?.headers ?? {}),
      },
    });
    if (!response.ok) return null;
    if (response.status === 204) return null;
    return (await response.json()) as T;
  } catch {
    return null;
  }
}

export function fetchGroups(): Promise<ChatGroup[] | null> {
  return requestJson<ChatGroup[]>("/api/groups");
}

export function upsertGroup(group: ChatGroup): Promise<ChatGroup | null> {
  return requestJson<ChatGroup>(`/api/groups/${encodeURIComponent(group.id)}`, {
    method: "PUT",
    body: JSON.stringify(group),
  });
}

export async function deleteGroupFromChat(groupId: string): Promise<boolean> {
  try {
    const response = await fetchEngineWithRetry(
      `${ENGINE_HTTP_URL}/api/groups/${encodeURIComponent(groupId)}`,
      { method: "DELETE" },
    );
    return response.ok;
  } catch {
    return false;
  }
}

export function fetchGroupMessages(
  groupId: string,
): Promise<ChatMessage[] | null> {
  return requestJson<ChatMessage[]>(
    `/api/groups/${encodeURIComponent(groupId)}/messages`,
  );
}

export async function clearGroupMessages(groupId: string): Promise<boolean> {
  try {
    const response = await fetchEngineWithRetry(
      `${ENGINE_HTTP_URL}/api/groups/${encodeURIComponent(groupId)}/messages`,
      { method: "DELETE" },
    );
    return response.ok;
  } catch {
    return false;
  }
}

export function fetchGroupWarnings(
  groupId: string,
): Promise<WarningNoteItem[] | null> {
  return requestJson<WarningNoteItem[]>(
    `/api/groups/${encodeURIComponent(groupId)}/warnings`,
  );
}

export function fetchModels(): Promise<ModelProviderConfig[] | null> {
  return requestJson<ModelProviderConfig[]>("/api/models");
}

export function upsertModel(
  model: ModelProviderConfig,
): Promise<ModelProviderConfig | null> {
  return requestJson<ModelProviderConfig>(
    `/api/models/${encodeURIComponent(model.id)}`,
    {
      method: "PUT",
      body: JSON.stringify(model),
    },
  );
}

export async function deleteModel(id: string): Promise<boolean> {
  try {
    const response = await fetchEngineWithRetry(
      `${ENGINE_HTTP_URL}/api/models/${encodeURIComponent(id)}`,
      { method: "DELETE" },
    );
    return response.ok;
  } catch {
    return false;
  }
}

export async function discoverProviderModels(payload: {
  providerName?: string;
  baseUrl: string;
  apiKey: string;
}): Promise<{ ok: boolean; models?: DiscoveredModelItem[]; error?: string }> {
  try {
    const response = await fetchEngineWithRetry(`${ENGINE_HTTP_URL}/api/providers/discover`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    });
    const data = (await response.json()) as {
      ok?: boolean;
      models?: DiscoveredModelItem[];
      error?: string;
    };
    if (!response.ok || !data.ok) {
      return {
        ok: false,
        error: data.error || `Gagal mengambil daftar model (HTTP ${response.status}).`,
      };
    }
    return { ok: true, models: data.models ?? [] };
  } catch {
    return {
      ok: false,
      error: `Tidak dapat terhubung ke engine lokal (${ENGINE_HTTP_URL}). Pastikan engine berjalan.`,
    };
  }
}

export async function saveModelsBatch(
  models: ModelProviderConfig[],
): Promise<ModelProviderConfig[] | null> {
  const result = await requestJson<{ ok: boolean; models: ModelProviderConfig[] }>(
    "/api/models/batch",
    {
      method: "POST",
      body: JSON.stringify(models),
    },
  );
  return result?.models ?? null;
}

export function fetchAgents(): Promise<AgentProfileConfig[] | null> {
  return requestJson<AgentProfileConfig[]>("/api/agents");
}

export function upsertAgent(
  agent: AgentProfileConfig,
): Promise<AgentProfileConfig | null> {
  return requestJson<AgentProfileConfig>(
    `/api/agents/${encodeURIComponent(agent.id)}`,
    {
      method: "PUT",
      body: JSON.stringify(agent),
    },
  );
}

export async function fetchNotifications(): Promise<NotificationSettings | null> {
  const remote = await requestJson<NotificationSettings>("/api/notifications");
  if (!remote) return null;
  return {
    ...remote,
    volume:
      remote.volume <= 1 ? Math.round(remote.volume * 100) : remote.volume,
  };
}

export async function saveNotifications(
  settings: NotificationSettings,
): Promise<NotificationSettings | null> {
  const normalized: NotificationSettings = {
    ...settings,
    volume: Math.max(
      0,
      Math.min(1, settings.volume > 1 ? settings.volume / 100 : settings.volume),
    ),
  };
  const saved = await requestJson<NotificationSettings>("/api/notifications", {
    method: "PUT",
    body: JSON.stringify(normalized),
  });
  if (!saved) return null;
  return {
    ...saved,
    volume: saved.volume <= 1 ? Math.round(saved.volume * 100) : saved.volume,
  };
}

export function fetchUsage(
  filters: UsageFilterParams = {},
): Promise<UsageLogRecord[] | null> {
  const params = new URLSearchParams();
  if (filters.startDate) params.set("startDate", filters.startDate);
  if (filters.endDate) params.set("endDate", filters.endDate);
  if (filters.groupId) params.set("groupId", filters.groupId);
  if (filters.agentId) params.set("agentId", filters.agentId);
  if (filters.modelId) params.set("modelId", filters.modelId);
  const query = params.toString();
  return requestJson<UsageLogRecord[]>(
    `/api/usage${query ? `?${query}` : ""}`,
  );
}
