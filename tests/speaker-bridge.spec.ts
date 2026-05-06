import assert from "node:assert/strict";
import test from "node:test";

import {
  extractWakePayload,
  looksLikeMediaCommand,
  matchesKeyword,
  normalizeCommandText,
  shouldAutoBridgeToAI,
  shouldIgnoreMessageDuringPlaybackCooldown,
  shouldStartSilentBridge,
  shouldSuppressUnexpectedAudio,
} from "../src/services/speaker/bridge";
import { sanitizeSpokenText } from "../src/utils/string";

const kWake = "\u6253\u5f00\u52a9\u624b";
const kWakeAlt = "\u8fdb\u5165\u52a9\u624b";
const kWeather = "\u4eca\u5929\u5929\u6c14\u600e\u4e48\u6837";

test("normalizeCommandText strips wake prefixes", () => {
  assert.equal(
    normalizeCommandText("\u5c0f\u7231\u540c\u5b66\uff0c\u6253\u5f00\u52a9\u624b"),
    kWake
  );
  assert.equal(
    normalizeCommandText("\u5c0f\u7231  \u4eca\u5929\u5929\u6c14\u600e\u4e48\u6837"),
    kWeather
  );
});

test("matchesKeyword supports contains matching", () => {
  assert.equal(matchesKeyword(kWake, [kWake, kWakeAlt]), true);
  assert.equal(matchesKeyword(kWeather, [kWake]), false);
});

test("shouldAutoBridgeToAI accepts natural questions", () => {
  assert.equal(shouldAutoBridgeToAI(kWeather), true);
  assert.equal(
    shouldAutoBridgeToAI("\u544a\u8bc9\u6211\u73b0\u5728\u51e0\u70b9"),
    true
  );
  assert.equal(shouldAutoBridgeToAI("\u8bb2\u4e2a\u7b11\u8bdd"), true);
  assert.equal(shouldAutoBridgeToAI("\u4e4b\u524d\u90a3\u4e2a"), false);
  assert.equal(shouldAutoBridgeToAI("\u64ad\u653e"), false);
  assert.equal(shouldAutoBridgeToAI("\u64ad\u653e\u97f3\u4e50"), false);
  assert.equal(shouldAutoBridgeToAI("\u6765\u9996\u6b4c"), false);
});

test("shouldStartSilentBridge uses wake fragments and native answers", () => {
  assert.equal(
    shouldStartSilentBridge(
      {
        text: kWake,
        timestamp: Date.now(),
      },
      [kWake, kWakeAlt]
    ),
    true
  );

  assert.equal(
    shouldStartSilentBridge(
      {
        text: "\u52a9\u624b",
        timestamp: Date.now(),
      },
      [kWake, kWakeAlt]
    ),
    true
  );

  assert.equal(
    shouldStartSilentBridge(
      {
        text: "",
        answer: "\u6211\u5728",
        timestamp: Date.now(),
      },
      [kWake, kWakeAlt]
    ),
    true
  );

  assert.equal(
    shouldStartSilentBridge(
      {
        text: "\u64ad\u653e\u97f3\u4e50",
        timestamp: Date.now(),
      },
      [kWake, kWakeAlt]
    ),
    false
  );
});

test("looksLikeMediaCommand recognizes native music requests", () => {
  assert.equal(looksLikeMediaCommand("\u64ad\u653e"), true);
  assert.equal(looksLikeMediaCommand("\u64ad\u653e\u97f3\u4e50"), true);
  assert.equal(looksLikeMediaCommand("\u6765\u9996\u6b4c"), true);
  assert.equal(looksLikeMediaCommand(kWeather), false);
});

test("extractWakePayload keeps same-turn question after wake phrase", () => {
  assert.equal(extractWakePayload(`${kWake} ${kWeather}`, [kWake, kWakeAlt]), kWeather);
  assert.equal(
    extractWakePayload(
      "\u5c0f\u7231\u540c\u5b66\uff0c\u6253\u5f00\u52a9\u624b\uff0c\u8bb2\u4e2a\u7b11\u8bdd",
      [kWake, kWakeAlt]
    ),
    "\u8bb2\u4e2a\u7b11\u8bdd"
  );
  assert.equal(extractWakePayload(kWake, [kWake, kWakeAlt]), "");
});

test("shouldSuppressUnexpectedAudio flags native audio playback", () => {
  assert.equal(
    shouldSuppressUnexpectedAudio({
      text: "\u627e\u90a3\u4e2a",
      answerTypes: ["TTS", "AUDIO"],
      hasAudioAnswer: true,
      timestamp: Date.now(),
    }),
    true
  );
  assert.equal(
    shouldSuppressUnexpectedAudio({
      text: kWeather,
      answerTypes: ["TTS"],
      timestamp: Date.now(),
    }),
    false
  );
});

test("sanitizeSpokenText converts OpenClaw technical fallback to Chinese", () => {
  assert.equal(
    sanitizeSpokenText("No response from OpenClaw."),
    "\u8fd9\u6b21\u6ca1\u6709\u5904\u7406\u6210\u529f\uff0c\u8bf7\u518d\u8bf4\u4e00\u904d\u3002"
  );
});

test("shouldIgnoreMessageDuringPlaybackCooldown ignores likely self-hearing only", () => {
  const now = Date.now();
  const ignoreUntil = now + 2000;

  assert.equal(
    shouldIgnoreMessageDuringPlaybackCooldown(
      {
        text: "\u5927\u7684\u592a\u9633",
        timestamp: now + 500,
      },
      {
        ignoreUntil,
        recentSpokenTexts: ["\u8fd9\u6b21\u6ca1\u6709\u5904\u7406\u6210\u529f\uff0c\u8bf7\u518d\u8bf4\u4e00\u904d\u3002"],
        now,
      }
    ),
    true
  );

  assert.equal(
    shouldIgnoreMessageDuringPlaybackCooldown(
      {
        text: "\u9000\u51fa",
        timestamp: now + 500,
      },
      {
        ignoreUntil,
        recentSpokenTexts: ["\u52a9\u624b\u5df2\u9000\u51fa\u3002"],
        now,
      }
    ),
    false
  );

  assert.equal(
    shouldIgnoreMessageDuringPlaybackCooldown(
      {
        text: "\u6253\u5f00\u5fae\u4fe1",
        timestamp: now + 500,
      },
      {
        ignoreUntil,
        recentSpokenTexts: ["\u5df2\u7ecf\u4e3a\u60a8\u6253\u5f00\u767e\u5ea6\u3002"],
        now,
      }
    ),
    false
  );

  assert.equal(
    shouldIgnoreMessageDuringPlaybackCooldown(
      {
        text: "\u8bf7\u5f00\u59cb\u63cf\u8ff0\u60a8\u7684\u95ee\u9898",
        timestamp: now + 500,
      },
      {
        ignoreUntil,
        recentSpokenTexts: ["\u8bf7\u5f00\u59cb\u63cf\u8ff0\u60a8\u7684\u95ee\u9898\u3002"],
        now,
      }
    ),
    true
  );
});
