import {
  MiIOT,
  MiNA,
  MiServiceConfig,
  getMiIOT,
  getMiNA,
} from "mi-service-lite";

import { kEnvs } from "../utils/env";
import { Logger } from "../utils/log";
import { readJSON, writeJSON } from "../utils/io";

type ActionCommand = [number, number];
type PropertyCommand = [number, number, number];

export interface DeviceProfile {
  did?: string;
  model?: string;
  name?: string;
  ttsCommand: ActionCommand;
  wakeUpCommand: ActionCommand;
  playingCommand?: PropertyCommand;
  abortCommand?: ActionCommand;
  detectedAt: number;
}

export interface DeviceBackend {
  init(): Promise<void>;
  detectProfile(): Promise<DeviceProfile>;
  wakeUp(): Promise<unknown>;
  pause(): Promise<unknown>;
  speakText(text: string): Promise<unknown>;
  speakBuiltinText(text: string): Promise<unknown>;
  playURL(url: string): Promise<unknown>;
  getStatus(): Promise<any>;
}

export interface XiaoAIBackendConfig extends MiServiceConfig {
  ttsCommand?: ActionCommand;
  wakeUpCommand?: ActionCommand;
  playingCommand?: PropertyCommand;
  abortCommand?: ActionCommand;
  debug?: boolean;
  accountCachePath?: string;
  accountCacheInline?: string;
  reuseCacheOnly?: boolean;
}

type MiAccountCache = {
  mina?: any;
  miiot?: any;
};

const getModelProfileDefaults = (
  model?: string
): Partial<DeviceProfile> | undefined => {
  if (model === "xiaomi.wifispeaker.l05b") {
    return {
      ttsCommand: [5, 3],
      wakeUpCommand: [5, 1],
      playingCommand: [3, 1, 1],
      abortCommand: [3, 3],
    };
  }
  return undefined;
};

export class XiaoAIDeviceBackend implements DeviceBackend {
  logger = Logger.create({ tag: "Device" });
  MiNA?: MiNA;
  MiIOT?: MiIOT;
  cachePath = ".device.profile.json";
  profile?: DeviceProfile;

  constructor(private config: XiaoAIBackendConfig) {}

  async init() {
    const cache = await this.prepareAccountCache();
    this.MiNA =
      (cache?.mina?.serviceToken && cache?.mina?.device
        ? new MiNA(cache.mina)
        : undefined) ?? (await getMiNA(this.getLoginConfig("mina")));
    this.MiIOT =
      (cache?.miiot?.serviceToken && cache?.miiot?.device
        ? new MiIOT(cache.miiot)
        : undefined) ?? (await getMiIOT(this.getLoginConfig("miiot")));
    this.logger.assert(!!this.MiNA && !!this.MiIOT, "初始化 Mi Services 失败");
    this.profile = await this.detectProfile();
  }

  private getLoginConfig(service: "mina" | "miiot") {
    const reuseCacheOnly =
      this.config.reuseCacheOnly ?? kEnvs.MI_REUSE_CACHE_ONLY ?? false;
    return {
      ...this.config,
      relogin: !reuseCacheOnly,
      sid: service === "miiot" ? "xiaomiio" : "micoapi",
    } as any;
  }

  private async prepareAccountCache() {
    const local = ((await readJSON(".mi.json")) ?? {}) as MiAccountCache;
    const imported = await this.readImportedCache();
    const merged: MiAccountCache = {
      ...local,
      ...imported,
      mina: imported?.mina ?? local?.mina,
      miiot: imported?.miiot ?? local?.miiot,
    };
    if (!merged.miiot && merged.mina?.pass) {
      merged.miiot = this.cloneAccount(merged.mina, "xiaomiio");
      this.logger.log("已使用 MiNA 缓存播种 MiIOT 登录态");
    }
    if (!merged.mina && merged.miiot?.pass) {
      merged.mina = this.cloneAccount(merged.miiot, "micoapi");
      this.logger.log("已使用 MiIOT 缓存播种 MiNA 登录态");
    }
    if (Object.keys(merged).length > 0) {
      await writeJSON(".mi.json", merged);
    }
    return merged;
  }

  private cloneAccount(source: any, sid: "xiaomiio" | "micoapi") {
    return {
      ...source,
      sid,
      did: this.config.did ?? source.did,
      password: this.config.password ?? source.password,
      userId: this.config.userId ?? source.userId,
      serviceToken: undefined,
      device: undefined,
    };
  }

  private async readImportedCache() {
    const inline = this.config.accountCacheInline ?? kEnvs.MI_ACCOUNT_CACHE_INLINE;
    if (inline) {
      try {
        return JSON.parse(inline) as MiAccountCache;
      } catch (error) {
        this.logger.error("解析 MI_ACCOUNT_CACHE_INLINE 失败", error);
      }
    }
    const importPath =
      this.config.accountCachePath ?? kEnvs.MI_ACCOUNT_CACHE_PATH;
    if (!importPath) {
      return undefined;
    }
    const imported = await readJSON(importPath);
    if (!imported) {
      this.logger.error(`读取账号缓存文件失败: ${importPath}`);
      return undefined;
    }
    this.logger.log(`已加载账号缓存文件: ${importPath}`);
    return imported as MiAccountCache;
  }

  async detectProfile() {
    const cached = await readJSON(this.cachePath);
    const currentDid = String(this.config.did ?? "");
    const device: any = this.MiIOT?.account?.device;
    const cachedProfile =
      cached && cached.did === currentDid ? (cached as DeviceProfile) : undefined;
    const defaults = getModelProfileDefaults(device?.model);
    const profile: DeviceProfile = {
      did: currentDid,
      model: device?.model,
      name: device?.name ?? device?.desc ?? currentDid,
      ttsCommand:
        this.config.ttsCommand ??
        cachedProfile?.ttsCommand ??
        defaults?.ttsCommand ??
        [5, 1],
      wakeUpCommand:
        this.config.wakeUpCommand ??
        cachedProfile?.wakeUpCommand ??
        defaults?.wakeUpCommand ??
        [5, 3],
      playingCommand:
        this.config.playingCommand ??
        cachedProfile?.playingCommand ??
        defaults?.playingCommand,
      abortCommand:
        this.config.abortCommand ??
        cachedProfile?.abortCommand ??
        defaults?.abortCommand,
      detectedAt: Date.now(),
    };
    if (JSON.stringify(cachedProfile) !== JSON.stringify(profile)) {
      await writeJSON(this.cachePath, profile);
    }
    return profile;
  }

  wakeUp() {
    const command = this.profile?.wakeUpCommand ?? [5, 3];
    return this.MiIOT!.doAction(...command);
  }

  async pause() {
    if (this.profile?.abortCommand) {
      const aborted = await this.MiIOT!.doAction(
        ...this.profile.abortCommand
      ).catch(() => undefined);
      if (aborted !== false && aborted != null) {
        return aborted;
      }
    }
    return this.MiNA!.pause();
  }

  speakText(text: string) {
    const command = this.profile?.ttsCommand ?? [5, 1];
    return this.MiIOT!.doAction(...command, text);
  }

  speakBuiltinText(text: string) {
    return this.MiNA!.play({ tts: text });
  }

  playURL(url: string) {
    return this.MiNA!.play({ url });
  }

  async getStatus() {
    if (this.profile?.playingCommand) {
      return this.MiIOT!.getProperty(
        this.profile.playingCommand[0],
        this.profile.playingCommand[1]
      );
    }
    return this.MiNA!.getStatus();
  }
}

export class DesktopAudioBackend implements DeviceBackend {
  logger = Logger.create({ tag: "DesktopAudio" });

  async init() {}

  async detectProfile() {
    return {
      name: "DesktopAudioBackend",
      ttsCommand: [0, 0] as [number, number],
      wakeUpCommand: [0, 0] as [number, number],
      detectedAt: Date.now(),
    };
  }

  async wakeUp() {
    this.logger.log("桌面音频后端尚未实现 wakeUp");
  }

  async pause() {
    this.logger.log("桌面音频后端尚未实现 pause");
  }

  async speakText(text: string) {
    this.logger.log(`桌面音频后端占位 speakText: ${text}`);
  }

  async speakBuiltinText(text: string) {
    this.logger.log(`桌面音频后端占位 speakBuiltinText: ${text}`);
  }

  async playURL(url: string) {
    this.logger.log(`桌面音频后端占位 playURL: ${url}`);
  }

  async getStatus() {
    return { status: "idle" };
  }
}
