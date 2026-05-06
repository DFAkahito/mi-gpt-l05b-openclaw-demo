import { clamp, firstOf, lastOf, sleep } from "../../utils/base";
import { appendString } from "../../utils/io";
import { fastRetry } from "../../utils/retry";
import { kAreYouOK } from "../../utils/string";
import {
  shouldIgnoreMessageDuringPlaybackCooldown,
  shouldSuppressUnexpectedAudio,
} from "./bridge";
import { BaseSpeaker, BaseSpeakerConfig } from "./base";
import { StreamResponse } from "./stream";

export interface QueryMessage {
  text: string;
  answer?: string;
  answerTypes?: string[];
  requestId?: string;
  hasAudioAnswer?: boolean;
  timestamp: number;
}

export interface SpeakerAnswer {
  text?: string;
  url?: string;
  stream?: StreamResponse;
}

export interface SpeakerCommand {
  match: (msg: QueryMessage) => boolean;
  run: (msg: QueryMessage) => Promise<SpeakerAnswer | undefined | void>;
}

export type SpeakerConfig = BaseSpeakerConfig & {
  heartbeat?: number;
  commands?: SpeakerCommand[];
  exitKeepAliveAfter?: number;
  audioSilent?: string;
};

export class Speaker extends BaseSpeaker {
  heartbeat: number;
  exitKeepAliveAfter: number;
  currentQueryMsg?: QueryMessage;
  rawConversationLogPath = ".runtime/raw-conversations.log";
  private _seenConversationIds = new Set<string>();
  private _tempMsgs: QueryMessage[] = [];
  private _lastConversation: any;
  protected _preTimer: any;
  _commands: SpeakerCommand[] = [];
  status: "running" | "stopped" = "running";
  keepAlive = false;
  audioSilent?: string;

  constructor(config: SpeakerConfig) {
    super(config);
    const {
      heartbeat = 1000,
      exitKeepAliveAfter = 30,
      audioSilent = process.env.AUDIO_SILENT,
    } = config;
    this.audioSilent = audioSilent;
    this._commands = config.commands ?? [];
    this.heartbeat = clamp(heartbeat, 200, Infinity);
    this.exitKeepAliveAfter = exitKeepAliveAfter;
  }

  stop() {
    this.status = "stopped";
  }

  async run() {
    await this.initMiServices();
    if (!this.MiNA) {
      this.stop();
    }
    this.logger.success("服务已启动...");
    this.activeKeepAliveMode();
    const retry = fastRetry(this, "消息列表");
    while (this.status === "running") {
      const nextMsg = await this.fetchNextMessage();
      const isOk = retry.onResponse(this._lastConversation);
      if (isOk === "break") {
        process.exit(1);
      }
      if (nextMsg) {
        this.responding = false;
        this.logger.log("🔓 " + nextMsg.text);
        if (this.shouldIgnorePlaybackCooldownMessage(nextMsg)) {
          this.logger.log("🫥 播报冷却中，忽略疑似自听内容: " + nextMsg.text);
          await this.exitKeepAliveIfNeeded();
          continue;
        }
        if (shouldSuppressUnexpectedAudio(nextMsg)) {
          this.logger.log("🎃 检测到原生音频/音乐，尝试中止播放");
          await this.suppressNativeReply(this.keepAlive ? 4 : 3, 100);
        }
        await this.onMessage(nextMsg);
      }
      await sleep(this.heartbeat);
    }
  }

  async activeKeepAliveMode() {
    while (this.status === "running") {
      if (this.keepAlive) {
        if (!this.responding) {
          if (this.audioSilent) {
            await this.deviceBackend?.playURL(this.audioSilent);
          } else if (this.streamResponse) {
            await this.deviceBackend?.speakText(kAreYouOK);
          }
        }
      } else {
        await this.onInactiveTick();
      }
      const loopInterval = this.keepAlive
        ? Math.min(this.checkInterval, 300)
        : this.checkInterval;
      await sleep(loopInterval);
    }
  }

  protected async onInactiveTick() {}

  protected shouldIgnorePlaybackCooldownMessage(msg: QueryMessage) {
    return shouldIgnoreMessageDuringPlaybackCooldown(
      msg,
      this.getSelfHearingGuard()
    );
  }

  get commands() {
    return this._commands;
  }

  addCommand(command: SpeakerCommand) {
    this._commands.push(command);
  }

  async onMessage(msg: QueryMessage) {
    const { noNewMsg } = this.checkIfHasNewMsg(msg);
    for (const command of this.commands) {
      if (!command.match(msg)) {
        continue;
      }
      await this.suppressNativeReply(this.keepAlive ? 3 : 2, 80);
      const answer = await command.run(msg);
      if (answer && noNewMsg() && this.status === "running") {
        await this.response({
          ...answer,
          keepAlive: this.keepAlive,
        });
      }
      await this.exitKeepAliveIfNeeded();
      return;
    }
  }

  async enterKeepAlive() {
    this.keepAlive = true;
  }

  async exitKeepAlive() {
    this.keepAlive = false;
  }

  async exitKeepAliveIfNeeded() {
    if (this._preTimer) {
      clearTimeout(this._preTimer);
    }
    const { noNewMsg } = this.checkIfHasNewMsg();
    this._preTimer = setTimeout(async () => {
      if (
        this.keepAlive &&
        !this.responding &&
        noNewMsg() &&
        this.status === "running"
      ) {
        await this.exitKeepAlive();
      }
    }, this.exitKeepAliveAfter * 1000);
  }

  checkIfHasNewMsg(currentMsg?: QueryMessage) {
    const currentTimestamp = (currentMsg ?? this.currentQueryMsg)?.timestamp;
    return {
      hasNewMsg: () => currentTimestamp !== this.currentQueryMsg?.timestamp,
      noNewMsg: () => currentTimestamp === this.currentQueryMsg?.timestamp,
    };
  }

  async fetchNextMessage(): Promise<QueryMessage | undefined> {
    if (!this.currentQueryMsg) {
      await this._fetchFirstMessage();
      return;
    }
    return this._fetchNextMessage();
  }

  private async _fetchFirstMessage() {
    const msgs = await this.getMessages({
      limit: 1,
      filterAnswer: false,
    });
    this.currentQueryMsg = msgs[0];
  }

  private async _fetchNextMessage(): Promise<QueryMessage | undefined> {
    if (this._tempMsgs.length > 0) {
      return this._fetchNextTempMessage();
    }
    const nextMsg = await this._fetchNext2Messages();
    if (nextMsg !== "continue") {
      return nextMsg;
    }
    return this._fetchNextRemainingMessages();
  }

  private async _fetchNext2Messages() {
    const msgs = await this.getMessages({ limit: 2, filterAnswer: false });
    if (
      msgs.length < 1 ||
      firstOf(msgs)!.timestamp <= this.currentQueryMsg!.timestamp
    ) {
      return;
    }
    if (
      firstOf(msgs)!.timestamp > this.currentQueryMsg!.timestamp &&
      (msgs.length === 1 ||
        lastOf(msgs)!.timestamp <= this.currentQueryMsg!.timestamp)
    ) {
      this.currentQueryMsg = firstOf(msgs);
      return this.currentQueryMsg;
    }
    for (const msg of msgs) {
      if (msg.timestamp > this.currentQueryMsg!.timestamp) {
        this._tempMsgs.push(msg);
      }
    }
    return "continue";
  }

  private _fetchNextTempMessage() {
    const nextMsg = this._tempMsgs.pop();
    this.currentQueryMsg = nextMsg;
    return nextMsg;
  }

  private async _fetchNextRemainingMessages(maxPage = 3) {
    let currentPage = 0;
    while (true) {
      currentPage++;
      if (currentPage > maxPage) {
        return this._fetchNextTempMessage();
      }
      const nextTimestamp = lastOf(this._tempMsgs)!.timestamp;
      const msgs = await this.getMessages({
        limit: 10,
        timestamp: nextTimestamp,
        filterAnswer: false,
      });
      for (const msg of msgs) {
        if (msg.timestamp >= nextTimestamp) {
          continue;
        }
        if (msg.timestamp > this.currentQueryMsg!.timestamp) {
          this._tempMsgs.push(msg);
          continue;
        }
        return this._fetchNextTempMessage();
      }
    }
  }

  private async traceConversationRecords(records: any[] = []) {
    if (records.length < 1) {
      return;
    }
    const lines: string[] = [];
    for (const record of records) {
      const requestId = record?.requestId;
      if (!requestId || this._seenConversationIds.has(requestId)) {
        continue;
      }
      this._seenConversationIds.add(requestId);
      const answers = Array.isArray(record?.answers)
        ? record.answers.map((answer: any) => ({
            type: answer?.type,
            text: answer?.tts?.text?.trim() ?? answer?.llm?.text?.trim() ?? "",
          }))
        : [];
      lines.push(
        JSON.stringify({
          time: record?.time,
          requestId,
          query: record?.query,
          answers,
          illegalContent: record?.illegalContent ?? false,
        })
      );
    }
    if (lines.length > 0) {
      await appendString(this.rawConversationLogPath, `${lines.join("\n")}\n`);
    }
  }

  async getMessages(options?: {
    limit?: number;
    timestamp?: number;
    filterAnswer?: boolean;
  }): Promise<QueryMessage[]> {
    const filterAnswer = options?.filterAnswer ?? true;
    const conversation = await this.MiNA!.getConversations(options);
    this._lastConversation = conversation;
    let records = conversation?.records ?? [];
    await this.traceConversationRecords(records);
    if (filterAnswer) {
      records = records.filter(
        (record) =>
          Array.isArray(record.answers) &&
          record.answers.length === 1 &&
          ["TTS", "LLM"].includes(record.answers[0]?.type)
      );
    }
    return records.map((record) => {
      const answers = Array.isArray(record.answers) ? record.answers : [];
      const answer = answers.find((item: any) =>
        ["TTS", "LLM"].includes(item?.type)
      ) as any;
      const answerTypes = answers
        .map((item: any) => item?.type)
        .filter((type: string | undefined) => !!type);
      return {
        answer: answer?.tts?.text?.trim() ?? answer?.llm?.text?.trim(),
        answerTypes,
        requestId: record?.requestId,
        hasAudioAnswer: answerTypes.includes("AUDIO"),
        text: record?.query,
        timestamp: record?.time,
      };
    });
  }
}
