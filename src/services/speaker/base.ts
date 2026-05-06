import { MiIOT, MiNA, MiServiceConfig } from "mi-service-lite";

import { DeviceProfile, XiaoAIDeviceBackend } from "../../core/device-backend";
import { TTSProviderConfig, TTSRouter } from "../../core/tts";
import { clamp, sleep } from "../../utils/base";
import { kEnvs } from "../../utils/env";
import { Logger } from "../../utils/log";
import { jsonEncode } from "../../utils/parse";
import { redactSensitive } from "../../utils/redact";
import { fastRetry } from "../../utils/retry";
import { kAreYouOK } from "../../utils/string";
import { StreamResponse } from "./stream";

export type TTSProvider = "xiaoai" | "custom" | "openai" | "edge";

type Speaker = {
  name?: string;
  gender?: string;
  speaker: string;
};

type ActionCommand = [number, number];
type PropertyCommand = [number, number, number];

export type BaseSpeakerConfig = MiServiceConfig & {
  debug?: boolean;
  enableTrace?: boolean;
  streamResponse?: boolean;
  tts?: TTSProvider;
  ttsCommand?: ActionCommand;
  wakeUpCommand?: ActionCommand;
  playingCommand?: PropertyCommand;
  checkInterval?: number;
  checkTTSStatusAfter?: number;
  audioBeep?: string;
  timeout?: number;
  abortCommand?: ActionCommand;
  ttsConfig?: TTSProviderConfig;
  device?: Partial<DeviceProfile>;
  accountCachePath?: string;
  accountCacheInline?: string;
  reuseCacheOnly?: boolean;
  preferMinaTTS?: boolean;
  selfHearingCooldownMs?: number;
};

export class BaseSpeaker {
  MiNA?: MiNA;
  MiIOT?: MiIOT;
  deviceBackend?: XiaoAIDeviceBackend;
  deviceProfile?: DeviceProfile;
  config: MiServiceConfig;
  speakerConfig: BaseSpeakerConfig;
  logger = Logger.create({ tag: "Speaker" });
  debug = false;
  streamResponse = true;
  checkInterval: number;
  checkTTSStatusAfter: number;
  tts: TTSProvider;
  ttsCommand: ActionCommand;
  wakeUpCommand: ActionCommand;
  playingCommand?: PropertyCommand;
  abortCommand?: ActionCommand;
  ttsRouter: TTSRouter;
  preferMinaTTS: boolean;
  selfHearingCooldownMs: number;
  protected selfHearingIgnoreUntil = 0;
  protected recentSpokenTexts: Array<{ text: string; expiresAt: number }> = [];

  constructor(config: BaseSpeakerConfig) {
    this.config = config;
    this.speakerConfig = config;
    this.config.timeout = config.timeout ?? 5000;
    const {
      debug = false,
      streamResponse = true,
      checkInterval = 1000,
      checkTTSStatusAfter = 3,
      tts = "xiaoai",
      playingCommand,
      ttsCommand = [5, 1],
      wakeUpCommand = [5, 3],
      abortCommand,
      preferMinaTTS = false,
      selfHearingCooldownMs = 1800,
      audioBeep = process.env.AUDIO_BEEP,
    } = config;
    this.debug = debug;
    this.streamResponse = streamResponse;
    this.audioBeep = audioBeep;
    this.checkInterval = clamp(checkInterval, 500, Infinity);
    this.checkTTSStatusAfter = checkTTSStatusAfter;
    this.tts = tts;
    this.ttsCommand = ttsCommand;
    this.wakeUpCommand = wakeUpCommand;
    this.playingCommand = playingCommand;
    this.abortCommand = abortCommand;
    this.preferMinaTTS = preferMinaTTS;
    this.selfHearingCooldownMs = selfHearingCooldownMs;
    this.ttsRouter = new TTSRouter(
      config.ttsConfig ?? {
        provider: tts,
        endpoint: process.env.TTS_BASE_URL,
        publicBaseURL: process.env.TTS_PUBLIC_BASE_URL,
        publicHost: process.env.TTS_PUBLIC_HOST,
        port: process.env.TTS_PORT ? Number(process.env.TTS_PORT) : undefined,
      }
    );
  }

  async initMiServices() {
    this.deviceBackend = new XiaoAIDeviceBackend({
      ...this.config,
      ttsCommand: this.ttsCommand,
      wakeUpCommand: this.wakeUpCommand,
      playingCommand: this.playingCommand,
      abortCommand: this.abortCommand,
      accountCachePath:
        this.speakerConfig.accountCachePath ?? kEnvs.MI_ACCOUNT_CACHE_PATH,
      accountCacheInline:
        this.speakerConfig.accountCacheInline ?? kEnvs.MI_ACCOUNT_CACHE_INLINE,
      reuseCacheOnly:
        this.speakerConfig.reuseCacheOnly ?? kEnvs.MI_REUSE_CACHE_ONLY,
      debug: this.debug,
    });
    await this.deviceBackend.init();
    this.MiNA = this.deviceBackend.MiNA;
    this.MiIOT = this.deviceBackend.MiIOT;
    this.deviceProfile = {
      ...(await this.deviceBackend.detectProfile()),
      ...(this.speakerConfig.device ?? {}),
    };
    this.ttsCommand = this.deviceProfile.ttsCommand;
    this.wakeUpCommand = this.deviceProfile.wakeUpCommand;
    this.playingCommand = this.deviceProfile.playingCommand;
    this.logger.assert(!!this.MiNA && !!this.MiIOT, "初始化 Mi Services 失败");
    if (this.debug) {
      const d: any = this.MiIOT!.account?.device;
      this.logger.debug(
        "配置参数：",
        jsonEncode(redactSensitive(this.config), { prettier: true })
      );
      this.logger.debug(
        "环境变量：",
        jsonEncode(redactSensitive(process.env), { prettier: true })
      );
      this.logger.debug(
        "设备信息：",
        jsonEncode(
          redactSensitive({
            name: d?.name,
            desc: d?.desc,
            model: d?.model,
            rom: d?.extra?.fw_version,
            profile: this.deviceProfile,
          }),
          { prettier: true }
        )
      );
    }
  }

  wakeUp() {
    if (this.debug) {
      this.logger.debug("wakeUp");
    }
    return this.deviceBackend!.wakeUp();
  }

  async suppressNativeReply(attempts = 2, gapMs = 120) {
    for (let index = 0; index < attempts; index++) {
      await this.deviceBackend?.pause().catch((error) => {
        if (this.debug) {
          this.logger.debug("pause 设备失败", error);
        }
        return undefined;
      });
      if (index < attempts - 1 && gapMs > 0) {
        await sleep(gapMs);
      }
    }
  }

  async unWakeUp() {
    if (this.debug) {
      this.logger.debug("unWakeUp");
    }
    await this.suppressNativeReply(2, 80);
    await sleep(100);
    if (this.deviceProfile?.abortCommand) {
      return;
    }
    await this.deviceBackend!.speakText(kAreYouOK);
    await sleep(100);
  }

  audioBeep?: string;
  responding = false;

  checkIfHasNewMsg() {
    return { hasNewMsg: () => false, noNewMsg: () => true };
  }

  protected markSelfHearingGuard(options?: {
    text?: string;
    audio?: string;
    enabled?: boolean;
  }) {
    if (options?.enabled === false) {
      return;
    }
    const text = options?.text?.trim();
    if (!text) {
      return;
    }
    const expiresAt =
      Date.now() +
      this.estimatePlaybackWaitMs({
        text,
        audio: options?.audio,
      }) +
      this.selfHearingCooldownMs;
    this.selfHearingIgnoreUntil = Math.max(this.selfHearingIgnoreUntil, expiresAt);
    this.recentSpokenTexts = this.recentSpokenTexts
      .filter((entry) => entry.expiresAt > Date.now())
      .concat([{ text, expiresAt }])
      .slice(-4);
  }

  protected getSelfHearingGuard() {
    const now = Date.now();
    this.recentSpokenTexts = this.recentSpokenTexts.filter(
      (entry) => entry.expiresAt > now
    );
    return {
      ignoreUntil: this.selfHearingIgnoreUntil,
      recentSpokenTexts: this.recentSpokenTexts.map((entry) => entry.text),
    };
  }

  async response(options: {
    tts?: TTSProvider;
    text?: string;
    stream?: StreamResponse;
    audio?: string;
    speaker?: string;
    keepAlive?: boolean;
    playSFX?: boolean;
    hasNewMsg?: () => boolean;
    guardSelfHearing?: boolean;
  }) {
    let {
      text,
      audio,
      stream,
      playSFX = true,
      keepAlive = false,
      tts = this.tts,
    } = options ?? {};
    options.hasNewMsg ??= this.checkIfHasNewMsg().hasNewMsg;

    if (!text && !stream && !audio) {
      return;
    }

    const ttsNotXiaoai = tts !== "xiaoai" && !audio;
    playSFX = this.streamResponse && ttsNotXiaoai && playSFX;

    if (ttsNotXiaoai && !stream) {
      stream = StreamResponse.createStreamResponse(text!);
    }

    let res;
    let replyText = "";
    let keepAliveHandledInStream = false;
    this.responding = true;
    if (stream) {
      while (true) {
        let { nextSentence, noMore } = stream.getNextResponse();
        if (!this.streamResponse) {
          nextSentence = await stream.getFinalResult();
          noMore = true;
        }
        if (nextSentence) {
          if (replyText.length < 1) {
            if (playSFX && this.audioBeep) {
              if (this.debug) {
                this.logger.debug("开始播放提示音");
              }
              await this.deviceBackend!.playURL(this.audioBeep);
            }
            if (ttsNotXiaoai) {
              await this.unWakeUp();
            }
          }
          res = await this._response({
            ...options,
            text: nextSentence,
            playSFX: false,
            keepAlive: false,
          });
          if (res === "break") {
            stream.cancel();
            break;
          }
          replyText += nextSentence;
        }
        if (noMore) {
          if (replyText.length > 0 && playSFX && this.audioBeep) {
            if (this.debug) {
              this.logger.debug("结束播放提示音");
            }
            await this.deviceBackend!.playURL(this.audioBeep);
          }
          if (keepAlive) {
            if (this.streamResponse) {
              await this.wakeUp();
            } else {
              await this.wakeUpAfterResponse({
                text: replyText || text,
                audio,
              });
            }
            keepAliveHandledInStream = true;
          }
          break;
        }
        await sleep(this.checkInterval);
      }
      if (replyText.length < 1) {
        return "error";
      }
    } else {
      res = await this._response(options);
    }
    if (keepAlive && !keepAliveHandledInStream) {
      await this.wakeUpAfterResponse({
        text: replyText || text,
        audio,
      });
    }
    this.responding = false;
    return res;
  }

  private async wakeUpAfterResponse(options?: {
    text?: string;
    audio?: string;
  }) {
    const waitMs = this.estimatePlaybackWaitMs(options);
    if (waitMs < 1 || this.streamResponse) {
      return;
    }
    if (this.debug) {
      this.logger.debug(`非流式模式，${waitMs}ms 后重新唤醒设备`);
    }
    await sleep(waitMs);
    await this.wakeUp().catch((error) => {
      this.logger.error("重新唤醒设备失败", error);
      return undefined;
    });
  }

  protected estimatePlaybackWaitMs(options?: {
    text?: string;
    audio?: string;
  }) {
    const hasAudio = Boolean(options?.audio);
    const text = options?.text?.trim() ?? "";
    if (!hasAudio && !text) {
      return 0;
    }
    const estimateByLength = text
      ? Math.min(Math.max(text.length * 220, 1800), 8000)
      : 2500;
    return Math.max(this.checkTTSStatusAfter * 1000, estimateByLength);
  }

  protected async waitForPlaybackToFinish(options?: {
    text?: string;
    audio?: string;
  }) {
    if (this.streamResponse) {
      return;
    }
    const waitMs = this.estimatePlaybackWaitMs(options);
    if (waitMs < 1) {
      return;
    }
    if (this.debug) {
      this.logger.debug(`闈炴祦寮忔ā寮忥紝绛夊緟 ${waitMs}ms 纭繚鎾姤瀹屾暣`);
    }
    await sleep(waitMs);
  }

  private async _response(options: {
    tts?: TTSProvider;
    text?: string;
    audio?: string;
    speaker?: string;
    keepAlive?: boolean;
    playSFX?: boolean;
    hasNewMsg?: () => boolean;
    guardSelfHearing?: boolean;
  }) {
    let {
      text,
      audio,
      playSFX = true,
      keepAlive = false,
      tts = this.tts,
      speaker = this._currentSpeaker,
    } = options ?? {};

    const hasNewMsg = () => options.hasNewMsg?.();
    const ttsText = text?.replace(/\n\s*\n/g, "\n")?.trim();
    const synthesized =
      !audio && ttsText && tts !== "custom"
        ? await this.ttsRouter.synthesize(ttsText).catch(() => undefined)
        : undefined;
    const ttsNotXiaoai =
      ((tts !== "xiaoai" && tts !== "custom") ||
        synthesized?.provider !== "xiaoai") &&
      !audio;
    playSFX = this.streamResponse && ttsNotXiaoai && playSFX;
    this.markSelfHearingGuard({
      text: ttsText,
      audio,
      enabled: options.guardSelfHearing,
    });

    const play = async (args?: { tts?: string; url?: string }) => {
      this.logger.log("🔊 " + (ttsText ?? audio));
      if (playSFX && this.audioBeep) {
        if (this.debug) {
          this.logger.debug("开始播放提示音（inner）");
        }
        await this.deviceBackend!.playURL(this.audioBeep);
      }
      if (ttsNotXiaoai) {
        await this.unWakeUp();
      }
      await this.suppressNativeReply(2, 100);
      if (args?.tts) {
        if (this.preferMinaTTS) {
          await this.deviceBackend!.speakBuiltinText(args.tts);
        } else {
          const spoken = await this.deviceBackend!
            .speakText(args.tts)
            .catch(async (error) => {
              this.logger.error("MiOT 直发 TTS 失败，回退 MiNA 内建播报", error);
              return this.deviceBackend!.speakBuiltinText(args.tts!);
            });
          if (spoken === false) {
            this.logger.error("MiOT 直发 TTS 返回失败，回退 MiNA 内建播报");
            await this.deviceBackend!.speakBuiltinText(args.tts);
          }
        }
      } else if (args?.url) {
        await this.deviceBackend!.playURL(args.url);
      }
      if (!this.streamResponse) {
        return;
      }
      await sleep(this.checkTTSStatusAfter * 1000);
      const retry = fastRetry(this, "设备状态");
      while (true) {
        let playing: any = { status: "idle" };
        const res = await this.deviceBackend!.getStatus();
        if (this.debug) {
          this.logger.debug(jsonEncode({ playState: res ?? "undefined" }));
        }
        if (this.playingCommand && res === this.playingCommand[2]) {
          playing = { status: "playing" };
        }
        if (!this.playingCommand) {
          playing = { ...playing, ...res };
        }
        if (
          hasNewMsg() ||
          !this.responding ||
          (playing.status === "playing" && playing.media_type)
        ) {
          return "break";
        }
        const isOk = retry.onResponse(res);
        if (isOk === "break") {
          break;
        }
        if (res != null && playing.status !== "playing") {
          break;
        }
        await sleep(this.checkInterval);
      }
      if (playSFX && this.audioBeep) {
        if (this.debug) {
          this.logger.debug("结束播放提示音（inner）");
        }
        await this.deviceBackend!.playURL(this.audioBeep);
      }
      if (keepAlive) {
        await this.wakeUp();
      }
    };

    let res;
    if (audio) {
      res = await play({ url: audio });
    } else if (ttsText) {
      if (tts === "custom" && process.env.TTS_BASE_URL) {
        const _text = encodeURIComponent(ttsText);
        const url = `${process.env.TTS_BASE_URL}/tts.mp3?speaker=${
          speaker || ""
        }&text=${_text}`;
        res = await play({ url });
      } else if (synthesized?.type === "url" && synthesized.url) {
        res = await play({ url: synthesized.url });
      } else {
        res = await play({ tts: synthesized?.text ?? ttsText });
      }
    }
    return res;
  }

  private _speakers?: Speaker[];
  private _currentSpeaker: string | undefined;

  async switchSpeaker(speaker: string) {
    if (!this._speakers && process.env.TTS_BASE_URL) {
      const resp = await fetch(`${process.env.TTS_BASE_URL}/speakers`).catch(
        () => null
      );
      const res = await resp?.json().catch(() => null);
      if (Array.isArray(res)) {
        this._speakers = res;
      }
    }
    if (!this._speakers) {
      return false;
    }
    const target = this._speakers.find(
      (e) => e.name === speaker || e.speaker === speaker
    );
    if (target) {
      this._currentSpeaker = target.speaker;
      return true;
    }
    return false;
  }
}
