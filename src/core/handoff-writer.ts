import path from "path";

import { Logger } from "../utils/log";
import { getFullPath, writeString } from "../utils/io";
import { formatDateTime } from "../utils/string";

export interface HandoffSnapshot {
  title: string;
  reason: string;
  summary: string[];
  updateLatest?: boolean;
  nextSteps?: string[];
  recentTurns?: Array<{
    role: "user" | "assistant";
    text: string;
    timestamp: number;
  }>;
  metadata?: Record<string, string | number | boolean | undefined>;
}

export interface HandoffConfig {
  enabled?: boolean;
  dir?: string;
  latestFile?: string;
}

const normalize = (value: string) =>
  value.replace(/[<>:"/\\|?*\x00-\x1F]/g, "-");

const toFileStamp = (date: Date) => {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  const hh = String(date.getHours()).padStart(2, "0");
  const mm = String(date.getMinutes()).padStart(2, "0");
  const ss = String(date.getSeconds()).padStart(2, "0");
  return `${y}-${m}-${d}-${hh}${mm}${ss}`;
};

export class HandoffWriter {
  logger = Logger.create({ tag: "Handoff" });
  dir: string;
  latestFile: string;
  enabled: boolean;

  constructor(config?: HandoffConfig) {
    this.enabled = config?.enabled ?? true;
    this.dir = getFullPath(config?.dir ?? "docs/handoff");
    this.latestFile = getFullPath(
      config?.latestFile ?? path.join(this.dir, "LATEST.md")
    );
  }

  async write(snapshot: HandoffSnapshot) {
    if (!this.enabled) {
      return;
    }
    const now = new Date();
    const fileName = `${toFileStamp(now)}-${normalize(snapshot.reason)}.md`;
    const filePath = path.join(this.dir, fileName);
    const metadata = Object.entries(snapshot.metadata ?? {})
      .filter(([, value]) => value != null)
      .map(([key, value]) => `- ${key}: ${String(value)}`);
    const recentTurns =
      snapshot.recentTurns && snapshot.recentTurns.length > 0
        ? snapshot.recentTurns.map(
            (turn) =>
              `- ${turn.role === "user" ? "User" : "Assistant"} | ${formatDateTime(
                new Date(turn.timestamp)
              )}\n  ${turn.text.replace(/\n+/g, "\n  ")}`
          )
        : ["- None"];
    const nextSteps =
      snapshot.nextSteps && snapshot.nextSteps.length > 0
        ? snapshot.nextSteps.map((step) => `- ${step}`)
        : ["- None"];
    const markdown = [
      `# ${snapshot.title}`,
      "",
      `- Time: ${formatDateTime(now)}`,
      `- Reason: ${snapshot.reason}`,
      "",
      "## Summary",
      ...snapshot.summary.map((line) => `- ${line}`),
      "",
      "## Metadata",
      ...(metadata.length > 0 ? metadata : ["- None"]),
      "",
      "## Recent Turns",
      ...recentTurns,
      "",
      "## Next Steps",
      ...nextSteps,
      "",
    ].join("\n");
    const latest = [
      "# Latest Handoff",
      "",
      `- Current file: ${path.basename(filePath)}`,
      `- Time: ${formatDateTime(now)}`,
      `- Reason: ${snapshot.reason}`,
      "",
      "## Summary",
      ...snapshot.summary.map((line) => `- ${line}`),
      "",
      "## Next Steps",
      ...nextSteps,
      "",
      `Details: ./${path.basename(filePath)}`,
      "",
    ].join("\n");
    await writeString(filePath, markdown);
    if (snapshot.updateLatest ?? true) {
      await writeString(this.latestFile, latest);
    }
    this.logger.log(`Handoff written: ${filePath}`);
    return filePath;
  }
}
