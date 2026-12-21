import { copyFileSync, existsSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import type { Config } from "../config.ts";
import type { Book, BookStatus, Cover, Store } from "../db/store.ts";
import { isUserUpload, parseGuid, type Album, type PlexClient } from "../clients/plex.ts";
import type { GeminiClient } from "../clients/gemini.ts";
import { createBatches } from "./batches.ts";
import { atomicWrite, isImageFile, listImages, mapLimit, mimeExt, readImage, sniffMime, storeImage, type Img, type Logger } from "../lib/util.ts";

export function createPipeline(config: Config, store: Store, plex: PlexClient, gemini: GeminiClient, log: Logger) {
  store.resetInterrupted();
  const status = { running: false, lastRun: "", phase: "" };
  const progress = {
    bookId: null as number | null, step: null as "original" | "image" | null, index: 0, of: 0,
    stepStartedAt: 0, avgMs: Number(store.getMeta("gen_ms_avg") ?? 25_000), afterCoverId: 0, queueTotal: 0, queueDone: 0,
  };
  let running: Promise<void> | null = null, recovered = false, warnedNoMedia = false;
  const enforcing = new Set<number>();

  function addCover(bookId: number, data: Buffer, source: string, hint: string | null = null, cost?: { model: string; usd: number }) {
    const { sha1, file } = storeImage(config.paths.covers, data);
    return store.insertCover({ book_id: bookId, sha1, file, source, hint, model: cost?.model, usd: cost?.usd });
  }

  function adoptCover(book: Book, data: Buffer, source: string, action: string, hint: string | null = null, markFolder = false) {
    const id = addCover(book.id, data, source, hint), sha = store.getCover(id)!.sha1;
    store.updateBook(book.id, { cover_id: id, status: "applied", last_action: action, ...(markFolder ? { folder_sha1: sha } : {}) });
    return sha;
  }

  async function bookForAlbum(album: Album, initial: BookStatus, section?: string) {
    const rk = String(album.ratingKey), folder = await plex.albumFolder(rk);
    if (!folder) throw new Error(`album ${rk} has no tracks`);
    const cur = store.bookByFolder(folder);
    if (cur) {
      if (cur.rating_key !== rk) store.updateBook(cur.id, { rating_key: rk });
      return { book: store.getBook(cur.id)!, created: false };
    }
    const sec = section ?? String(album.librarySectionID ?? (await plex.album(rk))?.librarySectionID ?? "");
    if (!sec) throw new Error(`couldn't resolve Plex section for album ${rk}`);
    const { asin, region } = parseGuid(album.guid);
    const id = store.insertBook({ section: sec, folder, asin, region, author: album.parentTitle, title: album.title, rating_key: rk, status: initial });
    return { book: store.getBook(id)!, created: true };
  }

  async function originalCover(book: Book): Promise<Img> {
    const cached = join(config.paths.originals, String(book.id));
    if (existsSync(cached)) return readImage(config.paths.originals, String(book.id));
    let data: Buffer | null = null;
    if (book.asin) {
      try {
        const res = await fetch(`https://api.audnex.us/books/${book.asin}?region=${book.region ?? "us"}`, { signal: AbortSignal.timeout(30_000) });
        const url: string | undefined = res.ok ? (await res.json() as any).image : undefined;
        if (url) {
          for (const u of [url.replace(/\.(jpg|png)$/i, "._SL2000_.$1"), url]) {
            const r = await fetch(u, { signal: AbortSignal.timeout(30_000) });
            if (r.ok) { data = Buffer.from(await r.arrayBuffer()); break; }
          }
        }
      } catch (e) { log.say(`audnexus cover for ${book.asin} failed: ${(e as Error).message}`); }
    }
    if (!data && book.rating_key) {
      const posters = await plex.posters(book.rating_key);
      const agent = posters.find((p) => !isUserUpload(p.ratingKey) && String(p.provider).includes("audnexus")) ?? posters.find((p) => !isUserUpload(p.ratingKey));
      if (agent) data = await plex.bytes(agent.key);
    }
    if (!data) throw new Error("couldn't find original cover");
    atomicWrite(cached, data);
    return { mime: sniffMime(data), data };
  }

  function writeFolderCopy(book: Book, cover: Cover) {
    if (!existsSync(book.folder)) { if (!warnedNoMedia) { warnedNoMedia = true; log.say(`folder backup skipped (${book.folder} not mounted); Plex enforcement still active`); } return; }
    const pfx = config.folderCopy, image = `${pfx}.${cover.file.split(".").pop()}`;
    atomicWrite(join(book.folder, image), readFileSync(join(config.paths.covers, cover.file)));
    atomicWrite(join(book.folder, `${pfx}.json`), JSON.stringify({
      title: book.title, author: book.author, asin: book.asin, region: book.region,
      image, sha1: cover.sha1, source: cover.source, hint: cover.hint, saved_at: new Date().toISOString(),
    }, null, 2) + "\n");
    for (const f of readdirSync(book.folder)) if (f !== image && f.startsWith(`${pfx}.`) && isImageFile(f)) rmSync(join(book.folder, f), { force: true });
    store.updateBook(book.id, { folder_sha1: cover.sha1 });
  }

  const folderCopyIntact = (b: Book, c: Cover) => {
    try { const j = JSON.parse(readFileSync(join(b.folder, `${config.folderCopy}.json`), "utf8")); return j.sha1 === c.sha1 && existsSync(join(b.folder, j.image)); }
    catch { return false; }
  };

  async function bootstrap() {
    if (store.getMeta("bootstrapped")) return;
    log.say("first run: importing Plex uploads");
    const inUse = new Set<string>();
    for (const sec of await plex.audiobookSections()) {
      await mapLimit(await plex.albums(sec.key), config.concurrency, async (album) => {
        const sel = (await plex.posters(String(album.ratingKey))).find((p) => p.selected && isUserUpload(p.ratingKey));
        if (!sel) return;
        const { book } = await bookForAlbum(album, "applied", sec.key);
        inUse.add(adoptCover(book, await plex.bytes(sel.key), "imported", "imported from Plex"));
        inUse.add(String(sel.ratingKey).split("/").pop()!);
        log.say(`imported "${album.title}"`);
      });
    }
    const albumsDir = join(config.plexDir, "Metadata", "Albums");
    if (existsSync(albumsDir)) {
      for (const rel of readdirSync(albumsDir, { recursive: true }) as string[]) {
        const name = basename(rel);
        if (!rel.includes(join("Uploads", "posters")) || !/^[0-9a-f]{40}$/.test(name) || inUse.has(name)) continue;
        const target = join(config.paths.inbox, `plex-orphan-${name.slice(0, 8)}.${mimeExt(sniffMime(readFileSync(join(albumsDir, rel))))}`);
        if (!existsSync(target)) copyFileSync(join(albumsDir, rel), target);
        log.say(`orphan upload ${name.slice(0, 8)} → inbox`);
      }
    }
    store.setMeta("bootstrapped", new Date().toISOString());
  }

  async function recover() {
    const jsonName = `${config.folderCopy}.json`;
    for (const sec of await plex.audiobookSections()) {
      let index: Map<string, string> | null = null;
      for (const loc of sec.locations) {
        if (!existsSync(loc)) { log.say(`library ${loc} not mounted; skipping recovery`); continue; }
        for (const rel of readdirSync(loc, { recursive: true }) as string[]) {
          if (basename(rel) !== jsonName) continue;
          const folder = dirname(join(loc, rel));
          if (store.bookByFolder(folder)) continue;
          try {
            const j = JSON.parse(readFileSync(join(folder, jsonName), "utf8"));
            index ??= await plex.folderIndex(sec.key);
            const rk = index.get(folder) ?? null, album = rk ? await plex.album(rk) : null;
            const book = album ? (await bookForAlbum(album, "applied", sec.key)).book
              : store.getBook(store.insertBook({ section: sec.key, folder, asin: j.asin ?? null, region: j.region ?? null, author: j.author ?? null, title: j.title ?? basename(folder), rating_key: null, status: "applied" }))!;
            adoptCover(book, readFileSync(join(folder, j.image)), j.source ?? "imported", "recovered from folder", j.hint ?? null, true);
            log.say(`recovered "${book.title}"`);
          } catch (e) { log.say(`recover ${folder} failed: ${(e as Error).message}`); }
        }
      }
    }
  }

  async function discover() {
    await Promise.all((await plex.audiobookSections(true)).map(async (sec) => {
      await mapLimit(await plex.labelledAlbums(sec.key, config.label), config.concurrency, async ({ album, tag }) => {
        const { book, created } = await bookForAlbum(album, "queued", sec.key);
        if (created) log.say(`queued "${book.title}" (${tag})`);
        else if (!["queued", "generating", "batched", "rush"].includes(book.status)) {
          store.updateBook(book.id, { status: "queued", error: null });
          log.say(`re-queued "${book.title}" (${tag})`);
        }
        await plex.removeLabel(sec.key, String(album.ratingKey), tag);
      });
    }));
  }

  async function resolveKey(book: Book, indexes: Map<string, Map<string, string>>, secAlbums: Map<string, Album[]>, single: boolean) {
    if (single && book.rating_key && (await plex.album(book.rating_key)) && (await plex.albumFolder(book.rating_key)) === book.folder) return book.rating_key;
    const idx = indexes.get(book.section) ?? indexes.set(book.section, await plex.folderIndex(book.section)).get(book.section)!;
    const byFolder = idx.get(book.folder);
    if (byFolder) { if (byFolder !== book.rating_key) store.updateBook(book.id, { rating_key: byFolder }); return byFolder; }
    if (book.asin) {
      const list = secAlbums.get(book.section) ?? secAlbums.set(book.section, await plex.albums(book.section)).get(book.section)!;
      const album = list.find((a) => parseGuid(a.guid).asin === book.asin), folder = album && (await plex.albumFolder(String(album.ratingKey)));
      if (album && folder && !store.bookByFolder(folder)) {
        store.updateBook(book.id, { rating_key: String(album.ratingKey), folder });
        log.say(`"${book.title}" moved to ${folder}`);
        return String(album.ratingKey);
      }
    }
    return null;
  }

  async function enforce(only?: number) {
    const targets = only !== undefined ? [store.getBook(only)].filter((b): b is Book => Boolean(b?.cover_id)) : store.chosenBooks();
    if (!targets.length) return;
    const indexes = new Map<string, Map<string, string>>(), secAlbums = new Map<string, Album[]>();
    if (only === undefined) await Promise.all([...new Set(targets.map((b) => b.section))].map(async (s) => { indexes.set(s, await plex.folderIndex(s)); }));
    await mapLimit(targets, config.concurrency, async (book) => {
      if (enforcing.has(book.id)) return;
      enforcing.add(book.id);
      try {
        const cover = store.getCover(book.cover_id!);
        if (!cover) return;
        const rk = await resolveKey(book, indexes, secAlbums, only !== undefined);
        if (!rk) { store.updateBook(book.id, { last_action: "not in Plex; will retry" }); return; }
        const cur = store.getBook(book.id) ?? book;
        if (cur.folder_sha1 !== cover.sha1) writeFolderCopy(cur, cover);
        const want = `upload://posters/${cover.sha1}`, posters = await plex.posters(rk), selected = posters.find((p) => p.selected)?.ratingKey;
        if (selected === want) return;
        if (posters.some((p) => p.ratingKey === want)) await plex.selectPoster(rk, want);
        else {
          await plex.uploadPoster(rk, readFileSync(join(config.paths.covers, cover.file)));
          if ((await plex.posters(rk)).some((p) => p.ratingKey === want)) await plex.selectPoster(rk, want);
          else log.say(`warning: Plex didn't name upload for "${book.title}" by SHA-1`);
        }
        await plex.lockPoster(cur.section, rk);
        if (!folderCopyIntact(cur, cover)) writeFolderCopy(cur, cover);
        const what = selected && isUserUpload(selected) ? "replaced upload" : "restored";
        store.updateBook(book.id, { last_action: `${what} ${new Date().toISOString().slice(0, 16)}` });
        log.say(`${what} ${config.subject} cover on "${book.title}"`);
      } catch (e) { store.updateBook(book.id, { last_action: `error: ${(e as Error).message}` }); log.say(`enforce "${book.title}" failed: ${(e as Error).message}`); }
      finally { enforcing.delete(book.id); }
    });
  }

  const batches = createBatches(config, store, gemini, log, originalCover);

  async function generate() {
    const queue = [...store.booksWithStatus("rush"), ...(config.batch || batches.isHeld() ? [] : store.booksWithStatus("queued"))];
    Object.assign(progress, { queueTotal: queue.length, queueDone: 0 });
    if (!queue.length) return;
    const refs = listImages(config.paths.reference).slice(0, config.maxRefs).map((f) => readImage(config.paths.reference, f));
    for (const book of queue) {
      const count = book.status === "rush" ? config.rushCandidates : config.candidates;
      store.updateBook(book.id, { status: "generating", error: null });
      Object.assign(progress, { bookId: book.id, step: "original", index: 0, of: count, stepStartedAt: Date.now(), afterCoverId: store.coversForBook(book.id).at(-1)?.id ?? 0 });
      try {
        const original = await originalCover(book);
        for (let i = 0; i < count; i++) {
          log.say(`generating "${book.title}" (${i + 1}/${count})`);
          Object.assign(progress, { step: "image", index: i, stepStartedAt: Date.now() });
          const { img, cost } = await gemini.generate(original, refs, book.hint);
          progress.avgMs = Math.round(progress.avgMs * 0.7 + (Date.now() - progress.stepStartedAt) * 0.3);
          store.setMeta("gen_ms_avg", String(progress.avgMs));
          addCover(book.id, img.data, "generated", book.hint, { model: config.geminiModel, usd: cost.usd });
        }
        store.updateBook(book.id, { status: "review" });
        log.say(`"${book.title}" ready for review`);
      } catch (e) { store.updateBook(book.id, { status: "failed", error: (e as Error).message }); log.say(`"${book.title}" failed: ${(e as Error).message}`); }
      progress.queueDone++;
    }
    Object.assign(progress, { bookId: null, step: null });
  }

  function run(): Promise<void> {
    if (running) return running;
    status.running = true;
    const phases: [string, () => Promise<void>][] = [
      ["bootstrap", bootstrap], ["recover", async () => { if (!recovered) { await recover(); recovered = true; } }],
      ["discover", discover], ["enforce", () => enforce()], ["batch", () => batches.poll(true)], ["generate", generate],
    ];
    return (running = (async () => {
      for (const [name, fn] of phases) { status.phase = name; try { await fn(); } catch (e) { log.say(`${name} failed: ${(e as Error).message}`); } }
    })().finally(() => { running = null; status.running = false; status.phase = ""; status.lastRun = new Date().toISOString(); }));
  }

  return { config, store, plex, gemini, log, batches, status, progress, addCover, adoptCover, bookForAlbum, originalCover, enforce, run };
}
export type Pipeline = ReturnType<typeof createPipeline>;
