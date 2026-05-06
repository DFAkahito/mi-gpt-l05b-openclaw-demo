import { pickOne, sleep, toSet } from "../../utils/base";
import {
  ConversationConfig,
  ConversationSessionManager,
} from "../../core/conversation-session";
import { HandoffWriter, HandoffConfig } from "../../core/handoff-writer";
import {
  Speaker,
  SpeakerCommand,
  SpeakerConfig,
  QueryMessage,
  SpeakerAnswer,
} from "./speaker";
import {
  extractWakePayload,
  matchesKeyword,
  normalizeCommandText,
  shouldAutoBridgeToAI,
  shouldStartSilentBridge,
} from "./bridge";

export type AISpeakerConfig = SpeakerConfig & {
  askAI?: (msg: QueryMessage) => Promise<SpeakerAnswer>;
  /**
   * AI 开始回答时的提示语
   *
   * 比如：请稍等，让我想想
   */
  onAIAsking?: string[];
  /**
   * AI 结束回答时的提示语
   *
   * 比如：我说完了，还有替他问题吗？
   */
  onAIReplied?: string[];
  /**
   * AI 回答异常时的提示语
   *
   * 比如：出错了，请稍后再试吧！
   */
  onAIError?: string[];
  /**
   * 设备名称，用来唤醒/退出对话模式等
   *
   * 建议使用常见词语，避免使用多音字和容易混淆读音的词语
   */
  name?: string;
  /**
   * 召唤关键词
   *
   * 当消息以召唤关键词开头时，会调用 AI 来响应用户消息
   *
   * 比如：请，你，问问傻妞
   */
  callAIKeywords?: string[];
  /**
   * 切换音色前缀
   *
   * 比如：音色切换到（文静毛毛）
   */
  switchSpeakerKeywords?: string[];
  /**
   * 唤醒关键词
   *
   * 当消息中包含唤醒关键词时，会进入 AI 唤醒状态
   *
   * 比如：打开/进入/召唤傻妞
   */
  wakeUpKeywords?: string[];
  /**
   * 退出关键词
   *
   * 当消息中包含退出关键词时，会退出 AI 唤醒状态
   *
   * 比如：关闭/退出/再见傻妞
   */
  exitKeywords?: string[];
  /**
   * 进入 AI 模式的欢迎语
   *
   * 比如：你好，我是傻妞，很高兴认识你
   */
  onEnterAI?: string[];
  /**
   * 退出 AI 模式的提示语
   *
   * 比如：傻妞已退出
   */
  onExitAI?: string[];
  /**
   * AI 回答开始提示音
   */
  audioActive?: string;
  /**
   * AI 回答异常提示音
   */
  audioError?: string;
  conversation?: ConversationConfig;
  handoff?: HandoffConfig;
  idleWakeUpIntervalMs?: number;
};

type AnswerStep = (
  msg: any,
  data: any
) => Promise<{ stop?: boolean; data?: any } | void>;

const stripThinkingTags = (text: string) =>
  text.replace(/<think>[\s\S]*?(<\/think>|$)/gi, "").trim();

const kEnterPrompt = "\u8bf7\u5f00\u59cb\u63cf\u8ff0\u60a8\u7684\u95ee\u9898\u3002";
const kExitPrompt = "\u52a9\u624b\u5df2\u9000\u51fa\u3002";
const kProcessingPrompt =
  "\u60a8\u7684\u95ee\u9898\u6b63\u5728\u5904\u7406\uff0c\u8bf7\u7a0d\u7b49\u3002";
const kExitKeywords = [
  "\u7ed3\u675f\u5bf9\u8bdd",
  "\u9000\u51fa\u52a9\u624b",
  "\u9000\u51fa\u5bf9\u8bdd",
  "\u5173\u95ed\u52a9\u624b",
  "\u9000\u51fa",
  "\u5173\u95ed",
  "\u518d\u89c1",
];

const normalizeProcessingPrompt = (text?: string) => {
  const value = text?.trim();
  if (!value) {
    return kProcessingPrompt;
  }
  if (
    value.length <= 4 ||
    /^(\u6536\u5230[.!?\u3002\uFF01\uFF1F]?|\u8bf7\u7a0d\u7b49[.!?\u3002\uFF01\uFF1F]?|\u8ba9\u6211\u5148\u60f3\u60f3[.!?\u3002\uFF01\uFF1F]?)$/.test(
      value
    )
  ) {
    return kProcessingPrompt;
  }
  return value;
};

export class AISpeaker extends Speaker {
  askAI: AISpeakerConfig["askAI"];
  name: string;
  switchSpeakerKeywords: string[];
  onEnterAI: string[];
  onExitAI: string[];
  callAIKeywords: string[];
  wakeUpKeywords: string[];
  exitKeywords: string[];
  onAIAsking: string[];
  onAIReplied: string[];
  onAIError: string[];
  audioActive?: string;
  audioError?: string;
  conversation: ConversationSessionManager;
  idleWakeUpIntervalMs: number;
  lastIdleWakeUpAt = 0;

  constructor(config: AISpeakerConfig) {
    super(config);
    const {
      askAI,
      name = "傻妞",
      switchSpeakerKeywords,
      callAIKeywords = ["请", "你", "傻妞"],
      wakeUpKeywords = ["打开", "进入", "召唤"],
      exitKeywords = ["关闭", "退出", "再见"],
      onEnterAI = ["你好，我是傻妞，很高兴认识你"],
      onExitAI = ["傻妞已退出"],
      onAIAsking = ["让我先想想", "请稍等"],
      onAIReplied = ["我说完了", "还有其他问题吗"],
      onAIError = ["啊哦，出错了，请稍后再试吧！"],
      audioActive = process.env.AUDIO_ACTIVE,
      audioError = process.env.AUDIO_ERROR,
      conversation,
      handoff,
      idleWakeUpIntervalMs = 0,
    } = config;
    this.askAI = askAI;
    this.name = name;
    this.callAIKeywords = callAIKeywords;
    this.wakeUpKeywords = wakeUpKeywords;
    this.exitKeywords = [...new Set(kExitKeywords.concat(exitKeywords ?? []))];
    this.onEnterAI = [kEnterPrompt];
    this.onExitAI = [kExitPrompt];
    this.onAIError = onAIError;
    this.onAIAsking = [kProcessingPrompt];
    this.onAIReplied = onAIReplied;
    this.audioActive = audioActive;
    this.audioError = audioError;
    this.conversation = new ConversationSessionManager(
      conversation,
      new HandoffWriter(handoff)
    );
    this.idleWakeUpIntervalMs = idleWakeUpIntervalMs;
    this.exitKeepAliveAfter = Math.ceil(
      this.conversation.getSilenceTimeoutMs() / 1000
    );
    this.switchSpeakerKeywords =
      switchSpeakerKeywords ?? getDefaultSwitchSpeakerPrefix();
  }

  private async reopenListeningWindow() {
    await this.suppressNativeReply(1, 0).catch(() => undefined);
    await this.wakeUp().catch((error) => {
      this.logger.error("重新唤醒设备失败", error);
      return undefined;
    });
    this.lastIdleWakeUpAt = Date.now();
  }

  async enterKeepAlive() {
    if (!this.conversation.isContinuousEnabled()) {
      await this.response({
        text: "当前配置为单轮模式，请先在 conversation.mode 中开启 continuous",
      });
      return;
    }
    if (this._preTimer) {
      clearTimeout(this._preTimer);
      this._preTimer = undefined;
    }
    await super.enterKeepAlive();
    this.conversation.start({ text: "enter", timestamp: Date.now() });
    const text = pickOne(this.onEnterAI);
    if (text) {
      await this.response({
        text,
        keepAlive: true,
        guardSelfHearing: false,
      });
      return;
    }
    await this.wakeUp().catch((error) => {
      this.logger.error("杩涘叆杩炵画瀵硅瘽鍚庡敜閱掕澶囧け璐?", error);
      return undefined;
    });
    this.lastIdleWakeUpAt = Date.now();
  }

  async enterKeepAliveSilently(triggerText = "auto-enter") {
    if (this.keepAlive) {
      return;
    }
    if (this._preTimer) {
      clearTimeout(this._preTimer);
      this._preTimer = undefined;
    }
    await super.enterKeepAlive();
    this.conversation.start({ text: triggerText, timestamp: Date.now() });
    await this.wakeUp().catch((error) => {
      this.logger.error("静默进入连续对话后唤醒设备失败", error);
      return undefined;
    });
    this.lastIdleWakeUpAt = Date.now();
  }

  protected override async onInactiveTick() {
    if (!this.conversation.isContinuousEnabled()) {
      return;
    }
    if (this.keepAlive || this.responding || this.idleWakeUpIntervalMs <= 0) {
      return;
    }
    const now = Date.now();
    if (now - this.lastIdleWakeUpAt < this.idleWakeUpIntervalMs) {
      return;
    }
    const lastMessageAt = this.currentQueryMsg?.timestamp ?? 0;
    if (lastMessageAt > 0 && now - lastMessageAt < 2500) {
      return;
    }
    await this.wakeUp().catch((error) => {
      this.logger.error("绌洪棽棰勫敜閱掑け璐?", error);
      return undefined;
    });
    this.lastIdleWakeUpAt = now;
    await sleep(80);
  }

  async exitKeepAlive() {
    const sessionId = this.conversation.getSessionId();
    this.conversation.markState("conversation_ending");
    // 退出唤醒状态
    await super.exitKeepAlive();
    // 回应
    const text = pickOne(this.onExitAI);
    if (text) {
      await this.response({ text, keepAlive: false, playSFX: false });
      await this.waitForPlaybackToFinish({ text });
    }
    await this.unWakeUp();
    await this.conversation.end("manual-exit", sessionId);
  }

  async exitKeepAliveIfNeeded() {
    if (this._preTimer) {
      clearTimeout(this._preTimer);
    }
    const { noNewMsg } = this.checkIfHasNewMsg();
    const sessionId = this.conversation.getSessionId();
    this._preTimer = setTimeout(async () => {
      if (
        this.keepAlive &&
        !this.responding &&
        noNewMsg() &&
        this.status === "running" &&
        sessionId != null &&
        this.conversation.getSessionId() === sessionId
      ) {
        await super.exitKeepAlive();
        const text = pickOne(this.onExitAI);
        if (text) {
          await this.response({ text, keepAlive: false, playSFX: false });
          await this.waitForPlaybackToFinish({ text });
        }
        await this.unWakeUp();
        await this.conversation.end("silence-timeout", sessionId);
      }
    }, this.conversation.getSilenceTimeoutMs());
  }

  get commands() {
    return [
      {
        match: (msg) =>
          !this.keepAlive &&
          matchesKeyword(normalizeCommandText(msg.text), this.wakeUpKeywords),
        run: async (msg) => {
          const normalized = normalizeCommandText(msg.text);
          const payload = extractWakePayload(normalized, this.wakeUpKeywords);
          if (payload) {
            await this.enterKeepAliveSilently(`wake-payload:${payload}`);
            await this.askAIForAnswer({
              ...msg,
              text: payload,
            });
            return;
          }
          await this.enterKeepAlive();
        },
      },
      {
        match: (msg) =>
          !this.keepAlive && shouldStartSilentBridge(msg, this.wakeUpKeywords),
        run: async (msg) => {
          await this.enterKeepAliveSilently(
            `silent-bridge:${normalizeCommandText(msg.text) || msg.answer || "wake"}`
          );
        },
      },
      {
        match: (msg) =>
          this.keepAlive &&
          matchesKeyword(normalizeCommandText(msg.text), this.wakeUpKeywords),
        run: async (msg) => {
          await this.response({
            text: "我在，你直接说就行。",
            keepAlive: true,
            guardSelfHearing: false,
          });
        },
      },
      {
        match: (msg) =>
          this.keepAlive &&
          this.conversation.shouldExit(
            normalizeCommandText(msg.text),
            this.exitKeywords
          ),
        run: async (msg) => {
          await this.exitKeepAlive();
        },
      },
      {
        match: (msg) =>
          matchesKeyword(
            normalizeCommandText(msg.text),
            this.switchSpeakerKeywords
          ),
        run: async (msg) => {
          await this.response({
            text: "正在切换音色，请稍等...",
          });
          const prefix = this.switchSpeakerKeywords.find((e) =>
            normalizeCommandText(msg.text).includes(e)
          )!;
          const speaker = normalizeCommandText(msg.text).replace(prefix, "");
          const success = await this.switchSpeaker(speaker);
          await this.response({
            text: success ? "音色已切换！" : "音色切换失败！",
            keepAlive: this.keepAlive,
          });
        },
      },
      // todo 考虑添加清除上下文指令
      ...this._commands,
      {
        match: (msg) =>
          this.keepAlive ||
          (!this.keepAlive &&
            this.conversation.isContinuousEnabled() &&
            shouldAutoBridgeToAI(normalizeCommandText(msg.text))) ||
          this.callAIKeywords.some((e) =>
            normalizeCommandText(msg.text).startsWith(e)
          ),
        run: async (msg) => {
          const text = normalizeCommandText(msg.text);
          if (
            !this.keepAlive &&
            this.conversation.isContinuousEnabled() &&
            shouldAutoBridgeToAI(text)
          ) {
            await this.enterKeepAliveSilently(`auto-bridge:${text}`);
          }
          return this.askAIForAnswer({
            ...msg,
            text,
          });
        },
      },
    ] as SpeakerCommand[];
  }

  private _askAIForAnswerSteps: AnswerStep[] = [
    async (msg, data) => {
      await this.suppressNativeReply(this.keepAlive ? 3 : 1, 80);
      // 思考中
      const text = normalizeProcessingPrompt(pickOne(this.onAIAsking));
      if (text) {
        await this.response({ text, audio: this.audioActive });
      }
    },
    async (msg, data) => {
      // 调用 AI 获取回复
      let answer = await this.askAI?.(msg);
      if (answer?.text) {
        answer.text = stripThinkingTags(answer.text);
      }
      return { data: { answer } };
    },
    async (msg, data) => {
      // 开始回复
      if (data.answer) {
        const res = await this.response({
          ...data.answer,
          keepAlive: this.keepAlive,
        });
        return { data: { ...data, res } };
      }
    },
    async (msg, data) => {
      if (
        data.answer &&
        data.res == null &&
        !this.audioBeep &&
        this.streamResponse
      ) {
        // 回复完毕
        const text = pickOne(this.onAIReplied);
        if (text) {
          await this.response({ text });
        }
      }
    },
    async (msg, data) => {
      if (data.res === "error") {
        // 回答异常
        const text = pickOne(this.onAIError);
        if (text) {
          await this.response({
            text,
            audio: this.audioError,
            keepAlive: this.keepAlive,
          });
        }
      }
    },
    async (msg, data) => {
      if (this.keepAlive && !data.answer && data.res !== "error") {
        // 重新唤醒
        await this.wakeUp();
        this.lastIdleWakeUpAt = Date.now();
      }
    },
  ];

  async askAIForAnswer(msg: QueryMessage) {
    if (this.keepAlive) {
      await this.conversation.recordUserTurn(msg);
      this.conversation.markState("conversation_active");
    }
    let data: { answer?: SpeakerAnswer } = {};
    const { hasNewMsg } = this.checkIfHasNewMsg(msg);
    for (const action of this._askAIForAnswerSteps) {
      const res = await action(msg, data);
      if (hasNewMsg() || this.status !== "running") {
        // 收到新的用户请求消息，终止后续操作和响应
        return;
      }
      if (res?.data) {
        data = { ...data, ...res.data };
      }
      if (res?.stop) {
        break;
      }
    }
    if (this.keepAlive) {
      this.conversation.markState("awaiting_user_turn");
    }
  }
}

const getDefaultSwitchSpeakerPrefix = () => {
  const words = [
    ["把", ""],
    ["音色", "声音"],
    ["切换", "换", "调"],
    ["到", "为", "成"],
  ];

  const generateSentences = (words: string[][]) => {
    const results: string[] = [];
    const generate = (currentSentence: string[], index: number) => {
      if (index === words.length) {
        results.push(currentSentence.join(""));
        return;
      }
      for (const word of words[index]) {
        currentSentence.push(word);
        generate(currentSentence, index + 1);
        currentSentence.pop();
      }
    };
    generate([], 0);
    return results;
  };

  return generateSentences(words);
};
