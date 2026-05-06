import type { QueryMessage } from "./speaker";

export const normalizeCommandText = (text: string) =>
  text
    .trim()
    .replace(/^[,，\s]+/, "")
    .replace(/^\u5c0f\u7231\u540c\u5b66[,，\s]*/i, "")
    .replace(/^\u5c0f\u7231[,，\s]*/i, "")
    .replace(/^[,，\s]+/, "");

export const matchesKeyword = (text: string, keywords: string[]) =>
  keywords.some((keyword) => text.includes(keyword));

const kMusicCommands = [
  "\u64ad\u653e",
  "\u6682\u505c",
  "\u7ee7\u7eed",
  "\u505c\u6b62",
  "\u4e0b\u4e00\u9996",
  "\u4e0a\u4e00\u9996",
];

const kMediaCommandPatterns = [
  /^(\u64ad\u653e|\u6682\u505c|\u7ee7\u7eed|\u505c\u6b62|\u4e0b\u4e00\u9996|\u4e0a\u4e00\u9996)/,
  /^(\u6765\u9996|\u653e\u9996|\u653e\u4e00\u9996)/,
  /^(\u542c|\u653e)\S*(\u6b4c|\u97f3\u4e50|\u4e13\u8f91|\u6b4c\u5355|\u7535\u53f0)/,
  /^(\u627e|\u641c)\S*(\u6b4c|\u97f3\u4e50|\u4e13\u8f91|\u6b4c\u5355|\u7535\u53f0)/,
  /(\u97f3\u4e50|\u6b4c\u66f2|\u6b4c\u5355|\u4e13\u8f91|\u7535\u53f0)/,
];

export const looksLikeMediaCommand = (text: string) => {
  const normalized = text.trim();
  if (!normalized) {
    return false;
  }
  if (kMusicCommands.includes(normalized)) {
    return true;
  }
  return kMediaCommandPatterns.some((pattern) => pattern.test(normalized));
};

export const shouldAutoBridgeToAI = (text: string) => {
  const normalized = text.trim();
  if (!normalized || normalized.length < 2) {
    return false;
  }
  if (looksLikeMediaCommand(normalized)) {
    return false;
  }
  if (/[?？吗呢么]$/.test(normalized)) {
    return true;
  }
  if (
    /(\u5929\u6c14|\u51e0\u70b9|\u591a\u5c11|\u4ec0\u4e48|\u600e\u4e48|\u600e\u4e48\u6837|\u4e3a\u4ec0\u4e48|\u8c01|\u54ea\u91cc|\u5e2e\u6211|\u8bf7|\u6253\u5f00|\u5173\u95ed|\u67e5\u8be2|\u544a\u8bc9\u6211|\u4ecb\u7ecd\u4e00\u4e0b|\u4ecb\u7ecd\u4e00\u4e2a|\u8bb2\u4e2a|\u6765\u4e2a|\u8bf4\u4e2a|\u7ffb\u8bd1|\u89e3\u91ca|\u603b\u7ed3|\u63d0\u9192\u6211|\u67e5\u4e00\u4e0b|\u641c\u4e00\u4e0b|\u5b89\u6392|\u8bb0\u5f55)/.test(
      normalized
    )
  ) {
    return true;
  }
  if (normalized.length >= 6 && /[吧呀啊哦啦]$/.test(normalized)) {
    return true;
  }
  return false;
};

export const extractWakePayload = (text: string, wakeUpKeywords: string[]) => {
  const normalized = normalizeCommandText(text);
  for (const keyword of wakeUpKeywords) {
    const index = normalized.indexOf(keyword);
    if (index < 0) {
      continue;
    }
    const payload = normalized
      .slice(index + keyword.length)
      .replace(/^[,，\s]+/, "")
      .trim();
    if (payload) {
      return payload;
    }
  }
  return "";
};

export const shouldStartSilentBridge = (
  msg: QueryMessage,
  wakeUpKeywords: string[]
) => {
  const text = normalizeCommandText(msg.text);
  const answer = msg.answer?.trim() ?? "";
  if (!text && !answer) {
    return false;
  }
  if (looksLikeMediaCommand(text)) {
    return false;
  }
  if (extractWakePayload(text, wakeUpKeywords)) {
    return false;
  }
  if (matchesKeyword(text, wakeUpKeywords)) {
    return true;
  }
  if (/(\u6211\u5728|\u4f60\u8bf4|\u8bf7\u8bb2|\u5728\u5462|\u54ce|\u55ef)/.test(answer)) {
    return true;
  }
  if (text.length > 0 && text.length <= 4) {
    if (
      /(\u6253\u5f00|\u8fdb\u5165|\u5f00\u59cb|\u53ec\u5524|\u5f00\u542f|\u52a9\u624b|\u5bf9\u8bdd)/.test(
        text
      )
    ) {
      return true;
    }
  }
  return false;
};

export const shouldSuppressUnexpectedAudio = (msg: QueryMessage) =>
  Boolean(msg.hasAudioAnswer || msg.answerTypes?.includes("AUDIO"));

const compactBridgeText = (text: string) =>
  normalizeCommandText(text)
    .toLowerCase()
    .replace(/[\s,，。！？?、；;:“”"'‘’（）()【】\[\]\-_/\\]+/g, "");

const kExitCommandPattern =
  /^(\u9000\u51fa|\u7ed3\u675f\u5bf9\u8bdd|\u9000\u51fa\u52a9\u624b|\u9000\u51fa\u5bf9\u8bdd|\u5173\u95ed\u52a9\u624b|\u5173\u95ed|\u518d\u89c1)$/;

const kLikelyUserCommandPattern =
  /^(\u6253\u5f00|\u5173\u95ed|\u5e2e\u6211|\u8bf7|\u9501\u5c4f|\u590d\u5236|\u79fb\u52a8|\u5220\u9664|\u65b0\u5efa|\u91cd\u547d\u540d|\u8fd0\u884c|\u6267\u884c|\u67e5|\u641c|\u544a\u8bc9\u6211)/;

export const shouldIgnoreMessageDuringPlaybackCooldown = (
  msg: QueryMessage,
  options: {
    ignoreUntil: number;
    recentSpokenTexts?: string[];
    now?: number;
  }
) => {
  const now = options.now ?? Date.now();
  if (options.ignoreUntil < 1 || now > options.ignoreUntil) {
    return false;
  }
  if ((msg.timestamp ?? 0) > options.ignoreUntil) {
    return false;
  }

  const normalized = normalizeCommandText(msg.text).trim();
  if (!normalized) {
    return true;
  }
  if (kExitCommandPattern.test(normalized)) {
    return false;
  }

  const compactText = compactBridgeText(normalized);
  if (!compactText) {
    return true;
  }

  if (/openclaw|noresponsefrom|response|gateway|provider|error|status/.test(compactText)) {
    return true;
  }

  const recentSpokenTexts = options.recentSpokenTexts ?? [];
  const overlapsRecentSpeech = recentSpokenTexts.some((spoken) => {
    const compactSpoken = compactBridgeText(spoken);
    if (!compactSpoken) {
      return false;
    }
    return (
      compactSpoken.includes(compactText) ||
      compactText.includes(compactSpoken) ||
      (compactText.length >= 4 &&
        compactSpoken.includes(compactText.slice(0, 4)))
    );
  });
  if (overlapsRecentSpeech) {
    return true;
  }

  if (kLikelyUserCommandPattern.test(normalized)) {
    return false;
  }

  return compactText.length <= 4;
};
