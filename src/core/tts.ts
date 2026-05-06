import http from "http";
import os from "os";
import path from "path";

import fs from "fs-extra";
import OpenAI from "openai";
import { EdgeTTS } from "node-edge-tts";

import { writeFile } from "../utils/io";
import { Logger } from "../utils/log";

export type TTSProviderName = "xiaoai" | "custom" | "openai" | "edge";

export interface TTSProviderConfig {
  provider?: TTSProviderName;
  model?: string;
  apiKey?: string;
  baseURL?: string;
  endpoint?: string;
  headers?: Record<string, string>;
  voice?: string;
  format?: "mp3" | "wav";
  timeout?: number;
  speaker?: string;
  publicBaseURL?: string;
  publicHost?: string;
  port?: number;
  fallbacks?: TTSProviderConfig[];
}

export interface TTSResult {
  type: "text" | "url";
  text?: string;
  url?: string;
  provider: TTSProviderName;
}

const logger = Logger.create({ tag: "TTS" });

class AudioFileServer {
  private static instance?: AudioFileServer;

  static get(config?: TTSProviderConfig) {
    if (!AudioFileServer.instance) {
      AudioFileServer.instance = new AudioFileServer(config);
    }
    return AudioFileServer.instance;
  }

  dir = path.resolve(".cache/tts");
  port: number;
  publicBaseURL?: string;
  publicHost?: string;
  server?: http.Server;

  constructor(config?: TTSProviderConfig) {
    this.port = config?.port ?? 18099;
    this.publicBaseURL = config?.publicBaseURL;
    this.publicHost = config?.publicHost;
  }

  private getHost() {
    if (this.publicBaseURL) {
      return this.publicBaseURL.replace(/\/$/, "");
    }
    if (this.publicHost) {
      return `http://${this.publicHost}:${this.port}`;
    }
    const preferred =
      Object.values(os.networkInterfaces())
        .flat()
        .find((item) => item?.family === "IPv4" && !item.internal)?.address ??
      "127.0.0.1";
    return `http://${preferred}:${this.port}`;
  }

  private ensureServer() {
    if (this.server) {
      return;
    }
    this.server = http.createServer(async (req, res) => {
      const pathname = req.url?.split("?")[0] ?? "/";
      const target = path.resolve(this.dir, `.${pathname}`);
      if (!target.startsWith(this.dir)) {
        res.statusCode = 403;
        res.end("forbidden");
        return;
      }
      if (!(await fs.pathExists(target))) {
        res.statusCode = 404;
        res.end("not found");
        return;
      }
      res.setHeader("content-type", "audio/mpeg");
      res.end(await fs.readFile(target));
    });
    this.server.listen(this.port);
  }

  async write(buffer: Buffer, ext = "mp3") {
    this.ensureServer();
    const fileName = `${Date.now()}-${Math.random()
      .toString(36)
      .slice(2, 8)}.${ext}`;
    const filePath = path.join(this.dir, fileName);
    await writeFile(filePath, buffer);
    return `${this.getHost()}/${fileName}`;
  }
}

interface TTSProvider {
  name: TTSProviderName;
  synthesize(text: string): Promise<TTSResult>;
}

class XiaoAITTSProvider implements TTSProvider {
  name: TTSProviderName = "xiaoai";
  async synthesize(text: string): Promise<TTSResult> {
    return {
      type: "text" as const,
      text,
      provider: this.name,
    };
  }
}

class CustomURLTTSProvider implements TTSProvider {
  name: TTSProviderName = "custom";
  constructor(private config: TTSProviderConfig) {}

  async synthesize(text: string): Promise<TTSResult> {
    const endpoint = this.config.endpoint ?? process.env.TTS_BASE_URL;
    if (!endpoint) {
      throw new Error("Missing custom TTS endpoint");
    }
    const query = encodeURIComponent(text);
    const voice = encodeURIComponent(
      this.config.voice ?? this.config.speaker ?? ""
    );
    return {
      type: "url" as const,
      url: `${endpoint.replace(/\/$/, "")}/tts.mp3?speaker=${voice}&text=${query}`,
      provider: this.name,
    };
  }
}

class OpenAITTSProvider implements TTSProvider {
  name: TTSProviderName = "openai";
  client: OpenAI;
  fileServer: AudioFileServer;

  constructor(private config: TTSProviderConfig) {
    this.client = new OpenAI({
      apiKey: config.apiKey ?? "placeholder",
      baseURL: config.baseURL,
      timeout: config.timeout,
      defaultHeaders: config.headers,
    });
    this.fileServer = AudioFileServer.get(config);
  }

  async synthesize(text: string): Promise<TTSResult> {
    const response = await this.client.audio.speech.create({
      model: this.config.model ?? "gpt-4o-mini-tts",
      voice: this.config.voice ?? "alloy",
      input: text,
      response_format: this.config.format ?? "mp3",
    });
    const buffer = Buffer.from(await response.arrayBuffer());
    const url = await this.fileServer.write(buffer, this.config.format ?? "mp3");
    return {
      type: "url" as const,
      url,
      provider: this.name,
    };
  }
}

class EdgeTTSProvider implements TTSProvider {
  name: TTSProviderName = "edge";
  client: EdgeTTS;
  fileServer: AudioFileServer;

  constructor(private config: TTSProviderConfig) {
    this.client = new EdgeTTS({
      voice: this.config.voice ?? "zh-CN-XiaoyiNeural",
      lang: "zh-CN",
      timeout: this.config.timeout ?? 10_000,
    });
    this.fileServer = AudioFileServer.get(config);
  }

  async synthesize(text: string): Promise<TTSResult> {
    const tempFile = path.resolve(
      ".cache/tts",
      `${Date.now()}-${Math.random().toString(36).slice(2, 8)}.mp3`
    );
    await this.client.ttsPromise(text, tempFile);
    const url = await this.fileServer.write(
      await fs.readFile(tempFile),
      "mp3"
    );
    return {
      type: "url" as const,
      url,
      provider: this.name,
    };
  }
}

const createProvider = (config: TTSProviderConfig): TTSProvider => {
  const provider = config.provider ?? "xiaoai";
  if (provider === "openai") {
    return new OpenAITTSProvider(config);
  }
  if (provider === "edge") {
    return new EdgeTTSProvider(config);
  }
  if (provider === "custom") {
    return new CustomURLTTSProvider(config);
  }
  return new XiaoAITTSProvider();
};

export class TTSRouter {
  providers: TTSProvider[];

  constructor(config?: TTSProviderConfig) {
    const chain = [config, ...(config?.fallbacks ?? [])].filter(
      Boolean
    ) as TTSProviderConfig[];
    this.providers = chain.length > 0 ? chain.map(createProvider) : [createProvider({})];
  }

  async synthesize(text: string) {
    let lastError: unknown;
    for (const provider of this.providers) {
      try {
        const result = await provider.synthesize(text);
        if (result.url || result.text) {
          return result;
        }
      } catch (error) {
        lastError = error;
        logger.error(`Provider ${provider.name} 合成失败`, error);
      }
    }
    throw lastError ?? new Error("没有可用的 TTS Provider");
  }
}
