import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Config } from "../config.ts";

type Json = Record<string, any>;
export type Section = { key: string; title: string; locations: string[] };
export type Album = { ratingKey: string; title: string; parentTitle: string; guid: string; librarySectionID: number };

export class PlexError extends Error {
  readonly status: number;
  constructor(msg: string, status: number) { super(msg); this.status = status; }
}

export function createPlex(config: Pick<Config, "plexUrl" | "plexDir"> & { plexToken?: string }) {
  const prefs = join(config.plexDir, "Preferences.xml");
  let tokenCache: { checkedAt: number; mtime: number; value: string } | null = null;
  let secCache: { at: number; items: Section[] } | null = null;

  function readToken(force = false): string {
    if (config.plexToken) return config.plexToken;
    const now = Date.now();
    if (!force && tokenCache && now - tokenCache.checkedAt < 5_000) return tokenCache.value;
    if (!existsSync(prefs)) throw new Error(`Set PLEX_TOKEN or mount Plex data at ${config.plexDir}`);
    const mtime = statSync(prefs).mtimeMs;
    if (!force && tokenCache?.mtime === mtime) { tokenCache.checkedAt = now; return tokenCache.value; }
    const m = readFileSync(prefs, "utf8").match(/PlexOnlineToken="([^"]+)"/);
    if (!m) throw new Error("No PlexOnlineToken in Preferences.xml");
    return (tokenCache = { checkedAt: now, mtime, value: m[1] }).value;
  }

  async function req(method: string, path: string, params?: Record<string, string>, body?: Buffer, retried = false): Promise<Response> {
    const url = new URL(path, config.plexUrl);
    if (params) for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
    const res = await fetch(url, {
      method, body: body ? new Uint8Array(body) : undefined,
      headers: { "X-Plex-Token": readToken(retried), Accept: "application/json" },
      signal: AbortSignal.timeout(180_000),
    });
    if (res.status === 401 && !retried && !config.plexToken) return req(method, path, params, body, true);
    if (!res.ok) throw new PlexError(`Plex ${method} ${path} → ${res.status}`, res.status);
    return res;
  }

  async function get(path: string, params?: Record<string, string>): Promise<Json> {
    const text = (await (await req("GET", path, params)).text()).trim();
    if (!text) return {};
    try { return JSON.parse(text).MediaContainer ?? {}; }
    catch { throw new Error(`Plex GET ${path} returned non-JSON`); }
  }

  const audiobookSections = async (force = false): Promise<Section[]> => {
    if (!force && secCache && Date.now() - secCache.at < 60_000) return secCache.items;
    const items = ((await get("/library/sections")).Directory ?? [] as Json[])
      .filter((d: Json) => d.type === "artist" && String(d.agent).includes("audnexus"))
      .map((d: Json) => ({ key: String(d.key), title: String(d.title), locations: (d.Location ?? []).map((l: Json) => String(l.path)) }));
    return (secCache = { at: Date.now(), items }).items;
  };
  const albums = async (sec: string, title?: string): Promise<Album[]> =>
    (await get(`/library/sections/${sec}/all`, title ? { type: "9", title } : { type: "9" })).Metadata ?? [];

  return {
    audiobookSections, albums,
    async labelledAlbums(sec: string, label: string) {
      const hits = ((await get(`/library/sections/${sec}/label`, { type: "9" })).Directory ?? [] as Json[])
        .filter((l: Json) => String(l.title).toLowerCase() === label);
      return (await Promise.all(hits.map(async (l: Json) =>
        ((await get(`/library/sections/${sec}/all`, { type: "9", label: String(l.key) })).Metadata ?? [] as Album[])
          .map((album: Album) => ({ album, tag: String(l.title) })),
      ))).flat();
    },
    removeLabel: (sec: string, rk: string, tag: string) => req("PUT", `/library/sections/${sec}/all`, { type: "9", id: rk, "label[].tag.tag-": tag }).then(() => {}),
    async search(query: string, limit = 30) {
      return (await Promise.all((await audiobookSections()).map(async (s) =>
        (await albums(s.key, query)).map((a) => ({ ratingKey: String(a.ratingKey), title: a.title, author: a.parentTitle, section: s.title })),
      ))).flat().slice(0, limit);
    },
    async album(rk: string): Promise<Album | null> {
      try { return (await get(`/library/metadata/${rk}`)).Metadata?.[0] ?? null; }
      catch (e) { if (e instanceof PlexError && e.status === 404) return null; throw e; }
    },
    async albumFolder(rk: string): Promise<string | null> {
      const file = (await get(`/library/metadata/${rk}/children`, { "X-Plex-Container-Start": "0", "X-Plex-Container-Size": "1" })).Metadata?.[0]?.Media?.[0]?.Part?.[0]?.file;
      return file ? dirname(file) : null;
    },
    async folderIndex(sec: string) {
      const index = new Map<string, string>();
      for (const t of (await get(`/library/sections/${sec}/all`, { type: "10" })).Metadata ?? [] as Json[]) {
        const file = t.Media?.[0]?.Part?.[0]?.file;
        if (file) { const dir = dirname(file); if (!index.has(dir)) index.set(dir, String(t.parentRatingKey)); }
      }
      return index;
    },
    posters: async (rk: string): Promise<Json[]> => (await get(`/library/metadata/${rk}/posters`)).Metadata ?? [],
    bytes: async (path: string) => Buffer.from(await (await req("GET", path)).arrayBuffer()),
    uploadPoster: (rk: string, data: Buffer) => req("POST", `/library/metadata/${rk}/posters`, undefined, data).then(() => {}),
    selectPoster: (rk: string, key: string) => req("PUT", `/library/metadata/${rk}/poster`, { url: key }).then(() => {}),
    lockPoster: (sec: string, rk: string) => req("PUT", `/library/sections/${sec}/all`, { type: "9", id: rk, "thumb.locked": "1" }).then(() => {}),
  };
}
export type PlexClient = ReturnType<typeof createPlex>;

export function parseGuid(guid: string | undefined) {
  const m = guid?.match(/audnexus:\/\/([A-Z0-9]{10})_([a-z]+)/);
  return m ? { asin: m[1], region: m[2] } : { asin: null, region: null };
}
export const isUserUpload = (k: string) => k.startsWith("upload://posters/") && !k.includes("agents.");
