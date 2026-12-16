import type {
  AgentContextTelemetry,
  CoreAgentRole,
} from "../../../shared/protocol";

export interface CoreAgentMeta {
  id: CoreAgentRole;
  role: CoreAgentRole;
  handle: string;
  displayName: string;
  roleTitle: string;
  initials: string;
  colorVar: string;
  hexColor: string;
}

export const CORE_AGENTS: CoreAgentMeta[] = [
  {
    id: "lead",
    role: "lead",
    handle: "@lead",
    displayName: "Lead Architect",
    roleTitle: "Koordinator & Arsitektur",
    initials: "LA",
    colorVar: "var(--agent-lead)",
    hexColor: "#4a65f2",
  },
  {
    id: "product",
    role: "product",
    handle: "@product",
    displayName: "Product Strategist",
    roleTitle: "Spesifikasi & Alur Produk",
    initials: "PS",
    colorVar: "var(--agent-product)",
    hexColor: "#8b5cf6",
  },
  {
    id: "research",
    role: "research",
    handle: "@research",
    displayName: "Research Analyst",
    roleTitle: "Riset & Analisis Teknis",
    initials: "RA",
    colorVar: "var(--agent-research)",
    hexColor: "#06b6d4",
  },
  {
    id: "frontend",
    role: "frontend",
    handle: "@frontend",
    displayName: "Frontend Engineer",
    roleTitle: "UI/UX & Komponen Web",
    initials: "FE",
    colorVar: "var(--agent-frontend)",
    hexColor: "#ec4899",
  },
  {
    id: "coder",
    role: "coder",
    handle: "@coder",
    displayName: "Systems Coder",
    roleTitle: "Implementasi & Integrasi",
    initials: "SC",
    colorVar: "var(--agent-coder)",
    hexColor: "#10b981",
  },
  {
    id: "security",
    role: "security",
    handle: "@security",
    displayName: "Security Auditor",
    roleTitle: "Audit Keamanan & Guardrail",
    initials: "SA",
    colorVar: "var(--agent-security)",
    hexColor: "#f59e0b",
  },
  {
    id: "reviewer",
    role: "reviewer",
    handle: "@reviewer",
    displayName: "Code Reviewer",
    roleTitle: "Review Kualitas & Testing",
    initials: "CR",
    colorVar: "var(--agent-reviewer)",
    hexColor: "#f97316",
  },
];

export const CORE_AGENT_MAP: Record<string, CoreAgentMeta> = Object.fromEntries(
  CORE_AGENTS.map((a) => [a.id, a]),
);

export const MENTION_OPTIONS = [
  {
    handle: "@all",
    label: "Semua Agent",
    description: "Libatkan seluruh 7 agent aktif dalam diskusi",
    color: "var(--accent-primary)",
    initials: "ALL",
  },
  ...CORE_AGENTS.map((a) => ({
    handle: a.handle,
    label: a.displayName,
    description: a.roleTitle,
    color: a.colorVar,
    initials: a.initials,
  })),
];

export const GROUP_GRADIENTS = [
  "from-[#4a65f2] to-[#7c3aed]",
  "from-[#06b6d4] to-[#3b82f6]",
  "from-[#ec4899] to-[#8b5cf6]",
  "from-[#10b981] to-[#06b6d4]",
  "from-[#f59e0b] to-[#ef4444]",
  "from-[#6366f1] to-[#ec4899]",
];

export function computeInitials(name: string): string {
  const words = name
    .trim()
    .split(/[\s_-]+/)
    .filter(Boolean);
  if (words.length === 0) return "GD";
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return (words[0][0] + words[1][0]).toUpperCase();
}

export function createZeroContextTelemetry(): AgentContextTelemetry[] {
  return CORE_AGENTS.map((agent) => ({
    agentId: agent.id,
    usedTokens: 0,
    maxTokens: 128000,
    systemPromptTokens: 0,
    activeContextTokens: 0,
    fileBufferTokens: 0,
  }));
}
