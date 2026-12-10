import {
  ABUSE,
  COPY,
  CORNERS,
  CRISIS,
  DRAW_COLORS,
  DRAW_WIDTHS,
  GROUNDS,
  INKS,
  LANGS,
  MOODS,
  MOOD_SHEET,
  PATTERNS,
  PRIVACY,
  SHEETS,
  VIOLENCE,
  WHISPER,
  sheetById,
} from "./data.js";
import { sb } from "./supabase.js";

const DAY = 24 * 60 * 60 * 1000;
const COOL = 10 * 60 * 1000;
const app = document.getElementById("app");

const store = {
  get(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      return raw == null ? fallback : JSON.parse(raw);
    } catch {
      return fallback;
    }
  },
  set(key, value) {
    localStorage.setItem(key, JSON.stringify(value));
  },
};

function deviceId() {
  let id = store.get("nook.device", "");
  if (!id) {
    id = uid(16);
    store.set("nook.device", id);
  }
  return id;
}

function uid(n = 12) {
  const alphabet = "abcdefghijklmnopqrstuvwxyz0123456789";
  let out = "";
  for (let i = 0; i < n; i += 1) out += alphabet[Math.floor(Math.random() * alphabet.length)];
  return out;
}

function paperCode() {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let out = "";
  for (let i = 0; i < 8; i += 1) {
    if (i === 4) out += "-";
    out += alphabet[Math.floor(Math.random() * alphabet.length)];
  }
  return out;
}

function pick(list) {
  return list[Math.floor(Math.random() * list.length)];
}

function whisperFor(lang) {
  const n = Math.floor(Math.random() * 88) + 11;
  if (lang === "zh") return `${pick(WHISPER.zhA)}-${n}-${pick(WHISPER.zhB)}-${pick(WHISPER.zhC)}`;
  return `${pick(WHISPER.enA)}-${n}-${pick(WHISPER.enB)}-${pick(WHISPER.enC)}`;
}

function norm(value) {
  return String(value || "").toLowerCase().replace(/\s+/g, "");
}

function containsAny(text, words) {
  const hay = String(text || "").toLowerCase();
  return words.find((word) => hay.includes(word.toLowerCase())) || null;
}

function privacyHit(text) {
  const word = containsAny(text, PRIVACY);
  if (word) return word;
  if (/\d{7,}/.test(String(text || ""))) return "digits";
  return null;
}

const savedLang = store.get("nook.lang", null);
const state = {
  lang: savedLang === "en" || savedLang === "zh" ? savedLang : "zh",
  overlay: null,
  mood: "blank",
  mode: "type",
  text: "",
  sheetId: "free-blank",
  lockId: "lock-basic",
  paperTab: "mood",
  doorOn: false,
  doorQ: "",
  doorA: "",
  custom: { bg: GROUNDS[0], ink: INKS[0], pattern: "lines", torn: false, name: "", code: "" },
  drawing: { strokes: [], color: DRAW_COLORS[0], width: 4, eraser: false },
  error: "",
  violence: false,
  toast: "",
  whisper: "",
  whisperSaved: false,
  seekingLine: 0,
  letterId: null,
  opened: false,
  gateAnswer: "",
  gateMsg: "",
  echoText: "",
  echoSheet: "free-cannon",
  echoDoor: false,
  echoQ: "",
  echoA: "",
  listenCode: "",
  listenLetter: null,
  listenStatus: null,
  openedEchoes: {},
  bubble: null,
  dbNote: "",
};

let remote = false;
let letterCache = [];
let paperCache = [];
const knownIds = new Set();
const knownEchoes = new Set();

let seekTimer = null;
let toastTimer = null;
let bubbleTimer = null;
let drawingStroke = null;

function t() {
  return COPY[state.lang];
}

function letters() {
  return letterCache;
}
function splitSecrets(letter) {
  const payload = JSON.parse(JSON.stringify(letter));
  let lockAnswer = null;
  if (payload.lock) {
    lockAnswer = payload.lock.answer || null;
    delete payload.lock.answer;
  }
  const echoSecrets = [];
  (payload.echoes || []).forEach((echo) => {
    if (echo.lock && echo.lock.answer) {
      echoSecrets.push({ echo_id: echo.id, letter_id: letter.id, answer: echo.lock.answer });
      delete echo.lock.answer;
    }
  });
  return { payload, lockAnswer, echoSecrets };
}
async function saveLetters(list, changedId) {
  letterCache = list;
  if (!remote) {
    store.set("nook.letters", list);
    return;
  }
  const letter = list.find((item) => item.id === changedId);
  if (!letter) return;
  const { payload, lockAnswer, echoSecrets } = splitSecrets(letter);
  const row = {
    id: letter.id,
    whisper: letter.whisper,
    sunk: Boolean(letter.sunk),
    created_at: new Date(letter.createdAt).toISOString(),
    payload,
  };
  if (!knownIds.has(letter.id)) {
    await sb("letters", {
      method: "POST",
      headers: { Prefer: "return=minimal" },
      body: { ...row, lock_answer: lockAnswer },
    });
    knownIds.add(letter.id);
  } else {
    await sb(`letters?id=eq.${encodeURIComponent(letter.id)}`, {
      method: "PATCH",
      headers: { Prefer: "return=minimal" },
      body: { sunk: row.sunk, payload },
    });
  }
  for (const secret of echoSecrets) {
    if (knownEchoes.has(secret.echo_id)) continue;
    await sb("echo_secrets", {
      method: "POST",
      headers: { Prefer: "return=minimal" },
      body: secret,
    });
    knownEchoes.add(secret.echo_id);
  }
}
function customPapers() {
  return paperCache;
}
async function savePapers(list) {
  paperCache = list;
  if (!remote) {
    store.set("nook.papers", list);
    return;
  }
  const paper = list[list.length - 1];
  if (!paper) return;
  await sb("papers", {
    method: "POST",
    headers: { Prefer: "return=minimal" },
    body: { id: paper.id, code: paper.code, payload: paper },
  });
}
function rememberPaper(paper) {
  COPY.zh.sheet[paper.id] = { name: paper.name, desc: paper.code };
  COPY.en.sheet[paper.id] = { name: paper.name, desc: paper.code };
}
function owned() {
  return store.get("nook.tokens", []);
}
function own(id) {
  const list = owned();
  if (!list.includes(id)) {
    list.push(id);
    store.set("nook.tokens", list);
  }
}
function seen() {
  return store.get("nook.seen", []);
}
function markSeen(id) {
  const list = seen();
  if (!list.includes(id)) {
    list.push(id);
    store.set("nook.seen", list.slice(-80));
  }
}
function locks() {
  return store.get("nook.locks", {});
}
function saveLocks(map) {
  store.set("nook.locks", map);
}

function sheetOf(id) {
  return sheetById(id, customPapers());
}

function cornerName(letter) {
  const corner = CORNERS[letter.cornerIdx % CORNERS.length];
  const lang = LANGS[letter.langIdx % LANGS.length];
  return corner[lang];
}

function canEcho(letter) {
  const me = deviceId();
  return !letter.echoes.some((echo) => echo.deviceHash === me && Date.now() - echo.createdAt < DAY);
}

function showToast(message) {
  state.toast = message;
  render();
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    state.toast = "";
    const node = document.querySelector(".toast");
    if (node) node.remove();
  }, 3200);
}

function goRoom() {
  clearInterval(seekTimer);
  state.overlay = null;
  state.error = "";
  state.violence = false;
  state.opened = false;
  state.gateMsg = "";
  render();
}

function openWrite() {
  state.overlay = "write";
  state.error = "";
  render();
}

function render() {
  const copy = t();
  const other = state.lang === "zh" ? "Nook" : "信吧";
  app.innerHTML = `
    <div class="room-shell ${state.overlay ? "has-panel" : ""}">
      ${roomHTML(copy)}
      <button class="wood-sign lang-btn" data-act="lang" type="button">${state.lang === "zh" ? "EN" : "中文"}</button>
      <div class="brand">
        <h1 class="font-display">${escapeHTML(copy.brand.name)}</h1>
        <p class="latin">${escapeHTML(other)}</p>
        <p class="tagline">${escapeHTML(copy.brand.tagline)}</p>
      </div>
      ${state.overlay ? "" : dockHTML(copy)}
      ${panelHTML(copy)}
    </div>
    ${state.toast || state.dbNote ? `<div class="toast">${escapeHTML(state.toast || state.dbNote)}</div>` : ""}
  `;
  bindCanvas();
  document.documentElement.lang = state.lang === "zh" ? "zh-CN" : "en";
  document.title = state.lang === "zh" ? "信吧 Nook - 匿名丢信与回音" : "Nook - anonymous letters and echoes";
}

function roomHTML(copy) {
  const stars = Array.from({ length: 22 }, (_, i) => {
    const left = 8 + ((i * 37) % 84);
    const top = 8 + ((i * 19) % 48);
    const delay = (i % 7) * 0.45;
    return `<span class="star" style="left:${left}%;top:${top}%;animation-delay:${delay}s"></span>`;
  }).join("");
  const dust = Array.from({ length: 14 }, (_, i) => {
    const left = (i * 7.1) % 96;
    const top = 8 + ((i * 13) % 70);
    const dur = 9 + (i % 6);
    return `<span class="dust" style="left:${left}%;top:${top}%;animation-duration:${dur}s;animation-delay:${i * 0.6}s"></span>`;
  }).join("");
  const owlLine = state.bubble && state.bubble.who === "owl" ? `<span class="bubble">${escapeHTML(state.bubble.text)}</span>` : "";
  const frogLine = state.bubble && state.bubble.who === "frog" ? `<span class="bubble">${escapeHTML(state.bubble.text)}</span>` : "";
  return `
    <div class="room-layer">
      <div class="window">
        ${stars}
        <div class="moon"></div>
        <svg class="trees" viewBox="0 0 300 160" preserveAspectRatio="none" aria-hidden="true">
          <path d="M46 160 V78" stroke="#142033" stroke-width="4"/>
          <ellipse cx="46" cy="70" rx="38" ry="28" fill="#1a2c44"/>
          <path d="M168 160 V86" stroke="#142033" stroke-width="4"/>
          <ellipse cx="168" cy="78" rx="46" ry="30" fill="#16263c"/>
          <path d="M250 160 V96" stroke="#101828" stroke-width="3"/>
          <ellipse cx="250" cy="92" rx="28" ry="18" fill="#13243a"/>
        </svg>
      </div>
      <div class="sill"></div>
      <div class="floor">
        ${[6, 24, 42, 60, 78, 96].map((x) => `<i style="left:${x}%"></i>`).join("")}
      </div>
      <button class="desk" type="button" data-act="write" aria-label="${escapeHTML(copy.room.deskTip)}">
        <div class="desk-body"></div>
        <div class="desk-top"></div>
        <div class="lamp-stem"></div>
        <div class="lamp-shade"></div>
        <div class="lamp-halo"></div>
        <div class="envelope"><span>✉️</span></div>
        <span class="desk-tip">${escapeHTML(copy.room.deskTip)}</span>
      </button>
      <button class="owl-perch" type="button" data-act="owl" aria-label="${escapeHTML(copy.room.owlName)}">
        ${owlLine}
        ${owlSVG()}
        <span class="creature-name">${escapeHTML(copy.room.owlName)}</span>
      </button>
      <button class="frog" type="button" data-act="frog" aria-label="${escapeHTML(copy.room.frogName)}">
        ${frogLine}
        ${frogSVG()}
        <span class="creature-name">${escapeHTML(copy.room.frogName)}</span>
      </button>
      <div class="rug"></div>
      ${dust}
    </div>
  `;
}

function owlSVG() {
  return `<svg viewBox="0 0 96 96" aria-hidden="true">
    <ellipse cx="48" cy="86" rx="26" ry="5" fill="#000" opacity="0.25"/>
    <path d="M18 58 Q8 40 22 34 Q28 48 30 62 Z" fill="#6d5438"/>
    <path d="M78 54 Q92 28 70 30 Q66 46 64 60 Z" fill="#7a5c3a"/>
    <ellipse cx="48" cy="58" rx="28" ry="24" fill="#8a6a45"/>
    <ellipse cx="48" cy="64" rx="16" ry="14" fill="#c9b18a"/>
    <path d="M30 28 Q34 10 42 22" fill="#5c4630"/>
    <path d="M66 26 Q62 8 54 20" fill="#5c4630"/>
    <circle cx="38" cy="50" r="8" fill="#f3ead8"/>
    <circle cx="58" cy="50" r="8" fill="#f3ead8"/>
    <circle cx="39" cy="51" r="3.2" fill="#1c140c"/>
    <circle cx="59" cy="51" r="3.2" fill="#1c140c"/>
    <path d="M45 58 L48 63 L51 58 Z" fill="#c47a32"/>
    <path d="M40 70 Q48 76 56 70" stroke="#6a4a2c" fill="none" stroke-width="1.4"/>
  </svg>`;
}

function frogSVG() {
  return `<svg viewBox="0 0 80 66" aria-hidden="true">
    <ellipse cx="40" cy="60" rx="22" ry="4" fill="#000" opacity="0.2"/>
    <ellipse cx="40" cy="42" rx="22" ry="16" fill="#6f8a52"/>
    <ellipse cx="40" cy="44" rx="12" ry="9" fill="#d7e2b4"/>
    <circle cx="24" cy="24" r="10" fill="#7f9a5c"/>
    <circle cx="56" cy="24" r="10" fill="#7f9a5c"/>
    <circle cx="24" cy="24" r="5" fill="#f4f1e4"/>
    <circle cx="56" cy="24" r="5" fill="#f4f1e4"/>
    <circle cx="25" cy="25" r="2.2" fill="#1d2414"/>
    <circle cx="57" cy="25" r="2.2" fill="#1d2414"/>
    <path d="M32 46 Q40 52 48 46" stroke="#3e522c" fill="none" stroke-width="1.4"/>
    <circle cx="32" cy="40" r="1.4" fill="#56703c"/>
    <circle cx="48" cy="38" r="1.4" fill="#56703c"/>
    <path d="M16 50 Q8 58 18 58" stroke="#5d7744" fill="none" stroke-width="3" stroke-linecap="round"/>
    <path d="M64 50 Q72 58 62 58" stroke="#5d7744" fill="none" stroke-width="3" stroke-linecap="round"/>
  </svg>`;
}

function dockHTML(copy) {
  return `<nav class="dock">
    <button class="wood-sign" type="button" data-act="write">${escapeHTML(copy.nav.write)}</button>
    <button class="wood-sign" type="button" data-act="pick">${escapeHTML(copy.nav.pick)}</button>
    <button class="wood-sign" type="button" data-act="listen">${escapeHTML(copy.nav.listen)}</button>
    <button class="wood-sign" type="button" data-act="rules">${escapeHTML(copy.nav.rules)}</button>
  </nav>`;
}

function panelHTML(copy) {
  if (!state.overlay) return "";
  const inner = {
    write: writeHTML,
    confirm: confirmHTML,
    delivered: deliveredHTML,
    seeking: seekingHTML,
    empty: emptyHTML,
    reading: readingHTML,
    echoing: echoingHTML,
    echoed: echoedHTML,
    listen: listenHTML,
    heard: heardHTML,
    rules: rulesHTML,
  }[state.overlay];
  const wide = state.overlay === "rules" ? " wide" : "";
  return `<div class="panel-wrap"><div class="panel${wide}">${inner(copy)}</div></div>`;
}

function head(title, backLabel) {
  return `<div class="panel-head"><h2>${escapeHTML(title)}</h2><button class="ghost" type="button" data-act="room">${escapeHTML(backLabel)}</button></div>`;
}

function writeHTML(copy) {
  const sheet = sheetOf(state.sheetId);
  const crisis = containsAny(state.text, CRISIS);
  return `
    ${head(copy.write.title, copy.common.back)}
    <p class="muted">${escapeHTML(copy.write.sub)}</p>
    <div class="chips">
      ${MOODS.map((mood) => `<button type="button" class="chip ${state.mood === mood ? "on" : ""}" data-act="mood" data-mood="${mood}" title="${escapeHTML(copy.moodHint[mood])}">${escapeHTML(copy.mood[mood])}</button>`).join("")}
    </div>
    <div class="seg">
      <button type="button" class="${state.mode === "type" ? "on" : ""}" data-act="mode" data-mode="type">${escapeHTML(copy.common.type)}</button>
      <button type="button" class="${state.mode === "draw" ? "on" : ""}" data-act="mode" data-mode="draw">${escapeHTML(copy.common.draw)}</button>
    </div>
    ${state.mode === "draw" ? drawTools(copy) : ""}
    ${state.mode === "type" ? `<textarea class="nook-input" data-field="text" maxlength="800" placeholder="${escapeHTML(copy.write.placeholder)}">${escapeHTML(state.text)}</textarea>` : `<p class="muted">${escapeHTML(copy.draw.note)}</p>`}
    ${crisis ? `<div class="crisis">${copy.crisis.map((line) => `<div>${escapeHTML(line)}</div>`).join("")}</div>` : ""}
    ${state.violence ? `<p class="warn">${escapeHTML(copy.write.violenceWarn)}</p>` : ""}
    ${state.error ? `<p class="err">${escapeHTML(state.error)}</p>` : ""}
    <p class="kicker">${escapeHTML(copy.write.previewLabel)}</p>
    ${sheetHTML(sheet, state.text, state.drawing, state.doorOn)}
    <p class="kicker" style="margin-top:14px">${escapeHTML(copy.write.paperLabel)}</p>
    ${paperPicker(copy, false)}
    <div class="door-box" style="margin:14px 0">
      <label><span>${escapeHTML(copy.lock.toggle)}</span><input type="checkbox" data-act="door" ${state.doorOn ? "checked" : ""}></label>
      ${state.doorOn ? `<div class="stack">
        <input class="nook-input" data-field="doorQ" placeholder="${escapeHTML(copy.lock.questionPh.replace("{{who}}", copy.lock.whoPick))}" value="${escapeHTML(state.doorQ)}">
        <input class="nook-input" data-field="doorA" placeholder="${escapeHTML(copy.lock.answerPh)}" value="${escapeHTML(state.doorA)}">
        <p class="muted">${escapeHTML(copy.lock.privacyNote)}</p>
      </div>` : ""}
    </div>
    ${state.mood === "cannon" || sheet.mood === "cannon" ? `<p class="muted">${escapeHTML(copy.write.cannonNote)}</p>` : ""}
    <button class="btn-lamp" type="button" data-act="throw" style="margin-top:12px">${escapeHTML(copy.write.throwBtn)}</button>
  `;
}

function drawTools(copy) {
  return `
    <div class="color-row">
      ${DRAW_COLORS.map((color) => `<button type="button" class="swatch-dot ${!state.drawing.eraser && state.drawing.color === color ? "on" : ""}" data-act="ink" data-color="${color}" style="background:${color}" aria-label="${color}"></button>`).join("")}
      <span style="width:8px"></span>
      ${DRAW_WIDTHS.map((item) => `<button type="button" class="mini ${!state.drawing.eraser && state.drawing.width === item.w ? "on" : ""}" data-act="width" data-width="${item.w}">${escapeHTML(copy.draw[item.id])}</button>`).join("")}
      <button type="button" class="mini ${state.drawing.eraser ? "on" : ""}" data-act="eraser">${escapeHTML(copy.draw.eraser)}</button>
      <button type="button" class="mini" data-act="undo">${escapeHTML(copy.draw.undo)}</button>
      <button type="button" class="mini" data-act="clear-draw">${escapeHTML(copy.draw.clear)}</button>
    </div>
    <canvas id="draw" class="draw-pad"></canvas>
  `;
}

function paperPicker(copy, echoOnly) {
  const tabs = echoOnly
    ? ""
    : `<div class="seg">
        ${["mood", "paid", "lock", "custom"].map((tab) => `<button type="button" class="${state.paperTab === tab ? "on" : ""}" data-act="tab" data-tab="${tab}">${escapeHTML(copy.picker["tab" + tab[0].toUpperCase() + tab.slice(1)])}</button>`).join("")}
      </div>`;
  if (echoOnly || state.paperTab === "mood") {
    const list = SHEETS.filter((sheet) => sheet.kind === "free");
    return `${tabs}${echoOnly ? `<p class="muted">${escapeHTML(copy.echo.paperLabel)}</p>` : ""}${swatchGrid(copy, list, echoOnly ? state.echoSheet : state.sheetId, echoOnly ? "echo-sheet" : "sheet")}`;
  }
  if (state.paperTab === "paid") {
    const list = SHEETS.filter((sheet) => sheet.kind === "paid");
    return `${tabs}<p class="muted">${escapeHTML(copy.picker.paidNote)}</p>${swatchGrid(copy, list, state.sheetId, "sheet")}`;
  }
  if (state.paperTab === "lock") {
    const list = SHEETS.filter((sheet) => sheet.kind === "lock");
    return `${tabs}<p class="muted">${escapeHTML(copy.picker.lockNote)}</p>${swatchGrid(copy, list, state.lockId, "lock")}`;
  }
  return `${tabs}${customHTML(copy)}`;
}

function swatchGrid(copy, list, activeId, act) {
  const have = owned();
  return `<div class="swatches">${list.map((sheet) => {
    const meta = copy.sheet[sheet.id] || { name: sheet.name || sheet.id, desc: "" };
    const locked = sheet.price > 0 && !have.includes(sheet.id);
    const desc = locked ? `¥${sheet.price} ${copy.common.buy}` : meta.desc;
    return `<button type="button" class="sheet-swatch ${activeId === sheet.id ? "on" : ""}" data-act="${act}" data-id="${sheet.id}" style="background:${sheet.bg};color:${sheet.ink}"><strong>${escapeHTML(meta.name)}</strong><span>${escapeHTML(desc)}</span></button>`;
  }).join("")}</div>`;
}

function customHTML(copy) {
  const custom = state.custom;
  return `
    <div class="custom-box">
      <p class="muted">${escapeHTML(copy.picker.customIntro)}</p>
      <div class="color-row"><em>${escapeHTML(copy.picker.bgLabel)}</em>
        ${GROUNDS.map((color) => `<button type="button" class="swatch-dot ${custom.bg === color ? "on" : ""}" style="background:${color}" data-act="ground" data-color="${color}"></button>`).join("")}
      </div>
      <div class="color-row"><em>${escapeHTML(copy.picker.inkLabel)}</em>
        ${INKS.map((color) => `<button type="button" class="swatch-dot ${custom.ink === color ? "on" : ""}" style="background:${color}" data-act="paper-ink" data-color="${color}"></button>`).join("")}
      </div>
      <div class="chips"><em style="font-size:11px;opacity:.55;align-self:center">${escapeHTML(copy.picker.patternLabel)}</em>
        ${PATTERNS.map((pattern) => `<button type="button" class="chip ${custom.pattern === pattern ? "on" : ""}" data-act="pattern" data-pattern="${pattern}">${escapeHTML(copy.picker.patterns[pattern])}</button>`).join("")}
      </div>
      <label class="checkline"><input type="checkbox" data-act="torn" ${custom.torn ? "checked" : ""}> ${escapeHTML(copy.picker.edgeLabel)}</label>
      <div class="row" style="margin-top:8px">
        <input class="nook-input" data-field="paperName" maxlength="10" placeholder="${escapeHTML(copy.picker.namePh)}" value="${escapeHTML(custom.name)}">
        <button class="btn-lamp inline" type="button" data-act="create-paper">${escapeHTML(copy.common.create)}</button>
      </div>
      <div class="row" style="margin-top:8px">
        <input class="nook-input" data-field="paperCode" placeholder="${escapeHTML(copy.picker.redeemPh)}" value="${escapeHTML(custom.code)}">
        <button class="ghost-btn" type="button" data-act="redeem" style="flex:none">${escapeHTML(copy.common.redeem)}</button>
      </div>
    </div>
  `;
}

function patternLayer(sheet) {
  const accent = sheet.accent || "#999";
  const pattern = sheet.pattern || "none";
  if (pattern === "lines") return `<div class="pattern" style="opacity:.28;background-image:repeating-linear-gradient(transparent 0 26px, ${accent} 26px 27px)"></div>`;
  if (pattern === "grid") return `<div class="pattern" style="opacity:.3;background-image:repeating-linear-gradient(transparent 0 24px, ${accent} 24px 25px), repeating-linear-gradient(90deg, transparent 0 24px, ${accent} 24px 25px)"></div>`;
  if (pattern === "dots") return `<div class="pattern" style="opacity:.4;background-image:radial-gradient(${accent} 1px, transparent 1.2px);background-size:14px 14px"></div>`;
  if (pattern === "diagonal") return `<div class="pattern" style="opacity:.22;background-image:repeating-linear-gradient(112deg, transparent 0 9px, ${accent} 9px 10px)"></div>`;
  if (pattern === "ripple") return `<svg class="pattern" viewBox="0 0 200 260" preserveAspectRatio="none" style="opacity:.4">${[40, 80, 120, 160, 200, 240].map((y) => `<path d="M -10 ${y} Q 50 ${y - 12} 100 ${y} T 210 ${y}" stroke="${accent}" stroke-width="1.2" fill="none"/>`).join("")}</svg>`;
  if (pattern === "crack") return `<svg class="pattern" viewBox="0 0 200 260" preserveAspectRatio="none" style="opacity:.45"><path d="M0 60 L60 72 L90 58 L150 80 L200 66" stroke="${accent}" fill="none"/><path d="M0 170 L40 158 L110 178 L160 160 L200 172" stroke="${accent}" fill="none"/><path d="M70 0 L78 80 L64 150 L82 260" stroke="${accent}" fill="none"/></svg>`;
  if (pattern === "stitch") return `<svg class="pattern" viewBox="0 0 200 260" preserveAspectRatio="none" style="opacity:.55"><path d="M12 8 L12 252" stroke="${accent}" stroke-width="1.6" stroke-dasharray="7 6" fill="none"/><path d="M188 8 L188 252" stroke="${accent}" stroke-width="1.6" stroke-dasharray="7 6" fill="none"/></svg>`;
  if (pattern === "frost") return `<svg class="pattern" viewBox="0 0 200 260" preserveAspectRatio="none" style="opacity:.5">${[0, 1, 2, 3].map((i) => `<g transform="translate(${20 + i * 52} ${18 + (i % 2) * 30})"><path d="M0 0 L0 46 M-14 12 L0 20 M14 12 L0 20" stroke="${accent}" fill="none"/></g>`).join("")}</svg>`;
  if (pattern === "smoke") return `<svg class="pattern" viewBox="0 0 200 260" preserveAspectRatio="none" style="opacity:.45">${[70, 120, 175].map((y, i) => `<path d="M-10 ${y} C 40 ${y - 26}, 80 ${y + 22}, 130 ${y - 8} S 190 ${y + 16}, 210 ${y - 4}" stroke="${accent}" fill="none" stroke-width="${2.2 - i * 0.4}"/>`).join("")}</svg>`;
  if (pattern === "ember") return `<svg class="pattern" viewBox="0 0 200 260" preserveAspectRatio="none">${[[28, 210], [62, 232], [96, 205], [130, 238], [164, 214], [48, 186]].map(([x, y], i) => `<circle cx="${x}" cy="${y}" r="${i % 2 ? 1.4 : 2.2}" fill="${accent}"/>`).join("")}</svg>`;
  if (pattern === "shock") return `<svg class="pattern" viewBox="0 0 200 260" preserveAspectRatio="none" style="opacity:.55">${[26, 50, 76, 104].map((r) => `<circle cx="100" cy="150" r="${r}" stroke="${accent}" fill="none"/>`).join("")}<path d="M100 150 L132 92 M100 150 L58 100 M100 150 L156 178" stroke="${accent}" fill="none"/></svg>`;
  if (pattern === "whale") return `<svg class="pattern" viewBox="0 0 200 260" preserveAspectRatio="none" style="opacity:.7"><path d="M40 120 Q80 96 130 112 Q160 122 168 138 Q110 156 70 146 Q48 140 40 120 Z" fill="${accent}"/></svg>`;
  if (pattern === "gold") return `<div class="pattern" style="inset:8px;border:1.5px solid ${accent};border-radius:3px;box-shadow:inset 0 0 22px ${accent}33"></div>`;
  if (pattern === "wax") return `<div class="pattern" style="inset:auto 18px auto auto;top:14px;width:36px;height:36px;border-radius:50%;background:radial-gradient(circle at 35% 30%, ${accent}, #5a241c)"></div>`;
  return "";
}

function drawingSVG(drawing) {
  if (!drawing || !drawing.strokes || !drawing.strokes.length) return "";
  const paths = drawing.strokes.map((stroke) => {
    const pts = stroke.points || [];
    if (pts.length < 2) return "";
    let d = `M ${pts[0] * 100} ${pts[1] * 70}`;
    for (let i = 2; i < pts.length; i += 2) d += ` L ${pts[i] * 100} ${pts[i + 1] * 70}`;
    const color = stroke.erase ? "rgba(0,0,0,0.35)" : stroke.color;
    return `<path d="${d}" stroke="${color}" stroke-width="${(stroke.width || 3) * 0.55}" fill="none" stroke-linecap="round" stroke-linejoin="round"/>`;
  }).join("");
  return `<svg viewBox="0 0 100 70" preserveAspectRatio="none" style="position:absolute;inset:0;width:100%;height:100%">${paths}</svg>`;
}

function sheetHTML(sheet, text, drawing, locked) {
  const copy = t();
  const body = text && text.trim()
    ? escapeHTML(text)
    : `<span class="placeholder">${escapeHTML(copy.write.emptySheet)}</span>`;
  return `<div class="sheet-frame ${sheet.deckle ? "deckle" : ""}" style="background:${sheet.bg}">
    ${patternLayer(sheet)}
    ${drawingSVG(drawing)}
    <div class="sheet-body" style="color:${sheet.ink}">${locked ? `<span class="lock-mark">▣</span>` : ""}${body}</div>
  </div>`;
}

function confirmHTML(copy) {
  return `
    ${head(copy.write.confirmTitle, copy.common.back)}
    <p class="muted">${escapeHTML(copy.write.confirmBody)}</p>
    ${state.violence ? `<p class="warn">${escapeHTML(copy.write.violenceWarn)}</p>` : ""}
    <div class="split" style="margin-top:16px">
      <button class="ghost-btn" type="button" data-act="write">${escapeHTML(copy.write.confirmNo)}</button>
      <button class="btn-lamp" type="button" data-act="commit">${escapeHTML(copy.write.confirmYes)}</button>
    </div>
  `;
}

function deliveredHTML(copy) {
  return `
    <div class="center-card">
      ${head(copy.delivered.title, copy.common.back)}
      <p class="muted">${escapeHTML(copy.delivered.sub)}</p>
      <p class="kicker">${escapeHTML(copy.delivered.codeLabel)}</p>
      <div class="whisper-code">${escapeHTML(state.whisper)}</div>
      <p class="muted">${escapeHTML(state.whisperSaved ? copy.delivered.after : copy.delivered.before)}</p>
      ${state.whisperSaved ? "" : `<button class="btn-lamp" type="button" data-act="saved" style="margin-top:14px">${escapeHTML(copy.delivered.savedBtn)}</button>`}
    </div>
  `;
}

function seekingHTML(copy) {
  const line = copy.pick.frogLines[state.seekingLine % copy.pick.frogLines.length];
  return `<div class="center-card">
    <h2>${escapeHTML(copy.pick.fetching)}</h2>
    <p class="muted">${escapeHTML(line)}</p>
    <p class="muted">${escapeHTML(copy.pick.fetchingSub)}</p>
  </div>`;
}

function emptyHTML(copy) {
  return `<div class="center-card">
    <h2>${escapeHTML(copy.pick.noneTitle)}</h2>
    <p class="muted">${escapeHTML(copy.pick.noneBody)}</p>
    <button class="ghost-btn" type="button" data-act="room" style="margin-top:12px">${escapeHTML(copy.common.back)}</button>
  </div>`;
}

function currentLetter() {
  return letters().find((letter) => letter.id === state.letterId) || null;
}

function readingHTML(copy) {
  const letter = currentLetter();
  if (!letter) return emptyHTML(copy);
  const corner = cornerName(letter);
  if (letter.lock && !state.opened) return gateHTML(copy, letter.lock, `letter:${letter.id}`);
  const sheet = sheetOf(letter.sheetId);
  const limited = !canEcho(letter);
  return `
    ${head(copy.pick.foundTitle, copy.common.back)}
    <p class="muted">${escapeHTML(copy.pick.intro)}</p>
    <p class="kicker">${escapeHTML(copy.pick.from)} ${escapeHTML(corner)}</p>
    ${sheetHTML(sheet, letter.text, letter.drawing, false)}
    <p class="muted" style="margin-top:12px">${escapeHTML(limited ? copy.pick.echoLimited : copy.pick.echoNote)}</p>
    <div class="split" style="margin-top:12px">
      <button class="btn-lamp" type="button" data-act="echo" ${limited ? "disabled" : ""}>${escapeHTML(copy.pick.echoBtn)}</button>
      <button class="ghost-btn" type="button" data-act="report" data-id="${letter.id}">${escapeHTML(copy.report.btn)}</button>
    </div>
  `;
}

function gateHTML(copy, lock, key, compact) {
  const map = locks();
  const record = map[key];
  const cooling = record && record.until > Date.now();
  const mins = cooling ? Math.max(1, Math.ceil((record.until - Date.now()) / 60000)) : 0;
  return `
    ${compact ? `<p class="kicker">${escapeHTML(copy.gate.label)}</p>` : head(copy.gate.label, copy.common.back)}
    <p class="font-display" style="font-size:18px;margin:8px 0 12px">${escapeHTML(lock.question)}</p>
    ${cooling ? `<p class="warn">${escapeHTML(copy.gate.cooldownTitle)} ${escapeHTML(copy.gate.cooldownBody.replace("{{min}}", String(mins)))}</p>` : `
      <input class="nook-input" data-field="gateAnswer" placeholder="${escapeHTML(copy.gate.answerPh)}" value="${escapeHTML(state.gateAnswer)}">
      ${state.gateMsg ? `<p class="err">${escapeHTML(state.gateMsg)}</p>` : ""}
      <button class="btn-lamp" type="button" data-act="push" data-key="${escapeHTML(key)}" style="margin-top:12px">${escapeHTML(copy.gate.push)}</button>
    `}
    <p class="muted">${escapeHTML(copy.gate.note)}</p>
  `;
}

function echoingHTML(copy) {
  const letter = currentLetter();
  if (!letter) return emptyHTML(copy);
  const sheet = sheetOf(state.echoSheet);
  return `
    ${head(copy.echo.title, copy.echo.cancel)}
    <p class="muted">${escapeHTML(copy.echo.fromCorner.replace("{{corner}}", cornerName(letter)))}</p>
    <textarea class="nook-input" data-field="echoText" maxlength="800" placeholder="${escapeHTML(copy.echo.placeholder)}">${escapeHTML(state.echoText)}</textarea>
    ${state.error ? `<p class="err">${escapeHTML(state.error)}</p>` : ""}
    <p class="kicker">${escapeHTML(copy.echo.previewLabel)}</p>
    ${sheetHTML(sheet, state.echoText, null, state.echoDoor)}
    <p class="kicker" style="margin-top:12px">${escapeHTML(copy.echo.paperLabel)}</p>
    ${swatchGrid(copy, SHEETS.filter((item) => item.kind === "free"), state.echoSheet, "echo-sheet")}
    <p class="muted">${escapeHTML(copy.echo.limitNote)}</p>
    <div class="door-box" style="margin:12px 0">
      <label><span>${escapeHTML(copy.lock.toggle)}</span><input type="checkbox" data-act="echo-door" ${state.echoDoor ? "checked" : ""}></label>
      ${state.echoDoor ? `<div class="stack">
        <input class="nook-input" data-field="echoQ" placeholder="${escapeHTML(copy.lock.questionPh.replace("{{who}}", copy.lock.whoSender))}" value="${escapeHTML(state.echoQ)}">
        <input class="nook-input" data-field="echoA" placeholder="${escapeHTML(copy.lock.answerPh)}" value="${escapeHTML(state.echoA)}">
      </div>` : ""}
    </div>
    <button class="btn-lamp" type="button" data-act="send-echo">${escapeHTML(copy.echo.sendBtn)}</button>
  `;
}

function echoedHTML(copy) {
  return `<div class="center-card">${head(copy.echoSent.title, copy.common.back)}<p class="muted">${escapeHTML(copy.echoSent.body)}</p></div>`;
}

function listenHTML(copy) {
  return `
    ${head(copy.listen.title, copy.common.back)}
    <p class="muted">${escapeHTML(copy.listen.sub)}</p>
    <input class="nook-input" data-field="listenCode" placeholder="${escapeHTML(copy.listen.placeholder)}" value="${escapeHTML(state.listenCode)}">
    ${state.error ? `<p class="err">${escapeHTML(state.error)}</p>` : ""}
    <button class="btn-lamp" type="button" data-act="ask" style="margin:12px 0">${escapeHTML(copy.listen.askBtn)}</button>
    <p class="muted">${escapeHTML(copy.listen.note)}</p>
  `;
}

function heardHTML(copy) {
  if (state.listenStatus === "none") {
    return `<div class="center-card">${head(copy.listen.noneTitle, copy.common.back)}<p class="muted">${escapeHTML(copy.listen.noneBody)}</p></div>`;
  }
  if (state.listenStatus === "drift") {
    return `<div class="center-card">${head(copy.listen.driftTitle, copy.common.back)}<p class="muted">${escapeHTML(copy.listen.driftBody)}</p><button class="ghost-btn" type="button" data-act="room">${escapeHTML(copy.listen.driftBtn)}</button></div>`;
  }
  const letter = letters().find((item) => item.id === state.listenLetter);
  if (!letter) return listenHTML(copy);
  const visible = letter.echoes.filter((echo) => !echo.sunk);
  const sunk = letter.echoes.length - visible.length;
  return `
    ${head(copy.listen.foundTitle, copy.common.back)}
    <p class="muted">${escapeHTML(copy.listen.foundSub.replace("{{corner}}", cornerName(letter)))}</p>
    <p class="kicker">${escapeHTML(copy.listen.originalLabel)}</p>
    ${sheetHTML(sheetOf(letter.sheetId), letter.text, letter.drawing, false)}
    <p class="kicker" style="margin-top:14px">${escapeHTML(copy.listen.backLabel)}</p>
    ${visible.map((echo) => echoBlock(copy, echo)).join("")}
    ${sunk ? `<p class="muted">${escapeHTML(copy.listen.sunkEcho)}</p>` : ""}
    <p class="muted">${escapeHTML(copy.listen.endNote)}</p>
  `;
}

function echoBlock(copy, echo) {
  const key = `echo:${echo.id}`;
  if (echo.lock && !state.openedEchoes[echo.id]) {
    return `<div style="margin-bottom:12px">${gateHTML(copy, echo.lock, key, true)}</div>`;
  }
  return `<div style="margin-bottom:12px">
    ${sheetHTML(sheetOf(echo.sheetId), echo.text, echo.drawing, false)}
    <button class="ghost" type="button" data-act="report-echo" data-letter="${state.listenLetter}" data-echo="${echo.id}">${escapeHTML(copy.report.btn)}</button>
  </div>`;
}

function rulesHTML(copy) {
  return `
    ${head(copy.rules.title, copy.common.back)}
    <p class="muted">${escapeHTML(copy.rules.sub)}</p>
    <div class="rules">
      ${copy.rules.sections.map((section) => `<h3>${escapeHTML(section.h)}</h3><ul>${section.lines.map((line) => `<li>${escapeHTML(line)}</li>`).join("")}</ul>`).join("")}
      <p class="proto">${escapeHTML(remote ? (state.lang === "zh" ? "信件存在 Supabase 里，打开这个页面的人共用同一个角落。门的答案不会随信一起被读出来。" : "Letters live in Supabase. Everyone who opens this page shares the same corners. Door answers are not returned with the letter.") : copy.rules.proto)}</p>
    </div>
  `;
}

function escapeHTML(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function validateDoor(copy, question, answer, who) {
  if (!question.trim()) return copy.lock.errNoQuestion;
  if (!answer.trim()) return copy.lock.errNoAnswer;
  const qHit = privacyHit(question);
  if (qHit) return copy.lock.errPrivacyQ.replace("{{word}}", qHit === "digits" ? (state.lang === "zh" ? "连续数字" : "a long digit string") : qHit);
  if (privacyHit(answer)) return copy.lock.errPrivacyA;
  return "";
}

function prepareDrop() {
  const copy = t();
  const hasDraw = state.drawing.strokes.length > 0;
  const hasText = state.text.trim().length > 0;
  state.violence = false;
  if (!hasText && !hasDraw) {
    state.error = copy.write.emptyErr;
    render();
    return;
  }
  if (containsAny(state.text, ABUSE)) {
    state.error = copy.write.abuseErr;
    render();
    return;
  }
  if (state.doorOn) {
    const doorError = validateDoor(copy, state.doorQ, state.doorA);
    if (doorError) {
      state.error = doorError;
      render();
      return;
    }
  }
  state.error = "";
  state.violence = Boolean(containsAny(state.text, VIOLENCE));
  if (state.violence) {
    state.overlay = "write";
    render();
    state.overlay = "confirm";
    render();
    return;
  }
  state.overlay = "confirm";
  render();
}

async function commitDrop() {
  const letter = {
    id: uid(),
    whisper: whisperFor(state.lang),
    text: state.text.slice(0, 800),
    drawing: state.drawing.strokes.length ? { strokes: state.drawing.strokes } : null,
    mood: state.mood,
    sheetId: state.sheetId,
    lockStyle: state.lockId,
    lock: state.doorOn ? { question: state.doorQ.trim(), answer: norm(state.doorA) } : null,
    cornerIdx: Math.floor(Math.random() * CORNERS.length),
    langIdx: Math.floor(Math.random() * LANGS.length),
    createdAt: Date.now(),
    echoes: [],
    sunk: Boolean(containsAny(state.text, VIOLENCE)),
    reportCount: 0,
  };
  const list = letters();
  list.push(letter);
  try {
    await saveLetters(list, letter.id);
  } catch (error) {
    list.pop();
    letterCache = list;
    state.error = error.message;
    state.overlay = "write";
    render();
    return;
  }
  const mine = store.get("nook.mine", []);
  mine.push(letter.id);
  store.set("nook.mine", mine.slice(-50));
  state.whisper = letter.whisper;
  state.whisperSaved = false;
  state.text = "";
  state.drawing = { strokes: [], color: state.drawing.color, width: state.drawing.width, eraser: false };
  state.doorOn = false;
  state.doorQ = "";
  state.doorA = "";
  state.overlay = "delivered";
  render();
}

function startPick() {
  state.overlay = "seeking";
  state.seekingLine = 0;
  render();
  clearInterval(seekTimer);
  seekTimer = setInterval(() => {
    state.seekingLine += 1;
    const node = document.querySelector(".center-card .muted");
    if (node && state.overlay === "seeking") {
      node.textContent = t().pick.frogLines[state.seekingLine % t().pick.frogLines.length];
    }
  }, 700);
  setTimeout(() => {
    clearInterval(seekTimer);
    if (state.overlay !== "seeking") return;
    const pool = letters().filter((letter) => !letter.sunk);
    let hidden = seen();
    let choices = pool.filter((letter) => !hidden.includes(letter.id));
    if (!choices.length && pool.length) {
      store.set("nook.seen", []);
      choices = pool;
    }
    if (!choices.length) {
      state.overlay = "empty";
      render();
      return;
    }
    const letter = pick(choices);
    markSeen(letter.id);
    state.letterId = letter.id;
    state.opened = !letter.lock;
    state.gateAnswer = "";
    state.gateMsg = "";
    state.overlay = "reading";
    render();
  }, 1700);
}

async function pushDoor(key) {
  const copy = t();
  if (remote) {
    try {
      const result = await sb("rpc/check_door", {
        method: "POST",
        body: { p_key: key, p_answer: state.gateAnswer },
      });
      if (result && result.ok) {
        state.gateMsg = "";
        state.gateAnswer = "";
        if (key.startsWith("letter:")) state.opened = true;
        if (key.startsWith("echo:")) state.openedEchoes[key.slice(5)] = true;
      } else if (result && result.cooling) {
        state.gateMsg = copy.gate.cooldownBody.replace("{{min}}", String(result.minutes || 10));
      } else {
        state.gateMsg = copy.gate.wrong;
      }
    } catch (error) {
      state.gateMsg = error.message;
    }
    render();
    return;
  }
  const map = locks();
  const record = map[key] || { n: 0, until: 0 };
  if (record.until > Date.now()) {
    state.gateMsg = copy.gate.wrongCooling;
    render();
    return;
  }
  const answer = norm(state.gateAnswer);
  let expected = "";
  if (key.startsWith("letter:")) {
    const letter = letters().find((item) => item.id === key.slice(7));
    expected = letter && letter.lock ? letter.lock.answer : "";
  } else if (key.startsWith("echo:")) {
    const echoId = key.slice(5);
    const letter = letters().find((item) => item.echoes.some((echo) => echo.id === echoId));
    const echo = letter && letter.echoes.find((item) => item.id === echoId);
    expected = echo && echo.lock ? echo.lock.answer : "";
  }
  if (answer && answer === expected) {
    delete map[key];
    saveLocks(map);
    state.gateMsg = "";
    state.gateAnswer = "";
    if (key.startsWith("letter:")) state.opened = true;
    if (key.startsWith("echo:")) state.openedEchoes[key.slice(5)] = true;
    render();
    return;
  }
  record.n += 1;
  if (record.n >= 3) {
    record.until = Date.now() + COOL;
    record.n = 0;
    state.gateMsg = copy.gate.wrongCooling;
  } else {
    state.gateMsg = copy.gate.wrong;
  }
  map[key] = record;
  saveLocks(map);
  render();
}

async function sendEcho() {
  const copy = t();
  const letter = currentLetter();
  if (!letter || !canEcho(letter)) {
    state.error = copy.pick.echoLimited;
    render();
    return;
  }
  if (!state.echoText.trim()) {
    state.error = copy.echo.emptyErr;
    render();
    return;
  }
  if (containsAny(state.echoText, ABUSE)) {
    state.error = copy.echo.abuseErr;
    render();
    return;
  }
  if (state.echoDoor) {
    const doorError = validateDoor(copy, state.echoQ, state.echoA);
    if (doorError) {
      state.error = doorError;
      render();
      return;
    }
  }
  const echo = {
    id: uid(),
    text: state.echoText.slice(0, 800),
    sheetId: state.echoSheet,
    createdAt: Date.now(),
    deviceHash: deviceId(),
    sunk: Boolean(containsAny(state.echoText, VIOLENCE)),
    reportCount: 0,
    lock: state.echoDoor ? { question: state.echoQ.trim(), answer: norm(state.echoA) } : null,
  };
  const list = letters();
  const target = list.find((item) => item.id === letter.id);
  target.echoes.push(echo);
  try {
    await saveLetters(list, letter.id);
  } catch (error) {
    target.echoes.pop();
    state.error = error.message;
    render();
    return;
  }
  state.echoText = "";
  state.echoDoor = false;
  state.echoQ = "";
  state.echoA = "";
  state.error = "";
  state.overlay = "echoed";
  render();
}

function askWhisper() {
  const copy = t();
  const code = state.listenCode.trim();
  const letter = letters().find((item) => item.whisper === code);
  state.error = "";
  if (!letter) {
    state.listenStatus = "none";
    state.overlay = "heard";
    render();
    return;
  }
  const alive = letter.echoes.filter((echo) => !echo.sunk);
  if (!alive.length) {
    state.listenStatus = "drift";
    state.overlay = "heard";
    render();
    return;
  }
  state.listenLetter = letter.id;
  state.listenStatus = "found";
  state.openedEchoes = {};
  state.overlay = "heard";
  render();
}

function reportLetter(id) {
  const list = letters();
  const letter = list.find((item) => item.id === id);
  if (!letter) return;
  letter.reportCount = (letter.reportCount || 0) + 1;
  letter.sunk = true;
  saveLetters(list, letter.id).catch((error) => showToast(error.message));
  state.overlay = null;
  showToast(t().report.done);
}

function reportEcho(letterId, echoId) {
  const list = letters();
  const letter = list.find((item) => item.id === letterId);
  if (!letter) return;
  const echo = letter.echoes.find((item) => item.id === echoId);
  if (!echo) return;
  echo.reportCount = (echo.reportCount || 0) + 1;
  echo.sunk = true;
  saveLetters(list, letter.id).catch((error) => showToast(error.message));
  showToast(t().report.done);
  render();
}

function chooseSheet(id) {
  const sheet = sheetOf(id);
  if (sheet.price > 0 && !owned().includes(id)) {
    own(id);
    showToast(t().picker.boughtMsg);
  }
  state.sheetId = id;
  state.error = "";
  render();
}

async function createPaper() {
  const copy = t();
  const code = paperCode();
  const name = (state.custom.name || copy.picker.defaultPaperName).slice(0, 10);
  const paper = {
    id: `custom-${code}`,
    code,
    name,
    kind: "custom",
    price: 0,
    bg: state.custom.bg,
    ink: state.custom.ink,
    accent: state.custom.ink,
    pattern: state.custom.pattern,
    deckle: state.custom.torn,
  };
  const list = customPapers();
  list.push(paper);
  try {
    await savePapers(list);
  } catch (error) {
    list.pop();
    paperCache = list;
    showToast(error.message);
    return;
  }
  copy.sheet[paper.id] = { name, desc: code };
  rememberPaper(paper);
  state.sheetId = paper.id;
  state.custom.name = "";
  showToast(copy.picker.createdMsg.replace("{{code}}", code));
}

function redeemPaper() {
  const copy = t();
  const code = state.custom.code.trim().toUpperCase();
  const paper = customPapers().find((item) => item.code.toUpperCase() === code);
  if (!paper) {
    showToast(copy.picker.noCodeMsg);
    return;
  }
  state.sheetId = paper.id;
  showToast(copy.picker.redeemedMsg);
}

function speak(who) {
  const copy = t();
  const lines = who === "owl" ? copy.room.owlLines : copy.room.frogLines;
  state.bubble = { who, text: pick(lines) };
  render();
  clearTimeout(bubbleTimer);
  bubbleTimer = setTimeout(() => {
    state.bubble = null;
    render();
  }, 1600);
}

function fieldOf(target) {
  return target && target.dataset ? target.dataset.field : "";
}

app.addEventListener("input", (event) => {
  const field = fieldOf(event.target);
  if (!field) return;
  const value = event.target.value;
  if (field === "text") state.text = value;
  else if (field === "doorQ") state.doorQ = value;
  else if (field === "doorA") state.doorA = value;
  else if (field === "echoText") state.echoText = value;
  else if (field === "echoQ") state.echoQ = value;
  else if (field === "echoA") state.echoA = value;
  else if (field === "listenCode") state.listenCode = value;
  else if (field === "gateAnswer") state.gateAnswer = value;
  else if (field === "paperName") state.custom.name = value;
  else if (field === "paperCode") state.custom.code = value;
  if (field === "text" || field === "echoText") {
    const frame = document.querySelector(".sheet-body");
    if (frame) {
      const empty = t().write.emptySheet;
      if (!value.trim()) frame.innerHTML = `<span class="placeholder">${escapeHTML(empty)}</span>`;
      else frame.textContent = value;
    }
    if (field === "text") {
      const crisis = containsAny(value, CRISIS);
      const existing = document.querySelector(".crisis");
      if (crisis && !existing && state.overlay === "write") render();
      if (!crisis && existing) existing.remove();
    }
  }
});

app.addEventListener("change", (event) => {
  const act = event.target.dataset.act;
  if (act === "door") {
    state.doorOn = event.target.checked;
    render();
  }
  if (act === "echo-door") {
    state.echoDoor = event.target.checked;
    render();
  }
  if (act === "torn") {
    state.custom.torn = event.target.checked;
    render();
  }
});

app.addEventListener("click", (event) => {
  const button = event.target.closest("[data-act]");
  if (!button || button.tagName === "INPUT") return;
  const act = button.dataset.act;
  if (act === "lang") {
    state.lang = state.lang === "zh" ? "en" : "zh";
    store.set("nook.lang", state.lang);
    render();
  } else if (act === "room") goRoom();
  else if (act === "write") openWrite();
  else if (act === "pick") startPick();
  else if (act === "listen") {
    state.overlay = "listen";
    state.error = "";
    render();
  } else if (act === "rules") {
    state.overlay = "rules";
    render();
  } else if (act === "owl") speak("owl");
  else if (act === "frog") speak("frog");
  else if (act === "mood") {
    state.mood = button.dataset.mood;
    if (state.paperTab === "mood") state.sheetId = MOOD_SHEET[state.mood];
    render();
  } else if (act === "mode") {
    state.mode = button.dataset.mode;
    render();
  } else if (act === "tab") {
    state.paperTab = button.dataset.tab;
    render();
  } else if (act === "sheet") chooseSheet(button.dataset.id);
  else if (act === "echo-sheet") {
    state.echoSheet = button.dataset.id;
    render();
  } else if (act === "lock") {
    const id = button.dataset.id;
    const sheet = sheetOf(id);
    if (sheet.price > 0 && !owned().includes(id)) {
      own(id);
      showToast(t().picker.boughtMsg);
    }
    state.lockId = id;
    state.doorOn = true;
    render();
  } else if (act === "ground") {
    state.custom.bg = button.dataset.color;
    render();
  } else if (act === "paper-ink") {
    state.custom.ink = button.dataset.color;
    render();
  } else if (act === "pattern") {
    state.custom.pattern = button.dataset.pattern;
    render();
  } else if (act === "create-paper") createPaper();
  else if (act === "redeem") redeemPaper();
  else if (act === "throw") prepareDrop();
  else if (act === "commit") commitDrop();
  else if (act === "saved") {
    state.whisperSaved = true;
    render();
  } else if (act === "echo") {
    state.overlay = "echoing";
    state.error = "";
    render();
  } else if (act === "send-echo") sendEcho();
  else if (act === "ask") askWhisper();
  else if (act === "push") pushDoor(button.dataset.key);
  else if (act === "report") reportLetter(button.dataset.id);
  else if (act === "report-echo") reportEcho(button.dataset.letter, button.dataset.echo);
  else if (act === "ink") {
    state.drawing.color = button.dataset.color;
    state.drawing.eraser = false;
    render();
  } else if (act === "width") {
    state.drawing.width = Number(button.dataset.width);
    state.drawing.eraser = false;
    render();
  } else if (act === "eraser") {
    state.drawing.eraser = !state.drawing.eraser;
    render();
  } else if (act === "undo") {
    state.drawing.strokes.pop();
    render();
  } else if (act === "clear-draw") {
    state.drawing.strokes = [];
    render();
  }
});

document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && state.overlay) goRoom();
});

function bindCanvas() {
  const canvas = document.getElementById("draw");
  if (!canvas) return;
  const rect = canvas.getBoundingClientRect();
  const ratio = window.devicePixelRatio || 1;
  canvas.width = Math.max(1, Math.floor(rect.width * ratio));
  canvas.height = Math.max(1, Math.floor(rect.height * ratio));
  const ctx = canvas.getContext("2d");
  ctx.scale(ratio, ratio);
  redraw(canvas, ctx, rect);

  const point = (event) => {
    const box = canvas.getBoundingClientRect();
    return {
      x: (event.clientX - box.left) / box.width,
      y: (event.clientY - box.top) / box.height,
    };
  };
  const down = (event) => {
    canvas.setPointerCapture(event.pointerId);
    const p = point(event);
    drawingStroke = {
      color: state.drawing.eraser ? "rgba(250,247,239,0.01)" : state.drawing.color,
      width: state.drawing.eraser ? 16 : state.drawing.width,
      erase: state.drawing.eraser,
      points: [p.x, p.y],
    };
    state.drawing.strokes.push(drawingStroke);
  };
  const move = (event) => {
    if (!drawingStroke) return;
    const p = point(event);
    drawingStroke.points.push(p.x, p.y);
    redraw(canvas, ctx, canvas.getBoundingClientRect());
  };
  const up = () => {
    drawingStroke = null;
  };
  canvas.addEventListener("pointerdown", down);
  canvas.addEventListener("pointermove", move);
  canvas.addEventListener("pointerup", up);
  canvas.addEventListener("pointerleave", up);
}

function redraw(canvas, ctx, rect) {
  ctx.clearRect(0, 0, rect.width, rect.height);
  state.drawing.strokes.forEach((stroke) => {
    const pts = stroke.points;
    if (pts.length < 2) return;
    ctx.beginPath();
    ctx.globalCompositeOperation = stroke.erase ? "destination-out" : "source-over";
    ctx.strokeStyle = stroke.color;
    ctx.lineWidth = stroke.width;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.moveTo(pts[0] * rect.width, pts[1] * rect.height);
    for (let i = 2; i < pts.length; i += 2) ctx.lineTo(pts[i] * rect.width, pts[i + 1] * rect.height);
    ctx.stroke();
  });
}

function dbNoteFor(error) {
  if (error && error.code === "PGRST205") {
    return state.lang === "zh"
      ? "已连上 Supabase，但数据表还没建。请在 SQL 编辑器里运行 supabase/schema.sql。"
      : "Connected to Supabase, but the tables are missing. Run supabase/schema.sql in the SQL editor.";
  }
  return state.lang === "zh"
    ? "Supabase 暂时连不上，这台浏览器先自己保存信件。"
    : "Supabase is unreachable, so this browser is keeping letters locally.";
}

async function boot() {
  deviceId();
  try {
    const rows = await sb("letters?select=id,whisper,sunk,created_at,payload&order=created_at.asc");
    letterCache = (rows || []).map((row) => {
      knownIds.add(row.id);
      return row.payload;
    });
    if (!letterCache.length) {
      const localLetters = store.get("nook.letters", []);
      for (const letter of localLetters) {
        letterCache.push(letter);
        await saveLetters(letterCache, letter.id);
      }
    }
    const papers = await sb("papers?select=id,code,payload");
    paperCache = (papers || []).map((row) => row.payload);
    paperCache.forEach(rememberPaper);
    remote = true;
    state.dbNote = "";
  } catch (error) {
    letterCache = store.get("nook.letters", []);
    paperCache = store.get("nook.papers", []);
    paperCache.forEach(rememberPaper);
    remote = false;
    state.dbNote = dbNoteFor(error);
  }
  render();
}

boot();
