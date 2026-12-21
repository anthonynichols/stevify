import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../src/config.ts";
import { atomicWrite, createLogger, mapLimit, safeName, sniffMime, storeImageAsync } from "../src/lib/util.ts";

describe("config", () => {
  it("loads defaults and normalizes values", () => {
    const cfg = loadConfig({});
    assert.equal(cfg.port, 5318);
    assert.equal(cfg.label, "stevify");
    assert.equal(cfg.subject, "Steven");
    assert.equal(cfg.batch, true);
    assert.equal(cfg.concurrency, 8);
    assert.equal(cfg.plexUrl, "http://127.0.0.1:32400");
  });

  it("parses custom env and trims trailing slashes", () => {
    const cfg = loadConfig({
      PORT: "8080", DATA_DIR: "/tmp/s", PLEX_URL: "http://plex:32400///", PLEX_TOKEN: " my-tok ",
      STEVIFY_LABEL: "  Bobify ", SUBJECT_NAME: "Bob", BATCH: "0", CONCURRENCY: "4",
    });
    assert.equal(cfg.port, 8080);
    assert.equal(cfg.plexUrl, "http://plex:32400");
    assert.equal(cfg.plexToken, "my-tok");
    assert.equal(cfg.label, "bobify");
    assert.equal(cfg.subject, "Bob");
    assert.equal(cfg.batch, false);
    assert.equal(cfg.concurrency, 4);
  });

  it("rejects invalid integer config", () => {
    assert.throws(() => loadConfig({ PORT: "not-a-port" }), /Invalid PORT/);
    assert.throws(() => loadConfig({ INTERVAL_MINUTES: "0" }), /Invalid INTERVAL_MINUTES/);
    assert.throws(() => loadConfig({ CANDIDATES: "99" }), /Invalid CANDIDATES/);
  });
});

describe("util", () => {
  it("sniffs PNG, JPEG, WebP, and rejects unknown bytes", () => {
    assert.equal(sniffMime(Buffer.from([0x89, 0x50, 0x4e, 0x47])), "image/png");
    assert.equal(sniffMime(Buffer.from([0xff, 0xd8, 0xff])), "image/jpeg");
    assert.equal(sniffMime(Buffer.from("RIFF1234WEBP")), "image/webp");
    assert.equal(sniffMime(Buffer.from("hello world")), "application/octet-stream");
  });

  it("validates safe filenames", () => {
    assert.equal(safeName("cover-1.jpg"), true);
    assert.equal(safeName("my photo.png"), true);
    assert.equal(safeName(".env"), false);
    assert.equal(safeName("../secret"), false);
    assert.equal(safeName("a/b.jpg"), false);
    assert.equal(safeName("a..b.jpg"), false);
  });

  it("mapLimit preserves order and bounds concurrency", async () => {
    let active = 0, peak = 0;
    const out = await mapLimit([1, 2, 3, 4, 5, 6], 2, async (n) => {
      active++; peak = Math.max(peak, active);
      await new Promise((r) => setTimeout(r, (7 - n) * 2));
      active--;
      return n * 10;
    });
    assert.deepEqual(out, [10, 20, 30, 40, 50, 60]);
    assert.ok(peak <= 2);
  });

  it("atomicWrite and storeImageAsync are race-free and idempotent", async () => {
    const dir = mkdtempSync(join(tmpdir(), "stevify-util-"));
    try {
      const f = join(dir, "a.json");
      atomicWrite(f, '{"ok":true}');
      assert.equal(readFileSync(f, "utf8"), '{"ok":true}');
      const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
      const [a, b] = await Promise.all([storeImageAsync(dir, png), storeImageAsync(dir, png)]);
      assert.equal(a.sha1, b.sha1);
      assert.equal(a.file, b.file);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it("logger caps ring buffer at 200 and tracks revisions", () => {
    const sink: string[] = [];
    const log = createLogger((l) => sink.push(l));
    for (let i = 0; i < 210; i++) log.say(`msg ${i}`);
    assert.equal(log.revision, 210);
    assert.equal(log.recent(300).length, 200);
    assert.match(log.recent(1)[0], /msg 209$/);
  });
});
