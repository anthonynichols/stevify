import { join } from "node:path";

const int = (name: string, raw: string | undefined, fallback: number, min = 1, max = 1_000_000) => {
  if (!raw?.trim()) return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < min || n > max) throw new Error(`Invalid ${name}=${JSON.stringify(raw)} (expected ${min}..${max})`);
  return n;
};

export function loadConfig(env: NodeJS.ProcessEnv = process.env) {
  const dataDir = env.DATA_DIR || "/data";
  return {
    port: int("PORT", env.PORT, 5318, 0, 65535),
    dataDir,
    plexUrl: (env.PLEX_URL || "http://127.0.0.1:32400").replace(/\/+$/, ""),
    plexToken: env.PLEX_TOKEN?.trim() ?? "",
    plexDir: env.PLEX_DIR || "/plex",
    label: (env.STEVIFY_LABEL || "stevify").trim().toLowerCase(),
    geminiKey: env.GEMINI_API_KEY?.trim() ?? "",
    geminiModel: env.GEMINI_MODEL?.trim() || "gemini-3.1-flash-image",
    geminiApiUrl: (env.GEMINI_API_URL || "https://generativelanguage.googleapis.com").replace(/\/+$/, ""),
    batch: (env.BATCH ?? "1") !== "0",
    candidates: int("CANDIDATES", env.CANDIDATES, 2, 1, 10),
    rushCandidates: int("RUSH_CANDIDATES", env.RUSH_CANDIDATES, 1, 1, 10),
    intervalMinutes: int("INTERVAL_MINUTES", env.INTERVAL_MINUTES, 15, 1, 10080),
    subject: env.SUBJECT_NAME?.trim() || "Steven",
    folderCopy: "stevify", // Dedicated sidecar name; never overwrite cover.*.
    maxRefs: int("MAX_REFS", env.MAX_REFS, 8, 1, 32),
    concurrency: int("CONCURRENCY", env.CONCURRENCY, 8, 1, 32),
    paths: {
      db: join(dataDir, "stevify.db"),
      covers: join(dataDir, "covers"),
      originals: join(dataDir, "originals"),
      reference: join(dataDir, "reference"),
      inbox: join(dataDir, "inbox"),
    },
  };
}

export type Config = ReturnType<typeof loadConfig>;
export type Paths = Config["paths"];
