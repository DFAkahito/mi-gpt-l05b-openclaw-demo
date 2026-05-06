import { execFileSync } from "child_process";
import OpenAI from "openai";

import { Logger } from "../utils/log";

export type LLMProviderName =
  | "openclaw"
  | "openai"
  | "anthropic"
  | "gemini"
  | "qwen"
  | "dashscope"
  | "deepseek"
  | "volcengine"
  | "ollama"
  | "custom";

export interface LLMMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface LLMProviderConfig {
  provider?: LLMProviderName;
  model?: string;
  apiKey?: string;
  baseURL?: string;
  endpoint?: string;
  headers?: Record<string, string>;
  timeout?: number;
  retry?: number;
  temperature?: number;
  maxTokens?: number;
  fallbacks?: LLMProviderConfig[];
}

export interface LLMResult {
  text: string;
  provider: string;
  model?: string;
  raw?: unknown;
}

interface LLMGenerateOptions {
  messages: LLMMessage[];
  onChunk?: (text: string) => void;
}

interface LLMProvider {
  name: string;
  stream(options: LLMGenerateOptions): Promise<LLMResult>;
}

const logger = Logger.create({ tag: "LLM" });

const chunkText = (text: string, onChunk?: (text: string) => void) => {
  if (!onChunk || !text) {
    return;
  }
  const chunks = text.match(/.{1,80}([。？！；!?]|$)/g) ?? [text];
  for (const chunk of chunks) {
    onChunk(chunk);
  }
};

const trimText = (value: unknown) =>
  typeof value === "string" ? value.trim() : "";

const kOpenClawInstruction = [
  "You are the execution agent behind a Xiaomi XiaoAi speaker on a Windows PC.",
  "Always reply in Simplified Chinese.",
  "Do not introduce yourself and do not ask onboarding questions.",
  "Never mention OpenClaw, the provider, the gateway, tool names, request ids, HTTP status, or any internal error details.",
  "Prefer doing the task with tools instead of explaining.",
  "When a task succeeds, start the reply with 已经为您.",
  "When a task fails, explain the blocker in one short Chinese sentence.",
  "Your replies will be spoken aloud, so keep them short and natural.",
  "Do not output markdown unless explicitly requested.",
  "If you launch a Windows GUI app successfully, treat that as success and do not kill it just to clean up.",
  "When using Windows commands from WSL, prefer absolute Windows interop paths such as /mnt/c/Windows/System32/cmd.exe or /mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe.",
  "Avoid UNC working directory issues by changing to a normal /mnt/c path before invoking Windows-side commands when needed.",
].join("\n");

type OpenClawResolvedConfig = {
  apiKey?: string;
  baseURL: string;
  model: string;
};

let openClawCache: OpenClawResolvedConfig | undefined;

const extractMarkedJson = (raw: string) => {
  const match = raw.match(
    /__OPENCLAW_JSON_START__\r?\n([\s\S]*?)\r?\n__OPENCLAW_JSON_END__/
  );
  if (!match) {
    return undefined;
  }
  return match[1]?.trim();
};

const readOpenClawConfigFromWsl = (): Partial<OpenClawResolvedConfig> => {
  try {
    const script = [
      "python3 - <<'PY'",
      "import json, os",
      "p=os.path.expanduser('~/.openclaw/openclaw.json')",
      "with open(p,'r',encoding='utf-8') as f:",
      "    data=json.load(f)",
      "payload={",
      "    'token': data.get('gateway',{}).get('auth',{}).get('token',''),",
      "    'port': data.get('gateway',{}).get('port',18789),",
      "}",
      "print('__OPENCLAW_JSON_START__')",
      "print(json.dumps(payload, ensure_ascii=False))",
      "print('__OPENCLAW_JSON_END__')",
      "PY",
    ].join("\n");
    const raw = execFileSync("wsl.exe", ["bash", "-lc", script], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    const jsonText = extractMarkedJson(raw);
    if (!jsonText) {
      return {};
    }
    const json = JSON.parse(jsonText) as { token?: string; port?: number };
    return {
      apiKey: trimText(json.token),
      baseURL: `http://127.0.0.1:${json.port ?? 18789}/v1`,
    };
  } catch {
    return {};
  }
};

const resolveOpenClawConfig = (config: LLMProviderConfig): OpenClawResolvedConfig => {
  if (openClawCache) {
    return {
      apiKey: config.apiKey ?? openClawCache.apiKey,
      baseURL: config.baseURL ?? openClawCache.baseURL,
      model: config.model ?? openClawCache.model,
    };
  }
  const fromWsl = readOpenClawConfigFromWsl();
  openClawCache = {
    apiKey: fromWsl.apiKey,
    baseURL: fromWsl.baseURL ?? "http://127.0.0.1:18789/v1",
    model: "openclaw:main",
  };
  return {
    apiKey: config.apiKey ?? openClawCache.apiKey,
    baseURL: config.baseURL ?? openClawCache.baseURL,
    model: config.model ?? openClawCache.model,
  };
};

const toOpenClawInput = (messages: LLMMessage[]) =>
  messages
    .filter((message) => message.role !== "system")
    .map((message) => ({
      type: "message",
      role: message.role,
      content: [{ type: "input_text", text: message.content }],
    }));

const extractOpenClawText = (json: any) => {
  const output = Array.isArray(json?.output) ? json.output : [];
  const texts = output.flatMap((item: any) => {
    const content = Array.isArray(item?.content) ? item.content : [];
    return content
      .filter((part: any) => part?.type === "output_text" && typeof part?.text === "string")
      .map((part: any) => part.text.trim());
  });
  return texts.filter(Boolean).join("\n").trim();
};

const normalizeOpenClawText = (text: string) => {
  const normalized = text.trim();
  if (!normalized) {
    return "";
  }
  if (/^no response from\b/i.test(normalized)) {
    return "这次没有处理成功，请再说一遍。";
  }
  if (/^openclaw error[:\s]/i.test(normalized)) {
    return "这次没有处理成功，请再说一遍。";
  }
  return normalized;
};

const withDefaultBaseURL = (config: LLMProviderConfig) => {
  const provider = config.provider ?? "openai";
  const defaults: Record<string, string> = {
    openclaw: "http://127.0.0.1:18789/v1",
    openai: "https://api.openai.com/v1",
    qwen: "https://dashscope.aliyuncs.com/compatible-mode/v1",
    dashscope: "https://dashscope.aliyuncs.com/compatible-mode/v1",
    deepseek: "https://api.deepseek.com/v1",
    volcengine: "https://ark.cn-beijing.volces.com/api/v3",
    ollama: "http://127.0.0.1:11434/v1",
    custom: config.baseURL ?? "",
  };
  return { ...config, baseURL: config.baseURL ?? defaults[provider] };
};

class OpenClawProvider implements LLMProvider {
  name = "openclaw";
  resolved: OpenClawResolvedConfig;

  constructor(private config: LLMProviderConfig) {
    this.resolved = resolveOpenClawConfig(config);
  }

  async stream(options: LLMGenerateOptions): Promise<LLMResult> {
    const systemMessages = options.messages
      .filter((message) => message.role === "system")
      .map((message) => message.content.trim())
      .filter(Boolean);
    const response = await fetch(`${this.resolved.baseURL}/responses`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${this.resolved.apiKey ?? ""}`,
        "OpenResponses-Version": "latest",
        ...(this.config.headers ?? {}),
      },
      body: JSON.stringify({
        model: this.resolved.model,
        instructions: [kOpenClawInstruction, ...systemMessages].join("\n\n"),
        input: toOpenClawInput(options.messages),
        user: "migpt-xiaoai",
      }),
    });
    if (!response.ok) {
      throw new Error(`OpenClaw error: ${response.status} ${response.statusText}`);
    }
    const json = await response.json();
    const text = normalizeOpenClawText(extractOpenClawText(json));
    chunkText(text, options.onChunk);
    return {
      text,
      provider: this.name,
      model: this.resolved.model,
      raw: json,
    };
  }
}

class OpenAICompatibleProvider implements LLMProvider {
  name: string;
  config: LLMProviderConfig;
  client: OpenAI;

  constructor(config: LLMProviderConfig) {
    this.config = withDefaultBaseURL(config);
    this.name = this.config.provider ?? "openai";
    this.client = new OpenAI({
      apiKey: this.config.apiKey ?? "placeholder",
      baseURL: this.config.baseURL,
      timeout: this.config.timeout,
      defaultHeaders: this.config.headers,
    });
  }

  async stream(options: LLMGenerateOptions): Promise<LLMResult> {
    const model = this.config.model ?? "gpt-4o-mini";
    const stream = await this.client.chat.completions.create({
      model,
      stream: true,
      temperature: this.config.temperature,
      max_tokens: this.config.maxTokens,
      messages: options.messages.map((message) => ({
        role: message.role,
        content: message.content,
      })),
    });
    let text = "";
    for await (const chunk of stream) {
      const delta = chunk.choices[0]?.delta?.content ?? "";
      if (delta) {
        text += delta;
        options.onChunk?.(delta);
      }
    }
    return {
      text: text.trim(),
      provider: this.name,
      model,
    };
  }
}

class AnthropicProvider implements LLMProvider {
  name = "anthropic";
  constructor(private config: LLMProviderConfig) {}

  async stream(options: LLMGenerateOptions): Promise<LLMResult> {
    const system =
      options.messages.find((message) => message.role === "system")?.content ?? "";
    const messages = options.messages
      .filter((message) => message.role !== "system")
      .map((message) => ({
        role: message.role,
        content: message.content,
      }));
    const response = await fetch(
      this.config.endpoint ?? "https://api.anthropic.com/v1/messages",
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-api-key": this.config.apiKey ?? "",
          "anthropic-version": "2023-06-01",
          ...(this.config.headers ?? {}),
        },
        body: JSON.stringify({
          model: this.config.model ?? "claude-3-5-sonnet-latest",
          max_tokens: this.config.maxTokens ?? 1024,
          temperature: this.config.temperature,
          system: system || undefined,
          messages,
        }),
      }
    );
    if (!response.ok) {
      throw new Error(`Anthropic error: ${response.status} ${response.statusText}`);
    }
    const json = await response.json();
    const text = trimText(json?.content?.[0]?.text);
    chunkText(text, options.onChunk);
    return {
      text,
      provider: this.name,
      model: this.config.model,
      raw: json,
    };
  }
}

class GeminiProvider implements LLMProvider {
  name = "gemini";
  constructor(private config: LLMProviderConfig) {}

  async stream(options: LLMGenerateOptions): Promise<LLMResult> {
    const model = this.config.model ?? "gemini-2.5-flash";
    const endpoint =
      this.config.endpoint ??
      `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${this.config.apiKey ?? ""}`;
    const contents = options.messages
      .filter((message) => message.role !== "system")
      .map((message) => ({
        role: message.role === "assistant" ? "model" : "user",
        parts: [{ text: message.content }],
      }));
    const system = options.messages.find((message) => message.role === "system");
    const response = await fetch(endpoint, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(this.config.headers ?? {}),
      },
      body: JSON.stringify({
        contents,
        systemInstruction: system
          ? { parts: [{ text: system.content }] }
          : undefined,
        generationConfig: {
          temperature: this.config.temperature,
          maxOutputTokens: this.config.maxTokens,
        },
      }),
    });
    if (!response.ok) {
      throw new Error(`Gemini error: ${response.status} ${response.statusText}`);
    }
    const json = await response.json();
    const text = trimText(
      json?.candidates?.[0]?.content?.parts
        ?.map((part: { text?: string }) => part.text ?? "")
        .join("")
    );
    chunkText(text, options.onChunk);
    return {
      text,
      provider: this.name,
      model,
      raw: json,
    };
  }
}

const createProvider = (config: LLMProviderConfig): LLMProvider => {
  const provider = config.provider ?? "openai";
  if (provider === "openclaw") {
    return new OpenClawProvider(config);
  }
  if (provider === "anthropic") {
    return new AnthropicProvider(config);
  }
  if (provider === "gemini") {
    return new GeminiProvider(config);
  }
  return new OpenAICompatibleProvider(config);
};

export class LLMRouter {
  providers: LLMProvider[];

  constructor(config?: LLMProviderConfig) {
    const chain = [config, ...(config?.fallbacks ?? [])].filter(
      Boolean
    ) as LLMProviderConfig[];
    this.providers = chain.length > 0 ? chain.map(createProvider) : [createProvider({})];
  }

  getPrimaryProviderName() {
    return this.providers[0]?.name;
  }

  async stream(options: LLMGenerateOptions) {
    let lastError: unknown;
    for (const provider of this.providers) {
      try {
        const result = await provider.stream(options);
        if (result.text) {
          return result;
        }
      } catch (error) {
        lastError = error;
        logger.error(`Provider ${provider.name} 调用失败`, error);
      }
    }
    throw lastError ?? new Error("没有可用的 LLM Provider");
  }
}
