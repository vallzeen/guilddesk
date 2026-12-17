import { randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { resolve } from 'node:path';
import { WebSocket, WebSocketServer } from 'ws';
import { z } from 'zod';
import type {
  AgentProfileConfig, AttachmentItem, ChatGroup, ClientWsEvent, EngineWsEvent,
  ModelProviderConfig, NotificationSettings, UsageFilterParams,
} from '../shared/protocol.js';
import { openDatabase, type EngineDatabase } from './db/index.js';
import { GuildEngine } from './orchestrator/guildEngine.ts';
import { OpenAiStreamer, testModelConnection } from './orchestrator/openAiStream.ts';
import { createSqliteRepositoryPort, createWorkspaceToolPort } from './orchestrator/ports.ts';
import { TurnManager } from './orchestrator/turnManager.ts';
import { ContextManager } from './tools/contextManager.js';
import { resolveSandboxPath } from './tools/fsSandbox.js';
import { discoverProviderModels } from './tools/modelDiscovery.js';
import { TerminalRunner } from './tools/terminalRunner.js';

const id = z.string().min(1).max(200);
const createdAt = z.string().min(1);
const mode = z.enum(['safe', 'auto']);
const reasoning = z.enum(['off', 'low', 'medium', 'high']);
const groupSchema = z.object({
  id, name: z.string().min(1), directoryPath: z.string().min(1), initials: z.string(), gradientClass: z.string(),
  lastMessagePreview: z.string(), lastMessageAt: z.string(), unreadCount: z.number().int().nonnegative(),
  executionMode: mode, planApproved: z.boolean(),
}) satisfies z.ZodType<ChatGroup>;
const apiProtocol = z.enum(['openai-chat', 'openai-responses', 'anthropic', 'google']);
const modelSchema = z.object({
  id, label: z.string().min(1), providerName: z.string().optional(), baseUrl: z.url({ protocol: /^https?$/ }), apiKey: z.string(), modelId: z.string().min(1),
  apiProtocol: apiProtocol.optional(), providerAdapter: z.string().optional(),
  supportedReasoning: z.array(reasoning), contextWindow: z.number().int().positive(),
  rateLimitRpm: z.number().positive().optional(), tokenLimitTpm: z.number().positive().optional(),
  lastTestStatus: z.enum(['untested', 'ok', 'error']).optional(), lastLatencyMs: z.number().nonnegative().optional(),
}) satisfies z.ZodType<ModelProviderConfig>;
const discoverSchema = z.object({
  providerName: z.string().optional(),
  baseUrl: z.url({ protocol: /^https?$/ }),
  apiKey: z.string(),
});
const batchModelsSchema = z.union([
  z.array(modelSchema),
  z.object({ models: z.array(modelSchema) }),
]);
const agentSchema = z.object({
  id, role: z.enum(['lead', 'product', 'research', 'frontend', 'coder', 'security', 'reviewer', 'custom']),
  handle: z.string().min(1), displayName: z.string().min(1), avatarUrl: z.string().optional(),
  accentColor: z.string(), systemPrompt: z.string(), modelConfigId: z.string(), reasoningLevel: reasoning, enabled: z.boolean(),
}) satisfies z.ZodType<AgentProfileConfig>;
const attachmentSchema = z.object({
  id, name: z.string(), mimeType: z.string(), localPath: z.string().min(1), isImage: z.boolean(),
}) satisfies z.ZodType<AttachmentItem>;
const settingsSchema = z.object({
  enabled: z.boolean(), soundPreset: z.enum(['chime', 'pop', 'ping', 'custom']), customAudioPath: z.string().optional(),
  volume: z.number().min(0).max(1), notifyOnAgentReply: z.boolean(), notifyOnApprovalNeeded: z.boolean(),
}) satisfies z.ZodType<NotificationSettings>;
const usageFilter = z.object({
  startDate: createdAt.optional(), endDate: createdAt.optional(), groupId: id.optional(), agentId: id.optional(), modelId: id.optional(),
}) satisfies z.ZodType<UsageFilterParams>;
const clientEvent = z.discriminatedUnion('type', [
  z.object({ type: z.literal('chat:send'), groupId: id, clientMessageId: id.optional(), content: z.string().max(256 * 1024),
    mentions: z.array(z.string()).max(32), attachments: z.array(attachmentSchema).max(8) })
    .refine(event => event.content.trim() || event.attachments.length, 'Message or attachment required.'),
  z.object({ type: z.literal('chat:stop'), groupId: id }),
  z.object({ type: z.literal('chat:clear'), groupId: id }),
  z.object({ type: z.literal('group:delete'), groupId: id }),
  z.object({ type: z.literal('plan:decide'), groupId: id, planId: id, decision: z.enum(['approve', 'revise']), note: z.string().optional() }),
  z.object({ type: z.literal('terminal:decide'), groupId: id, execId: id, decision: z.enum(['approve', 'reject']) }),
  z.object({ type: z.literal('group:set_mode'), groupId: id, mode }),
  z.object({ type: z.literal('context:compact'), groupId: id, agentId: id.optional() }),
  z.object({ type: z.literal('model:test'), config: modelSchema }),
]) satisfies z.ZodType<ClientWsEvent>;

const defaultOrigins = [
  'http://localhost:1420', 'http://127.0.0.1:1420', 'http://tauri.localhost', 'https://tauri.localhost', 'tauri://localhost',
];
const bodyLimit = 512 * 1024;

class HttpError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

function json(response: ServerResponse, status: number, body: unknown) {
  response.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  response.end(JSON.stringify(body));
}

async function body(request: IncomingMessage) {
  if (request.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') {
    throw new HttpError(415, 'Expected application/json.');
  }
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > bodyLimit) {
      request.resume();
      throw new HttpError(413, 'Request body exceeds the size limit.');
    }
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

function requireItem<T>(item: T | undefined): T {
  if (item === undefined) throw new HttpError(404, 'Resource not found.');
  return item;
}

async function rest(
  request: IncomingMessage,
  url: URL,
  db: EngineDatabase,
  hooks?: { clearGroup?: (groupId: string) => void; deleteGroup?: (groupId: string) => boolean },
) {
  const method = request.method;
  if (method === 'GET' && url.pathname === '/health') return { ok: true };
  const match = /^\/api\/([^/]+)(?:\/([^/]+))?(?:\/([^/]+))?\/?$/.exec(url.pathname);
  if (!match) throw new HttpError(404, 'Route not found.');
  const [, collection, rawId, child] = match;
  const itemId = rawId ? decodeURIComponent(rawId) : undefined;
  if (collection === 'groups' && itemId && child) {
    requireItem(db.groups.get(itemId));
    if (method === 'GET' && child === 'messages') return db.messages.forGroup(itemId);
    if (method === 'GET' && child === 'warnings') return db.warnings.forGroup(itemId);
    if (method === 'DELETE' && child === 'messages') {
      if (hooks?.clearGroup) hooks.clearGroup(itemId);
      else db.clearGroupMessages(itemId);
      return { ok: true, groupId: itemId };
    }
  }
  if (child) throw new HttpError(404, 'Route not found.');
  if (collection === 'providers' && itemId === 'discover' && !child && method === 'POST') {
    const input = discoverSchema.parse(await body(request));
    try {
      const models = await discoverProviderModels(input);
      return { ok: true, models };
    } catch (error) {
      throw new HttpError(400, error instanceof Error ? error.message : 'Gagal mengambil daftar model dari provider.');
    }
  }
  if (collection === 'models' && itemId === 'batch' && !child && method === 'POST') {
    const parsed = batchModelsSchema.parse(await body(request));
    const list = Array.isArray(parsed) ? parsed : parsed.models;
    const saved = db.transaction(() => list.map((item) => db.models.save(item)));
    return { ok: true, models: saved };
  }
  if (collection === 'notifications' && !itemId) {
    if (method === 'GET') return db.notifications.get();
    if (method === 'PUT') return db.notifications.save(settingsSchema.parse(await body(request)));
  }
  if (collection === 'usage' && !itemId && method === 'GET') {
    return db.usage.filter(usageFilter.parse(Object.fromEntries(url.searchParams)));
  }
  const collectionMap = {
    groups: [db.groups, groupSchema],
    models: [db.models, modelSchema],
    agents: [db.agents, agentSchema],
  } as const;
  if (collection === 'groups' || collection === 'models' || collection === 'agents') {
    const [repository] = collectionMap[collection];
    if (method === 'GET') return itemId ? requireItem(repository.get(itemId)) : repository.list();
    if (method === 'DELETE' && itemId) {
      if (collection === 'groups') {
        const deleted = hooks?.deleteGroup ? hooks.deleteGroup(itemId) : db.deleteGroup(itemId);
        if (!deleted) throw new HttpError(404, 'Resource not found.');
        return { ok: true, groupId: itemId, filesDeleted: false };
      }
      if (!repository.delete(itemId)) throw new HttpError(404, 'Resource not found.');
      return { deleted: true, id: itemId };
    }
    if ((method === 'POST' && !itemId) || (method === 'PUT' && itemId)) {
      const payload = await body(request);
      const identifier = id.parse(payload?.id);
      if (itemId && identifier !== itemId) throw new HttpError(400, 'Resource ID does not match the URL.');
      if (method === 'POST' && repository.get(identifier)) throw new HttpError(409, 'Resource already exists.');
      switch (collection) {
        case 'groups': {
          const group = groupSchema.parse(payload);
          try {
            resolveSandboxPath(group, '.');
          } catch {
            throw new HttpError(400, 'Workspace must be an existing absolute directory.');
          }
          return db.groups.save(group);
        }
        case 'models': return db.models.save(modelSchema.parse(payload));
        case 'agents': return db.agents.save(agentSchema.parse(payload));
      }
    }
  }
  throw new HttpError(404, 'Route not found.');
}

interface ServerOptions {
  databasePath?: string;
  port?: number;
  origins?: Iterable<string>;
}

export async function startServer(options: ServerOptions = {}) {
  const db = openDatabase(options.databasePath ?? process.env.GUILDDESK_DB_PATH ?? resolve('data.local', 'guilddesk.sqlite'));
  const port = options.port ?? 47821;
  const origins = new Set(options.origins ?? defaultOrigins);
  const sockets = new WebSocketServer({ noServer: true, maxPayload: bodyLimit, perMessageDeflate: false });
  const operations = new Set<Promise<void>>();
  const send = (socket: WebSocket, payload: string) => {
    if (socket.readyState !== WebSocket.OPEN) return;
    if (socket.bufferedAmount > 2 * bodyLimit) socket.close(1008, 'Client receiver too slow');
    else socket.send(payload);
  };
  const emit = (event: EngineWsEvent) => {
    if (event.type === 'notify:sound') {
      const settings = db.notifications.get();
      if (
        !settings.enabled ||
        (event.reason === 'agent_reply' && !settings.notifyOnAgentReply) ||
        (event.reason === 'approval_required' && !settings.notifyOnApprovalNeeded)
      ) {
        return;
      }
    }
    const payload = JSON.stringify(event);
    for (const socket of sockets.clients) send(socket, payload);
  };
  const turnManager = new TurnManager();
  const contextManager = new ContextManager(db, emit);
  const terminal = new TerminalRunner(emit);
  const repository = createSqliteRepositoryPort(db, contextManager);
  const tools = createWorkspaceToolPort({ db, terminal, contextManager });
  const streamer = new OpenAiStreamer(fetch, {
    onProtocolHealed: (modelConfigId, healedProtocol, healedAdapter) => {
      const saved = db.models.get(modelConfigId);
      if (saved) {
        db.models.save({
          ...saved,
          apiProtocol: healedProtocol,
          providerAdapter: healedAdapter,
        });
      }
    },
  });
  const guildEngine = new GuildEngine({
    repository,
    tools,
    emit,
    model: streamer,
    turns: turnManager,
  });
  const clearGroup = (groupId: string) => {
    turnManager.stop(groupId);
    terminal.stop(groupId);
    guildEngine.clearGroupCache(groupId);
    db.clearGroupMessages(groupId);
    contextManager.resetGroup(groupId);
    emit({ type: 'chat:cleared', groupId });
  };
  const deleteGroup = (groupId: string): boolean => {
    if (!db.groups.get(groupId)) return false;
    turnManager.stop(groupId);
    terminal.stop(groupId);
    guildEngine.clearGroupCache(groupId);
    contextManager.removeGroup(groupId);
    const deleted = db.deleteGroup(groupId);
    if (deleted) emit({ type: 'group:deleted', groupId });
    return deleted;
  };
  const warnGroup = (groupId: string, agentId: string, error: unknown) => {
    const item = db.warnings.save({
      id: randomUUID(),
      groupId,
      sourceAgentId: agentId,
      severity: 'warning',
      title: 'Engine',
      description: error instanceof Error ? error.message : String(error),
      createdAt: new Date().toISOString(),
    });
    emit({ type: 'telemetry:warning', item });
  };
  const trusted = (request: IncomingMessage) => {
    const address = server.address();
    const actualPort = address && typeof address !== 'string' ? address.port : port;
    const host = request.headers.host?.toLowerCase();
    const origin = request.headers.origin;
    return (host === `127.0.0.1:${actualPort}` || host === `localhost:${actualPort}`) &&
      (!origin || origins.has(origin) || origin === `http://${host}`);
  };

  const server = createServer(async (request, response) => {
    if (!trusted(request)) {
      json(response, 403, { error: 'Untrusted host or origin.' });
      return;
    }
    const origin = request.headers.origin;
    if (origin) {
      response.setHeader('access-control-allow-origin', origin);
      response.setHeader('vary', 'Origin');
    }
    if (request.method === 'OPTIONS') {
      response.writeHead(204, {
        'access-control-allow-methods': 'GET, POST, PUT, DELETE, OPTIONS', 'access-control-allow-headers': 'content-type',
      }).end();
      return;
    }
    try {
      const url = new URL(request.url ?? '/', 'http://localhost');
      json(response, request.method === 'POST' ? 201 : 200, await rest(request, url, db, { clearGroup, deleteGroup }));
    } catch (error) {
      if (error instanceof HttpError) json(response, error.status, { error: error.message });
      else if (error instanceof SyntaxError || error instanceof URIError || error instanceof z.ZodError) {
        json(response, 400, { error: 'Invalid request payload or URL.' });
      } else {
        json(response, 500, { error: 'Engine storage error.' });
      }
    }
  });

  server.on('upgrade', (request, socket, head) => {
    if (!trusted(request) || !['/ws', '/'].includes(request.url ?? '')) {
      socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
      return;
    }
    sockets.handleUpgrade(request, socket, head, ws => sockets.emit('connection', ws));
  });
  sockets.on('connection', ws => {
    ws.on('error', () => ws.terminate());
    ws.on('message', (data, binary) => {
      let event: ClientWsEvent;
      try {
        if (binary) throw new Error('Expected JSON.');
        event = clientEvent.parse(JSON.parse(data.toString()));
      } catch {
        ws.close(1008, 'Invalid ClientWsEvent');
        return;
      }
      const work = (event.type === 'chat:clear'
        ? Promise.resolve().then(() => {
            if (!db.groups.get(event.groupId)) throw new Error('Group not found.');
            clearGroup(event.groupId);
          })
        : event.type === 'group:delete'
          ? Promise.resolve().then(() => {
              deleteGroup(event.groupId);
            })
        : event.type === 'model:test'
        ? testModelConnection(event.config).then(result => {
            const saved = db.models.get(event.config.id);
            if (saved && saved.baseUrl === event.config.baseUrl && saved.modelId === event.config.modelId) {
              db.models.save({
                ...saved,
                ...(result.detectedProtocol ? { apiProtocol: result.detectedProtocol } : {}),
                ...(result.detectedAdapter ? { providerAdapter: result.detectedAdapter } : {}),
                lastTestStatus: result.ok ? 'ok' : 'error',
                lastLatencyMs: result.latencyMs,
              });
            }
            send(ws, JSON.stringify({
              type: 'model:test_result',
              configId: event.config.id,
              ok: result.ok,
              latencyMs: result.latencyMs,
              ...(result.error ? { error: result.error } : {}),
              ...(result.detectedProtocol ? { detectedProtocol: result.detectedProtocol } : {}),
              ...(result.detectedAdapter ? { detectedAdapter: result.detectedAdapter } : {}),
            } satisfies EngineWsEvent));
          })
        : guildEngine.handle(event)
      ).catch(error => {
        if ('groupId' in event && db.groups.get(event.groupId)) warnGroup(event.groupId, 'lead', error);
        else ws.close(1008, 'Engine event could not be processed');
      });
      operations.add(work);
      void work.then(() => operations.delete(work), () => operations.delete(work));
    });
  });
  try {
    await new Promise<void>((ready, fail) => {
      server.once('error', fail);
      server.listen(port, '127.0.0.1', () => {
        server.off('error', fail);
        ready();
      });
    });
  } catch (error) {
    sockets.close();
    db.close();
    throw error;
  }

  let closing: Promise<void> | undefined;
  return {
    server, db, guildEngine, turnManager, contextManager, terminal, emit,
    close() {
      return closing ??= (async () => {
        for (const socket of sockets.clients) socket.terminate();
        sockets.close();
        const closed = new Promise<void>((done, fail) => server.close(error => error ? fail(error) : done()));
        try {
          turnManager.stopAll();
          terminal.stop();
          await Promise.allSettled([...operations]);
          await closed;
        } finally {
          db.close();
        }
      })();
    },
  };
}
