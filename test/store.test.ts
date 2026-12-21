import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { loadConfig } from "../src/config.ts";
import { createStore } from "../src/db/store.ts";

describe("store", () => {
  it("handles books, covers, batches, transactions, spend, and column allowlists", () => {
    const dir = mkdtempSync(join(tmpdir(), "stevify-store-"));
    const cfg = loadConfig({ DATA_DIR: dir });
    const store = createStore(cfg.paths);
    try {
      const r0 = store.revision;
      const id = store.insertBook({
        section: "1", folder: "/media/Author/Book", asin: "B012345678", region: "us",
        author: "Author", title: "Book", rating_key: "42", status: "queued",
      });
      assert.ok(store.revision > r0);

      // SQL injection column allowlist
      assert.throws(() => store.updateBook(id, { ["evil=1;--" as any]: "x" }), /Invalid books column/);
      assert.throws(() => store.updateBatch("batches/1", { ["bad" as any]: "x" }), /Invalid batches column/);

      // Foreign key enforcement
      assert.throws(() => store.insertCover({ book_id: 99999, sha1: "aa", file: "aa.png", source: "manual", hint: null }));

      // Upsert cover returns same id on conflict
      const c1 = store.insertCover({ book_id: id, sha1: "deadbeef", file: "deadbeef.png", source: "generated", hint: null, model: "gemini-3.1-flash-image", usd: 0.034 });
      const c2 = store.insertCover({ book_id: id, sha1: "deadbeef", file: "deadbeef.png", source: "generated", hint: null, model: "gemini-3.1-flash-image", usd: 0.034 });
      assert.equal(c1, c2);

      // Spend aggregation
      const sp = store.spend();
      assert.equal(sp.images, 1);
      assert.ok(Math.abs(sp.total - 0.034) < 1e-6);

      // booksWithCovers joins without exposing internal folder paths
      const list = store.booksWithCovers();
      assert.equal(list.length, 1);
      assert.equal(list[0].covers.length, 1);
      assert.equal((list[0] as any).folder, undefined);

      // Transaction rollback
      assert.throws(() => store.transaction(() => {
        store.updateBook(id, { status: "applied" });
        throw new Error("boom");
      }), /boom/);
      assert.equal(store.getBook(id)?.status, "queued");

      // resetInterrupted resets generating -> queued
      store.updateBook(id, { status: "generating" });
      store.resetInterrupted();
      assert.equal(store.getBook(id)?.status, "queued");

      // Batch cancel updates all batched books in one query
      store.insertBatch({ name: "batches/b1", model: "gemini-3.1-flash-image", total: 2, books: 1 });
      store.updateBook(id, { status: "batched", batch: "batches/b1" });
      store.cancelBatchBooks("batches/b1");
      assert.equal(store.getBook(id)?.status, "failed");
      assert.equal(store.getBook(id)?.error, "batch cancelled");
    } finally {
      store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("upgrades a v0.1 database missing batch/model/usd columns", () => {
    const dir = mkdtempSync(join(tmpdir(), "stevify-migrate-"));
    const cfg = loadConfig({ DATA_DIR: dir });
    const legacy = new DatabaseSync(cfg.paths.db);
    legacy.exec(`
      CREATE TABLE books (id INTEGER PRIMARY KEY, section TEXT NOT NULL, folder TEXT NOT NULL UNIQUE, asin TEXT, region TEXT, author TEXT, title TEXT, rating_key TEXT, status TEXT NOT NULL DEFAULT 'queued', cover_id INTEGER, hint TEXT, error TEXT, last_action TEXT, folder_sha1 TEXT, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
      CREATE TABLE covers (id INTEGER PRIMARY KEY, book_id INTEGER NOT NULL, sha1 TEXT NOT NULL, file TEXT NOT NULL, source TEXT NOT NULL, hint TEXT, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, UNIQUE (book_id, sha1));
    `);
    legacy.close();
    const store = createStore(cfg.paths);
    try {
      const id = store.insertBook({ section: "1", folder: "/f", asin: null, region: null, author: "A", title: "T", rating_key: "1", status: "queued" });
      store.updateBook(id, { batch: "batches/x" });
      assert.equal(store.getBook(id)?.batch, "batches/x");
    } finally {
      store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
