import type { Config } from "../config.ts";
import type { Book, Store } from "../db/store.ts";
import { filePart, imageFrom, usageFrom, type GeminiClient, type GFile } from "../clients/gemini.ts";
import { listImages, mapLimit, readImage, sha1, storeImageAsync, type Img, type Logger } from "../lib/util.ts";

const TERMINAL = new Set(["succeeded", "failed", "cancelled", "expired"]);
const REF_TTL = 36 * 60 * 60_000;

export function createBatches(config: Config, store: Store, gemini: GeminiClient, log: Logger, loadOriginal: (b: Book) => Promise<Img>) {
  if (store.getMeta("hold") === undefined) store.setMeta("hold", "1");
  let busy: Promise<void> | null = null, wantSubmit = false;
  const isHeld = () => store.getMeta("hold") === "1";
  const fail = (b: Book, msg: string) => { store.updateBook(b.id, { status: "failed", error: msg }); log.say(`"${b.title}" failed: ${msg}`); };

  async function resolveRefs(): Promise<Pick<GFile, "uri" | "mimeType">[]> {
    const imgs = listImages(config.paths.reference).slice(0, config.maxRefs).map((f) => readImage(config.paths.reference, f));
    if (!imgs.length) throw new Error(`no reference photos of ${config.subject}: add some first`);
    const now = Date.now();
    let cache: Record<string, { uri: string; mimeType: string; at: number }> = {}, dirty = false;
    try { cache = JSON.parse(store.getMeta("ref_files") || "{}"); } catch {}
    const files = await mapLimit(imgs, config.concurrency, async (img, i) => {
      const h = sha1(img.data);
      if (cache[h] && now - cache[h].at < REF_TTL) return cache[h];
      const up = await gemini.uploadFile(img.data, img.mime, `stevify-ref-${i}`);
      cache[h] = { uri: up.uri, mimeType: up.mimeType, at: now }; dirty = true;
      return up;
    });
    if (dirty) {
      for (const [k, v] of Object.entries(cache)) if (now - v.at >= REF_TTL) delete cache[k];
      store.setMeta("ref_files", JSON.stringify(cache));
    }
    return files;
  }

  async function submit() {
    if (!config.batch || isHeld()) return;
    const queue = store.booksWithStatus("queued").slice(0, 40);
    if (!queue.length) return;
    if (!config.geminiKey) throw new Error("GEMINI_API_KEY is not set");
    const refs = (await resolveRefs()).map(filePart);
    const ready = (await mapLimit(queue, config.concurrency, async (book) => {
      try {
        const orig = await loadOriginal(book);
        const cov = await gemini.uploadFile(orig.data, orig.mime, `stevify-cover-${book.id}`);
        const req = gemini.buildRequest(filePart(cov), refs, book.hint);
        return { book, lines: Array.from({ length: config.candidates }, (_, i) => JSON.stringify({ key: `${book.id}.${i}`, request: req })) };
      } catch (e) { fail(book, (e as Error).message); return null; }
    })).filter((x): x is NonNullable<typeof x> => x !== null);
    if (!ready.length) return;

    const lines = ready.flatMap((x) => x.lines), stamp = new Date().toISOString().slice(0, 16);
    const name = await gemini.createBatch(config.geminiModel, `stevify-${stamp}`, lines.join("\n") + "\n");
    store.transaction(() => {
      store.insertBatch({ name, model: config.geminiModel, total: lines.length, books: ready.length });
      for (const { book } of ready) store.updateBook(book.id, { status: "batched", batch: name, error: null, last_action: `sent ${stamp}` });
    });
    log.say(`sent ${ready.length} book(s) (${lines.length} covers) in batch`);
  }

  async function collect() {
    for (const job of store.openBatches()) {
      const info = await gemini.getBatch(job.name);
      store.updateBatch(job.name, { state: info.state, ok: info.ok, failed: info.failed, total: info.total || job.total, error: info.error });
      if (!TERMINAL.has(info.state)) continue;

      const batched = store.booksInBatch(job.name), byId = new Map(batched.map((b) => [b.id, b]));
      const pending: Promise<{ bookId: number; sha1: string; file: string; hint: string | null; usd: number }>[] = [];
      const errors = new Map<number, string>();
      if (info.responsesFile) {
        for await (const line of gemini.downloadLines(info.responsesFile)) {
          const row = JSON.parse(line), bookId = Number(String(row.key).split(".")[0]), book = byId.get(bookId) ?? store.getBook(bookId);
          if (!book) continue;
          try {
            if (!row.response) throw new Error(row.error?.message ?? row.status?.message ?? "request failed");
            const data = imageFrom(row.response).data, usd = usageFrom(row.response, job.model, true).usd;
            pending.push(storeImageAsync(config.paths.covers, data).then((s) => ({ bookId, sha1: s.sha1, file: s.file, hint: book.hint, usd })));
          } catch (e) { errors.set(bookId, (e as Error).message); }
        }
      }
      const items = await Promise.all(pending), got = new Map<number, number>();
      store.transaction(() => {
        for (const r of items) {
          store.insertCover({ book_id: r.bookId, sha1: r.sha1, file: r.file, source: "generated", hint: r.hint, model: job.model, usd: r.usd });
          got.set(r.bookId, (got.get(r.bookId) ?? 0) + 1);
        }
        for (const b of batched) {
          const n = got.get(b.id) ?? 0;
          if (n) { store.updateBook(b.id, { status: "review", error: null, last_action: `${n} cover(s) back` }); log.say(`"${b.title}" ready (${n})`); }
          else if (info.state === "expired") { store.updateBook(b.id, { status: "queued", batch: null }); log.say(`"${b.title}": expired, re-queued`); }
          else fail(b, errors.get(b.id) ?? info.error ?? `batch ${info.state}`);
        }
        store.updateBatch(job.name, { collected: 1 });
      });
      log.say(`batch ${job.name.split("/").pop()} ${info.state}: ${info.ok} ok, ${info.failed} failed`);
    }
  }

  return {
    isHeld,
    hasOpen: () => store.openBatches().length > 0,
    setHold(on: boolean) { store.setMeta("hold", on ? "1" : "0"); log.say(on ? "queue on hold" : "queue released"); },
    async cancel(name: string) {
      await gemini.cancelBatch(name);
      store.transaction(() => { store.cancelBatchBooks(name); store.updateBatch(name, { state: "cancelled", collected: 1 }); });
      log.say(`cancelled batch ${name.split("/").pop()}`);
    },
    poll(submitNow = false): Promise<void> {
      if (submitNow) wantSubmit = true;
      if (busy) return busy;
      return (busy = (async () => {
        try { await collect(); } catch (e) { log.say(`batch check failed: ${(e as Error).message}`); }
        while (wantSubmit) {
          wantSubmit = false;
          try { await submit(); store.setMeta("submit_error", ""); }
          catch (e) { store.setMeta("submit_error", JSON.stringify({ at: new Date().toISOString(), message: (e as Error).message })); log.say(`batch submit failed: ${(e as Error).message}`); }
        }
      })().finally(() => { busy = null; }));
    },
  };
}
