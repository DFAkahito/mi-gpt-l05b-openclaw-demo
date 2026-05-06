import { execFile } from "child_process";
import { existsSync } from "fs";
import path from "path";
import { promisify } from "util";

const execFileAsync = promisify(execFile);

type CommandKind =
  | "open_app"
  | "close_app"
  | "open_url"
  | "open_path"
  | "lock_screen";

export type CommandIntent =
  | {
      kind: "open_app";
      target: string;
      displayName: string;
      candidates: string[];
      processNames?: string[];
    }
  | {
      kind: "close_app";
      target: string;
      displayName: string;
      processNames: string[];
    }
  | {
      kind: "open_url";
      target: string;
      displayName: string;
      url: string;
    }
  | {
      kind: "open_path";
      target: string;
      displayName: string;
      fullPath: string;
    }
  | {
      kind: "lock_screen";
      target: string;
      displayName: string;
    };

export interface CommandExecutionResult {
  handled: boolean;
  success: boolean;
  kind: CommandKind;
  target: string;
  spokenText: string;
}

type AppDefinition = {
  aliases: string[];
  displayName: string;
  candidates: string[];
  processNames?: string[];
};

type SiteDefinition = {
  aliases: string[];
  displayName: string;
  url: string;
};

const kProgramFiles = process.env.ProgramFiles ?? "C:\\Program Files";
const kProgramFilesX86 =
  process.env["ProgramFiles(x86)"] ?? "C:\\Program Files (x86)";
const kLocalAppData =
  process.env.LOCALAPPDATA ?? "C:\\Users\\Default\\AppData\\Local";

const kKnownApps: AppDefinition[] = [
  {
    aliases: ["\u5fae\u4fe1"],
    displayName: "\u5fae\u4fe1",
    candidates: [
      "WeChat.exe",
      path.join(kProgramFilesX86, "Tencent", "WeChat", "WeChat.exe"),
      path.join(kProgramFiles, "Tencent", "WeChat", "WeChat.exe"),
    ],
    processNames: ["WeChat"],
  },
  {
    aliases: ["qq", "QQ"],
    displayName: "QQ",
    candidates: [
      "QQ.exe",
      path.join(kProgramFilesX86, "Tencent", "QQ", "Bin", "QQScLauncher.exe"),
      path.join(kProgramFiles, "Tencent", "QQ", "Bin", "QQScLauncher.exe"),
    ],
    processNames: ["QQ", "QQScLauncher"],
  },
  {
    aliases: ["\u6d4f\u89c8\u5668", "edge", "Edge"],
    displayName: "\u6d4f\u89c8\u5668",
    candidates: [
      "msedge.exe",
      path.join(
        kProgramFilesX86,
        "Microsoft",
        "Edge",
        "Application",
        "msedge.exe"
      ),
      path.join(
        kProgramFiles,
        "Microsoft",
        "Edge",
        "Application",
        "msedge.exe"
      ),
    ],
    processNames: ["msedge"],
  },
  {
    aliases: ["chrome", "Chrome", "\u8c37\u6b4c\u6d4f\u89c8\u5668"],
    displayName: "Chrome",
    candidates: [
      "chrome.exe",
      path.join(
        kProgramFiles,
        "Google",
        "Chrome",
        "Application",
        "chrome.exe"
      ),
      path.join(
        kProgramFilesX86,
        "Google",
        "Chrome",
        "Application",
        "chrome.exe"
      ),
    ],
    processNames: ["chrome"],
  },
  {
    aliases: [
      "vscode",
      "VSCode",
      "visual studio code",
      "\u4ee3\u7801\u7f16\u8f91\u5668",
    ],
    displayName: "VS Code",
    candidates: [
      "Code.exe",
      path.join(kLocalAppData, "Programs", "Microsoft VS Code", "Code.exe"),
    ],
    processNames: ["Code"],
  },
  {
    aliases: ["\u8bb0\u4e8b\u672c"],
    displayName: "\u8bb0\u4e8b\u672c",
    candidates: ["notepad.exe"],
    processNames: ["notepad"],
  },
  {
    aliases: ["\u8ba1\u7b97\u5668"],
    displayName: "\u8ba1\u7b97\u5668",
    candidates: ["calc.exe"],
  },
  {
    aliases: ["\u8d44\u6e90\u7ba1\u7406\u5668", "\u6587\u4ef6\u7ba1\u7406\u5668"],
    displayName: "\u8d44\u6e90\u7ba1\u7406\u5668",
    candidates: ["explorer.exe"],
  },
];

const kKnownSites: SiteDefinition[] = [
  {
    aliases: ["\u767e\u5ea6"],
    displayName: "\u767e\u5ea6",
    url: "https://www.baidu.com",
  },
  {
    aliases: ["b\u7ad9", "\u54d4\u54e9\u54d4\u54e9"],
    displayName: "B\u7ad9",
    url: "https://www.bilibili.com",
  },
  {
    aliases: ["github"],
    displayName: "GitHub",
    url: "https://github.com",
  },
  {
    aliases: ["gitee"],
    displayName: "Gitee",
    url: "https://gitee.com",
  },
  {
    aliases: ["\u77e5\u4e4e"],
    displayName: "\u77e5\u4e4e",
    url: "https://www.zhihu.com",
  },
];

const escapePowerShell = (value: string) => value.replace(/'/g, "''");

const looksLikeUrl = (value: string) =>
  /^(https?:\/\/|www\.)/i.test(value) ||
  /^[a-z0-9-]+(\.[a-z0-9-]+)+([/?#].*)?$/i.test(value);

const ensureUrl = (value: string) =>
  /^https?:\/\//i.test(value)
    ? value
    : `https://${value.replace(/^www\./i, "www.")}`;

const normalizeCommandText = (text: string) =>
  text
    .trim()
    .replace(/^[,\uFF0C\u3002\uFF01\uFF1F\s]+/, "")
    .replace(
      /^(\u8bf7|\u9ebb\u70e6|\u5e2e\u6211|\u7ed9\u6211|\u4f60\u5e2e\u6211|\u53ef\u4ee5\u5e2e\u6211)/,
      ""
    )
    .trim();

const resolveExistingPath = (value: string) => {
  const trimmed = value.trim().replace(/^["']|["']$/g, "");
  const candidates = [trimmed, path.resolve(trimmed)];
  return candidates.find((candidate) => existsSync(candidate));
};

const resolveExecutable = (candidates: string[]) =>
  candidates.find((candidate) =>
    candidate.includes(":\\") ? existsSync(candidate) : true
  );

export class CommandRouter {
  parse(text: string): CommandIntent | undefined {
    const normalized = normalizeCommandText(text);
    if (!normalized) {
      return undefined;
    }

    if (
      /^(\u9501\u5c4f|\u9501\u5b9a\u7535\u8111|\u9501\u5b9a\u5c4f\u5e55)$/.test(
        normalized
      )
    ) {
      return {
        kind: "lock_screen",
        target: "lock-screen",
        displayName: "\u9501\u5c4f",
      };
    }

    const closeMatch = normalized.match(/^\u5173\u95ed\s*(.+)$/);
    if (closeMatch) {
      const target = closeMatch[1].trim();
      const app = kKnownApps.find((item) =>
        item.aliases.some(
          (alias) => alias.toLowerCase() === target.toLowerCase()
        )
      );
      if (app?.processNames?.length) {
        return {
          kind: "close_app",
          target,
          displayName: app.displayName,
          processNames: app.processNames,
        };
      }
    }

    const openPathMatch = normalized.match(
      /^(\u6253\u5f00\u76ee\u5f55|\u6253\u5f00\u6587\u4ef6|\u6253\u5f00\u8def\u5f84)\s*(.+)$/
    );
    if (openPathMatch) {
      const fullPath = resolveExistingPath(openPathMatch[2]);
      if (fullPath) {
        return {
          kind: "open_path",
          target: openPathMatch[2].trim(),
          displayName: openPathMatch[2].trim(),
          fullPath,
        };
      }
    }

    const openMatch = normalized.match(/^\u6253\u5f00\s*(\u7f51\u7ad9)?\s*(.+)$/);
    if (!openMatch) {
      return undefined;
    }

    const target = openMatch[2].trim();
    if (!target || target === "\u52a9\u624b") {
      return undefined;
    }

    const site = kKnownSites.find((item) =>
      item.aliases.some(
        (alias) => alias.toLowerCase() === target.toLowerCase()
      )
    );
    if (site) {
      return {
        kind: "open_url",
        target,
        displayName: site.displayName,
        url: site.url,
      };
    }

    if (looksLikeUrl(target)) {
      return {
        kind: "open_url",
        target,
        displayName: target,
        url: ensureUrl(target),
      };
    }

    const existingPath = resolveExistingPath(target);
    if (existingPath) {
      return {
        kind: "open_path",
        target,
        displayName: target,
        fullPath: existingPath,
      };
    }

    const app = kKnownApps.find((item) =>
      item.aliases.some(
        (alias) => alias.toLowerCase() === target.toLowerCase()
      )
    );
    if (app) {
      return {
        kind: "open_app",
        target,
        displayName: app.displayName,
        candidates: app.candidates,
        processNames: app.processNames,
      };
    }

    return undefined;
  }

  async tryExecute(text: string): Promise<CommandExecutionResult | undefined> {
    const intent = this.parse(text);
    if (!intent) {
      return undefined;
    }
    try {
      if (intent.kind === "lock_screen") {
        await execFileAsync("rundll32.exe", ["user32.dll,LockWorkStation"]);
        return {
          handled: true,
          success: true,
          kind: intent.kind,
          target: intent.target,
          spokenText: "\u5df2\u7ecf\u4e3a\u60a8\u9501\u5b9a\u7535\u8111\u3002",
        };
      }

      if (intent.kind === "open_url") {
        await this.runPowerShell(
          `Start-Process '${escapePowerShell(intent.url)}'`
        );
        return {
          handled: true,
          success: true,
          kind: intent.kind,
          target: intent.target,
          spokenText: `\u5df2\u7ecf\u4e3a\u60a8\u6253\u5f00${intent.displayName}\u3002`,
        };
      }

      if (intent.kind === "open_path") {
        await this.runPowerShell(
          `Start-Process -FilePath '${escapePowerShell(intent.fullPath)}'`
        );
        return {
          handled: true,
          success: true,
          kind: intent.kind,
          target: intent.target,
          spokenText: `\u5df2\u7ecf\u4e3a\u60a8\u6253\u5f00${intent.displayName}\u3002`,
        };
      }

      if (intent.kind === "close_app") {
        await this.runPowerShell(
          intent.processNames
            .map(
              (name) =>
                `Get-Process -Name '${escapePowerShell(
                  name
                )}' -ErrorAction SilentlyContinue | Stop-Process -Force`
            )
            .join("; ")
        );
        return {
          handled: true,
          success: true,
          kind: intent.kind,
          target: intent.target,
          spokenText: `\u5df2\u7ecf\u4e3a\u60a8\u5173\u95ed${intent.displayName}\u3002`,
        };
      }

      const executable = resolveExecutable(intent.candidates);
      if (!executable) {
        return {
          handled: true,
          success: false,
          kind: intent.kind,
          target: intent.target,
          spokenText: `\u6211\u8fd8\u6ca1\u627e\u5230${intent.displayName}\uff0c\u8bf7\u5148\u786e\u8ba4\u5b83\u5df2\u7ecf\u5b89\u88c5\u3002`,
        };
      }

      await this.runPowerShell(
        `Start-Process -FilePath '${escapePowerShell(executable)}'`
      );
      return {
        handled: true,
        success: true,
        kind: intent.kind,
        target: intent.target,
        spokenText: `\u5df2\u7ecf\u4e3a\u60a8\u6253\u5f00${intent.displayName}\u3002`,
      };
    } catch {
      return {
        handled: true,
        success: false,
        kind: intent.kind,
        target: intent.target,
        spokenText: `\u5904\u7406${intent.displayName}\u65f6\u51fa\u4e86\u4e00\u70b9\u95ee\u9898\uff0c\u8bf7\u7a0d\u540e\u518d\u8bd5\u4e00\u6b21\u3002`,
      };
    }
  }

  private async runPowerShell(command: string) {
    await execFileAsync("powershell.exe", [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      command,
    ]);
  }
}
