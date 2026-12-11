import { readFile } from "node:fs/promises";
import { join } from "node:path";

export type AuditConfig = { ignore?: string[]; ignoreNames?: string[]; includeTests?: boolean; repo?: string };

export async function readAuditConfig(path: string): Promise<AuditConfig> {
  let text: string;
  try {
    text = await readFile(join(path, "keyparity.json"), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw error;
  }
  let value: unknown;
  try { value = JSON.parse(text); } catch { throw new Error("keyparity.json contains invalid JSON"); }
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("keyparity.json must contain an object");
  const config = value as Record<string, unknown>;
  for (const [key, item] of Object.entries(config)) {
    if (!["ignore", "ignoreNames", "includeTests", "repo"].includes(key)) throw new Error(`Unknown key in keyparity.json: ${key}`);
    const valid = key === "includeTests" ? typeof item === "boolean"
      : key === "repo" ? typeof item === "string"
      : Array.isArray(item) && item.every((part) => typeof part === "string");
    if (!valid) throw new Error(`Invalid ${key} in keyparity.json`);
  }
  return config as AuditConfig;
}
