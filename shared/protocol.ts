export type CoreAgentRole =
  | 'lead'
  | 'product'
  | 'research'
  | 'frontend'
  | 'coder'
  | 'security'
  | 'reviewer';

export type ReasoningLevel = 'off' | 'low' | 'medium' | 'high';
export type ExecutionMode = 'safe' | 'auto';
export type NavPage = 'chat' | 'notifications' | 'agents' | 'models' | 'usage';
export type ApiProtocolFormat =
  | 'openai-chat'
  | 'openai-responses'
  | 'anthropic'
  | 'google';

export interface ModelProviderConfig {
  id: string;
  label: string;
  providerName?: string;
  baseUrl: string;
  apiKey: string;
  modelId: string;
  apiProtocol?: ApiProtocolFormat;
  providerAdapter?: string;
  supportedReasoning: ReasoningLevel[];
  contextWindow: number;
  rateLimitRpm?: number;
  tokenLimitTpm?: number;
  lastTestStatus?: 'untested' | 'ok' | 'error';
  lastLatencyMs?: number;
}

export interface DiscoveredModelItem {
  modelId: string;
  displayName: string;
  apiProtocol: ApiProtocolFormat;
  providerAdapter: string;
  contextWindow: number;
  supportedReasoning: ReasoningLevel[];
  rateLimitRpm?: number;
  tokenLimitTpm?: number;
  isFree?: boolean;
  metadataSource: 'api' | 'inferred';
}

export interface AgentProfileConfig {
  id: string;
  role: CoreAgentRole | 'custom';
  handle: string;
  displayName: string;
  avatarUrl?: string;
  accentColor: string;
  systemPrompt: string;
  modelConfigId: string;
  reasoningLevel: ReasoningLevel;
  enabled: boolean;
}

export interface NotificationSettings {
  enabled: boolean;
  soundPreset: 'chime' | 'pop' | 'ping' | 'custom';
  customAudioPath?: string;
  volume: number;
  notifyOnAgentReply: boolean;
  notifyOnApprovalNeeded: boolean;
}

export interface ChatGroup {
  id: string;
  name: string;
  directoryPath: string;
  initials: string;
  gradientClass: string;
  lastMessagePreview: string;
  lastMessageAt: string;
  unreadCount: number;
  executionMode: ExecutionMode;
  planApproved: boolean;
  runStatus?: 'running' | 'idle' | 'stopped';
}

export interface AttachmentItem {
  id: string;
  name: string;
  mimeType: string;
  localPath: string;
  isImage: boolean;
}

export interface PlanProposal {
  id: string;
  title: string;
  steps: { id: string; title: string; assignedTo: string; done: boolean }[];
  status: 'pending' | 'approved' | 'revision_requested';
}

export interface TerminalExecution {
  id: string;
  command: string;
  cwd: string;
  stdout: string;
  stderr: string;
  status: 'waiting_approval' | 'running' | 'success' | 'rejected' | 'error';
  exitCode?: number;
}

export interface FileDiffSummary {
  filePath: string;
  action: 'created' | 'modified' | 'deleted';
  additions: number;
  deletions: number;
}

export interface MessageTokenUsage {
  system: number;
  context: number;
  buffer: number;
  output: number;
  total: number;
  contextWindow: number;
  estimated?: boolean;
  /** Request terakhir, terpisah dari akumulasi biaya seluruh putaran pada bubble. */
  lastRequest?: {
    modelConfigId: string;
    modelId: string;
    promptTokens: number;
    outputTokens: number;
    estimatedPromptTokens: number;
  };
}

export interface ToolLogEntry {
  tool: string;
  target?: string;
  status: 'running' | 'ok' | 'error' | 'rejected' | 'info';
  detail: string;
  durationMs?: number;
  errorCode?: string;
}

export interface ChatMessage {
  id: string;
  groupId: string;
  senderType: 'user' | 'agent' | 'system';
  agentId?: string;
  content: string;
  mentions: string[];
  attachments: AttachmentItem[];
  planProposal?: PlanProposal;
  terminalExecution?: TerminalExecution;
  fileDiffs?: FileDiffSummary[];
  createdAt: string;
  isStreaming?: boolean;
  tokenUsage?: MessageTokenUsage;
  toolLog?: ToolLogEntry;
  fatal?: boolean;
}

export interface AgentContextTelemetry {
  agentId: string;
  usedTokens: number;
  maxTokens: number;
  systemPromptTokens: number;
  activeContextTokens: number;
  fileBufferTokens: number;
}

export interface AgentActivityLog {
  id: string;
  groupId: string;
  agentId: string;
  status: 'idle' | 'thinking' | 'researching' | 'coding' | 'running_cmd' | 'auditing';
  detail: string;
  updatedAt: string;
}

export interface WarningNoteItem {
  id: string;
  groupId: string;
  sourceAgentId: string;
  severity: 'info' | 'warning' | 'critical';
  title: string;
  description: string;
  createdAt: string;
}

export interface UsageLogRecord {
  id: string;
  groupId: string;
  agentId: string;
  modelId: string;
  promptTokens: number;
  completionTokens: number;
  reasoningTokens: number;
  estimatedCostIdr: number;
  createdAt: string;
}

export interface UsageFilterParams {
  startDate?: string;
  endDate?: string;
  groupId?: string;
  agentId?: string;
  modelId?: string;
}

export type ClientWsEvent =
  | { type: 'chat:send'; groupId: string; clientMessageId?: string; content: string; mentions: string[]; attachments: AttachmentItem[] }
  | { type: 'chat:stop'; groupId: string }
  | { type: 'chat:clear'; groupId: string }
  | { type: 'group:delete'; groupId: string }
  | { type: 'plan:decide'; groupId: string; planId: string; decision: 'approve' | 'revise'; note?: string }
  | { type: 'terminal:decide'; groupId: string; execId: string; decision: 'approve' | 'reject' }
  | { type: 'group:set_mode'; groupId: string; mode: ExecutionMode }
  | { type: 'context:compact'; groupId: string; agentId?: string }
  | { type: 'model:test'; config: ModelProviderConfig };

export type EngineWsEvent =
  | { type: 'run:status'; groupId: string; status: 'running' | 'idle' | 'stopped' }
  | { type: 'message:upsert'; message: ChatMessage }
  | { type: 'message:delete'; groupId: string; messageId: string }
  | { type: 'chat:cleared'; groupId: string }
  | { type: 'group:deleted'; groupId: string }
  | { type: 'message:chunk'; groupId: string; messageId: string; delta: string }
  | { type: 'terminal:output'; groupId: string; execId: string; stream: 'stdout' | 'stderr'; chunk: string }
  | { type: 'telemetry:context'; groupId: string; items: AgentContextTelemetry[] }
  | { type: 'telemetry:activity'; item: AgentActivityLog }
  | { type: 'telemetry:warning'; item: WarningNoteItem }
  | {
      type: 'model:test_result';
      configId: string;
      ok: boolean;
      latencyMs: number;
      error?: string;
      detectedProtocol?: ApiProtocolFormat;
      detectedAdapter?: string;
    }
  | { type: 'notify:sound'; reason: 'agent_reply' | 'approval_required' };
