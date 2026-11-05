import fsp from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const PROJECT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

export async function loadConfig(overrides = {}) {
  const raw = JSON.parse(await fsp.readFile(path.join(PROJECT_DIR, "adapt.config.json"), "utf8"));
  const cfg = { ...raw, ...overrides };
  cfg.stateDir = path.join(PROJECT_DIR, raw.stateDir ?? "state");
  if (!cfg.courseId) throw new Error("adapt.config.json: courseId is required");
  await fsp.mkdir(cfg.stateDir, { recursive: true });
  return cfg;
}

export function parseArgs(argv) {
  const flags = {};
  const rest = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a) continue;
    if (!a.startsWith("--")) { rest.push(a); continue; }
    const key = a.slice(2);
    const next = argv[i + 1];
    if (next === undefined || next.startsWith("--")) flags[key] = true;
    else { flags[key] = next; i++; }
  }
  return { sub: rest[0] ?? null, argv: rest, flags };
}

export function requireCourse(cfg) {
  return { courseId: cfg.courseId, baseUrl: cfg.baseUrl };
}
