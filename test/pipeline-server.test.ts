import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { loadConfig } from "../src/config.ts";
import { createLogger } from "../src/lib/util.ts";
import { createStore } from "../src/db/store.ts";
import { createPlex } from "../src/clients/plex.ts";
import { createGemini } from "../src/clients/gemini.ts";
import { createPipeline } from "../src/core/pipeline.ts";
import { createAppServer } from "../src/web/server.ts";

const makePng = (n: number) => Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, n]);

describe("pipeline & web server integration", () => {
  it("runs discover, batch submit/collect with ref caching, choose/enforce, recover, and HTTP API", async () => {
    const root = mkdtempSync(join(tmpdir(), "stevify-e2e-"));
    const dataDir = join(root, "data"), plexDir = join(root, "plex"), mediaDir = join(root, "media");
    const bookDir = join(mediaDir, "Author", "Book One");
    mkdirSync(plexDir, { recursive: true });
    mkdirSync(bookDir, { recursive: true });
    writeFileSync(join(plexDir, "Preferences.xml"), `<Preferences PlexOnlineToken="test-tok"/>`);

    let labelled = true;
    let selectedPoster = "metadata://posters/orig";
    let locked = false;
    const posters = new Set<string>([selectedPoster]);

    const plexSrv = createServer(async (req, res) => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      const p = url.pathname;
      if (p === "/library/sections") {
        return res.end(JSON.stringify({ MediaContainer: { Directory: [{ key: "1", title: "Audiobooks", type: "artist", agent: "com.plexapp.agents.audnexus", Location: [{ path: mediaDir }] }] } }));
      }
      if (p === "/library/sections/1/label") {
        return res.end(JSON.stringify({ MediaContainer: { Directory: labelled ? [{ key: "7", title: "Stevify" }] : [] } }));
      }
      if (p === "/library/sections/1/all") {
        if (req.method === "PUT") {
          if (url.searchParams.has("label[].tag.tag-")) labelled = false;
          if (url.searchParams.get("thumb.locked") === "1") locked = true;
          return res.end("{}");
        }
        if (url.searchParams.get("type") === "10") {
          return res.end(JSON.stringify({ MediaContainer: { Metadata: [{ parentRatingKey: "101", Media: [{ Part: [{ file: join(bookDir, "01.m4b") }] }] }] } }));
        }
        return res.end(JSON.stringify({ MediaContainer: { Metadata: [{ ratingKey: "101", title: "Book One", parentTitle: "Author", guid: "audnexus://B000000101_us", librarySectionID: 1 }] } }));
      }
      if (p === "/library/metadata/101") {
        return res.end(JSON.stringify({ MediaContainer: { Metadata: [{ ratingKey: "101", title: "Book One", parentTitle: "Author", guid: "audnexus://B000000101_us", librarySectionID: 1 }] } }));
      }
      if (p === "/library/metadata/101/children") {
        return res.end(JSON.stringify({ MediaContainer: { Metadata: [{ Media: [{ Part: [{ file: join(bookDir, "01.m4b") }] }] }] } }));
      }
      if (p === "/library/metadata/101/posters") {
        if (req.method === "POST") {
          const chunks: Buffer[] = [];
          for await (const c of req) chunks.push(c as Buffer);
          const h = createHash("sha1").update(Buffer.concat(chunks)).digest("hex");
          posters.add(`upload://posters/${h}`);
          return res.end("{}");
        }
        return res.end(JSON.stringify({
          MediaContainer: { Metadata: [...posters].map((k) => ({ ratingKey: k, selected: k === selectedPoster, provider: "audnexus", key: "/orig.png" })) },
        }));
      }
      if (p === "/library/metadata/101/poster" && req.method === "PUT") {
        selectedPoster = url.searchParams.get("url")!;
        return res.end("{}");
      }
      if (p === "/orig.png") return res.end(makePng(1));
      res.statusCode = 404; res.end();
    });

    let uploads = 0, batchSeq = 0;
    const genPng = makePng(99);
    const geminiSrv = createServer(async (req, res) => {
      for await (const _ of req) {}
      const p = new URL(req.url ?? "/", "http://127.0.0.1").pathname;
      if (p === "/upload/v1beta/files") {
        uploads++;
        res.setHeader("x-goog-upload-url", `http://127.0.0.1:${(geminiSrv.address() as any).port}/up/${uploads}`);
        return res.end("{}");
      }
      if (p.startsWith("/up/")) return res.end(JSON.stringify({ file: { name: `files/${p.slice(4)}`, uri: `http://g/f/${p.slice(4)}`, mimeType: "image/png" } }));
      if (p.endsWith(":batchGenerateContent")) return res.end(JSON.stringify({ name: `batches/job-${++batchSeq}` }));
      if (p.startsWith("/v1beta/batches/")) {
        return res.end(JSON.stringify({
          metadata: { state: "JOB_STATE_SUCCEEDED", batchStats: { requestCount: 2, successfulRequestCount: 2, failedRequestCount: 0 }, output: { responsesFile: "files/out-1" } },
        }));
      }
      if (p.includes(":download")) {
        const line = JSON.stringify({
          key: "1.0",
          response: {
            candidates: [{ content: { parts: [{ inlineData: { mimeType: "image/png", data: genPng.toString("base64") } }] } }],
            usageMetadata: { promptTokenCount: 2000, candidatesTokenCount: 1120, candidatesTokensDetails: [{ modality: "IMAGE", tokenCount: 1120 }] },
          },
        });
        return res.end(line + "\n");
      }
      res.statusCode = 404; res.end();
    });

    await Promise.all([
      new Promise<void>((r) => plexSrv.listen(0, "127.0.0.1", r)),
      new Promise<void>((r) => geminiSrv.listen(0, "127.0.0.1", r)),
    ]);

    const cfg = loadConfig({
      DATA_DIR: dataDir, PLEX_DIR: plexDir, PLEX_URL: `http://127.0.0.1:${(plexSrv.address() as any).port}`,
      GEMINI_API_KEY: "k", GEMINI_API_URL: `http://127.0.0.1:${(geminiSrv.address() as any).port}`, PORT: "0", SUBJECT_NAME: "Bob",
    });
    const store = createStore(cfg.paths);
    const pipeline = createPipeline(cfg, store, createPlex(cfg), createGemini(cfg, 5), createLogger(() => {}));
    const appSrv = createAppServer(pipeline);
    await new Promise<void>((r) => appSrv.listen(0, "127.0.0.1", r));
    const base = `http://127.0.0.1:${(appSrv.address() as any).port}`;

    try {
      // Healthz & static assets
      assert.equal((await fetch(`${base}/healthz`)).status, 200);
      assert.equal((await fetch(`${base}/`)).status, 200);
      assert.equal((await fetch(`${base}/styles.css`)).status, 200);
      assert.equal((await fetch(`${base}/app.js`)).status, 200);

      // Upload a reference photo via API (deduped by hash)
      const refData = makePng(7).toString("base64");
      assert.equal((await fetch(`${base}/api/refs`, { method: "POST", body: JSON.stringify({ data: refData }) })).status, 200);
      assert.equal((await fetch(`${base}/api/refs`, { method: "POST", body: JSON.stringify({ data: refData }) })).status, 200);
      assert.equal((await fetch(`${base}/api/refs`, { method: "POST", body: JSON.stringify({ data: "not-an-image" }) })).status, 400);

      // Security checks: invalid book IDs, bad encoding, traversal
      assert.equal((await fetch(`${base}/api/books/999/skip`, { method: "POST" })).status, 404);
      assert.equal((await fetch(`${base}/img/ref/%E0%A4%A`)).status, 400);
      assert.equal((await fetch(`${base}/img/ref/..%2Fstevify.db`)).status, 404);

      // ETag 304 on /api/state and subject exposure
      const st1 = await fetch(`${base}/api/state`);
      const body1 = await st1.json() as any;
      assert.equal(body1.subject, "Bob");
      assert.equal(body1.refs.length, 1);
      const st2 = await fetch(`${base}/api/state`, { headers: { "if-none-match": st1.headers.get("etag")! } });
      assert.equal(st2.status, 304);

      // Discover picks up label and removes it; stays on hold
      await pipeline.run();
      assert.equal(labelled, false);
      assert.equal(store.getBook(1)?.status, "queued");

      // Release hold -> batch submit + collect
      writeFileSync(join(cfg.paths.originals, "1"), makePng(2));
      pipeline.batches.setHold(false);
      await pipeline.batches.poll(true); // submit (1 ref + 1 cover + 1 jsonl = 3 uploads)
      assert.equal(uploads, 3);
      assert.equal(store.getBook(1)?.status, "batched");
      await pipeline.batches.poll(false); // collect -> review
      assert.equal(store.getBook(1)?.status, "review");

      // Re-queue & submit second batch: reference photo MUST be served from ref_files cache (only cover + jsonl = +2 uploads)
      store.updateBook(1, { status: "queued" });
      await pipeline.batches.poll(true);
      assert.equal(uploads, 5);
      await pipeline.batches.poll(false);

      // Choose cover -> uploads to Plex, locks poster, writes atomic stevify.png + stevify.json
      const coverId = store.coversForBook(1)[0].id;
      const chooseRes = await fetch(`${base}/api/books/1/choose`, { method: "POST", body: JSON.stringify({ coverId }) });
      assert.equal(chooseRes.status, 200);
      assert.equal(locked, true);
      assert.ok(selectedPoster.startsWith("upload://posters/"));
      assert.equal(existsSync(join(bookDir, "stevify.png")), true);
      assert.equal(existsSync(join(bookDir, "stevify.json")), true);
      assert.equal(JSON.parse(readFileSync(join(bookDir, "stevify.json"), "utf8")).sha1, store.getCover(coverId)!.sha1);

      // Cover image ETag + 304
      const img1 = await fetch(`${base}/img/cover/${coverId}`);
      assert.equal(img1.status, 200);
      assert.match(img1.headers.get("cache-control") ?? "", /immutable/);
      const img2 = await fetch(`${base}/img/cover/${coverId}`, { headers: { "if-none-match": img1.headers.get("etag")! } });
      assert.equal(img2.status, 304);

      // Disaster recovery into a brand-new empty database!
      const dataDir2 = join(root, "data2");
      const cfg2 = loadConfig({
        DATA_DIR: dataDir2, PLEX_DIR: plexDir, PLEX_URL: `http://127.0.0.1:${(plexSrv.address() as any).port}`,
        GEMINI_API_KEY: "k", GEMINI_API_URL: `http://127.0.0.1:${(geminiSrv.address() as any).port}`,
      });
      const store2 = createStore(cfg2.paths);
      store2.setMeta("bootstrapped", "done");
      const pipeline2 = createPipeline(cfg2, store2, createPlex(cfg2), createGemini(cfg2, 5), createLogger(() => {}));
      await pipeline2.run();
      assert.equal(store2.chosenBooks().length, 1);
      assert.equal(store2.chosenBooks()[0].title, "Book One");
      store2.close();

      // Optional /media mount: enforce succeeds without book folder, then auto-backfills once mounted later
      rmSync(bookDir, { recursive: true, force: true });
      selectedPoster = "metadata://posters/orig";
      store.updateBook(1, { folder_sha1: null });
      await pipeline.enforce(1);
      assert.ok(selectedPoster.startsWith("upload://posters/"));
      assert.equal(store.getBook(1)?.folder_sha1, null);
      mkdirSync(bookDir, { recursive: true });
      await pipeline.enforce();
      assert.equal(existsSync(join(bookDir, "stevify.png")), true);
      assert.equal(existsSync(join(bookDir, "stevify.json")), true);
      assert.equal(store.getBook(1)?.folder_sha1, store.getCover(coverId)!.sha1);
    } finally {
      appSrv.close();
      store.close();
      plexSrv.close();
      geminiSrv.close();
      rmSync(root, { recursive: true, force: true });
    }
  });
});
