import { loadConfig } from "./config.ts";
import { createLogger } from "./lib/util.ts";
import { createStore } from "./db/store.ts";
import { createPlex } from "./clients/plex.ts";
import { createGemini } from "./clients/gemini.ts";
import { createPipeline } from "./core/pipeline.ts";
import { createAppServer } from "./web/server.ts";

const config = loadConfig();
const log = createLogger();
const store = createStore(config.paths);
const pipeline = createPipeline(config, store, createPlex(config), createGemini(config), log);
const server = createAppServer(pipeline);

server.listen(config.port, () => log.say(`listening on :${config.port}`));
if (!config.geminiKey) log.say("GEMINI_API_KEY is not set: covers will be enforced, but nothing new can be generated");

pipeline.run();
const timers = [
  setInterval(pipeline.run, config.intervalMinutes * 60_000),
  setInterval(() => { if (!pipeline.status.running && pipeline.batches.hasOpen()) pipeline.batches.poll(false); }, 120_000),
];

let closing = false;
const shutdown = (sig: string) => {
  if (closing) return;
  closing = true;
  log.say(`received ${sig}, shutting down`);
  timers.forEach(clearInterval);
  server.close(() => { store.close(); process.exit(0); });
  setTimeout(() => { store.close(); process.exit(1); }, 5_000).unref();
};
process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));
