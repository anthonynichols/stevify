import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { estimateImage } from "../clients/gemini.ts";
import type { Pipeline } from "../core/pipeline.ts";
import { atomicWrite, listImages, mimeExt, safeName, sha1, sniffMime } from "../lib/util.ts";

class HttpError extends Error {
  readonly code: number;
  constructor(code: number, msg: string) { super(msg); this.code = code; }
}

const OK = { ok: true };
const asset = (f: string, type: string) => { const body = readFileSync(new URL(f, import.meta.url)); return { body, type, etag: `"${sha1(body).slice(0, 16)}"` }; };
const send = (res: ServerResponse, code: number, body: unknown, type = "application/json", hdrs: Record<string, string> = {}) => {
  res.writeHead(code, { "content-type": type, "cache-control": "no-store", ...hdrs });
  res.end(type === "application/json" && !Buffer.isBuffer(body) ? JSON.stringify(body) : (body as string | Buffer));
};
const notMod = (req: IncomingMessage, res: ServerResponse, etag: string, cc: string, extra?: Record<string, string>) => {
  if (req.headers["if-none-match"] !== etag) return false;
  res.writeHead(304, { etag, "cache-control": cc, ...extra });
  res.end();
  return true;
};

async function readJson(req: IncomingMessage, maxBytes = 64 * 1024): Promise<any> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) { if ((size += (c as Buffer).length) > maxBytes) throw new HttpError(413, "body too large"); chunks.push(c as Buffer); }
  if (!chunks.length) return {};
  try { return JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch { throw new HttpError(400, "invalid JSON"); }
}

function decodeImg(data: unknown) {
  const buf = Buffer.from(String(data ?? ""), "base64"), mime = sniffMime(buf);
  if (!mime.startsWith("image/")) throw new HttpError(400, "not a JPEG, PNG or WebP");
  return { buf, mime };
}

export function createAppServer(pipeline: Pipeline) {
  const { config, store, plex, log, batches } = pipeline;
  const assets = { "/": asset("./index.html", "text/html; charset=utf-8"), "/styles.css": asset("./styles.css", "text/css; charset=utf-8"), "/app.js": asset("./app.js", "text/javascript; charset=utf-8") };
  const coverCache = new Map<string, { data: Buffer; mime: string }>();
  let dirCache: { at: number; refs: string[]; inbox: string[] } | null = null;
  let stateCache: { key: string; etag: string; body: Buffer } | null = null;

  const getDirs = () => (!dirCache || Date.now() - dirCache.at > 2000) ? (dirCache = { at: Date.now(), refs: listImages(config.paths.reference), inbox: listImages(config.paths.inbox) }) : dirCache;
  const bumpDirs = () => { dirCache = null; store.bump(); };
  const needBook = (id: number) => store.getBook(id) ?? (() => { throw new HttpError(404, "no such book"); })();
  const needAlbum = async (rk: unknown) => (await plex.album(String(rk ?? ""))) ?? (() => { throw new HttpError(404, "album not found"); })();

  function statePayload() {
    const { refs, inbox } = getDirs(), { status, progress } = pipeline;
    const rev = `${store.revision}-${log.revision}-${+status.running}-${status.phase}-${progress.bookId ?? 0}-${progress.step ?? 0}-${progress.index}-${progress.queueDone}`;
    const key = `${rev}|${status.lastRun}|${refs.join()}|${inbox.join()}`;
    if (stateCache?.key === key) return stateCache;
    const est = (b: boolean) => estimateImage(config.geminiModel, b, Math.min(refs.length, config.maxRefs)), rawErr = store.getMeta("submit_error");
    const body = Buffer.from(JSON.stringify({
      status, progress, now: Date.now(), candidates: config.candidates, log: log.recent(40),
      label: config.label, subject: config.subject, intervalMinutes: config.intervalMinutes,
      model: config.geminiModel, hasKey: Boolean(config.geminiKey), batch: config.batch,
      rushCandidates: config.rushCandidates, held: batches.isHeld(),
      price: { book: est(config.batch) * config.candidates, now: est(false) * config.rushCandidates },
      spend: store.spend(), batches: store.recentBatches(),
      submitError: rawErr ? JSON.parse(rawErr) : null, refs, inbox, books: store.booksWithCovers(),
    }));
    return (stateCache = { key, etag: `W/"${rev}-${refs.length}-${inbox.length}"`, body });
  }

  async function sendImg(req: IncomingMessage, res: ServerResponse, dir: string, file: string, fixedEtag?: string) {
    if (!safeName(file)) return send(res, 404, { error: "not found" });
    const cc = fixedEtag ? "public, max-age=31536000, immutable" : "public, max-age=86400";
    let etag = fixedEtag;
    if (!etag) { try { const st = await stat(join(dir, file)); etag = `W/"${st.size}-${Math.trunc(st.mtimeMs)}"`; } catch { return send(res, 404, { error: "not found" }); } }
    if (notMod(req, res, etag, cc)) return;
    const cached = fixedEtag && coverCache.get(file);
    if (cached) return send(res, 200, cached.data, cached.mime, { "cache-control": cc, etag, "x-content-type-options": "nosniff" });
    try {
      const data = await readFile(join(dir, file)), mime = sniffMime(data);
      if (fixedEtag) { if (coverCache.size >= 64) coverCache.delete(coverCache.keys().next().value!); coverCache.set(file, { data, mime }); }
      send(res, 200, data, mime, { "cache-control": cc, etag, "x-content-type-options": "nosniff" });
    } catch { send(res, 404, { error: "not found" }); }
  }

  type Handler = (req: IncomingMessage, res: ServerResponse, m: RegExpMatchArray, u: URL) => Promise<unknown> | unknown;
  const routes: [string, RegExp, Handler][] = [
    ["GET", /^\/healthz$/, () => OK],
    ["GET", /^\/(|styles\.css|app\.js)$/, (req, res, _m, u) => {
      const a = assets[u.pathname as keyof typeof assets], cc = u.pathname === "/" ? "no-cache" : "public, max-age=3600";
      if (!notMod(req, res, a.etag, cc)) send(res, 200, a.body, a.type, { etag: a.etag, "cache-control": cc });
    }],
    ["GET", /^\/api\/state$/, (req, res) => {
      const s = statePayload(), extra = { "x-server-time": String(Date.now()) };
      if (!notMod(req, res, s.etag, "no-cache", extra)) send(res, 200, s.body, "application/json", { etag: s.etag, "cache-control": "no-cache", ...extra });
    }],
    ["GET", /^\/img\/(cover|original|ref|inbox)\/(.+)$/, (req, res, m) => {
      let arg: string; try { arg = decodeURIComponent(m[2]); } catch { throw new HttpError(400, "invalid path"); }
      if (m[1] === "cover") { const c = store.getCover(Number(arg)); return c ? sendImg(req, res, config.paths.covers, c.file, `"${c.sha1}"`) : send(res, 404, { error: "not found" }); }
      return sendImg(req, res, m[1] === "original" ? config.paths.originals : m[1] === "ref" ? config.paths.reference : config.paths.inbox, arg);
    }],
    ["GET", /^\/api\/search$/, (_q, _r, _m, u) => { const q = u.searchParams.get("q")?.trim(); return q ? plex.search(q, 30) : []; }],
    ["POST", /^\/api\/run$/, (_q, res) => { pipeline.run(); send(res, 202, OK); }],
    ["POST", /^\/api\/hold$/, async (req) => { const { on } = await readJson(req); batches.setHold(Boolean(on)); if (!on) pipeline.run(); return OK; }],
    ["POST", /^\/api\/books\/(\d+)\/(choose|reroll|skip|upload)$/, async (req, res, m) => {
      const book = needBook(Number(m[1])), act = m[2];
      if (act === "skip") { store.updateBook(book.id, { status: "skipped" }); return OK; }
      if (act === "upload") {
        pipeline.addCover(book.id, decodeImg((await readJson(req, 25 * 1024 * 1024)).data).buf, "manual");
        if (book.status !== "applied") store.updateBook(book.id, { status: "review" });
        return OK;
      }
      const b = await readJson(req);
      if (act === "reroll") { store.updateBook(book.id, { status: b.now ? "rush" : "queued", batch: null, hint: b.hint?.trim() || null, error: null }); pipeline.run(); return send(res, 202, OK); }
      const cover = store.getCover(Number(b.coverId));
      if (!cover || cover.book_id !== book.id) throw new HttpError(400, "no such cover");
      store.updateBook(book.id, { cover_id: cover.id, status: "applied", error: null });
      log.say(`chose cover ${cover.id} for "${book.title}"`);
      await pipeline.enforce(book.id);
      return OK;
    }],
    ["POST", /^\/api\/batches\/([\w-]+)\/cancel$/, async (_q, res, m) => {
      const name = `batches/${m[1]}`;
      if (!store.getBatch(name)) throw new HttpError(404, "no such batch");
      try { await batches.cancel(name); return OK; } catch (e) { send(res, 502, { error: (e as Error).message }); }
    }],
    ["POST", /^\/api\/queue$/, async (req, res) => {
      const { book } = await pipeline.bookForAlbum(await needAlbum((await readJson(req)).ratingKey), "queued");
      if (book.status !== "generating") store.updateBook(book.id, { status: "queued", error: null });
      log.say(`queued "${book.title}" from page`);
      pipeline.run();
      send(res, 202, OK);
    }],
    ["POST", /^\/api\/inbox\/assign$/, async (req) => {
      const { name, ratingKey } = await readJson(req), file = String(name ?? ""), full = join(config.paths.inbox, file);
      if (!safeName(file) || !existsSync(full)) throw new HttpError(400, "no such inbox file");
      const { book } = await pipeline.bookForAlbum(await needAlbum(ratingKey), "applied");
      pipeline.adoptCover(book, readFileSync(full), "imported", `assigned ${file}`);
      rmSync(full, { force: true }); bumpDirs();
      log.say(`assigned ${file} to "${book.title}"`);
      await pipeline.enforce(book.id);
      return OK;
    }],
    ["POST", /^\/api\/(inbox|refs)\/delete$/, async (req, _r, m) => {
      const f = String((await readJson(req)).name ?? "");
      if (safeName(f)) { rmSync(join(m[1] === "inbox" ? config.paths.inbox : config.paths.reference, f), { force: true }); bumpDirs(); }
      return OK;
    }],
    ["POST", /^\/api\/refs$/, async (req) => {
      const { buf, mime } = decodeImg((await readJson(req, 25 * 1024 * 1024)).data);
      atomicWrite(join(config.paths.reference, `ref-${sha1(buf).slice(0, 12)}.${mimeExt(mime)}`), buf);
      bumpDirs();
      return OK;
    }],
  ];

  return createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://x");
    const route = routes.find(([m, re]) => m === req.method && re.test(url.pathname));
    if (!route) return send(res, 404, { error: "not found" });
    try { const out = await route[2](req, res, url.pathname.match(route[1])!, url); if (!res.headersSent && out !== undefined) send(res, 200, out); }
    catch (e) {
      const code = e instanceof HttpError ? e.code : 500;
      if (code >= 500) log.say(`${req.method} ${url.pathname} failed: ${(e as Error).message}`);
      if (!res.headersSent) send(res, code, { error: (e as Error).message });
    }
  });
}
