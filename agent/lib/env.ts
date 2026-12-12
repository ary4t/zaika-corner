import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

function readEnvFileValue(file: string, name: string): string | undefined {
  if (!existsSync(file)) return undefined;
  const content = readFileSync(file, "utf8");
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const match = line.match(
      /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/,
    );
    if (!match || match[1] !== name) continue;
    let value = match[2].trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    return value.trim() || undefined;
  }
  return undefined;
}

export function readServerEnv(
  name: string,
  root = process.cwd(),
): string | undefined {
  const fromEnv = process.env[name]?.trim();
  if (fromEnv) return fromEnv;
  for (const file of [
    resolve(root, ".env.local"),
    resolve(root, "web/.env.local"),
  ]) {
    const found = readEnvFileValue(file, name);
    if (found) return found;
  }
  return undefined;
}
