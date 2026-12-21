import { createHash, randomBytes } from "node:crypto";
import { existsSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";

export type Img = { mime: string; data: Buffer };

export function createLogger(sink: (line: string) => void = console.log) {
  const lines: string[] = [];
  let rev = 0;
  return {
    get revision() { return rev; },
    say(msg: string) {
      const line = `${new Date().toISOString().slice(0, 19).replace("T", " ")}  ${msg}`;
      sink(line);
      lines.unshift(line);
      if (lines.length > 200) lines.length = 200;
      rev++;
    },
    recent: (n = 40) => lines.slice(0, n),
  };
}
export type Logger = ReturnType<typeof createLogger>;

export const sha1 = (d: Buffer | string) => createHash("sha1").update(d).digest("hex");
export const safeName = (n: string) => /^[\w.\- ]+$/.test(n) && !n.startsWith(".") && !n.includes("..");
export const isImageFile = (n: string) => /\.(jpe?g|png|webp)$/i.test(n);
export const listImages = (dir: string) => readdirSync(dir).filter(isImageFile).sort();
export const mimeExt = (m: string) => ({ "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp" })[m] ?? "img";

export function sniffMime(d: Buffer): string {
  if (d[0] === 0x89 && d[1] === 0x50) return "image/png";
  if (d[0] === 0xff && d[1] === 0xd8) return "image/jpeg";
  if (d.length >= 12 && d.subarray(8, 12).toString("ascii") === "WEBP") return "image/webp";
  return "application/octet-stream";
}

export const readImage = (dir: string, file: string): Img => {
  const data = readFileSync(join(dir, file));
  return { mime: sniffMime(data), data };
};

export function atomicWrite(target: string, data: Buffer | string) {
  const tmp = `${target}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  writeFileSync(tmp, data);
  renameSync(tmp, target);
}

export function storeImage(dir: string, data: Buffer) {
  const hash = sha1(data), file = `${hash}.${mimeExt(sniffMime(data))}`, full = join(dir, file);
  if (!existsSync(full)) atomicWrite(full, data);
  return { sha1: hash, file };
}

/** Race-free async content-addressed write (single wx syscall; ignores EEXIST). */
export async function storeImageAsync(dir: string, data: Buffer) {
  const hash = sha1(data), file = `${hash}.${mimeExt(sniffMime(data))}`;
  try { await writeFile(join(dir, file), data, { flag: "wx" }); }
  catch (e: any) { if (e?.code !== "EEXIST") throw e; }
  return { sha1: hash, file };
}

export async function mapLimit<T, R>(items: readonly T[], limit: number, fn: (item: T, i: number) => Promise<R>): Promise<R[]> {
  if (!items.length) return [];
  const out = new Array<R>(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) { const i = next++; out[i] = await fn(items[i], i); }
  }));
  return out;
}
