const $ = (id) => document.getElementById(id);
const reduced = matchMedia("(prefers-reduced-motion: reduce)");
const ESC = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ESC[c]);
const fmtS = (ms) => `${Math.max(0, Math.round(ms / 1000))}s`;
const money = (u) => (u >= 1 ? `$${u.toFixed(2)}` : `${(u * 100).toFixed(u < 0.1 ? 1 : 0)}¢`);
const model = (m) => (m ?? "").replace(/^gemini-/, "").replace("3.1-flash-lite-image", "Flash-Lite").replace("3.1-flash-image", "Flash").replace("3-pro-image", "Pro");
const cap = (s) => (s ? s[0].toUpperCase() + s.slice(1) : "");
const plural = (n, w) => `${n} ${w}${n === 1 ? "" : "s"}`;
const vt = (id) => `style="view-transition-name:b${id}"`;

let S = null, etag = "", skew = 0, assigning = null, results = [], lastMoves = "", uploadFor = null;
let firstRender = true, inVT = false, pollTimer = 0, rafId = 0, toastTimer = 0;
const open = new Set(), seen = new Map();

const ago = (iso) => {
  if (!iso) return "0m";
  const m = Math.max(0, Math.round((Date.now() + skew - Date.parse(iso.replace(" ", "T") + (iso.endsWith("Z") ? "" : "Z"))) / 60000));
  return m < 60 ? `${m}m` : `${Math.floor(m / 60)}h ${m % 60}m`;
};

// ---------- keyed DOM morphing ----------
const keyOf = (n) => (n.nodeType === 1 ? n.getAttribute("data-key") : null);
const same = (a, b) => a.nodeType === b.nodeType && a.nodeName === b.nodeName && keyOf(a) === keyOf(b);
const place = (p, n, ref) => { if (p.moveBefore) try { return p.moveBefore(n, ref); } catch {} p.insertBefore(n, ref); };
function morphNode(a, b) {
  if (a.nodeType !== 1) { if (a.nodeValue !== b.nodeValue) a.nodeValue = b.nodeValue; return; }
  for (const { name } of [...a.attributes]) if (!b.hasAttribute(name)) a.removeAttribute(name);
  for (const { name, value } of [...b.attributes]) if (a.getAttribute(name) !== value) a.setAttribute(name, value);
  if (a.nodeName === "INPUT") { if (a !== document.activeElement && a.type !== "file") a.value = b.getAttribute("value") ?? ""; return; }
  morphChildren(a, b);
}
function morphChildren(a, b) {
  const want = new Set([...b.childNodes].map(keyOf).filter(Boolean));
  for (const n of [...a.childNodes]) if (keyOf(n) && !want.has(keyOf(n))) n.remove();
  const keyed = new Map([...a.childNodes].map((n) => [keyOf(n), n]).filter(([k]) => k));
  [...b.childNodes].forEach((nb, i) => {
    const here = a.childNodes[i], k = keyOf(nb), m = k ? keyed.get(k) : (here && !keyOf(here) && same(here, nb) ? here : null);
    if (m && same(m, nb)) { if (m !== here) place(a, m, here ?? null); morphNode(m, nb); }
    else {
      const n = document.importNode(nb, true);
      if (n.nodeType === 1 && !firstRender && !inVT && !n.classList.contains("no-enter")) n.classList.add("enter");
      a.insertBefore(n, here ?? null);
    }
  });
  while (a.childNodes.length > b.childNodes.length) a.lastChild.remove();
}
const morph = (el, html) => { const t = document.createElement("template"); t.innerHTML = html; morphChildren(el, t.content); };

// ---------- progress (rAF runs only while active) ----------
function stepProgress() {
  const p = S?.progress;
  if (!p?.step) return null;
  const el = Date.now() + skew - p.stepStartedAt;
  if (p.step === "original") return { frac: 0.04, text: "Fetching original cover…" };
  const t = el / p.avgMs;
  return { frac: 0.04 + (t < 1 ? 0.86 * t : 0.86 + 0.09 * (1 - Math.exp(-(t - 1)))), text: `Painting ${S.subject} · ${fmtS(el)} / ~${fmtS(p.avgMs)}` };
}
function paintRunbar(sp) {
  const bar = $("runbar"), p = S?.progress;
  if (!S?.status.running) {
    if (bar.className) { bar.className = ""; setTimeout(() => { if (!bar.className) bar.firstChild.style.transform = "scaleX(0)"; }, 320); }
    return;
  }
  if (p?.bookId && p.queueTotal) {
    bar.className = "on";
    bar.firstChild.style.transform = `scaleX(${((p.queueDone + Math.min((p.index + (p.step === "original" ? 0 : (sp?.frac ?? 0))) / p.of, 1)) / p.queueTotal).toFixed(4)})`;
  } else { bar.firstChild.style.transform = ""; bar.className = "on indeterminate"; }
}
function tick() {
  if (!S?.status.running) { rafId = 0; paintRunbar(null); return; }
  const sp = stepProgress();
  document.querySelectorAll("[data-meter]").forEach((e) => { e.style.transform = `scaleX(${sp ? sp.frac.toFixed(4) : 0})`; });
  document.querySelectorAll("[data-meter-label]").forEach((e) => { if (sp && e.textContent !== sp.text) e.textContent = sp.text; });
  paintRunbar(sp);
  rafId = requestAnimationFrame(tick);
}

// ---------- templates ----------
const dim = (t) => `<span class="dim small">${t}</span>`;
const btn = (l, a, c = "") => `<button${c ? ` class="${c}"` : ""} ${a}>${l}</button>`;
const postBtn = (l, u, b = "", c = "") => btn(l, `data-post="${u}"${b ? ` data-body='${esc(b)}'` : ""}`, c);
const img = (src, cls = "", hide = false) => `<img${cls ? ` class="${cls}"` : ""} src="${src}" alt="" loading="lazy"${hide ? ' onerror="this.style.opacity=0"' : ""}>`;
const fig = (k, c, b, capHtml) => `<figure data-key="${k}"${c ? ` class="${c}"` : ""}><div class="frame">${b}</div><figcaption>${capHtml}</figcaption></figure>`;
const card = (k, c, h, b, x = "") => `<div class="card${c ? " " + c : ""}" data-key="${k}"${x ? " " + x : ""}><div class="head">${h}</div>${b}</div>`;
const sec = (k, t, n, b) => `<section data-key="${k}"><h2>${t} <span class="count">${n}</span></h2>${b}</section>`;
const origFig = (id) => fig("orig", "original", img(`/img/original/${id}`, "", true), dim("Original"));

function coverImg(c) {
  const f = seen.get(c.id), dev = !firstRender && (!f || Date.now() - f < 1300);
  if (!f) seen.set(c.id, Date.now());
  return img(`/img/cover/${c.id}`, dev ? "develop" : "");
}
function coverFig(b, c, under = "") {
  const ch = c.id === b.cover_id;
  const meta = c.source === "generated" ? [c.model && model(c.model), c.usd != null && money(c.usd), c.hint && `“${c.hint}”`].filter(Boolean).join(" · ") : c.source;
  return fig(`c${c.id}`, `${ch ? "chosen" : ""} ${under ? "no-enter" : ""}`.trim(),
    `<a class="zoom" href="/img/cover/${c.id}" target="_blank" aria-label="Full size"></a>${under}${coverImg(c)}`,
    (ch ? '<span class="pill">In Plex</span>' : btn("Use this", `data-act="choose" data-book="${b.id}" data-cover="${c.id}"`, "primary")) + dim(esc(meta)));
}
function reviewCard(b, named = true) {
  const rr = S.batch
    ? btn(`Reroll ×${S.candidates} · ~${money(S.price.book)}`, `data-act="reroll" data-book="${b.id}" title="Half price batch"`)
      + btn(`Now ×${S.rushCandidates} · ~${money(S.price.now)}`, `data-act="reroll-now" data-book="${b.id}" title="Full price immediate"`)
    : btn("Reroll", `data-act="reroll" data-book="${b.id}"`);
  return card(`b${b.id}`, b.status === "failed" ? "failed" : "", `<b>${esc(b.title)}</b><span class="dim">${esc(b.author)}</span>${named ? "" : `<span class="spacer"></span>${btn("Close", `data-act="toggle" data-book="${b.id}"`, "quiet")}`}`,
    `${b.error ? `<div class="error">${esc(b.error)}</div>` : ""}<div class="covers">${origFig(b.id)}${b.covers.map((c) => coverFig(b, c)).join("")}</div>
    <div class="controls" data-key="ctl"><input type="text" id="hint-${b.id}" data-key="hint" placeholder="Reroll hint…" value="${esc(b.hint)}">
      ${rr}${btn("Upload", `data-act="upload" data-book="${b.id}"`)}${b.status !== "applied" ? postBtn("Skip", `/api/books/${b.id}/skip`, "", "quiet") : ""}</div>`, named ? vt(b.id) : "");
}
function genCard(b) {
  const p = S.progress, act = p.bookId === b.id, sp = act ? stepProgress() : null;
  const fresh = act ? b.covers.filter((c) => c.id > p.afterCoverId) : [];
  const slots = Array.from({ length: act ? p.of : S.candidates }, (_, i) => {
    if (fresh[i]) return coverFig(b, fresh[i], img(`/img/original/${b.id}`, "ghost", true));
    const w = i === fresh.length;
    const ov = w ? `<div class="sheen"></div><div class="label tnum" data-meter-label>${esc(sp?.text ?? "Starting…")}</div><div class="meter"><i data-meter style="transform:scaleX(${(sp?.frac ?? 0).toFixed(4)})"></i></div>` : "";
    return fig(`slot${i}`, `slot ${w ? "working" : "pending"}`, img(`/img/original/${b.id}`, "ghost", true) + ov, dim(w ? `Cover ${i + 1}` : "Up next"));
  }).join("");
  return card(`b${b.id}`, "", `<b>${esc(b.title)}</b><span class="dim">${esc(b.author)}</span>${b.hint ? dim(`“${esc(b.hint)}”`) : ""}`, `<div class="covers">${origFig(b.id)}${slots}</div>`, vt(b.id));
}
const bStates = { pending: "Waiting in queue", running: "Google is painting", unknown: "Checking…" };
function batchCard(j) {
  const list = S.books.filter((b) => b.batch === j.name && b.status === "batched"), done = j.ok + j.failed, det = j.state === "running" && done > 0;
  return card(esc(j.name), "batch",
    `<b>${plural(list.length, "book")} · ${j.total} covers</b><span class="dim">${esc(bStates[j.state] ?? j.state)}</span><span class="spacer"></span>${btn("Cancel", `data-act="batch-cancel" data-name="${esc(j.name.split("/").pop())}"`, "quiet")}`,
    `<div class="bmeter ${det ? "" : "indeterminate"}" role="progressbar" aria-valuemin="0" aria-valuemax="${j.total}" aria-valuenow="${done}"><i${det ? ` style="transform:scaleX(${(done / j.total).toFixed(4)})"` : ""}></i></div>
    <div class="meta dim small tnum"><span>${done}/${j.total} back${j.failed ? ` · ${j.failed} failed` : ""}</span><span>sent ${ago(j.created_at)} ago</span><span>${esc(model(j.model))} · half price</span></div>
    <div class="books">${list.map((b) => `<span class="trunc" data-key="bb${b.id}" ${vt(b.id)} title="${esc(b.title)}">${esc(b.title)}</span>`).join("")}</div>`);
}

function topView() {
  const by = (...st) => S.books.filter((b) => st.includes(b.status));
  const review = by("review", "failed"), gen = by("generating"), waiting = S.batches.filter((j) => !j.collected);
  const queued = by("queued", "rush").sort((a, b) => (a.status === "rush") === (b.status === "rush") ? a.id - b.id : a.status === "rush" ? -1 : 1);
  let html = [!S.hasKey && "GEMINI_API_KEY isn't set. Existing covers stay enforced, but nothing new can be generated.",
    !S.refs.length && "No reference photos yet. Add some below first."].filter(Boolean).map((w, i) => `<p class="notice" data-key="w${i}">${w}</p>`).join("");
  if (review.length) html += sec("review", "Needs your pick", review.length, review.map((b) => reviewCard(b)).join(""));
  if (gen.length || queued.length) {
    const wq = queued.filter((b) => b.status === "queued");
    const hold = S.held && wq.length
      ? card("hold", "hold", `<b>On hold</b><span class="dim">${plural(wq.length, "book")} · ${wq.length * S.candidates} covers · ~${money(wq.length * S.price.book)}</span>`,
          `<p class="hint mb10">Nothing is sent until you say so.</p><div class="controls m0">${postBtn("Send to Google", "/api/hold", '{"on":false}', "primary")}</div>`)
      : !S.held && S.batch ? `<div class="controls mb10" data-key="holdctl">${postBtn("Hold queue", "/api/hold", '{"on":true}', "quiet")}</div>` : "";
    const err = S.submitError && wq.length && !S.held ? (() => {
      const cr = /\b402\b|credits are depleted|billing/i.test(S.submitError.message);
      return card("senderr", "failed", `<b>Couldn't send ${plural(wq.length, "book")}</b>${dim(ago(S.submitError.at) + " ago")}`,
        `<div class="error">${cr ? "Gemini prepaid credits depleted." : esc(S.submitError.message.slice(0, 240))}</div>
        <p class="hint m0">${cr ? 'Add credits in <a href="https://aistudio.google.com/billing" target="_blank" rel="noopener">AI Studio billing</a>, then click <b>Run now</b>. ' : ""}Nothing was charged.</p>`);
    })() : "";
    const qHtml = queued.length ? `<div class="queue" data-key="queue">${queued.map((b, i) =>
      `<div class="row" data-key="b${b.id}" ${vt(b.id)}><span class="pos tnum">${b.status === "rush" ? "Now" : S.batch ? "Batch" : i === 0 && !gen.length ? "Next" : `#${i + 1 + gen.length}`}</span>
      <span class="grow">${esc(b.title)} ${dim(esc(b.author) + (b.hint ? ` · “${esc(b.hint)}”` : ""))}</span>
      ${b.status === "queued" ? postBtn("Skip", `/api/books/${b.id}/skip`, "", "quiet") : ""}</div>`).join("")}</div>` : "";
    html += sec("progress", "In progress", gen.length + queued.length, err + hold + gen.map(genCard).join("") + qHtml);
  }
  if (waiting.length) html += sec("waiting", "Waiting on Google", waiting.reduce((n, j) => n + j.books, 0), '<p class="hint" data-key="whint">Half price (up to 24h); checked every 2m.</p>' + waiting.map(batchCard).join(""));
  return html || `<div class="empty" data-key="empty">Nothing waiting. Label an audiobook <b>${esc(cap(S.label))}</b> in Plex, or search below.</div>`;
}

const gridCols = () => { const g = document.querySelector(".grid"), s = g ? getComputedStyle(g).gridTemplateColumns : ""; return s.includes("px") ? s.trim().split(/\s+/).length : Math.max(1, Math.floor((Math.min(innerWidth, 1400) - 34) / 164)); };
function bottomView() {
  const applied = S.books.filter((b) => b.status === "applied"), skipped = S.books.filter((b) => b.status === "skipped"), cols = open.size ? gridCols() : 1;
  const cells = applied.map((b, i) => `<button class="tile ${open.has(b.id) ? "open" : ""}" data-key="t${b.id}" data-act="toggle" data-book="${b.id}" ${vt(b.id)}><div class="frame">${coverImg(b.covers.find((c) => c.id === b.cover_id) ?? { id: b.cover_id })}</div><div class="t trunc">${esc(b.title)}</div><div class="s trunc">${esc(b.last_action ?? "")}</div></button>`
    + (open.size && ((i + 1) % cols === 0 || i === applied.length - 1) ? applied.slice(i - (i % cols), i + 1).filter((x) => open.has(x.id)).map((x) => `<div data-key="o${x.id}" class="drawer">${reviewCard(x, false)}</div>`).join("") : "")).join("");
  return (applied.length ? `<h2 data-key="ah">In Plex <span class="count">${applied.length}</span></h2><p class="hint" data-key="ahint">Checked every ${plural(S.intervalMinutes, "minute")}. Click to edit.</p><div class="grid" data-key="grid">${cells}</div>` : "")
    + (skipped.length ? `<h2 data-key="sh">Skipped <span class="count">${skipped.length}</span></h2><div class="queue" data-key="sk">${skipped.map((b) => `<div class="row" data-key="s${b.id}" ${vt(b.id)}><span class="grow">${esc(b.title)} ${dim(esc(b.author))}</span>${postBtn("Queue again", `/api/books/${b.id}/reroll`)}</div>`).join("")}</div>` : "");
}

function render() {
  const ph = $("phase"), p = S.progress, book = p.bookId && S.books.find((b) => b.id === p.bookId);
  const pMap = { bootstrap: "Importing Plex covers", recover: "Scanning folders", discover: `Checking ${cap(S.label)} labels`, batch: "Checking batches", enforce: `Enforcing ${S.subject} covers`, generate: "Generating covers" };
  ph.className = S.status.running ? "live small" : "dim small";
  ph.lastChild.textContent = S.status.running
    ? (book ? `Generating “${book.title}” · ${p.index + 1}/${p.of}${p.queueTotal > 1 ? ` · book ${p.queueDone + 1}/${p.queueTotal}` : ""}` : (pMap[S.status.phase] ?? "Working") + "…")
    : `Idle · last run ${S.status.lastRun ? new Date(S.status.lastRun).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) : "never"} · ${model(S.model)}${S.batch ? " batches" : ""}`;
  $("spend").textContent = `≈ ${money(S.spend.today)} today · ${money(S.spend.total)} total`;
  $("label-hint").innerHTML = `Or add the label <b>${esc(cap(S.label))}</b> in Plex Web (removed on pickup).`;
  $("refs-head").textContent = `Reference photos of ${S.subject}`;
  if (S.status.running && !rafId) rafId = requestAnimationFrame(tick); else if (!S.status.running) paintRunbar(null);

  const apply = () => {
    morph($("top"), topView());
    morph($("inbox"), !S.inbox.length ? "" : `<h2>Inbox <span class="count">${S.inbox.length}</span></h2><p class="hint">Unassigned ${esc(S.subject)} covers. Click <b>Assign</b>, then search below.</p><div class="covers">${S.inbox.map((n) => fig(`i${esc(n)}`, assigning === n ? "chosen" : "", img(`/img/inbox/${encodeURIComponent(n)}`), assigning === n ? `<span class="pill">Search below</span>${btn("Cancel", 'data-act="assign-cancel"', "quiet")}` : btn("Assign", `data-act="assign-start" data-name="${esc(n)}"`, "primary") + postBtn("Delete", "/api/inbox/delete", JSON.stringify({ name: n }), "quiet"))).join("")}</div>`);
    morph($("refs"), S.refs.map((n) => fig(`r${esc(n)}`, "", img(`/img/ref/${encodeURIComponent(n)}`), postBtn("Remove", "/api/refs/delete", JSON.stringify({ name: n }), "quiet"))).join(""));
    morph($("bottom"), bottomView());
    morph($("results"), results === null ? '<div class="dim small" data-key="none">No matches.</div>' : results.map((a) => `<div class="r" data-key="${esc(a.ratingKey)}"><span>${esc(a.title)} ${dim(`${esc(a.author)} · ${esc(a.section)}`)}</span>${assigning ? btn("Assign here", `data-act="assign" data-rk="${esc(a.ratingKey)}"`, "primary") : ""}${postBtn("Stevify", "/api/queue", JSON.stringify({ ratingKey: a.ratingKey }))}</div>`).join(""));
    morph($("log"), S.log.map((l) => `<div data-key="${esc(l)}">${esc(l)}</div>`).join(""));
    firstRender = false;
  };
  const moves = S.books.map((b) => `${b.id}:${b.status}`).join(","), moved = lastMoves && moves !== lastMoves;
  lastMoves = moves;
  if (moved && document.startViewTransition && !reduced.matches && !document.hidden)
    return document.startViewTransition(() => { inVT = true; try { apply(); } finally { inVT = false; } }).updateCallbackDone.catch(() => {});
  apply();
}

// ---------- data & actions ----------
async function refresh() {
  clearTimeout(pollTimer);
  try {
    const t0 = Date.now(), res = await fetch("/api/state", { cache: "no-store", headers: etag ? { "if-none-match": etag } : {} });
    const st = Number(res.headers.get("x-server-time"));
    if (st) skew = st - (t0 + Date.now()) / 2;
    if (res.status !== 304 && res.ok) { etag = res.headers.get("etag") ?? ""; S = await res.json(); await render(); }
  } catch {}
  pollTimer = setTimeout(refresh, S?.status.running ? 1200 : 5000);
}
const toast = (msg) => { const t = $("toast"); t.textContent = msg; t.classList.add("show"); clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove("show"), 4200); };
const busy = async (el, fn) => { if (el) { el.disabled = true; el.setAttribute("aria-busy", "true"); } try { await fn(); } finally { if (el?.isConnected) { el.disabled = false; el.removeAttribute("aria-busy"); } } };
const post = async (url, body, el) => {
  const home = el?.closest('[data-key^="b"]')?.dataset.key;
  await busy(el, async () => {
    try { const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body ?? {}) }); if (!r.ok) toast((await r.json().catch(() => ({}))).error ?? `Request failed (${r.status})`); }
    catch { toast("Couldn't reach Stevify."); }
  });
  await refresh();
  if (home && (!document.activeElement || document.activeElement === document.body)) document.querySelector(`[data-key="${home}"] button, [data-key="t${home.slice(1)}"]`)?.focus({ preventScroll: true });
};
const b64 = (file) => new Promise((ok, bad) => { const r = new FileReader(); r.onload = () => ok(String(r.result).split(",")[1]); r.onerror = bad; r.readAsDataURL(file); });
const search = async (el) => {
  const q = $("q").value.trim();
  if (!q) { results = []; return render(); }
  await busy(el, async () => { try { const r = await (await fetch("/api/search?q=" + encodeURIComponent(q))).json(); results = r.length ? r : null; } catch { toast("Search failed."); } });
  render();
};

const actions = {
  choose: (d, el) => { el.closest(".covers")?.querySelectorAll("figure").forEach((f) => f.classList.toggle("chosen", f.dataset.key === `c${d.cover}`)); return post(`/api/books/${d.book}/choose`, { coverId: Number(d.cover) }, el); },
  reroll: (d, el) => post(`/api/books/${d.book}/reroll`, { hint: $(`hint-${d.book}`)?.value ?? "" }, el),
  "reroll-now": (d, el) => post(`/api/books/${d.book}/reroll`, { hint: $(`hint-${d.book}`)?.value ?? "", now: true }, el),
  "batch-cancel": (d, el) => confirm("Cancel this batch? Unfinished covers are dropped.") && post(`/api/batches/${d.name}/cancel`, {}, el),
  upload: (d) => { uploadFor = Number(d.book); $("cover-input").click(); },
  toggle: (d) => { const id = Number(d.book), add = !open.has(id); add ? open.add(id) : open.delete(id); render(); if (add) document.querySelector(`[data-key="o${id}"]`)?.scrollIntoView({ behavior: reduced.matches ? "auto" : "smooth", block: "nearest" }); },
  search: (_d, el) => search(el),
  "assign-start": (d) => { assigning = d.name; render(); $("q").focus(); $("q").scrollIntoView({ behavior: reduced.matches ? "auto" : "smooth", block: "center" }); },
  "assign-cancel": () => { assigning = null; render(); },
  assign: (d, el) => { const name = assigning; assigning = null; results = []; return post("/api/inbox/assign", { name, ratingKey: d.rk }, el); },
  "pick-refs": () => $("ref-input").click(),
};
const on = (t, ev, fn) => t.addEventListener(ev, fn), refsEl = $("refs");
const uploadRefs = async (fs) => { for (const f of [...fs].filter((x) => x.type.startsWith("image/"))) await post("/api/refs", { data: await b64(f) }); };
on(document, "click", (e) => { const el = e.target.closest("[data-act],[data-post]"); if (el) el.dataset.post ? post(el.dataset.post, el.dataset.body ? JSON.parse(el.dataset.body) : {}, el) : actions[el.dataset.act]?.(el.dataset, el); });
on(document, "keydown", (e) => {
  if (e.key === "/" && !/INPUT|TEXTAREA/.test(document.activeElement?.tagName)) { e.preventDefault(); $("q").focus(); }
  else if (e.key === "Enter" && e.target.id === "q") search();
  else if (e.key === "Enter" && e.target.id?.startsWith("hint-")) actions.reroll({ book: e.target.id.slice(5) });
});
on($("cover-input"), "change", async (e) => { const f = e.target.files[0]; e.target.value = ""; if (f && uploadFor) await post(`/api/books/${uploadFor}/upload`, { data: await b64(f) }); });
on($("ref-input"), "change", async (e) => { const fs = [...e.target.files]; e.target.value = ""; await uploadRefs(fs); });
on(refsEl, "dragover", (e) => { e.preventDefault(); refsEl.classList.add("drop"); });
on(refsEl, "dragleave", (e) => { if (!refsEl.contains(e.relatedTarget)) refsEl.classList.remove("drop"); });
on(refsEl, "drop", async (e) => { e.preventDefault(); refsEl.classList.remove("drop"); await uploadRefs(e.dataTransfer.files); });
on(document, "visibilitychange", () => { if (!document.hidden) refresh(); });
on(window, "resize", () => { if (open.size) render(); });
refresh();
