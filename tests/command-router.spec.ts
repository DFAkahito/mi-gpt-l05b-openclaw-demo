import assert from "node:assert/strict";
import test from "node:test";

import { CommandRouter } from "../src/core/command-router";

const router = new CommandRouter();

test("parse recognizes app commands", () => {
  const intent = router.parse("打开记事本");
  assert.ok(intent);
  assert.equal(intent?.kind, "open_app");
  assert.equal(intent?.displayName, "记事本");
});

test("parse recognizes known sites and raw urls", () => {
  const siteIntent = router.parse("打开百度");
  assert.ok(siteIntent);
  assert.equal(siteIntent?.kind, "open_url");
  assert.equal(siteIntent?.displayName, "百度");

  const urlIntent = router.parse("打开 github.com");
  assert.ok(urlIntent);
  assert.equal(urlIntent?.kind, "open_url");
});

test("parse skips assistant wake phrases", () => {
  assert.equal(router.parse("打开助手"), undefined);
});

test("parse recognizes lock screen", () => {
  const intent = router.parse("锁屏");
  assert.ok(intent);
  assert.equal(intent?.kind, "lock_screen");
});

test("parse recognizes close app commands", () => {
  const intent = router.parse("关闭记事本");
  assert.ok(intent);
  assert.equal(intent?.kind, "close_app");
  assert.equal(intent?.displayName, "记事本");
});
