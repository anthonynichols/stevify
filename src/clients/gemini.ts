import type { Config } from "../config.ts";
import type { Img } from "../lib/util.ts";

export type Usage = { input: number; text: number; image: number; usd: number };
export type GFile = { name: string; uri: string; mimeType: string };
export type BatchState = "pending" | "running" | "succeeded" | "failed" | "cancelled" | "expired" | "unknown";
export type BatchInfo = { state: BatchState; total: number; ok: number; failed: number; pending: number; responsesFile: string | null; error: string | null };

const PRICES: Record<string, [number, number, number]> = {
  "gemini-3-pro-image": [2, 12, 120],
  "gemini-3.1-flash-image": [0.5, 3, 60],
  "gemini-3.1-flash-lite-image": [0.25, 1.5, 30],
};
const STATES = new Set<BatchState>(["pending", "running", "succeeded", "failed", "cancelled", "expired"]);
const priceFor = (m: string) => PRICES[m.replace(/-preview.*$/, "")] ?? PRICES["gemini-3-pro-image"];
const num = (v: unknown) => Number(v ?? 0) || 0;

export const buildPrompt = (who: string, hint: string | null, refs: number) =>
  `Image 1 is an audiobook cover; Images 2–${refs + 1} are reference photos of ${who}.
Replace one character's face with ${who}'s:
- Face: pick the largest, clearest face facing the viewer regardless of gender, age or species (woman, child, elf, orc). If everyone faces away, turn the main figure's head naturally over their shoulder. Keep body, costume, headwear (hood, helmet, crown), pose and props.
- Likeness: blend all reference photos (face shape, hairline/baldness, beard, eyes, nose, smile) using the closest angle so friends recognize him instantly.
- Style (most important): match the cover's exact medium, brushwork/linework/grain, lighting, color grading, rim lights and shadows. Never paste a photo onto an illustration.
Keep all title lettering, author/narrator names, series text, logos, badges, borders and layout untouched. Output the same square cover.${hint ? `\n\nExtra direction (overrides above): ${hint}` : ""}`;

export function usageFrom(json: any, model: string, batch: boolean): Usage {
  const u = json?.usageMetadata ?? {}, [inP, txtP, imgP] = priceFor(model);
  const image = (u.candidatesTokensDetails ?? []).filter((d: any) => d.modality === "IMAGE").reduce((n: number, d: any) => n + (d.tokenCount ?? 0), 0);
  const input = u.promptTokenCount ?? 0, text = Math.max(0, (u.candidatesTokenCount ?? 0) + (u.thoughtsTokenCount ?? 0) - image);
  return { input, text, image, usd: ((batch ? 0.5 : 1) * (input * inP + text * txtP + image * imgP)) / 1e6 };
}

export const estimateImage = (model: string, batch: boolean, refs: number) => {
  const [inP, , imgP] = priceFor(model);
  return ((batch ? 0.5 : 1) * (1120 * imgP + (refs + 1) * 1120 * inP)) / 1e6;
};
export const inlinePart = (i: Img) => ({ inline_data: { mime_type: i.mime, data: i.data.toString("base64") } });
export const filePart = (f: Pick<GFile, "mimeType" | "uri">) => ({ file_data: { mime_type: f.mimeType, file_uri: f.uri } });

export function imageFrom(json: any): Img {
  const cand = json?.candidates?.[0];
  for (const p of cand?.content?.parts ?? []) {
    const d = p.inlineData ?? p.inline_data;
    if (d?.data && !p.thought) return { mime: d.mimeType ?? d.mime_type ?? "image/png", data: Buffer.from(d.data, "base64") };
  }
  const why = cand?.finishReason ?? json?.promptFeedback?.blockReason ?? "no image returned";
  const text = (cand?.content?.parts ?? []).map((p: any) => p.text).filter(Boolean).join(" ");
  throw new Error(`Gemini returned no image (${why})${text ? `: ${text.slice(0, 200)}` : ""}`);
}

export function createGemini(config: Pick<Config, "geminiKey" | "geminiModel" | "geminiApiUrl" | "subject">, retryBaseMs = 20_000) {
  const buildRequest = (cover: Record<string, unknown>, refs: Record<string, unknown>[], hint: string | null) => {
    if (!refs.length) throw new Error(`no reference photos of ${config.subject}: add some first`);
    return {
      contents: [{ role: "user", parts: [{ text: buildPrompt(config.subject, hint, refs.length) }, cover, ...refs] }],
      generationConfig: { responseModalities: ["IMAGE"], imageConfig: { aspectRatio: "1:1", imageSize: "1K" } },
    };
  };

  async function call(path: string, init: RequestInit = {}, maxAttempts = 3): Promise<Response> {
    if (!config.geminiKey) throw new Error("GEMINI_API_KEY is not set");
    const url = path.startsWith("http") ? path : config.geminiApiUrl + path;
    for (let attempt = 1; ; attempt++) {
      const res = await fetch(url, { ...init, headers: { "x-goog-api-key": config.geminiKey, ...(init.headers as Record<string, string>) }, signal: init.signal ?? AbortSignal.timeout(300_000) });
      if (res.ok) return res;
      if ((res.status === 429 || res.status >= 500) && attempt < maxAttempts) {
        const ra = Number(res.headers.get("retry-after"));
        await new Promise((r) => setTimeout(r, Number.isFinite(ra) && ra > 0 ? Math.min(ra * 1000, 60_000) : attempt * retryBaseMs));
        continue;
      }
      const j: any = await res.json().catch(() => ({}));
      throw new Error(`Gemini ${res.status}: ${j.error?.message ?? res.statusText}`);
    }
  }
  const postJson = async (p: string, body: unknown): Promise<any> =>
    (await call(p, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })).json();

  async function uploadFile(data: Buffer, mime: string, displayName: string): Promise<GFile> {
    const start = await call("/upload/v1beta/files", {
      method: "POST",
      headers: { "X-Goog-Upload-Protocol": "resumable", "X-Goog-Upload-Command": "start", "X-Goog-Upload-Header-Content-Length": String(data.length), "X-Goog-Upload-Header-Content-Type": mime, "content-type": "application/json" },
      body: JSON.stringify({ file: { display_name: displayName } }),
    });
    const url = start.headers.get("x-goog-upload-url");
    if (!url) throw new Error("Gemini file upload: no upload URL");
    const done: any = await (await call(url, { method: "POST", headers: { "X-Goog-Upload-Offset": "0", "X-Goog-Upload-Command": "upload, finalize" }, body: new Uint8Array(data) })).json();
    const f = done.file ?? done;
    return { name: f.name, uri: f.uri, mimeType: f.mimeType ?? mime };
  }

  return {
    buildRequest, uploadFile,
    async generate(cover: Img, refs: Img[], hint: string | null, model = config.geminiModel) {
      const json = await postJson(`/v1beta/models/${model}:generateContent`, buildRequest(inlinePart(cover), refs.map(inlinePart), hint));
      return { img: imageFrom(json), cost: usageFrom(json, model, false) };
    },
    async createBatch(model: string, name: string, jsonl: string): Promise<string> {
      const input = await uploadFile(Buffer.from(jsonl), "application/jsonl", `${name}.jsonl`);
      const j = await postJson(`/v1beta/models/${model}:batchGenerateContent`, { batch: { display_name: name, input_config: { file_name: input.name } } });
      const id = j.name ?? j.metadata?.name ?? j.batch?.name;
      if (!id) throw new Error("Gemini batch: no batch name");
      return id;
    },
    async getBatch(name: string): Promise<BatchInfo> {
      const j: any = await (await call(`/v1beta/${name}`)).json();
      const m = j.metadata ?? j, s = m.batchStats ?? j.batchStats ?? {}, out = j.response ?? m.output ?? j.output ?? {};
      const raw = String(m.state ?? j.state ?? "").replace(/^(JOB|BATCH)_STATE_/, "").toLowerCase() as BatchState;
      return {
        state: STATES.has(raw) ? raw : "unknown", total: num(s.requestCount), ok: num(s.successfulRequestCount),
        failed: num(s.failedRequestCount), pending: num(s.pendingRequestCount),
        responsesFile: out.responsesFile ?? m.dest?.fileName ?? j.dest?.fileName ?? m.output?.responsesFile ?? null,
        error: j.error?.message ?? m.error?.message ?? null,
      };
    },
    async *downloadLines(name: string): AsyncGenerator<string> {
      const res = await call(`/download/v1beta/${name}:download?alt=media`, { signal: AbortSignal.timeout(1_800_000) });
      const dec = new TextDecoder();
      let buf = "";
      for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
        buf += dec.decode(chunk, { stream: true });
        let pos = 0, nl = 0;
        while ((nl = buf.indexOf("\n", pos)) >= 0) { const l = buf.slice(pos, nl).trim(); if (l) yield l; pos = nl + 1; }
        if (pos) buf = buf.slice(pos);
      }
      const tail = (buf + dec.decode()).trim();
      if (tail) yield tail;
    },
    cancelBatch: (name: string) => call(`/v1beta/${name}:cancel`, { method: "POST" }).then(() => {}),
  };
}
export type GeminiClient = ReturnType<typeof createGemini>;
