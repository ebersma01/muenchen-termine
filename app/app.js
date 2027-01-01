"use strict";
// München Termine – Web-App. Daten: data/events.json (vom Sammler erzeugt),
// data/categories.json, data/sources.json. Eigene Kategorien, Quellen und
// Favoriten liegen vorerst im Browser (localStorage).

const DAY = 86400000;
const LS = {
  get(k, d) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} },
};

const state = {
  events: [], generated: null,
  baseCats: [], baseSources: [],
  customCats: LS.get("customCats", []),
  customSources: LS.get("customSources", []),
  disabledSources: LS.get("disabledSources", []),
  cat: LS.get("cat", null),
  favs: LS.get("favs", []),
  range: ["week", "upcoming", "all"].includes(LS.get("range", "week")) ? LS.get("range", "week") : "week",
  day: null, // "JJJJ-MM-TT" eines Tages der Woche, oder null = ganze Woche
  view: "list", // list | map | fav
  q: "",
  status: {},
  limit: 150,
};

const $ = (s) => document.querySelector(s);
const el = (tag, attrs = {}, ...kids) => {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === "style") n.style.cssText = v;
    else if (k.startsWith("on")) n.addEventListener(k.slice(2), v);
    else if (v !== false && v != null) n.setAttribute(k, v === true ? "" : v);
  }
  for (const c of kids.flat()) if (c != null && c !== false) n.append(c);
  return n;
};

// Sanfte Farben je Kategorie: Hintergrund (bg), Schrift (ink) und Mittelton (mid).
const PALETTE = {
  "wirtschaft": { bg: "#DCEEDD", ink: "#2C6A3E", mid: "#6FAF7F" },
  "politik": { bg: "#DDE4F1", ink: "#384C78", mid: "#7E93C2" },
  "wissenschaft": { bg: "#D2ECEC", ink: "#1D666D", mid: "#5FB3B5" },
  "kultur": { bg: "#E9E0F6", ink: "#61429B", mid: "#A98BD6" },
  "china": { bg: "#FBDCD4", ink: "#A93A2B", mid: "#E58A76" },
  "theater": { bg: "#F7DDEA", ink: "#932D64", mid: "#D98AB4" },
  "musik-modern": { bg: "#FDE5CC", ink: "#9A5417", mid: "#EBA968" },
  "musik-klassisch": { bg: "#F2EBCD", ink: "#6F5D12", mid: "#C9B15B" },
  "gruppen": { bg: "#E7E5DE", ink: "#55524A", mid: "#A8A496" },
};
function mixHex(hex, other, t) {
  const p = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
  const a = p(hex), b = p(other);
  return "#" + a.map((v, i) => Math.round(v + (b[i] - v) * t).toString(16).padStart(2, "0")).join("");
}
function colors(c) {
  if (!c) return { bg: "#E7E5DE", ink: "#55524A", mid: "#A8A496" };
  if (PALETTE[c.id]) return PALETTE[c.id];
  const base = /^#[0-9a-f]{6}$/i.test(c.color || "") ? c.color : "#5b6b7f";
  return { bg: mixHex(base, "#ffffff", 0.8), ink: mixHex(base, "#000000", 0.25), mid: mixHex(base, "#ffffff", 0.3) };
}
const catStyle = (c) => { const k = colors(c); return `--c:${k.mid};--cmid:${k.mid};--cbg:${k.bg};--cink:${k.ink}`; };

const allCats = () => [...state.baseCats, ...state.customCats];
const catById = (id) => allCats().find((c) => c.id === id);
const allSources = () => [...state.baseSources, ...state.customSources];

// ---------- Daten laden ----------
async function load(bust) {
  const q = bust ? `?t=${Date.now()}` : "";
  const [ev, cats, src] = await Promise.all([
    fetch(`data/events.json${q}`).then((r) => r.json()),
    fetch(`data/categories.json${q}`).then((r) => r.json()),
    fetch(`data/sources.json${q}`).then((r) => r.json()),
  ]);
  state.events = ev.events.map(prep);
  state.generated = ev.generated;
  state.baseCats = cats;
  state.baseSources = src;
  try {
    const st = await fetch(`data/status.json${q}`).then((r) => r.json());
    state.status = Object.fromEntries((st.sources || []).map((x) => [x.id, x]));
  } catch { state.status = {}; }
}

function prep(e) {
  const start = parseDate(e.start);
  const end = e.end ? parseDate(e.end, true) : (e.allDay ? new Date(start.getTime() + DAY - 1) : new Date(start.getTime() + 2 * 3600000));
  const hay = `${e.title} ${e.description} ${e.venue?.name || ""} ${e.venue?.address || ""}`.toLowerCase();
  return { ...e, _start: start, _end: end, _hay: hay, _long: end - start > 7 * DAY };
}
function parseDate(s, endOfDay) {
  if (s.length === 10) { const d = new Date(s + "T00:00:00"); if (endOfDay) d.setHours(23, 59, 59); return d; }
  return new Date(s);
}

// Genau eine Kategorie pro Termin: eine passende eigene Kategorie (über Stichwörter)
// hat Vorrang, sonst die erste Kategorie aus den Daten.
function catOf(e) {
  for (const c of state.customCats) {
    if ((c.keywords || []).some((k) => k && e._hay.includes(k.toLowerCase()))) return c.id;
  }
  return (e.categories || []).find(catById) || null;
}

// ---------- Filtern ----------
function startOfToday() { const d = new Date(); d.setHours(0, 0, 0, 0); return d; }

const isoDay = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
function weekDays() {
  const t0 = startOfToday();
  return Array.from({ length: 7 }, (_, i) => new Date(t0.getFullYear(), t0.getMonth(), t0.getDate() + i));
}
const onDay = (e, d) => e._start < new Date(d.getTime() + DAY) && e._end >= d;

// opts.ignoreCat: ohne Kategorie-Filter (für die Zahlen auf den Kacheln)
// opts.day: Tag statt state.day (für die Zahlen unter den Tages-Knöpfen)
function filtered(opts = {}) {
  const t0 = startOfToday();
  const t7 = new Date(t0.getTime() + 7 * DAY);
  const q = state.q.trim().toLowerCase();
  const dayIso = opts.day !== undefined ? opts.day : state.day;
  const day = state.view !== "fav" && state.range === "week" && dayIso ? parseDate(dayIso) : null;
  return state.events.filter((e) => {
    if (e._end < t0) return false;
    if (state.disabledSources.includes(e.source)) return false;
    if (!opts.ignoreCat && state.cat && catOf(e) !== state.cat) return false;
    if (q && !q.split(/\s+/).every((w) => e._hay.includes(w))) return false;
    if (state.view === "fav") return state.favs.includes(e.id);
    if (day) return onDay(e, day);
    switch (state.range) {
      case "week": return e._start < t7;
      case "upcoming": return e._start >= t7;
      default: return true;
    }
  }).sort((a, b) => a._start - b._start);
}

// ---------- Darstellung ----------
const fmtDay = new Intl.DateTimeFormat("de-DE", { weekday: "long", day: "numeric", month: "long" });
const fmtShort = new Intl.DateTimeFormat("de-DE", { day: "2-digit", month: "2-digit", year: "numeric" });
const fmtTime = new Intl.DateTimeFormat("de-DE", { hour: "2-digit", minute: "2-digit" });

function when(e) {
  if (e._long || (e.allDay && e.end && e.end !== e.start)) {
    const t0 = startOfToday();
    return e._start < t0 ? `läuft bis ${fmtShort.format(e._end)}` : `${fmtShort.format(e._start)} – ${fmtShort.format(e._end)}`;
  }
  if (e.allDay) return fmtDay.format(e._start) + " (Uhrzeit unklar)";
  let s = `${fmtDay.format(e._start)}, ${fmtTime.format(e._start)}`;
  if (e.end) s += `–${fmtTime.format(e._end)}`;
  return s + " Uhr";
}

const SHORT = { "wirtschaft": "Wirtschaft & Finanzen", "wissenschaft": "Wissenschaft & Technik", "musik-klassisch": "Klassik", "gruppen": "Vereine & Clubs" };
const shortName = (c) => SHORT[c.id] || c.name;

function renderChips() {
  const box = $("#chips");
  if (state.cat && !catById(state.cat)) state.cat = null;
  const pick = (id) => { state.cat = id; LS.set("cat", id); resetAndRender(); };
  const base = filtered({ ignoreCat: true });
  const counts = {};
  for (const e of base) { const id = catOf(e); counts[id] = (counts[id] || 0) + 1; }
  box.replaceChildren(
    el("button", { class: "tile all", "aria-pressed": String(!state.cat), onclick: () => pick(null) },
      el("span", { class: "tn" }, "Alle"), el("span", { class: "tc" }, String(base.length))),
    ...allCats().map((c) => {
      const n = counts[c.id] || 0;
      return el("button", {
        class: `tile${n ? "" : " zero"}`, style: catStyle(c), "aria-pressed": String(state.cat === c.id),
        "aria-label": `${c.name}: ${n} Termine`,
        onclick: () => pick(state.cat === c.id ? null : c.id),
      }, el("span", { class: "tn" }, shortName(c)), el("span", { class: "tc" }, String(n)));
    }));
}

const fmtWd = new Intl.DateTimeFormat("de-DE", { weekday: "short" });
function renderDays() {
  const box = $("#days");
  box.hidden = state.view === "fav" || state.range !== "week";
  if (box.hidden) return;
  const today = isoDay(startOfToday());
  if (state.day && !weekDays().some((d) => isoDay(d) === state.day)) state.day = today;
  box.replaceChildren(...weekDays().map((d) => {
    const iso = isoDay(d);
    const n = filtered({ day: iso }).length;
    const on = state.day === iso;
    return el("button", {
      class: `day-btn${on ? " on" : ""}${n ? "" : " empty"}`, "aria-pressed": String(on),
      "aria-label": `${fmtDay.format(d)}: ${n} Termine`,
      onclick: () => { state.day = on ? null : iso; resetAndRender(); },
    }, el("span", { class: "wd" }, iso === today ? "Heute" : fmtWd.format(d).replace(".", "")),
      el("span", { class: "num" }, String(d.getDate())),
      el("span", { class: "n" }, n ? String(n) : ""));
  }));
}

function listTitle() {
  if (state.view === "fav") return "Meine Favoriten";
  if (state.range === "upcoming") return "Demnächst";
  if (state.range === "all") return "Alle Termine";
  if (state.day) return fmtDay.format(parseDate(state.day));
  return "Ganze Woche";
}

function card(e) {
  const cs = [catById(catOf(e))].filter(Boolean);
  const fav = state.favs.includes(e.id);
  let place = [e.venue?.name, e.venue?.address].filter(Boolean).join(", ");
  let desc = e.description;
  // Steht die Adresse nur in der Beschreibung, zeigen wir sie als Ort an.
  if (!place && desc && /(str\.|straße|strasse|platz|weg|allee|ring|gasse)\s*\d+/i.test(desc) && desc.length < 160) {
    place = desc; desc = "";
  }
  const info = [e.cost && e.cost !== "unklar" ? `Kosten: ${e.cost}` : "Kosten: unklar",
    e.access && e.access !== "unklar" ? `Zugang: ${e.access}` : null, e.online ? "auch online" : null].filter(Boolean).join(" · ");
  return el("article", { class: "card", style: cs[0] ? catStyle(cs[0]) : "" },
    cs[0] ? el("div", { class: "cat" }, cs[0].name) : null,
    el("h3", {}, e.title),
    el("div", { class: "meta" },
      el("div", {}, when(e)),
      el("div", {}, place || "Ort unklar", e.region && e.region !== "München" ? ` (${e.region})` : ""),
      el("div", {}, info)),
    desc ? el("p", { class: "desc", onclick: (ev) => ev.currentTarget.classList.toggle("open") }, desc) : null,
    el("div", { class: "actions" },
      el("button", { class: `fav${fav ? " on" : ""}`, onclick: () => toggleFav(e.id), "aria-pressed": String(fav) }, fav ? "★ Gemerkt" : "☆ Merken"),
      el("button", { onclick: () => downloadIcs(e) }, "＋ Kalender"),
      e.venue?.lat ? el("button", { onclick: () => showOnMap(e) }, "Karte") : null,
      e.url ? el("a", { href: e.url, target: "_blank", rel: "noopener" }, "Website ↗") : null));
}

function resetAndRender() { state.limit = 150; render(); }
function render() {
  renderDays();
  renderChips();
  const list = filtered();
  $("#count").textContent = `${list.length} Termin${list.length === 1 ? "" : "e"}`;
  $("#listTitle").textContent = listTitle();
  $("#eyebrow").textContent = state.view === "fav" ? "Gemerkt" : { week: "Diese Woche", upcoming: "Demnächst", all: "Alle Termine" }[state.range];
  document.querySelectorAll(".range").forEach((b) => b.classList.toggle("active", b.dataset.range === state.range));
  document.querySelector(".ranges").hidden = state.view === "fav";
  document.querySelectorAll(".tabbtn[data-tab]").forEach((b) => b.classList.toggle("active", b.dataset.tab === state.view));
  const box = $("#listView");
  if (!list.length) {
    box.replaceChildren(el("p", { class: "empty" }, state.view === "fav" ? "Noch keine Favoriten. Tippe bei einem Termin auf „Merken“." : "Keine Termine für diese Auswahl."));
  } else {
    const t0 = startOfToday();
    const shown = list.slice(0, state.limit);
    const single = shown.filter((e) => !e._long);
    const ongoing = shown.filter((e) => e._long);
    const out = [];
    let last = "";
    for (const e of single) {
      const d = e._start < t0 ? t0 : e._start;
      const key = fmtDay.format(d);
      if (key !== last && !(state.day && state.range === "week" && state.view !== "fav")) out.push(el("h2", { class: "day" }, key));
      last = key;
      out.push(card(e));
    }
    if (ongoing.length) {
      out.push(el("h2", { class: "day" }, "Ausstellungen und längere Termine"));
      ongoing.forEach((e) => out.push(card(e)));
    }
    if (list.length > shown.length) {
      out.push(el("button", { class: "more", onclick: () => { state.limit += 150; render(); } },
        `Weitere ${Math.min(150, list.length - shown.length)} von ${list.length - shown.length} anzeigen`));
    }
    box.replaceChildren(...out);
  }
  if (state.view === "map") renderMap(list);
  $("#stamp").textContent = state.generated ? `Stand der Daten: ${new Date(state.generated).toLocaleString("de-DE")}` : "";
}

// ---------- Favoriten ----------
function toggleFav(id) {
  state.favs = state.favs.includes(id) ? state.favs.filter((x) => x !== id) : [...state.favs, id];
  LS.set("favs", state.favs); render();
}

// ---------- Kalender (.ics) ----------
function icsDate(d, allDay) {
  const p = (n) => String(n).padStart(2, "0");
  if (allDay) return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}`;
  return d.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
}
function icsEsc(s) { return String(s || "").replace(/[\\,;]/g, (m) => "\\" + m).replace(/\n/g, "\\n"); }
function downloadIcs(e) {
  const allDay = e.allDay || e._long;
  const endExcl = allDay ? new Date(e._end.getFullYear(), e._end.getMonth(), e._end.getDate() + 1) : e._end;
  const lines = [
    "BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Muenchen Termine//DE", "BEGIN:VEVENT",
    `UID:${e.id}@muenchen-termine`, `DTSTAMP:${icsDate(new Date())}`,
    allDay ? `DTSTART;VALUE=DATE:${icsDate(e._start, true)}` : `DTSTART:${icsDate(e._start)}`,
    allDay ? `DTEND;VALUE=DATE:${icsDate(endExcl, true)}` : `DTEND:${icsDate(endExcl)}`,
    `SUMMARY:${icsEsc(e.title)}`,
    `LOCATION:${icsEsc([e.venue?.name, e.venue?.address].filter(Boolean).join(", "))}`,
    `DESCRIPTION:${icsEsc([e.description, e.url].filter(Boolean).join("\n"))}`,
    e.url ? `URL:${e.url}` : null, "END:VEVENT", "END:VCALENDAR",
  ].filter(Boolean);
  const blob = new Blob([lines.join("\r\n")], { type: "text/calendar;charset=utf-8" });
  const a = el("a", { href: URL.createObjectURL(blob), download: `${e.id}.ics` });
  document.body.append(a); a.click(); a.remove();
}

// ---------- Karte ----------
let map, layer;
function ensureMap() {
  if (map || typeof L === "undefined") return !!map;
  map = L.map("map").setView([48.137, 11.575], 12);
  L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
    maxZoom: 19, attribution: "© OpenStreetMap-Mitwirkende",
  }).addTo(map);
  layer = L.layerGroup().addTo(map);
  return true;
}
function renderMap(list) {
  if (!ensureMap()) return;
  layer.clearLayers();
  const pts = [];
  for (const e of list) {
    if (!e.venue?.lat) continue;
    const c = colors(catById(catOf(e))).ink;
    const m = L.circleMarker([e.venue.lat, e.venue.lng], { radius: 8, color: "#fff", weight: 2, fillColor: c, fillOpacity: .9 });
    const pop = el("div", {}, el("strong", {}, e.title), el("br"), when(e), el("br"), e.venue.name);
    m.bindPopup(pop); m.addTo(layer); m._eid = e.id; pts.push([e.venue.lat, e.venue.lng]);
  }
  setTimeout(() => { map.invalidateSize(); if (pts.length) map.fitBounds(pts, { padding: [30, 30], maxZoom: 14 }); }, 50);
}
function setView(v) {
  state.view = v;
  $("#listView").hidden = v === "map";
  $("#mapView").hidden = v !== "map";
  render();
}
function showOnMap(e) {
  setView("map");
  setTimeout(() => {
    map.setView([e.venue.lat, e.venue.lng], 15);
    layer.eachLayer((m) => { if (m._eid === e.id) m.openPopup(); });
  }, 120);
}

// ---------- Einstellungen: Kategorien und Quellen ----------
function slug(s) { return s.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "x"; }

function srcStatus(s) {
  const st = state.status[s.id];
  if (!s.builtin) return el("div", { class: "muted small" }, "wird beim nächsten Lauf geprüft");
  if (s.fetch === false) return el("div", { class: "muted small" }, "wird nicht automatisch gelesen");
  if (!st) return null;
  if (!st.ok && /keine kommenden Termine/.test(st.error || "")) return el("div", { class: "muted small" }, "derzeit keine Termine angekündigt");
  if (!st.ok) return el("div", { class: "small warn" }, "⚠︎ zuletzt nicht lesbar");
  return el("div", { class: "muted small" }, `${st.events} Termine`);
}

function renderSettings() {
  $("#catList").replaceChildren(...allCats().map((c) => el("li", { style: catStyle(c) },
    el("span", { class: "dot" }), el("span", { class: "grow" }, c.name, c.keywords?.length && !c.builtin ? el("span", { class: "muted small" }, ` · ${c.keywords.join(", ")}`) : ""),
    c.builtin ? el("span", { class: "muted small" }, "Standard") : el("button", { onclick: () => {
      state.customCats = state.customCats.filter((x) => x.id !== c.id); LS.set("customCats", state.customCats); renderSettings(); render();
    } }, "Entfernen"))));
  $("#srcCat").replaceChildren(...allCats().map((c) => el("option", { value: c.id }, c.name)));
  $("#srcList").replaceChildren(...allSources().map((s) => {
    const off = state.disabledSources.includes(s.id);
    return el("li", {},
      el("span", { class: "grow" }, el("a", { href: s.url, target: "_blank", rel: "noopener" }, s.name),
        el("span", { class: "muted small" }, ` · ${s.categories.map((id) => catById(id)?.name || id).join(", ")}${s.builtin ? "" : " · eigene"}`),
        srcStatus(s)),
      s.builtin
        ? el("button", { onclick: () => {
            state.disabledSources = off ? state.disabledSources.filter((x) => x !== s.id) : [...state.disabledSources, s.id];
            LS.set("disabledSources", state.disabledSources); renderSettings(); render();
          } }, off ? "Einschalten" : "Ausschalten")
        : el("button", { onclick: () => {
            state.customSources = state.customSources.filter((x) => x.id !== s.id); LS.set("customSources", state.customSources); renderSettings();
          } }, "Entfernen"));
  }));
}

$("#catForm").addEventListener("submit", (ev) => {
  ev.preventDefault();
  const f = new FormData(ev.target);
  const name = f.get("name").trim();
  if (!name) return;
  let id = "c-" + slug(name);
  while (catById(id)) id += "-2";
  state.customCats.push({ id, name, color: f.get("color"), keywords: f.get("keywords").split(",").map((s) => s.trim()).filter(Boolean), builtin: false });
  LS.set("customCats", state.customCats);
  ev.target.reset(); renderSettings(); render();
});
$("#srcForm").addEventListener("submit", (ev) => {
  ev.preventDefault();
  const f = new FormData(ev.target);
  state.customSources.push({ id: "s-" + slug(f.get("name")) + "-" + Date.now().toString(36), name: f.get("name").trim(), url: f.get("url").trim(), categories: [f.get("category")], region: "München", active: true, builtin: false });
  LS.set("customSources", state.customSources);
  ev.target.reset(); renderSettings();
});

// ---------- Bedienung ----------
document.querySelectorAll(".range").forEach((b) => b.addEventListener("click", () => {
  state.range = b.dataset.range; LS.set("range", state.range);
  if (state.range === "week") state.day = isoDay(startOfToday());
  resetAndRender();
}));
document.querySelectorAll(".tabbtn[data-tab]").forEach((b) => b.addEventListener("click", () => { setView(b.dataset.tab); window.scrollTo(0, 0); }));
$("#search").addEventListener("input", (e) => { state.q = e.target.value; resetAndRender(); });
$("#settingsBtn").addEventListener("click", () => { renderSettings(); $("#settings").showModal(); });
$("#refreshBtn").addEventListener("click", async () => {
  const b = $("#refreshBtn"); b.disabled = true; b.style.opacity = ".4";
  try { await load(true); render(); } catch (err) { alert("Neu laden fehlgeschlagen: " + err.message); }
  b.disabled = false; b.style.opacity = "";
});

state.day = isoDay(startOfToday());
load().then(render).catch((err) => {
  $("#listView").replaceChildren(el("p", { class: "empty" }, "Termine konnten nicht geladen werden. " + err.message));
});

if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => {});
