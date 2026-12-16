import type {
  AgentActivityLog,
  AgentContextTelemetry,
  ChatGroup,
  ChatMessage,
  CoreAgentRole,
  WarningNoteItem,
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

export const INITIAL_GROUPS: ChatGroup[] = [
  {
    id: "grp-guilddesk-app",
    name: "GuildDesk App",
    directoryPath: "D:/Projects/guilddesk",
    initials: "GA",
    gradientClass: GROUP_GRADIENTS[0],
    lastMessagePreview: "Rencana refactor modul WebSocket siap ditinjau.",
    lastMessageAt: "09:42",
    unreadCount: 2,
    executionMode: "safe",
    planApproved: false,
  },
  {
    id: "grp-payment-api",
    name: "Payment Gateway",
    directoryPath: "D:/Projects/payment-gateway",
    initials: "PG",
    gradientClass: GROUP_GRADIENTS[1],
    lastMessagePreview: "Security Auditor selesai memeriksa validasi webhook.",
    lastMessageAt: "Kemarin",
    unreadCount: 0,
    executionMode: "safe",
    planApproved: true,
  },
  {
    id: "grp-mobile-kit",
    name: "Design System",
    directoryPath: "D:/Projects/design-system",
    initials: "DS",
    gradientClass: GROUP_GRADIENTS[2],
    lastMessagePreview: "Token warna tema terang sudah disinkronkan.",
    lastMessageAt: "Sen",
    unreadCount: 0,
    executionMode: "auto",
    planApproved: true,
  },
];

export const INITIAL_MESSAGES: Record<string, ChatMessage[]> = {
  "grp-guilddesk-app": [
    {
      id: "msg-1",
      groupId: "grp-guilddesk-app",
      senderType: "user",
      content:
        "@lead @frontend Tolong siapkan rencana implementasi antarmuka ruang obrolan 3-kolom dan pastikan semua event WebSocket terhubung rapi.",
      mentions: ["@lead", "@frontend"],
      attachments: [],
      createdAt: "2026-12-17T09:38:00.000Z",
    },
    {
      id: "msg-2",
      groupId: "grp-guilddesk-app",
      senderType: "agent",
      agentId: "lead",
      content:
        "Saya telah menyusun rencana eksekusi lintas agent untuk workspace Ruang Obrolan. Silakan tinjau langkah-langkah berikut sebelum eksekusi dimulai.",
      mentions: [],
      attachments: [],
      planProposal: {
        id: "plan-101",
        title: "Rencana Eksekusi: Chat Workspace & Telemetry Bridge",
        status: "pending",
        steps: [
          {
            id: "step-1",
            title: "Susun komponen UI primitif berbasis design tokens",
            assignedTo: "@frontend",
            done: true,
          },
          {
            id: "step-2",
            title: "Hubungkan stream percakapan & approval gate ke ws://localhost:47821",
            assignedTo: "@coder",
            done: false,
          },
          {
            id: "step-3",
            title: "Audit izin perintah terminal pada Safe Mode",
            assignedTo: "@security",
            done: false,
          },
        ],
      },
      createdAt: "2026-12-17T09:39:15.000Z",
    },
    {
      id: "msg-3",
      groupId: "grp-guilddesk-app",
      senderType: "agent",
      agentId: "coder",
      content:
        "Saya memerlukan persetujuan untuk menjalankan pemeriksaan TypeScript dan build bundel sebelum menerapkan perubahan berikutnya.",
      mentions: [],
      attachments: [],
      terminalExecution: {
        id: "exec-201",
        command: "npm run build",
        cwd: "D:/Projects/guilddesk",
        stdout: "> tauri-app@0.1.0 build\n> tsc && vite build\n",
        stderr: "",
        status: "waiting_approval",
      },
      createdAt: "2026-12-17T09:40:40.000Z",
    },
    {
      id: "msg-4",
      groupId: "grp-guilddesk-app",
      senderType: "agent",
      agentId: "frontend",
      content:
        "Perubahan tata letak 3-kolom dan token warna tema gelap/terang sudah dirangkum pada ringkasan berkas berikut.",
      mentions: [],
      attachments: [],
      fileDiffs: [
        {
          filePath: "src/components/NavigationRail.tsx",
          action: "created",
          additions: 118,
          deletions: 0,
        },
        {
          filePath: "src/features/chat/ChatWorkspace.tsx",
          action: "modified",
          additions: 84,
          deletions: 12,
        },
        {
          filePath: "src/styles/legacy.css",
          action: "deleted",
          additions: 0,
          deletions: 45,
        },
      ],
      createdAt: "2026-12-17T09:42:05.000Z",
    },
  ],
  "grp-payment-api": [
    {
      id: "msg-p1",
      groupId: "grp-payment-api",
      senderType: "agent",
      agentId: "security",
      content:
        "Verifikasi HMAC signature untuk endpoint webhook sudah lolos semua skenario uji replay attack.",
      mentions: [],
      attachments: [],
      createdAt: "2026-12-16T16:20:00.000Z",
    },
  ],
  "grp-mobile-kit": [
    {
      id: "msg-m1",
      groupId: "grp-mobile-kit",
      senderType: "agent",
      agentId: "frontend",
      content:
        "Seluruh token kontras Light & Dark mode memenuhi standar AA.",
      mentions: [],
      attachments: [],
      createdAt: "2026-12-15T11:10:00.000Z",
    },
  ],
};

export const INITIAL_CONTEXT_TELEMETRY: AgentContextTelemetry[] = [
  {
    agentId: "lead",
    usedTokens: 48200,
    maxTokens: 128000,
    systemPromptTokens: 4200,
    activeContextTokens: 32000,
    fileBufferTokens: 12000,
  },
  {
    agentId: "product",
    usedTokens: 21400,
    maxTokens: 128000,
    systemPromptTokens: 3100,
    activeContextTokens: 15300,
    fileBufferTokens: 3000,
  },
  {
    agentId: "research",
    usedTokens: 36800,
    maxTokens: 128000,
    systemPromptTokens: 2900,
    activeContextTokens: 24900,
    fileBufferTokens: 9000,
  },
  {
    agentId: "frontend",
    usedTokens: 74500,
    maxTokens: 128000,
    systemPromptTokens: 3800,
    activeContextTokens: 44700,
    fileBufferTokens: 26000,
  },
  {
    agentId: "coder",
    usedTokens: 89600,
    maxTokens: 128000,
    systemPromptTokens: 4100,
    activeContextTokens: 51500,
    fileBufferTokens: 34000,
  },
  {
    agentId: "security",
    usedTokens: 19200,
    maxTokens: 128000,
    systemPromptTokens: 3400,
    activeContextTokens: 11800,
    fileBufferTokens: 4000,
  },
  {
    agentId: "reviewer",
    usedTokens: 28900,
    maxTokens: 128000,
    systemPromptTokens: 3200,
    activeContextTokens: 18700,
    fileBufferTokens: 7000,
  },
];

export const INITIAL_ACTIVITIES: AgentActivityLog[] = [
  {
    id: "act-1",
    groupId: "grp-guilddesk-app",
    agentId: "lead",
    status: "thinking",
    detail: "Menunggu persetujuan Plan Approval Gate dari pengguna",
    updatedAt: "2026-12-17T09:39:15.000Z",
  },
  {
    id: "act-2",
    groupId: "grp-guilddesk-app",
    agentId: "coder",
    status: "running_cmd",
    detail: "Menunggu izin eksekusi `npm run build` di Safe Mode",
    updatedAt: "2026-12-17T09:40:40.000Z",
  },
  {
    id: "act-3",
    groupId: "grp-guilddesk-app",
    agentId: "frontend",
    status: "coding",
    detail: "Menyelesaikan komponen stream percakapan & token tema",
    updatedAt: "2026-12-17T09:42:05.000Z",
  },
  {
    id: "act-4",
    groupId: "grp-guilddesk-app",
    agentId: "security",
    status: "auditing",
    detail: "Memantau daftar perintah terminal pada mode Safe Mode",
    updatedAt: "2026-12-17T09:42:10.000Z",
  },
];

export const INITIAL_WARNINGS: WarningNoteItem[] = [
  {
    id: "warn-1",
    groupId: "grp-guilddesk-app",
    sourceAgentId: "security",
    severity: "warning",
    title: "Perintah Terminal Menunggu Persetujuan",
    description:
      "Mode Safe Mode aktif. Eksekusi `npm run build` memerlukan konfirmasi manual sebelum dijalankan.",
    createdAt: "2026-12-17T09:40:45.000Z",
  },
  {
    id: "warn-2",
    groupId: "grp-guilddesk-app",
    sourceAgentId: "coder",
    severity: "info",
    title: "Context Window Mendekati 70%",
    description:
      "Penggunaan konteks Systems Coder mencapai 70%. Pertimbangkan klik Compact untuk menjaga respons tetap hemat token.",
    createdAt: "2026-12-17T09:41:20.000Z",
  },
];
