import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createPlex, isUserUpload, parseGuid } from "../src/clients/plex.ts";
import { buildPrompt, createGemini, estimateImage, imageFrom, usageFrom } from "../src/clients/gemini.ts";

describe("plex client", () => {
  it("parses Audnexus GUIDs and identifies user uploads", () => {
    assert.deepEqual(parseGuid("audnexus://B08G9PRS1K_us"), { asin: "B08G9PRS1K", region: "us" });
    assert.deepEqual(parseGuid("local://123"), { asin: null, region: null });
    assert.equal(isUserUpload("upload://posters/abc"), true);
    assert.equal(isUserUpload("upload://posters/com.plexapp.agents.audnexus_1"), false);
  });

  it("reads token live, retries 401 on rotation, and searches sections in parallel", async () => {
    const dir = mkdtempSync(join(tmpdir(), "stevify-plex-"));
    const prefs = join(dir, "Preferences.xml");
    writeFileSync(prefs, `<Preferences PlexOnlineToken="tok-old"/>`);
    let activeTok = "tok-old";
    const srv = createServer((req, res) => {
      if (req.headers["x-plex-token"] !== activeTok) { res.statusCode = 401; return res.end(); }
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      if (url.pathname === "/library/sections") {
        return res.end(JSON.stringify({
          MediaContainer: {
            Directory: [
              { key: "1", title: "Books", type: "artist", agent: "com.plexapp.agents.audnexus", Location: [{ path: "/m1" }] },
              { key: "2", title: "Music", type: "artist", agent: "tv.plex.agents.music", Location: [{ path: "/m2" }] },
            ],
          },
        }));
      }
      if (url.pathname === "/library/sections/1/all") {
        return res.end(JSON.stringify({ MediaContainer: { Metadata: [{ ratingKey: "10", title: "Dune", parentTitle: "Herbert", guid: "audnexus://B000000001_us", librarySectionID: 1 }] } }));
      }
      res.statusCode = 404; res.end();
    });
    await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
    try {
      const plex = createPlex({ plexUrl: `http://127.0.0.1:${(srv.address() as any).port}`, plexDir: dir });
      const secs = await plex.audiobookSections();
      assert.equal(secs.length, 1);
      assert.equal(secs[0].title, "Books");

      // Rotate token and verify 401 triggers live re-read
      activeTok = "tok-new";
      writeFileSync(prefs, `<Preferences PlexOnlineToken="tok-new"/>`);
      const hits = await plex.search("Dune");
      assert.equal(hits.length, 1);
      assert.equal(hits[0].title, "Dune");

      // Static PLEX_TOKEN works without Preferences.xml
      const staticPlex = createPlex({ plexUrl: `http://127.0.0.1:${(srv.address() as any).port}`, plexDir: join(dir, "missing"), plexToken: "tok-new" });
      assert.equal((await staticPlex.audiobookSections()).length, 1);

      // Missing both PLEX_TOKEN and Preferences.xml gives actionable error
      const unauthPlex = createPlex({ plexUrl: `http://127.0.0.1:${(srv.address() as any).port}`, plexDir: join(dir, "missing") });
      await assert.rejects(() => unauthPlex.audiobookSections(), /Set PLEX_TOKEN or mount Plex data/);
    } finally {
      srv.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("gemini client", () => {
  it("computes pricing, builds custom subject prompt, and parses images", () => {
    assert.match(buildPrompt("Alice", "more heroic", 3), /Images 2–4.*Alice[\s\S]*more heroic/);
    const u = usageFrom({
      usageMetadata: { promptTokenCount: 10_000, candidatesTokenCount: 1120, candidatesTokensDetails: [{ modality: "IMAGE", tokenCount: 1120 }] },
    }, "gemini-3.1-flash-image", true);
    assert.equal(u.image, 1120);
    assert.ok(u.usd > 0.03 && u.usd < 0.04);
    assert.ok(estimateImage("gemini-3.1-flash-image", true, 4) < estimateImage("gemini-3.1-flash-image", false, 4));

    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
    const extracted = imageFrom({
      candidates: [{ content: { parts: [{ thought: true, inlineData: { data: "AAAA" } }, { inlineData: { mimeType: "image/png", data: png.toString("base64") } }] } }],
    });
    assert.deepEqual(extracted.data, png);
    assert.throws(() => imageFrom({ candidates: [{ finishReason: "SAFETY" }] }), /SAFETY/);
  });

  it("retries 429 and streams chunked JSONL lines cleanly", async () => {
    let attempts = 0;
    const srv = createServer(async (req, res) => {
      for await (const _ of req) {}
      if (req.url?.includes(":generateContent")) {
        attempts++;
        if (attempts === 1) { res.writeHead(429, { "retry-after": "0" }); return res.end("{}"); }
        return res.end(JSON.stringify({
          candidates: [{ content: { parts: [{ inlineData: { mimeType: "image/png", data: Buffer.from([0x89, 0x50]).toString("base64") } }] } }],
        }));
      }
      if (req.url?.includes(":download")) {
        res.write('{"k":1}\n{"k":');
        await new Promise((r) => setTimeout(r, 5));
        res.end('2}\n\n{"k":3}');
        return;
      }
      res.statusCode = 404; res.end();
    });
    await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
    try {
      const gemini = createGemini({
        geminiKey: "k", geminiModel: "gemini-3.1-flash-image",
        geminiApiUrl: `http://127.0.0.1:${(srv.address() as any).port}`, subject: "Steven",
      }, 5);
      const { img } = await gemini.generate({ mime: "image/png", data: Buffer.from([0x89, 0x50]) }, [{ mime: "image/png", data: Buffer.from([0x89, 0x50]) }], null);
      assert.equal(attempts, 2);
      assert.equal(img.mime, "image/png");

      const lines: string[] = [];
      for await (const l of gemini.downloadLines("files/x")) lines.push(l);
      assert.deepEqual(lines, ['{"k":1}', '{"k":2}', '{"k":3}']);
    } finally { srv.close(); }
  });
});
