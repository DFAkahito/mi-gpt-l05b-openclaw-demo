import { PrismaClient } from "@prisma/client";
import { Logger } from "../../utils/log";
import fs from "fs-extra";
import path from "path";
import { deleteFile, exists } from "../../utils/io";

export const k404 = -404;

export const kPrisma = new PrismaClient();

export const kDBLogger = Logger.create({ tag: "database" });
export function runWithDB(main: () => Promise<void>) {
  return main()
    .then(async () => {
      await kPrisma.$disconnect();
    })
    .catch(async (e) => {
      kDBLogger.error(e);
      await kPrisma.$disconnect();
      process.exit(1);
    });
}

export function getSkipWithCursor(skip: number, cursorId: any) {
  return {
    skip: cursorId ? skip + 1 : skip,
    cursor: cursorId ? { id: cursorId } : undefined,
  };
}

export function getDBInfo() {
  const rootDir = process.cwd();
  const dbPath = rootDir + "/prisma/app.db";
  return { rootDir, dbPath };
}

export async function initDB(debug = false) {
  const { rootDir, dbPath } = getDBInfo();
  if (!exists(dbPath)) {
    await deleteFile(".bot.json");
    await bootstrapSQLite(rootDir, debug);
  }
  const success = exists(dbPath);
  kDBLogger.assert(success, "初始化数据库失败！");
}

async function bootstrapSQLite(rootDir: string, debug = false) {
  const migrationRoot = path.join(rootDir, "prisma", "migrations");
  const migrationDirs = (await fs.readdir(migrationRoot).catch(() => []))
    .map((name) => path.join(migrationRoot, name, "migration.sql"))
    .filter((file) => fs.existsSync(file))
    .sort();
  kDBLogger.assert(migrationDirs.length > 0, "未找到 Prisma migration 文件");
  for (const file of migrationDirs) {
    const sql = await fs.readFile(file, "utf8");
    const statements = sql
      .split(/;\s*\r?\n/g)
      .map((statement) => statement.trim())
      .filter(Boolean);
    for (const statement of statements) {
      if (debug) {
        kDBLogger.debug(`执行 migration: ${statement.slice(0, 80)}...`);
      }
      await kPrisma.$executeRawUnsafe(`${statement};`);
    }
  }
}
