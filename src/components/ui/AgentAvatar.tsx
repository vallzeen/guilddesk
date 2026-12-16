import React from "react";
import {
  BookOpen,
  Bot,
  Bug,
  CheckCircle2,
  ClipboardCheck,
  Code2,
  Compass,
  Cpu,
  Crown,
  Globe,
  KeyRound,
  Layers,
  LayoutGrid,
  Lightbulb,
  LockKeyhole,
  Map as MapIcon,
  MonitorSmartphone,
  Network,
  Palette,
  PenTool,
  Radar,
  Scale,
  ScanEye,
  Server,
  ShieldCheck,
  Sparkles,
  Target,
  Telescope,
  Terminal,
  type LucideIcon,
} from "lucide-react";
import type { CoreAgentRole } from "../../../shared/protocol";

export interface AgentAvatarPreset {
  id: string;
  label: string;
  icon: LucideIcon;
}

export const AGENT_AVATAR_PRESETS: Record<
  CoreAgentRole | "custom",
  AgentAvatarPreset[]
> = {
  lead: [
    { id: "preset:lead-compass", label: "Compass", icon: Compass },
    { id: "preset:lead-network", label: "Network Hub", icon: Network },
    { id: "preset:lead-crown", label: "Crown", icon: Crown },
    { id: "preset:lead-target", label: "Command Target", icon: Target },
  ],
  product: [
    { id: "preset:product-layers", label: "Layers", icon: Layers },
    { id: "preset:product-lightbulb", label: "Lightbulb", icon: Lightbulb },
    { id: "preset:product-map", label: "Roadmap", icon: MapIcon },
    { id: "preset:product-sparkles", label: "Sparkles", icon: Sparkles },
  ],
  research: [
    { id: "preset:research-radar", label: "Radar", icon: Radar },
    { id: "preset:research-telescope", label: "Telescope", icon: Telescope },
    { id: "preset:research-globe", label: "Search Globe", icon: Globe },
    { id: "preset:research-book", label: "BookOpen", icon: BookOpen },
  ],
  frontend: [
    { id: "preset:frontend-layout", label: "LayoutGrid", icon: LayoutGrid },
    { id: "preset:frontend-palette", label: "Palette", icon: Palette },
    {
      id: "preset:frontend-monitor",
      label: "MonitorSmartphone",
      icon: MonitorSmartphone,
    },
    { id: "preset:frontend-pen", label: "PenTool", icon: PenTool },
  ],
  coder: [
    { id: "preset:coder-terminal", label: "Terminal", icon: Terminal },
    { id: "preset:coder-code", label: "Code2", icon: Code2 },
    { id: "preset:coder-cpu", label: "Cpu", icon: Cpu },
    { id: "preset:coder-server", label: "Server", icon: Server },
  ],
  security: [
    { id: "preset:security-shield", label: "ShieldCheck", icon: ShieldCheck },
    { id: "preset:security-lock", label: "LockKeyhole", icon: LockKeyhole },
    { id: "preset:security-scan", label: "ScanEye", icon: ScanEye },
    { id: "preset:security-key", label: "KeyRound", icon: KeyRound },
  ],
  reviewer: [
    { id: "preset:reviewer-bug", label: "Bug", icon: Bug },
    { id: "preset:reviewer-check", label: "CheckCircle2", icon: CheckCircle2 },
    {
      id: "preset:reviewer-clipboard",
      label: "ClipboardCheck",
      icon: ClipboardCheck,
    },
    { id: "preset:reviewer-scale", label: "Scale", icon: Scale },
  ],
  custom: [
    { id: "preset:custom-bot", label: "Bot", icon: Bot },
    { id: "preset:custom-sparkles", label: "Sparkles", icon: Sparkles },
    { id: "preset:custom-compass", label: "Compass", icon: Compass },
    { id: "preset:custom-terminal", label: "Terminal", icon: Terminal },
  ],
};

const PRESET_ICON_MAP: Record<string, LucideIcon> = Object.fromEntries(
  Object.values(AGENT_AVATAR_PRESETS)
    .flat()
    .map((preset) => [preset.id, preset.icon]),
);

export const DEFAULT_ROLE_AVATAR_PRESET: Record<
  CoreAgentRole | "custom",
  string
> = {
  lead: "preset:lead-compass",
  product: "preset:product-layers",
  research: "preset:research-radar",
  frontend: "preset:frontend-layout",
  coder: "preset:coder-terminal",
  security: "preset:security-shield",
  reviewer: "preset:reviewer-check",
  custom: "preset:custom-bot",
};

export type AgentAvatarSize = "xs" | "sm" | "md" | "lg";

const SIZE_CLASSES: Record<
  AgentAvatarSize,
  { box: string; icon: number; text: string }
> = {
  xs: { box: "h-5 w-5", icon: 12, text: "text-[10px]" },
  sm: { box: "h-7 w-7", icon: 14, text: "text-[11px]" },
  md: { box: "h-8 w-8", icon: 16, text: "text-xs" },
  lg: { box: "h-11 w-11", icon: 20, text: "text-sm" },
};

export interface AgentAvatarProps {
  avatarUrl?: string;
  role?: CoreAgentRole | "custom";
  accentColor?: string;
  displayName?: string;
  initials?: string;
  size?: AgentAvatarSize;
  className?: string;
}

export const AgentAvatar: React.FC<AgentAvatarProps> = ({
  avatarUrl,
  role,
  accentColor = "var(--accent-primary)",
  displayName = "Agent",
  initials,
  size = "md",
  className = "",
}) => {
  const dims = SIZE_CLASSES[size];

  if (avatarUrl && !avatarUrl.startsWith("preset:")) {
    return (
      <img
        src={avatarUrl}
        alt={`${displayName} avatar`}
        className={[
          dims.box,
          "shrink-0 rounded-full object-cover shadow-xs select-none",
          className,
        ].join(" ")}
      />
    );
  }

  const presetKey =
    avatarUrl && avatarUrl.startsWith("preset:")
      ? avatarUrl
      : role
        ? DEFAULT_ROLE_AVATAR_PRESET[role]
        : undefined;
  const PresetIcon = presetKey ? PRESET_ICON_MAP[presetKey] : undefined;

  const fallbackText =
    initials ||
    displayName
      .trim()
      .split(/\s+/)
      .slice(0, 2)
      .map((part) => part[0])
      .join("")
      .toUpperCase() ||
    "AG";

  return (
    <span
      style={{ backgroundColor: accentColor }}
      aria-label={`${displayName} avatar`}
      className={[
        dims.box,
        dims.text,
        "inline-flex shrink-0 items-center justify-center rounded-full font-bold text-white shadow-xs select-none",
        className,
      ].join(" ")}
    >
      {PresetIcon ? (
        <PresetIcon size={dims.icon} strokeWidth={2.1} aria-hidden="true" />
      ) : (
        fallbackText
      )}
    </span>
  );
};
