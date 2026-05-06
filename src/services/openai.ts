import { LLMProviderConfig, LLMRouter } from "../core/llm";
import { withDefault } from "../utils/base";
import { kEnvs } from "../utils/env";
import { isNotEmpty } from "../utils/is";
import { Logger } from "../utils/log";

export interface ChatOptions {
  user: string;
  system?: string;
  model?: string;
  tools?: unknown[];
  jsonMode?: boolean;
  requestId?: string;
  trace?: boolean;
  enableSearch?: boolean;
}

class OpenAIClient {
  traceInput = false;
  traceOutput = true;
  private _logger = Logger.create({ tag: "Open AI" });
  private _router?: LLMRouter;
  private _canceled = new Set<string>();

  private _getConfig(): LLMProviderConfig {
    const fallbacks =
      kEnvs.LLM_FALLBACK_PROVIDER &&
      kEnvs.LLM_FALLBACK_MODEL &&
      kEnvs.LLM_FALLBACK_API_KEY
        ? [
            {
              provider: kEnvs.LLM_FALLBACK_PROVIDER as LLMProviderConfig["provider"],
              model: kEnvs.LLM_FALLBACK_MODEL,
              apiKey: kEnvs.LLM_FALLBACK_API_KEY,
              baseURL: kEnvs.LLM_FALLBACK_BASE_URL,
            },
          ]
        : [];

    return {
      provider: (kEnvs.LLM_PROVIDER as LLMProviderConfig["provider"]) ?? "openai",
      model: kEnvs.LLM_MODEL ?? kEnvs.OPENAI_MODEL ?? "gpt-4o-mini",
      apiKey: kEnvs.LLM_API_KEY ?? kEnvs.OPENAI_API_KEY,
      baseURL: kEnvs.LLM_BASE_URL ?? process.env.OPENAI_BASE_URL,
      fallbacks,
    };
  }

  private _init() {
    if (!this._router) {
      this._router = new LLMRouter(this._getConfig());
    }
  }

  private _isCanceled(requestId?: string) {
    return !!requestId && this._canceled.has(requestId);
  }

  cancel(requestId: string) {
    if (requestId) {
      this._canceled.add(requestId);
    }
  }

  async chat(options: ChatOptions) {
    this._init();
    const { user, system, requestId, trace = false, model } = options;
    if (requestId) {
      this._canceled.delete(requestId);
    }
    if (trace && this.traceInput) {
      this._logger.log(
        `馃敟 onAskAI\n馃锔?System: ${system ?? "None"}\n馃槉 User: ${user}`.trim()
      );
    }
    try {
      const result = await this._router!.stream({
        messages: [
          ...(isNotEmpty(system) ? [{ role: "system" as const, content: system! }] : []),
          { role: "user" as const, content: user },
        ],
        onChunk: undefined,
      });
      if (this._isCanceled(requestId)) {
        return undefined;
      }
      if (trace && this.traceOutput) {
        this._logger.log(`鉁?Answer: ${result.text ?? "None"}`.trim());
      }
      return {
        content: withDefault(result.text, undefined),
        model: model ?? result.model,
      };
    } catch (error) {
      this._logger.error("LLM 鍝嶅簲寮傚父", error);
      return undefined;
    } finally {
      if (requestId) {
        this._canceled.delete(requestId);
      }
    }
  }

  async chatStream(
    options: ChatOptions & {
      onStream?: (text: string) => void;
    }
  ) {
    this._init();
    const { user, system, requestId, onStream, trace = false } = options;
    if (requestId) {
      this._canceled.delete(requestId);
    }
    if (trace && this.traceInput) {
      this._logger.log(
        `馃敟 onAskAI\n馃锔?System: ${system ?? "None"}\n馃槉 User: ${user}`.trim()
      );
    }
    let content = "";
    try {
      const result = await this._router!.stream({
        messages: [
          ...(isNotEmpty(system) ? [{ role: "system" as const, content: system! }] : []),
          { role: "user" as const, content: user },
        ],
        onChunk: (text) => {
          if (this._isCanceled(requestId)) {
            return;
          }
          content += text;
          onStream?.(text);
        },
      });
      if (this._isCanceled(requestId)) {
        return undefined;
      }
      const finalText = content || result.text;
      if (trace && this.traceOutput) {
        this._logger.log(`鉁?Answer: ${finalText ?? "None"}`.trim());
      }
      return withDefault(finalText, undefined);
    } catch (error) {
      this._logger.error("LLM 鍝嶅簲寮傚父", error);
      return undefined;
    } finally {
      if (requestId) {
        this._canceled.delete(requestId);
      }
    }
  }
}

export const openai = new OpenAIClient();
