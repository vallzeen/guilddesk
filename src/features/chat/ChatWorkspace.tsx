import React, { useState } from "react";
import type {
  AgentActivityLog,
  AgentContextTelemetry,
  AttachmentItem,
  ChatGroup,
  ChatMessage,
  ExecutionMode,
  WarningNoteItem,
} from "../../../shared/protocol";
import { GroupListPanel } from "./GroupListPanel";
import { ChatHeader } from "./ChatHeader";
import { MessageStream } from "./MessageStream";
import { MessageComposer } from "./MessageComposer";
import { TelemetryPanel } from "./TelemetryPanel";

export interface ChatWorkspaceProps {
  groups: ChatGroup[];
  activeGroup: ChatGroup;
  messages: ChatMessage[];
  contextItems: AgentContextTelemetry[];
  activities: AgentActivityLog[];
  warnings: WarningNoteItem[];
  onSelectGroup: (groupId: string) => void;
  onCreateGroupFromFolder: (name: string, directoryPath: string) => void;
  onSendMessage: (
    content: string,
    mentions: string[],
    attachments: AttachmentItem[],
  ) => void;
  onChangeMode: (mode: ExecutionMode) => void;
  onStop: () => void;
  onPlanDecision: (planId: string, decision: "approve" | "revise") => void;
  onTerminalDecision: (execId: string, decision: "approve" | "reject") => void;
  onCompactContext: (agentId?: string) => void;
}

export const ChatWorkspace: React.FC<ChatWorkspaceProps> = ({
  groups,
  activeGroup,
  messages,
  contextItems,
  activities,
  warnings,
  onSelectGroup,
  onCreateGroupFromFolder,
  onSendMessage,
  onChangeMode,
  onStop,
  onPlanDecision,
  onTerminalDecision,
  onCompactContext,
}) => {
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);

  return (
    <div className="flex h-full min-w-0 flex-1 overflow-hidden">
      {/* Left Column (250px, Collapsible) */}
      <GroupListPanel
        groups={groups}
        activeGroupId={activeGroup.id}
        collapsed={sidebarCollapsed}
        onToggleCollapse={() => setSidebarCollapsed(true)}
        onSelectGroup={onSelectGroup}
        onCreateGroupFromFolder={onCreateGroupFromFolder}
      />

      {/* Center Column (flex-1) */}
      <main className="flex h-full min-w-0 flex-1 flex-col overflow-hidden bg-[var(--bg-canvas)]">
        <ChatHeader
          group={activeGroup}
          sidebarCollapsed={sidebarCollapsed}
          onExpandSidebar={() => setSidebarCollapsed(false)}
          onChangeMode={onChangeMode}
          onStop={onStop}
        />

        <MessageStream
          messages={messages}
          onPlanDecision={onPlanDecision}
          onTerminalDecision={onTerminalDecision}
        />

        <MessageComposer onSend={onSendMessage} />
      </main>

      {/* Right Column (290px, Split Top/Bottom) */}
      <TelemetryPanel
        contextItems={contextItems}
        activities={activities}
        warnings={warnings}
        onCompact={onCompactContext}
      />
    </div>
  );
};
