// 進入點：載資料、換機型、把 3D 和右邊的零件表串起來
import { state } from "./state.js";
import { $, esc, softParenHtml, stripParen, thumbOf, webp, zhOnly } from "./text.js";
import { buildBom, buildJointRows, moduleInfo } from "./bom.js";
import * as viewer from "./viewer.js";
import { bindPanel, hoverRow, renderPanel } from "./panel.js";
import { getRoute, initRoutes, renderCompare, selectRoute } from "./routes.js";
import { initChain } from "./chain.js";
import { initGallery, renderGallery } from "./gallery.js";

const stage = $("viewer-stage");
const tooltip = $("hover-tooltip");
const isStacked = () => window.matchMedia("(max-width: 1023px)").matches;
const partZh = (pid) => state.site.taxonomy.parts[pid]?.zh || "";
const jump = (id) => $(id).scrollIntoView();
let chain;

// ---------- 換機型 ----------
const cache = new Map();
let token = 0;
async function robotData(id) {
  if (cache.has(id)) return cache.get(id);
  const res = await fetch(`data/robots/${id}.json`);
  if (!res.ok) throw new Error(`無法載入 ${id} 資料（HTTP ${res.status}）`);
  const data = await res.json();
  cache.set(id, { data, bom: buildBom(data) });
  return cache.get(id);
}

async function switchRobot(id) {
  const mine = ++token;
  const info = state.site.robots.find((r) => r.id === id);
  Object.assign(state, { currentRobotId: id, currentRobotData: null, bom: [], iso: null, focusKey: null, selectedObjectName: null, highlightedPartId: null, explodeTarget: null });
  document.querySelectorAll("[data-robot-pick]").forEach((b) => b.setAttribute("aria-pressed", b.dataset.robotPick === id));
  const cur = document.querySelector(`#robot-strip [data-robot-pick="${id}"]`), strip = $("robot-strip");
  strip.scrollLeft = cur.offsetLeft - (strip.clientWidth - cur.offsetWidth) / 2;
  chain.setRobot(id);
  renderCompare();
  renderGallery(info);
  writeHash();
  setIsoBar();
  setStagePick("");

  $("viewer-poster").src = webp(info.poster, 1600);
  $("viewer-poster").hidden = false;
  $("viewer-loading").hidden = false;
  $("viewer-loading-text").textContent = `載入${info.name_zh}的 3D 模型（${info.glb_mb} MB）`;

  const r = await robotData(id);
  if (mine !== token) return;
  Object.assign(state, { currentRobotData: r.data, bom: r.bom });
  renderPartChips();
  renderPanel();
  try {
    if (!(await viewer.loadModel(r.data, () => mine === token))) return;
    $("viewer-loading").hidden = true;
    $("viewer-poster").hidden = true;
  } catch (err) {
    console.error("GLB 載入失敗：", err);
    $("viewer-loading-text").textContent = "3D 模型載入失敗，先看組裝圖。重新整理再試一次。";
  }
}

// ---------- 網址：#robot=humanoid&at=tw ----------
const SECTIONS = { viewer: "section-viewer", makers: "section-makers", supply: "section-supply", tw: "section-tw", routes: "section-routes", compare: "section-compare" };
const readHash = () => Object.fromEntries(new URLSearchParams(location.hash.slice(1)));
let at = "viewer";
function writeHash() {
  const next = `#robot=${state.currentRobotId}${at === "viewer" ? "" : `&at=${at}`}`;
  if (location.hash !== next) history.replaceState(null, "", next);
}

// ---------- 零件類別 ----------
// 資料有十個大類，這裡併成六行
const CHIP_ROWS = [["減速", ["reducer"]], ["傳動", ["linear", "bearing"]], ["馬達", ["motor"]], ["感測", ["sensor"]], ["電控", ["brain", "power"]], ["結構", ["structure", "mobility", "hand"]]];
function renderPartChips() {
  const { parts, groups } = state.site.taxonomy;
  const places = new Map();
  for (const o of state.currentRobotData.objects) places.set(o.part_id, (places.get(o.part_id) || new Set()).add(o.assembly));
  const chip = (pid) => `<button type="button" class="cat" data-part-id="${esc(pid)}" aria-pressed="false"><i style="background:${esc(groups[parts[pid].group].color)}"></i>${esc(parts[pid].zh)}<span>${places.get(pid).size}</span></button>`;
  $("robot-part-chips").innerHTML = CHIP_ROWS.map(([zh, gs]) => {
    const pids = gs.flatMap((g) => [...places.keys()].filter((pid) => parts[pid]?.group === g));
    return pids.length ? `<div class="cat-row"><span>${zh}</span><div>${pids.map(chip).join("")}</div></div>` : "";
  }).join("");
  $("cat-count").textContent = `${places.size} 類`;
}

// ---------- 選取：3D、號碼球、右欄、類別鈕一起更新 ----------
function sync(opts) {
  const { iso, selectedObjectName: sel, highlightedPartId: pid } = state;
  const meta = sel && state.currentRobotData.objects.find((o) => o.name === sel);
  viewer.refreshHighlights();
  let active = iso ? iso.openKey : state.focusKey, muted = null;
  if (!iso && meta) active = state.bom.find((g) => g.asms.has(meta.assembly))?.key;
  if (!iso && !meta && pid) muted = new Set(state.bom.filter((g) => !g.modules.some((m) => m.sides.some((s) => s.objs.some((o) => o.part_id === pid)))).map((g) => g.key));
  viewer.markBalloons(active, muted);
  document.querySelectorAll(".cat").forEach((b) => b.setAttribute("aria-pressed", !iso && b.dataset.partId === pid));
  setIsoBar();
  const g = !iso && state.bom.find((x) => x.key === state.focusKey);
  setStagePick(meta ? stripParen(meta.label_zh) : pid ? partZh(pid) : iso ? iso.rows.find((r) => r.key === iso.openKey)?.name || "" : g ? g.name : "");
  renderPanel(opts);
}

const clear = () => Object.assign(state, { focusKey: null, selectedObjectName: null, highlightedPartId: null });

function focusGroup(key) {
  const same = state.focusKey === key;
  clear();
  state.focusKey = same ? null : key;
  sync({ top: false });
}

function openIso(assembly, pick) {
  const objs = state.currentRobotData.objects.filter((o) => o.assembly === assembly);
  if (!objs.length || !viewer.hasModel()) return;
  clear();
  const rows = buildJointRows(objs, partZh);
  viewer.enterIso(assembly, objs, rows);
  const row = pick && rows.find((r) => r.objs.some((o) => o.name === pick));
  state.iso.openKey = row?.key || (rows.length === 1 ? rows[0].key : null);
  state.selectedObjectName = row && row.objs.length > 1 ? pick : null;
  sync();
  if (isStacked()) stage.scrollIntoView({ block: "center" });
}

function openRow(key) {
  state.iso.openKey = state.iso.openKey === key ? null : key;
  state.selectedObjectName = null;
  sync({ top: false });
}

function pickObject(name) {
  if (state.iso) {
    state.iso.openKey = state.iso.rows.find((r) => r.objs.some((o) => o.name === name))?.key || null;
    state.selectedObjectName = name;
    sync({ top: false });
    return;
  }
  clear();
  state.selectedObjectName = name;
  sync();
}

function pickCategory(pid) {
  const same = state.highlightedPartId === pid && !state.iso;
  if (state.iso) viewer.exitIso();
  clear();
  state.highlightedPartId = same ? null : pid;
  sync();
}

function goBack() {
  const asm = state.iso?.assembly;
  if (state.iso) viewer.exitIso();
  clear();
  if (asm) state.focusKey = state.bom.find((g) => g.asms.has(asm))?.key || null; // 回來時停在剛剛那列
  sync();
}

function setIsoBar() {
  const { iso } = state;
  $("toolbar-whole").hidden = Boolean(iso);
  $("toolbar-iso").hidden = !iso;
  if (!iso) return;
  const info = moduleInfo(state.currentRobotData, iso.assembly);
  $("iso-name").innerHTML = softParenHtml(info.fullName);
  $("iso-slider").hidden = info.objs.length < 2 || iso.flat; // 只有一件，沒得拆
}

// 單欄版面：右欄跑到模型下面，點到東西時在模型底部放一條帶過去
function setStagePick(name) {
  $("stage-pick").hidden = !name;
  if (name) $("stage-pick").innerHTML = `<b>${esc(name)}</b><span>規格與廠商</span>`;
}

function tip(text, x, y, flip = 0) { // flip＝右邊放不下時，改放到左邊要退多少
  tooltip.hidden = !text;
  if (!text) return;
  tooltip.textContent = text;
  if (flip && x + tooltip.offsetWidth > stage.clientWidth - 8) x -= flip + tooltip.offsetWidth;
  tooltip.style.left = `${Math.max(8, Math.min(x, stage.clientWidth - tooltip.offsetWidth - 8))}px`;
  tooltip.style.top = `${Math.max(8, y)}px`;
}

// 從別區跳回 3D
async function ensureRobot(id) {
  at = "viewer";
  jump("section-viewer");
  if (state.currentRobotId !== id || !viewer.hasModel()) await switchRobot(id);
  return state.currentRobotId === id && viewer.hasModel();
}
async function showPartIn3D(id, pid) {
  if ((await ensureRobot(id)) && (state.highlightedPartId !== pid || state.iso)) pickCategory(pid);
}
async function goToPart(id, name, assembly) {
  if (!(await ensureRobot(id))) return;
  if (assembly) openIso(assembly, name);
  else pickObject(name);
}

// ---------- 事件 ----------
function explodeLabel(v) {
  if (v <= 1) return "組裝";
  if (v < 100) return `整機拆開 ${Math.round(v)}%`;
  if (v < 101) return "整機拆開";
  if (v < 200) return `拆到零件 ${Math.round(v - 100)}%`;
  return "全部拆開";
}
const paint = (input) => input.style.setProperty("--fill", `${((input.value - input.min) / (input.max - input.min)) * 100}%`);

function bindViewer() {
  const slider = $("explode-slider"), iso = $("iso-slider");
  viewer.initViewer({
    onPick: pickObject,
    onBalloon: (key) => (state.iso ? openRow(key) : focusGroup(key)),
    onBalloonHover: (key, btn) => {
      hoverRow(key);
      if (!key) { tip(""); return; }
      const row = (state.iso ? state.iso.rows : state.bom).find((r) => r.key === key);
      const a = btn.getBoundingClientRect(), b = stage.getBoundingClientRect();
      tip(stripParen(row.name), a.right - b.left, a.top - b.top + 4, a.width);
    },
    onHover: (meta, e) => {
      if (!meta) { tip(""); return; }
      const b = stage.getBoundingClientRect();
      tip(zhOnly(meta.part_zh) && meta.part_zh !== meta.label_zh ? `${meta.label_zh}（${meta.part_zh}）` : meta.label_zh, e.clientX - b.left + 14, e.clientY - b.top - 40);
    },
    onExplode: (v) => {
      slider.value = String(Math.round(v));
      slider.setAttribute("aria-valuetext", explodeLabel(v));
      paint(slider);
      $("explode-stage-text").textContent = explodeLabel(v);
      document.querySelectorAll("[data-explode]").forEach((b) => b.setAttribute("aria-pressed", Math.abs(v - Number(b.dataset.explode)) <= 2));
    },
    onIso: (s) => { iso.value = String(Math.round(s.value)); paint(iso); },
  });
  slider.addEventListener("input", () => viewer.dragExplode(Number(slider.value)));
  slider.addEventListener("change", () => viewer.frameModel());
  document.querySelectorAll("[data-explode]").forEach((b) => b.addEventListener("click", () => viewer.explodeTo(Number(b.dataset.explode))));
  iso.addEventListener("input", () => viewer.dragIso(Number(iso.value)));
  iso.addEventListener("change", () => viewer.frameModel());
  $("btn-iso-exit").addEventListener("click", goBack);
  $("btn-reset-cam").addEventListener("click", viewer.resetView);
  $("btn-pan").addEventListener("click", (e) => {
    const on = e.currentTarget.getAttribute("aria-pressed") !== "true";
    e.currentTarget.setAttribute("aria-pressed", on);
    viewer.setPanMode(on);
  });
  $("stage-pick").addEventListener("click", () => (document.querySelector("#part-card-body .is-open") || $("inspector-panel")).scrollIntoView());
  $("robot-part-chips").addEventListener("click", (e) => { const b = e.target.closest(".cat"); if (b) pickCategory(b.dataset.partId); });
  window.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && $("lightbox").hidden && (state.iso || state.selectedObjectName || state.highlightedPartId)) goBack();
  });
  bindPanel({
    back: goBack, focus: focusGroup, iso: openIso, row: openRow, piece: pickObject,
    side: (asm) => openIso(asm),
    tw: (key) => chain.showTw(key),
    route: (b, o) => selectRoute(b, o, { scroll: true }),
    hover: viewer.hoverBalloon,
  });
}

function bindNav() {
  const links = [...document.querySelectorAll("[data-at]")];
  links.forEach((a) => a.addEventListener("click", (e) => { e.preventDefault(); at = a.dataset.at; jump(SECTIONS[at]); writeHash(); }));
  // 現在看到哪一區；選機型那排捲出去後，頂列下面換成一排小鈕
  const ids = Object.entries(SECTIONS);
  let queued = false;
  const update = () => {
    queued = false;
    const line = window.innerHeight * 0.35;
    const now = ids.filter(([, id]) => $(id).getBoundingClientRect().top < line).at(-1)?.[0] || "viewer";
    links.forEach((a) => (a.dataset.at === now ? a.setAttribute("aria-current", "true") : a.removeAttribute("aria-current")));
    const nav = $("main-nav"), cur = nav.querySelector("[aria-current]");
    if (cur && nav.scrollWidth > nav.clientWidth && at !== now) nav.scrollLeft = cur.offsetLeft - 60;
    if (at !== now && state.currentRobotId) { at = now; writeHash(); }
    const head = document.querySelector(".topbar").getBoundingClientRect().bottom;
    $("robot-strip").classList.toggle("is-on", $("robot-tabs").getBoundingClientRect().bottom < head);
  };
  window.addEventListener("scroll", () => { if (!queued) { queued = true; requestAnimationFrame(update); } }, { passive: true });
  window.addEventListener("resize", update);
  window.addEventListener("hashchange", () => {
    const h = readHash();
    if (h.robot && h.robot !== state.currentRobotId && state.site.robots.some((r) => r.id === h.robot)) switchRobot(h.robot);
    if (SECTIONS[h.at]) jump(SECTIONS[h.at]);
  });
  update();
}

async function bootstrap() {
  const [site, suppliers, routes, makers, tw] = await Promise.all(
    ["site", "suppliers", "routes", "makers", "tw"].map((n) => fetch(`data/${n}.json`).then((r) => r.json())));
  Object.assign(state, { site, suppliers, routes });
  const hash = readHash(), old = location.hash.match(/^#section-(\w+)$/)?.[1];
  const first = site.robots.some((r) => r.id === hash.robot) ? hash.robot : "humanoid";

  $("robot-tabs").innerHTML = site.robots.map((r) => `<button type="button" class="robot" data-robot-pick="${esc(r.id)}" aria-pressed="${r.id === first}"><img src="${esc(thumbOf(r))}" width="360" height="270" alt="" /><span><b>${esc(r.name_zh)}</b><small>${makers[r.id].makers.length} 家整機廠</small></span></button>`).join("");
  $("robot-strip").innerHTML = `<div>${site.robots.map((r) => `<button type="button" data-robot-pick="${esc(r.id)}" aria-pressed="${r.id === first}">${esc(r.name_zh)}</button>`).join("")}</div>`;
  document.querySelectorAll("[data-robot-pick]").forEach((b) => b.addEventListener("click", () => { if (b.dataset.robotPick !== state.currentRobotId) switchRobot(b.dataset.robotPick); }));

  const objects = site.robots.reduce((a, r) => a + r.object_count, 0);
  const rows = Object.values(suppliers.by_part_id).reduce((a, l) => a + l.length, 0);
  $("footer-stats").textContent = `${site.robots.length} 類機器人、${objects} 個 3D 構件、${rows} 筆供應商資料`;

  chain = initChain({ site, suppliers, makers, tw, showPartIn3D });
  initRoutes({
    part: (pid) => chain.selectPart(pid, true),
    show3d: goToPart,
    robot: (id) => { ensureRobot(id); },
  });
  initGallery();
  bindViewer();
  $("cats").open = !window.matchMedia("(max-width: 600px)").matches; // 手機先收起來

  const loading = switchRobot(first);
  const to = SECTIONS[hash.at] || SECTIONS[old];
  if (to && to !== "section-viewer") requestAnimationFrame(() => $(to).scrollIntoView({ behavior: "instant" }));
  bindNav();
  await loading;

  // 給自動化檢查用的介面
  window.__ROBOT_APP__ = {
    ...viewer.debug,
    switchRobot,
    applyExplode: viewer.dragExplode,
    selectPartByName: pickObject,
    enterIso: openIso,
    exitIso: goBack,
    selectRoute,
    getRoute,
    getState: () => ({
      robotId: state.currentRobotId,
      explodeValue: state.explodeValue,
      iso: state.iso ? { assembly: state.iso.assembly, value: state.iso.value, target: state.iso.target, openKey: state.iso.openKey } : null,
      ...viewer.debug.counts(),
      selectedObjectName: state.selectedObjectName,
      highlightedPartId: state.highlightedPartId,
      focusKey: state.focusKey,
      posterHidden: $("viewer-poster").hidden,
      loadingHidden: $("viewer-loading").hidden,
    }),
  };
}

// WebP 還沒產的機型，退回原本的 PNG
document.addEventListener("error", (e) => {
  const img = e.target;
  if (img.tagName !== "IMG" || !/\.webp$/.test(img.src)) return;
  img.removeAttribute("srcset");
  img.src = img.src.replace(/thumb\.webp$/, "assembled.png").replace(/-\d+\.webp$/, ".png");
}, true);

bootstrap().catch((err) => {
  console.error("網頁初始化失敗：", err);
  $("viewer-loading-text").textContent = "資料載入失敗，重新整理再試一次。";
});
