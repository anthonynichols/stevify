import { mkdirSync } from "node:fs";
import { DatabaseSync, type SQLInputValue, type StatementSync } from "node:sqlite";
import type { Paths } from "../config.ts";

type S = string | null;
export type BookStatus = "queued" | "rush" | "batched" | "generating" | "review" | "applied" | "failed" | "skipped";
export type Book = {
  id: number; section: string; folder: string; asin: S; region: S; author: S; title: S; rating_key: S;
  status: BookStatus; cover_id: number | null; hint: S; error: S; last_action: S; folder_sha1: S; batch: S;
  created_at: string; updated_at: string;
};
export type Cover = { id: number; book_id: number; sha1: string; file: string; source: string; hint: S; created_at: string; model: S; usd: number | null };
export type Batch = { name: string; model: string; state: string; total: number; ok: number; failed: number; books: number; error: S; collected: number; created_at: string; updated_at: string };

const COLS = {
  books: new Set(["section", "folder", "asin", "region", "author", "title", "rating_key", "status", "cover_id", "hint", "error", "last_action", "folder_sha1", "batch"]),
  batches: new Set(["state", "total", "ok", "failed", "books", "error", "collected"]),
};

const SCHEMA = `
PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;
CREATE TABLE IF NOT EXISTS books (
  id INTEGER PRIMARY KEY, section TEXT NOT NULL, folder TEXT NOT NULL UNIQUE, asin TEXT, region TEXT, author TEXT,
  title TEXT, rating_key TEXT, status TEXT NOT NULL DEFAULT 'queued', cover_id INTEGER, hint TEXT, error TEXT,
  last_action TEXT, folder_sha1 TEXT, batch TEXT, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS covers (
  id INTEGER PRIMARY KEY, book_id INTEGER NOT NULL REFERENCES books(id) ON DELETE CASCADE, sha1 TEXT NOT NULL,
  file TEXT NOT NULL, source TEXT NOT NULL, hint TEXT, model TEXT, usd REAL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, UNIQUE (book_id, sha1));
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE IF NOT EXISTS batches (
  name TEXT PRIMARY KEY, model TEXT NOT NULL, state TEXT NOT NULL, total INTEGER NOT NULL DEFAULT 0, ok INTEGER NOT NULL DEFAULT 0,
  failed INTEGER NOT NULL DEFAULT 0, books INTEGER NOT NULL DEFAULT 0, error TEXT, collected INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);`;

const INDEXES = `
CREATE INDEX IF NOT EXISTS idx_books_status ON books(status);
CREATE INDEX IF NOT EXISTS idx_books_batch ON books(batch);
CREATE INDEX IF NOT EXISTS idx_covers_book ON covers(book_id, id);
CREATE INDEX IF NOT EXISTS idx_covers_source_created ON covers(source, created_at);
CREATE INDEX IF NOT EXISTS idx_batches_collected ON batches(collected, created_at);`;

export function createStore(paths: Paths) {
  for (const [k, d] of Object.entries(paths)) if (k !== "db") mkdirSync(d, { recursive: true });
  const db = new DatabaseSync(paths.db);
  db.exec(SCHEMA);
  for (const [t, c, typ] of [["books", "batch", "TEXT"], ["covers", "model", "TEXT"], ["covers", "usd", "REAL"]] as const) {
    if (!(db.prepare(`PRAGMA table_info(${t})`).all() as { name: string }[]).some((x) => x.name === c)) db.exec(`ALTER TABLE ${t} ADD COLUMN ${c} ${typ}`);
  }
  db.exec(INDEXES);

  const stmts = new Map<string, StatementSync>();
  const stmt = (sql: string) => stmts.get(sql) ?? stmts.set(sql, db.prepare(sql)).get(sql)!;
  const all = <T>(sql: string, ...a: SQLInputValue[]) => stmt(sql).all(...a) as T[];
  const get = <T>(sql: string, ...a: SQLInputValue[]) => stmt(sql).get(...a) as T | undefined;
  let rev = 1, inTx = false;

  const patch = (t: "books" | "batches", col: "id" | "name", id: number | string, f: Record<string, unknown>) => {
    const keys = Object.keys(f);
    if (!keys.length) return;
    for (const k of keys) if (!COLS[t].has(k)) throw new Error(`Invalid ${t} column: ${k}`);
    stmt(`UPDATE ${t} SET ${keys.map((k) => `${k}=?`).join(",")},updated_at=CURRENT_TIMESTAMP WHERE ${col}=?`)
      .run(...keys.map((k) => (f[k] as SQLInputValue | undefined) ?? null), id);
    rev++;
  };

  return {
    get revision() { return rev; },
    bump: () => { rev++; },
    close: () => db.close(),
    transaction<T>(fn: () => T): T {
      if (inTx) return fn();
      inTx = true; db.exec("BEGIN IMMEDIATE");
      try { const r = fn(); db.exec("COMMIT"); return r; } catch (e) { db.exec("ROLLBACK"); throw e; } finally { inTx = false; }
    },
    getBook: (id: number) => get<Book>("SELECT * FROM books WHERE id=?", id),
    bookByFolder: (f: string) => get<Book>("SELECT * FROM books WHERE folder=?", f),
    booksWithStatus: (s: BookStatus) => all<Book>("SELECT * FROM books WHERE status=? ORDER BY id", s),
    booksInBatch: (b: string) => all<Book>("SELECT * FROM books WHERE batch=? AND status='batched'", b),
    chosenBooks: () => all<Book>("SELECT * FROM books WHERE cover_id IS NOT NULL"),
    booksWithCovers() {
      const byBook = new Map<number, Partial<Cover>[]>();
      for (const c of all<Pick<Cover, "id" | "book_id" | "source" | "hint" | "model" | "usd">>("SELECT id,book_id,source,hint,model,usd FROM covers ORDER BY id")) {
        (byBook.get(c.book_id) ?? byBook.set(c.book_id, []).get(c.book_id)!).push(c);
      }
      return all<Pick<Book, "id" | "title" | "author" | "status" | "cover_id" | "hint" | "error" | "last_action" | "batch">>(
        "SELECT id,title,author,status,cover_id,hint,error,last_action,batch FROM books ORDER BY updated_at DESC",
      ).map((b) => ({ ...b, covers: byBook.get(b.id) ?? [] }));
    },
    insertBook(b: Pick<Book, "section" | "folder" | "asin" | "region" | "author" | "title" | "rating_key" | "status">) {
      rev++;
      return Number(stmt("INSERT INTO books (section,folder,asin,region,author,title,rating_key,status) VALUES (?,?,?,?,?,?,?,?)")
        .run(b.section, b.folder, b.asin, b.region, b.author, b.title, b.rating_key, b.status).lastInsertRowid);
    },
    updateBook: (id: number, f: Partial<Omit<Book, "id">>) => patch("books", "id", id, f),
    resetInterrupted() { if (stmt("UPDATE books SET status='queued',updated_at=CURRENT_TIMESTAMP WHERE status='generating'").run().changes) rev++; },
    getCover: (id: number) => get<Cover>("SELECT * FROM covers WHERE id=?", id),
    coversForBook: (id: number) => all<Cover>("SELECT * FROM covers WHERE book_id=? ORDER BY id", id),
    insertCover(c: Pick<Cover, "book_id" | "sha1" | "file" | "source" | "hint"> & Partial<Pick<Cover, "model" | "usd">>) {
      rev++;
      return get<{ id: number }>(
        "INSERT INTO covers (book_id,sha1,file,source,hint,model,usd) VALUES (?,?,?,?,?,?,?) ON CONFLICT(book_id,sha1) DO UPDATE SET book_id=book_id RETURNING id",
        c.book_id, c.sha1, c.file, c.source, c.hint, c.model ?? null, c.usd ?? null,
      )!.id;
    },
    openBatches: () => all<Batch>("SELECT * FROM batches WHERE collected=0 ORDER BY created_at"),
    recentBatches: () => all<Batch>("SELECT * FROM batches ORDER BY created_at DESC LIMIT 8"),
    getBatch: (n: string) => get<Batch>("SELECT * FROM batches WHERE name=?", n),
    insertBatch(b: Pick<Batch, "name" | "model" | "total" | "books">) {
      stmt("INSERT INTO batches (name,model,state,total,books) VALUES (?,?,'pending',?,?)").run(b.name, b.model, b.total, b.books); rev++;
    },
    updateBatch: (n: string, f: Partial<Omit<Batch, "name">>) => patch("batches", "name", n, f),
    cancelBatchBooks(n: string) {
      stmt("UPDATE books SET status='failed',error='batch cancelled',updated_at=CURRENT_TIMESTAMP WHERE batch=? AND status='batched'").run(n); rev++;
    },
    spend: () => get<{ total: number; today: number; images: number }>(
      "SELECT COALESCE(SUM(usd),0) AS total,COALESCE(SUM(CASE WHEN created_at>=datetime('now','start of day') THEN usd END),0) AS today,COUNT(usd) AS images FROM covers WHERE source='generated'",
    )!,
    getMeta: (k: string) => get<{ value: string }>("SELECT value FROM meta WHERE key=?", k)?.value,
    setMeta(k: string, v: string) { stmt("INSERT OR REPLACE INTO meta (key,value) VALUES (?,?)").run(k, v); rev++; },
  };
}
export type Store = ReturnType<typeof createStore>;
