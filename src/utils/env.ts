export const kEnvs: Partial<{
  MI_USER: string;
  MI_PASS: string;
  MI_DID: string;
  LLM_PROVIDER: string;
  LLM_MODEL: string;
  LLM_API_KEY: string;
  LLM_BASE_URL: string;
  LLM_FALLBACK_PROVIDER: string;
  LLM_FALLBACK_MODEL: string;
  LLM_FALLBACK_API_KEY: string;
  LLM_FALLBACK_BASE_URL: string;
  OPENAI_MODEL: string;
  OPENAI_API_KEY: string;
  AZURE_OPENAI_API_KEY: string;
  AZURE_OPENAI_DEPLOYMENT: string;
  QWEN_ENABLE_SEARCH: boolean;
  TTS_BASE_URL: string;
  TTS_PUBLIC_BASE_URL: string;
  TTS_PUBLIC_HOST: string;
  TTS_PORT: string;
  MI_ACCOUNT_CACHE_PATH: string;
  MI_ACCOUNT_CACHE_INLINE: string;
  MI_REUSE_CACHE_ONLY: boolean;
}> = {
  ...process.env,
  QWEN_ENABLE_SEARCH: process.env.QWEN_ENABLE_SEARCH === 'true',
  MI_REUSE_CACHE_ONLY: process.env.MI_REUSE_CACHE_ONLY === "true",
} as any;
