import { QueryMessage } from "../services/speaker/speaker";
import { Logger } from "../utils/log";
import { HandoffWriter } from "./handoff-writer";

export type ConversationMode = "single" | "continuous";
export type ConversationState =
  | "idle"
  | "conversation_active"
  | "awaiting_user_turn"
  | "speaking"
  | "conversation_ending";

export interface ConversationTurn {
  role: "user" | "assistant";
  text: string;
  timestamp: number;
}

export interface ConversationHistoryPolicy {
  summaryTurns?: number;
  recentMessages?: number;
  maxSummaryChars?: number;
}

export interface ConversationConfig {
  enabled?: boolean;
  mode?: ConversationMode;
  silenceTimeoutMs?: number;
  maxTurns?: number;
  exitKeywords?: string[];
  historyPolicy?: ConversationHistoryPolicy;
}

export interface ConversationSession {
  id: string;
  state: ConversationState;
  startedAt: number;
  updatedAt: number;
  summary: string;
  recentTurns: ConversationTurn[];
  totalTurns: number;
  lastReason?: string;
}

const createId = () =>
  `session-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;

const summarizeTurns = (turns: ConversationTurn[]) =>
  turns
    .map((turn) => `${turn.role === "user" ? "用户" : "助手"}: ${turn.text}`)
    .join("\n");

export class ConversationSessionManager {
  logger = Logger.create({ tag: "Conversation" });
  config: Required<
    Pick<ConversationConfig, "enabled" | "mode" | "silenceTimeoutMs" | "maxTurns">
  > &
    Required<Pick<ConversationHistoryPolicy, "summaryTurns" | "recentMessages" | "maxSummaryChars">> & {
      exitKeywords: string[];
    };
  session?: ConversationSession;
  handoffWriter?: HandoffWriter;

  constructor(config?: ConversationConfig, handoffWriter?: HandoffWriter) {
    this.config = {
      enabled: config?.enabled ?? false,
      mode: config?.mode ?? "single",
      silenceTimeoutMs: config?.silenceTimeoutMs ?? 30_000,
      maxTurns: config?.maxTurns ?? 12,
      exitKeywords: config?.exitKeywords ?? ["结束对话", "退出助手", "退出对话"],
      summaryTurns: config?.historyPolicy?.summaryTurns ?? 4,
      recentMessages: config?.historyPolicy?.recentMessages ?? 6,
      maxSummaryChars: config?.historyPolicy?.maxSummaryChars ?? 1200,
    };
    this.handoffWriter = handoffWriter;
  }

  isContinuousEnabled() {
    return this.config.enabled && this.config.mode === "continuous";
  }

  isActive() {
    return this.session?.state !== "idle" && !!this.session;
  }

  getState(): ConversationState {
    return this.session?.state ?? "idle";
  }

  getSessionId() {
    return this.session?.id;
  }

  getSilenceTimeoutMs() {
    return this.config.silenceTimeoutMs;
  }

  getExitKeywords(extra: string[] = []) {
    return [...new Set(this.config.exitKeywords.concat(extra))];
  }

  shouldExit(text: string, extra: string[] = []) {
    const keywords = this.getExitKeywords(extra);
    return keywords.some((keyword) => text.includes(keyword));
  }

  start(trigger?: QueryMessage | { text: string; timestamp: number }) {
    const now = trigger?.timestamp ?? Date.now();
    this.session = {
      id: createId(),
      state: "conversation_active",
      startedAt: now,
      updatedAt: now,
      summary: "",
      recentTurns: [],
      totalTurns: 0,
    };
    if (trigger?.text) {
      this.logger.log(`连续对话已开启：${trigger.text}`);
    }
    return this.session;
  }

  async end(reason: string, expectedSessionId?: string) {
    if (!this.session) {
      return;
    }
    if (expectedSessionId && this.session.id !== expectedSessionId) {
      return;
    }
    this.session.state = "conversation_ending";
    this.session.updatedAt = Date.now();
    this.session.lastReason = reason;
    await this.handoffWriter?.write({
      title: "Conversation Session Handoff",
      reason: `conversation-end-${reason}`,
      updateLatest: false,
      summary: [
        `会话已结束，原因：${reason}`,
        `总轮次：${this.session.totalTurns}`,
        `当前摘要长度：${this.session.summary.length}`,
      ],
      recentTurns: this.session.recentTurns.slice(-6),
      nextSteps: ["如需继续，重新唤醒设备进入会话模式。"],
      metadata: {
        sessionId: this.session.id,
        state: this.session.state,
      },
    });
    this.session = undefined;
  }

  markState(state: ConversationState) {
    if (!this.session) {
      return;
    }
    this.session.state = state;
    this.session.updatedAt = Date.now();
  }

  async recordUserTurn(msg: QueryMessage) {
    if (!this.session) {
      this.start(msg);
    }
    this.pushTurn({
      role: "user",
      text: msg.text.trim(),
      timestamp: msg.timestamp,
    });
    this.markState("conversation_active");
    await this.compactIfNeeded("user-turn");
  }

  async recordAssistantTurn(text: string) {
    if (!this.session || !text.trim()) {
      return;
    }
    this.pushTurn({
      role: "assistant",
      text: text.trim(),
      timestamp: Date.now(),
    });
    this.markState("awaiting_user_turn");
    await this.compactIfNeeded("assistant-turn");
  }

  private pushTurn(turn: ConversationTurn) {
    if (!this.session) {
      return;
    }
    this.session.recentTurns.push(turn);
    this.session.totalTurns += 1;
    this.session.updatedAt = turn.timestamp;
  }

  private async compactIfNeeded(reason: string) {
    if (!this.session) {
      return;
    }
    const maxTurns = Math.max(this.config.maxTurns, this.config.recentMessages + 1);
    if (this.session.recentTurns.length <= maxTurns) {
      return;
    }
    const removable = Math.max(
      this.config.summaryTurns,
      this.session.recentTurns.length - this.config.recentMessages
    );
    const compacted = this.session.recentTurns.splice(0, removable);
    const nextSummary = [this.session.summary, summarizeTurns(compacted)]
      .filter(Boolean)
      .join("\n");
    this.session.summary = nextSummary.slice(-this.config.maxSummaryChars);
    await this.handoffWriter?.write({
      title: "Conversation Compaction Handoff",
      reason: `context-compact-${reason}`,
      summary: [
        `连续对话历史已压缩，释放上下文窗口。`,
        `本次压缩轮次：${compacted.length}`,
        `保留最近轮次：${this.session.recentTurns.length}`,
      ],
      recentTurns: this.session.recentTurns,
      nextSteps: [
        "继续沿用 summary + recentTurns 构造后续提示词。",
        "如果播报异常，优先检查设备状态和 TTS provider 回退链。",
      ],
      metadata: {
        sessionId: this.session.id,
        state: this.session.state,
        totalTurns: this.session.totalTurns,
      },
    });
  }

  getContextBlock() {
    if (!this.session) {
      return {
        state: "idle" as ConversationState,
        summary: "当前未处于连续对话中",
        recentTurns: "暂无连续对话历史",
      };
    }
    const recentTurns =
      this.session.recentTurns.length > 0
        ? summarizeTurns(this.session.recentTurns)
        : "暂无连续对话历史";
    return {
      state: this.session.state,
      summary: this.session.summary || "连续对话摘要为空",
      recentTurns,
    };
  }
}
