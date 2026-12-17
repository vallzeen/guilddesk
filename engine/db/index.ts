import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type {
  AgentProfileConfig, ChatGroup, ChatMessage, CoreAgentRole, ModelProviderConfig,
  NotificationSettings, UsageFilterParams, UsageLogRecord, WarningNoteItem,
} from '../../shared/protocol.js';

const tables = ['groups', 'messages', 'models', 'agents', 'notifications', 'warnings', 'usage'] as const;
type Table = typeof tables[number];

class Repository<T extends { id: string }> {
  constructor(private db: DatabaseSync, private table: Table) {}

  get(id: string): T | undefined {
    const row = this.db.prepare(`SELECT payload FROM ${this.table} WHERE id = ?`).get(id);
    return row && JSON.parse(row.payload as string);
  }

  save(item: T): T {
    this.db.prepare(`
      INSERT INTO ${this.table} (id, payload) VALUES (?, ?)
      ON CONFLICT(id) DO UPDATE SET payload = excluded.payload
    `).run(item.id, JSON.stringify(item));
    return item;
  }

  delete(id: string): boolean {
    const result = this.db.prepare(`DELETE FROM ${this.table} WHERE id = ?`).run(id);
    return Number(result.changes) > 0;
  }

  list(): T[] {
    return this.query();
  }

  forGroup(groupId: string): T[] {
    return this.query("WHERE json_extract(payload, '$.groupId') = ?", [groupId]);
  }

  protected query(where = '', params: string[] = []): T[] {
    return this.db.prepare(`SELECT payload FROM ${this.table} ${where} ORDER BY rowid`)
      .all(...params).map(row => JSON.parse(row.payload as string));
  }
}

export interface HistoryEntry {
  sequence: number;
  message: ChatMessage;
}

class Messages extends Repository<ChatMessage> {
  constructor(private connection: DatabaseSync) {
    super(connection, 'messages');
  }

  history(groupId: string, after = 0): HistoryEntry[] {
    return this.connection.prepare(`
      SELECT rowid AS sequence, payload FROM messages
      WHERE json_extract(payload, '$.groupId') = ? AND rowid > ?
      ORDER BY rowid
    `).all(groupId, after).map(row => ({
      sequence: row.sequence as number,
      message: JSON.parse(row.payload as string),
    }));
  }
}

class Models extends Repository<ModelProviderConfig> {
  constructor(private connection: DatabaseSync) {
    super(connection, 'models');
  }

  override get(id: string): ModelProviderConfig | undefined {
    const row = this.connection
      .prepare('SELECT payload, api_protocol, provider_adapter FROM models WHERE id = ?')
      .get(id);
    if (!row) return undefined;
    const item = JSON.parse(row.payload as string) as ModelProviderConfig;
    return {
      ...item,
      apiProtocol: item.apiProtocol ?? ((row.api_protocol as ModelProviderConfig['apiProtocol']) || 'openai-chat'),
      ...(item.providerAdapter ?? (row.provider_adapter as string | null)
        ? { providerAdapter: item.providerAdapter ?? (row.provider_adapter as string) }
        : {}),
    };
  }

  override save(item: ModelProviderConfig): ModelProviderConfig {
    const normalized: ModelProviderConfig = {
      ...item,
      apiProtocol: item.apiProtocol ?? 'openai-chat',
    };
    this.connection.prepare(`
      INSERT INTO models (id, payload, api_protocol, provider_adapter) VALUES (?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        payload = excluded.payload,
        api_protocol = excluded.api_protocol,
        provider_adapter = excluded.provider_adapter
    `).run(
      normalized.id,
      JSON.stringify(normalized),
      normalized.apiProtocol ?? 'openai-chat',
      normalized.providerAdapter ?? null,
    );
    return normalized;
  }

  override list(): ModelProviderConfig[] {
    return this.connection
      .prepare('SELECT payload, api_protocol, provider_adapter FROM models ORDER BY rowid')
      .all()
      .map((row) => {
        const item = JSON.parse(row.payload as string) as ModelProviderConfig;
        return {
          ...item,
          apiProtocol: item.apiProtocol ?? ((row.api_protocol as ModelProviderConfig['apiProtocol']) || 'openai-chat'),
          ...(item.providerAdapter ?? (row.provider_adapter as string | null)
            ? { providerAdapter: item.providerAdapter ?? (row.provider_adapter as string) }
            : {}),
        };
      });
  }
}

class Usage extends Repository<UsageLogRecord> {
  constructor(db: DatabaseSync) {
    super(db, 'usage');
  }

  filter(filters: UsageFilterParams = {}): UsageLogRecord[] {
    const conditions: string[] = [];
    const params: string[] = [];
    for (const field of ['groupId', 'agentId', 'modelId'] as const) {
      if (filters[field] !== undefined) {
        conditions.push(`json_extract(payload, '$.${field}') = ?`);
        params.push(filters[field]);
      }
    }
    if (filters.startDate) {
      conditions.push("julianday(json_extract(payload, '$.createdAt')) >= julianday(?)");
      params.push(filters.startDate);
    }
    if (filters.endDate) {
      const day = /^\d{4}-\d{2}-\d{2}$/.test(filters.endDate);
      conditions.push(day
        ? "julianday(json_extract(payload, '$.createdAt')) < julianday(?, '+1 day')"
        : "julianday(json_extract(payload, '$.createdAt')) <= julianday(?)");
      params.push(filters.endDate);
    }
    return this.query(conditions.length ? `WHERE ${conditions.join(' AND ')}` : '', params);
  }
}

export interface ContextSnapshot {
  through: number;
  summary: string;
}

const defaultAgents: Record<CoreAgentRole, [string, string, string]> = {
  lead: ['Lead', '#4a65f2', 'Coordinate the team and turn the user’s goals into an actionable plan.'],
  product: ['Product', '#8b5cf6', 'Clarify requirements, priorities, and acceptance criteria.'],
  research: ['Research', '#06b6d4', 'Research documentation and report findings with sources.'],
  frontend: ['Frontend', '#ec4899', 'Design and implement accessible user interfaces.'],
  coder: ['Coder', '#10b981', 'Implement and verify maintainable changes.'],
  security: ['Security', '#f59e0b', 'Review the project for security and privacy issues.'],
  reviewer: ['Reviewer', '#f97316', 'Review changes for correctness and regressions.'],
};

const defaults: NotificationSettings = {
  enabled: true, soundPreset: 'chime', volume: 0.5,
  notifyOnAgentReply: true, notifyOnApprovalNeeded: true,
};

export function openDatabase(filename: string) {
  if (filename !== ':memory:') mkdirSync(dirname(filename), { recursive: true });
  const db = new DatabaseSync(filename);
  db.exec('PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL;');
  const groups = new Repository<ChatGroup>(db, 'groups');
  const messages = new Messages(db);
  const models = new Models(db);
  const agents = new Repository<AgentProfileConfig>(db, 'agents');
  const notifications = new Repository<NotificationSettings & { id: string }>(db, 'notifications');
  const warnings = new Repository<WarningNoteItem>(db, 'warnings');
  const usage = new Usage(db);

  function transaction<T>(work: () => T): T {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = work();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  try {
    transaction(() => {
      for (const table of tables) {
        db.exec(`
          CREATE TABLE IF NOT EXISTS ${table} (
            id TEXT PRIMARY KEY NOT NULL, payload TEXT NOT NULL CHECK (json_valid(payload))
          ) STRICT
        `);
      }
      try {
        db.exec("ALTER TABLE models ADD COLUMN api_protocol TEXT DEFAULT 'openai-chat'");
      } catch {
        // Column already exists
      }
      try {
        db.exec('ALTER TABLE models ADD COLUMN provider_adapter TEXT');
      } catch {
        // Column already exists
      }
      for (const table of ['messages', 'warnings', 'usage']) {
        db.exec(`CREATE INDEX IF NOT EXISTS ${table}_group ON ${table}(json_extract(payload, '$.groupId'))`);
      }
      db.exec(`
        CREATE TABLE IF NOT EXISTS context_snapshots (
          group_id TEXT NOT NULL, agent_scope TEXT NOT NULL, through INTEGER NOT NULL,
          summary TEXT NOT NULL, PRIMARY KEY (group_id, agent_scope)
        ) STRICT
      `);
      if (db.prepare('PRAGMA user_version').get()?.user_version === 0) {
        if (!notifications.get('default')) notifications.save({ id: 'default', ...defaults });
        for (const role of Object.keys(defaultAgents) as CoreAgentRole[]) {
          const [displayName, accentColor, systemPrompt] = defaultAgents[role];
          if (!agents.get(role)) agents.save({
            id: role, role, handle: `@${role}`, displayName, accentColor, systemPrompt,
            modelConfigId: '', reasoningLevel: 'off', enabled: true,
          });
        }
        db.exec('PRAGMA user_version = 1');
      }
    });
  } catch (error) {
    db.close();
    throw error;
  }

  function clearGroupMessages(groupId: string): void {
    transaction(() => {
      db.prepare("DELETE FROM messages WHERE json_extract(payload, '$.groupId') = ?").run(groupId);
      db.prepare('DELETE FROM context_snapshots WHERE group_id = ?').run(groupId);
      db.prepare("DELETE FROM warnings WHERE json_extract(payload, '$.groupId') = ?").run(groupId);
      const group = groups.get(groupId);
      if (group) {
        groups.save({
          ...group,
          planApproved: false,
          runStatus: 'idle',
          lastMessagePreview: 'Obrolan dibersihkan',
          lastMessageAt: new Date().toISOString(),
          unreadCount: 0,
        });
      }
    });
  }

  function deleteGroup(groupId: string): boolean {
    return transaction(() => {
      if (!groups.get(groupId)) return false;
      db.prepare("DELETE FROM messages WHERE json_extract(payload, '$.groupId') = ?").run(groupId);
      db.prepare("DELETE FROM warnings WHERE json_extract(payload, '$.groupId') = ?").run(groupId);
      db.prepare("DELETE FROM usage WHERE json_extract(payload, '$.groupId') = ?").run(groupId);
      db.prepare('DELETE FROM context_snapshots WHERE group_id = ?').run(groupId);
      groups.delete(groupId);
      return true;
    });
  }

  return {
    groups, messages, models, agents, warnings, usage, transaction, clearGroupMessages, deleteGroup,
    close: () => db.close(),
    notifications: {
      get(): NotificationSettings {
        const { id: _id, ...settings } = notifications.get('default') ?? { id: 'default', ...defaults };
        return settings;
      },
      save(settings: NotificationSettings): NotificationSettings {
        notifications.save({ ...settings, id: 'default' });
        return settings;
      },
    },
    snapshots: {
      get(groupId: string, agentId?: string): ContextSnapshot | undefined {
        const row = db.prepare(`
          SELECT through, summary FROM context_snapshots
          WHERE group_id = ? AND agent_scope IN ('', ?)
          ORDER BY through DESC, agent_scope DESC LIMIT 1
        `).get(groupId, agentId ?? '');
        return row && { through: row.through as number, summary: row.summary as string };
      },
      save(groupId: string, snapshot: ContextSnapshot, agentId?: string) {
        db.prepare(`
          INSERT INTO context_snapshots VALUES (?, ?, ?, ?)
          ON CONFLICT(group_id, agent_scope) DO UPDATE SET
            through = excluded.through, summary = excluded.summary
          WHERE excluded.through >= context_snapshots.through
        `).run(groupId, agentId ?? '', snapshot.through, snapshot.summary);
      },
    },
  };
}

export type EngineDatabase = ReturnType<typeof openDatabase>;
