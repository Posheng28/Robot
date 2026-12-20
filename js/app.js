import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import { esc, initChain } from "./chain.js";

// ---------- 全域狀態 ----------
const state = {
  site: null,
  suppliers: null,
  robotCache: new Map(),
  currentRobotId: "humanoid",
  currentRobotData: null,
  explodeValue: 0, // 整機：0~200（0~100 整機拆開，100~200 再拆到零件）
  explodeTarget: null,
  iso: null, // 單獨拆開某個模組：{ assembly, value, target }
  selectedObjectName: null,
  highlightedPartId: null,
  routes: null,
  routeBranch: null,
  routeOpt: null,
};

// ---------- Three.js 核心 ----------
let renderer, scene, camera, controls, gltfLoader;
let currentModelRoot = null;
let partNodeMap = new Map(); // objectName -> { node, meta, baseLocalPos, l1Local, l2Local, meshes }
let pickableMeshes = [];
let hoveredMesh = null;
let originalMat = new WeakMap();
let isoMeshes = new Set();
let cableGroup = null;
let cables = []; // { anchors: [entry...], meshes, meta }
let loadToken = 0;

const el = {
  robotTabs: document.getElementById("robot-tabs"),
  viewerStage: document.getElementById("viewer-stage"),
  viewerPoster: document.getElementById("viewer-poster"),
  canvas: document.getElementById("three-canvas"),
  loading: document.getElementById("viewer-loading"),
  loadingText: document.getElementById("viewer-loading-text"),
  tooltip: document.getElementById("hover-tooltip"),
  slider: document.getElementById("explode-slider"),
  stageText: document.getElementById("explode-stage-text"),
  segBtns: Array.from(document.querySelectorAll(".seg-btn")),
  resetCamBtn: document.getElementById("btn-reset-cam"),
  panBtn: document.getElementById("btn-pan"),
  toolbarWhole: document.getElementById("toolbar-whole"),
  toolbarIso: document.getElementById("toolbar-iso"),
  isoName: document.getElementById("iso-name"),
  isoCount: document.getElementById("iso-count"),
  isoSlider: document.getElementById("iso-slider"),
  isoExit: document.getElementById("btn-iso-exit"),
  partChips: document.getElementById("robot-part-chips"),
  partCardBody: document.getElementById("part-card-body"),
  galleryTitleName: document.getElementById("gallery-robot-name"),
  galleryGrid: document.getElementById("gallery-grid"),
  compareTable: document.getElementById("compare-table"),
  routesNav: document.getElementById("routes-nav"),
  routesBody: document.getElementById("routes-body"),
  footerStats: document.getElementById("footer-stats"),
  lightbox: document.getElementById("lightbox"),
  lightboxImg: document.getElementById("lightbox-img"),
  lightboxCaption: document.getElementById("lightbox-caption"),
  lightboxScroll: document.getElementById("lightbox-scroll"),
  stagePick: document.getElementById("stage-pick"),
  lightboxClose: document.getElementById("lightbox-close"),
};

function zhOnly(str) {
  const s = String(str ?? "");
  return Boolean(s) && !s.includes("_") && /[一-鿿]/.test(s);
}

// 規格欄位是空的、「—」或「未公開」就不顯示
function filled(v) {
  const s = String(v ?? "").trim();
  return Boolean(s) && !/^[—\-–／/\s]+$/.test(s);
}

// Blender (+Z 朝上) 向量轉 three.js (+Y 朝上)
function blenderVecToThreeWorld(vec) {
  return new THREE.Vector3(Number(vec?.[0] || 0), Number(vec?.[2] || 0), -Number(vec?.[1] || 0));
}

// ---------- 場景 ----------
function initThree() {
  renderer = new THREE.WebGLRenderer({ canvas: el.canvas, antialias: true, alpha: true, powerPreference: "high-performance" });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 0.95;
  renderer.outputColorSpace = THREE.SRGBColorSpace;

  scene = new THREE.Scene();
  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  pmrem.dispose();

  camera = new THREE.PerspectiveCamera(40, 16 / 9, 0.01, 200);
  camera.position.set(2.4, 1.5, 2.4);

  controls = new OrbitControls(camera, el.canvas);
  controls.enableDamping = true;
  controls.dampingFactor = 0.07;
  controls.minDistance = 0.05;
  controls.maxDistance = 30;
  controls.target.set(0, 0.8, 0);
  controls.addEventListener("start", () => { camTween = null; });
  // 平移：右鍵、中鍵、Shift／Ctrl＋拖曳都可以；觸控板用工具列的「平移」切換
  controls.screenSpacePanning = true;
  controls.mouseButtons = { LEFT: THREE.MOUSE.ROTATE, MIDDLE: THREE.MOUSE.PAN, RIGHT: THREE.MOUSE.PAN };
  el.canvas.addEventListener("contextmenu", (e) => e.preventDefault());

  scene.add(new THREE.HemisphereLight(0xaad8ff, 0x101c30, 0.9));
  const keyLight = new THREE.DirectionalLight(0xeef6ff, 1.8);
  keyLight.position.set(4, 7, 5);
  scene.add(keyLight);
  const rimLight = new THREE.DirectionalLight(0x38d9f5, 1.1);
  rimLight.position.set(-5, 3, -4);
  scene.add(rimLight);

  const grid = new THREE.GridHelper(6, 24, 0x226e8a, 0x102740);
  grid.position.y = -0.002;
  grid.material.transparent = true;
  grid.material.opacity = 0.45;
  scene.add(grid);

  gltfLoader = new GLTFLoader();

  resizeViewer();
  window.addEventListener("resize", resizeViewer);
  if (window.ResizeObserver) new ResizeObserver(() => resizeViewer()).observe(el.canvas);
  setupPointerPicking();
  animate();
}

function resizeViewer() {
  if (!renderer || !camera) return;
  const w = el.canvas.clientWidth || 800;
  const h = el.canvas.clientHeight || 600;
  const pr = Math.min(window.devicePixelRatio || 1, 2);
  if (renderer.getPixelRatio() !== pr) renderer.setPixelRatio(pr);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  renderer.setSize(w, h, false);
}

// ---------- 取景 ----------
const DEFAULT_VIEW_DIR = new THREE.Vector3(0.68, 0.34, 0.72).normalize();
let camTween = null;

// 每個網格外框的 8 個角；有 only 就只算那幾個網格
function framePoints(only) {
  const pts = [];
  currentModelRoot.updateMatrixWorld(true);
  currentModelRoot.traverse((o) => {
    if (!o.isMesh || !o.geometry || !o.visible) return;
    if (only && !only.has(o)) return;
    if (!o.geometry.boundingBox) o.geometry.computeBoundingBox();
    const b = o.geometry.boundingBox;
    for (let i = 0; i < 8; i++) {
      pts.push(new THREE.Vector3(i & 1 ? b.max.x : b.min.x, i & 2 ? b.max.y : b.min.y, i & 4 ? b.max.z : b.min.z).applyMatrix4(o.matrixWorld));
    }
  });
  return pts;
}

const FRAME_FILL_Y = 0.8;
const FRAME_FILL_X = 0.86;

function frameModel(opts = {}) {
  if (!currentModelRoot) return;
  const pts = framePoints(state.iso ? isoMeshes : null);
  if (!pts.length) return;
  const box = new THREE.Box3().setFromPoints(pts);
  const center = box.getCenter(new THREE.Vector3());

  const dir = opts.useDefaultDir ? DEFAULT_VIEW_DIR.clone() : camera.position.clone().sub(controls.target).normalize();
  if (dir.lengthSq() < 1e-6) dir.copy(DEFAULT_VIEW_DIR);
  const right = new THREE.Vector3().crossVectors(new THREE.Vector3(0, 1, 0), dir);
  if (right.lengthSq() < 1e-6) right.set(1, 0, 0);
  right.normalize();
  const up = new THREE.Vector3().crossVectors(dir, right).normalize();

  const tanV = Math.tan((camera.fov * Math.PI) / 360);
  const tanH = tanV * camera.aspect;

  // 用暫時的相機投影幾次，把外框調到畫面中間
  const tmp = camera.clone();
  const target = center.clone();
  let dist = box.getSize(new THREE.Vector3()).length() / 2 / Math.min(tanV, tanH) + 0.01;
  const p = new THREE.Vector3();
  for (let iter = 0; iter < 6; iter++) {
    tmp.position.copy(target).addScaledVector(dir, dist);
    tmp.up.set(0, 1, 0);
    tmp.lookAt(target);
    tmp.updateMatrixWorld(true);
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity, behind = false;
    for (const q of pts) {
      p.copy(q).project(tmp);
      if (p.z > 1 || p.z < -1) { behind = true; break; }
      x0 = Math.min(x0, p.x); x1 = Math.max(x1, p.x);
      y0 = Math.min(y0, p.y); y1 = Math.max(y1, p.y);
    }
    if (behind) { dist *= 1.6; continue; }
    target.addScaledVector(right, ((x0 + x1) / 2) * dist * tanH);
    target.addScaledVector(up, ((y0 + y1) / 2) * dist * tanV);
    const s = Math.max((y1 - y0) / (FRAME_FILL_Y * 2), (x1 - x0) / (FRAME_FILL_X * 2));
    dist *= s;
    if (Math.abs(s - 1) < 0.01) break;
  }
  dist = Math.max(dist, controls.minDistance);
  const pos = target.clone().addScaledVector(dir, dist);
  controls.maxDistance = Math.max(30, dist * 2.5);

  if (opts.instant) {
    camTween = null;
    camera.position.copy(pos);
    controls.target.copy(target);
    controls.update();
    camera.updateMatrixWorld();
  } else {
    camTween = { fromPos: camera.position.clone(), fromTarget: controls.target.clone(), toPos: pos, toTarget: target, t: 0 };
  }
}

function stepCamTween() {
  if (!camTween) return;
  camTween.t = Math.min(1, camTween.t + 0.06);
  const k = 1 - Math.pow(1 - camTween.t, 3);
  camera.position.lerpVectors(camTween.fromPos, camTween.toPos, k);
  controls.target.lerpVectors(camTween.fromTarget, camTween.toTarget, k);
  if (camTween.t >= 1) camTween = null;
}

// ---------- 爆炸 ----------
const ISO_GAIN = 1.25; // 單獨拆開時拉得比全部拆開再開一點

function placeParts() {
  const iso = state.iso;
  const t1 = Math.min(state.explodeValue / 100, 1);
  const t2 = Math.max((state.explodeValue - 100) / 100, 0);
  for (const entry of partNodeMap.values()) {
    if (!entry.node) continue;
    entry.node.position.copy(entry.baseLocalPos);
    if (iso) {
      if (entry.meta.assembly === iso.assembly) entry.node.position.addScaledVector(entry.l2Local, (iso.value / 100) * ISO_GAIN);
      continue;
    }
    if (t1 > 0) entry.node.position.addScaledVector(entry.l1Local, t1);
    if (t2 > 0) entry.node.position.addScaledVector(entry.l2Local, t2);
  }
  updateCables();
}

function explodeLabel(v) {
  if (v <= 1) return "組裝";
  if (v < 100) return `整機拆開 ${Math.round(v)}%`;
  if (v === 100) return "整機拆開";
  if (v < 200) return `拆到零件 ${Math.round(v - 100)}%`;
  return "全部拆開";
}

function applyExplode(val) {
  state.explodeValue = Math.max(0, Math.min(200, val));
  placeParts();
  el.slider.value = String(Math.round(state.explodeValue));
  el.stageText.textContent = explodeLabel(state.explodeValue);
  el.segBtns.forEach((btn) => btn.classList.toggle("active", Math.abs(state.explodeValue - Number(btn.dataset.explode)) <= 2));
}

function applyIso(val) {
  if (!state.iso) return;
  state.iso.value = Math.max(0, Math.min(100, val));
  el.isoSlider.value = String(Math.round(state.iso.value));
  placeParts();
}

function animate() {
  requestAnimationFrame(animate);
  if (state.iso && state.iso.target !== null) {
    const d = state.iso.target - state.iso.value;
    if (Math.abs(d) < 0.5) {
      applyIso(state.iso.target);
      state.iso.target = null;
      frameModel();
    } else applyIso(state.iso.value + d * 0.14);
  } else if (state.explodeTarget !== null) {
    const diff = state.explodeTarget - state.explodeValue;
    if (Math.abs(diff) < 0.6) {
      applyExplode(state.explodeTarget);
      state.explodeTarget = null;
      frameModel();
    } else applyExplode(state.explodeValue + diff * 0.16);
  }
  stepCamTween();
  controls.update();
  renderer.render(scene, camera);
}

// ---------- 模組（同一個 assembly 的零件） ----------
function moduleInfo(robotData, assembly) {
  const objs = robotData.objects.filter((o) => o.assembly === assembly);
  const withZh = objs.find((o) => zhOnly(o.module_zh));
  const specObj = objs.find((o) => o.spec_idx >= 0);
  return {
    assembly,
    objs,
    name: withZh ? withZh.module_zh : objs[0]?.label_zh || "",
    spec: specObj ? robotData.specs[specObj.spec_idx] : null,
    region: objs.find((o) => o.region_zh)?.region_zh || "其他",
  };
}

function enterIso(assembly) {
  const robotData = state.currentRobotData;
  if (!robotData || !currentModelRoot) return;
  const info = moduleInfo(robotData, assembly);
  if (!info.objs.length) return;
  state.explodeTarget = null;
  state.highlightedPartId = null;
  updateActiveChip(null);
  state.iso = { assembly, value: 0, target: info.objs.length > 1 ? 100 : null };
  isoMeshes = new Set();
  for (const o of info.objs) partNodeMap.get(o.name)?.meshes.forEach((m) => isoMeshes.add(m));
  el.isoName.textContent = info.name;
  el.isoCount.textContent = info.objs.length > 1 ? `模型拆成 ${info.objs.length} 個構件` : "單一構件";
  el.isoSlider.disabled = info.objs.length < 2;
  el.toolbarWhole.hidden = true;
  el.toolbarIso.hidden = false;
  if (cableGroup) cableGroup.visible = false;
  applyIso(0);
  refreshHighlights();
  frameModel();
  if (isStacked()) el.viewerStage.scrollIntoView({ behavior: "smooth" });
}

function exitIso() {
  if (!state.iso) return;
  state.iso = null;
  isoMeshes = new Set();
  el.toolbarWhole.hidden = false;
  el.toolbarIso.hidden = true;
  if (cableGroup) cableGroup.visible = true;
  applyExplode(state.explodeValue);
  refreshHighlights();
  frameModel();
}

// ---------- 材質：高亮、淡化 ----------
function cloneMaterialsForNode(root) {
  // 每個網格獨立材質，高亮才不會連帶染色；半透明外殼調淡，看得到裡面
  const tune = (m) => {
    const c = m.clone();
    // 頭部面罩要保持燻黑，不跟其他外殼一起調透
    if (/visor/i.test(c.name || "")) {
      c.transparent = false;
      c.opacity = 1;
      c.depthWrite = true;
      if ("transmission" in c) c.transmission = 0;
      return c;
    }
    const isGlass = c.transparent || (c.opacity !== undefined && c.opacity < 0.98) || (c.transmission && c.transmission > 0.05);
    if (isGlass) {
      c.transparent = true;
      c.opacity = Math.min(c.opacity ?? 0.25, 0.24);
      c.depthWrite = false;
      if ("transmission" in c) c.transmission = 0;
      if ("emissiveIntensity" in c) c.emissiveIntensity = Math.min(c.emissiveIntensity ?? 0.3, 0.28);
      c.userData.isGlass = true;
    }
    return c;
  };
  root.traverse((obj) => {
    if (!obj.isMesh || !obj.material) return;
    obj.material = Array.isArray(obj.material) ? obj.material.map(tune) : tune(obj.material);
  });
}

// mode：null 原樣、"select" 選中、"part" 同類、"hover"、"dim" 變暗、"ghost" 幾乎透明
const LIFT_COLOR = new THREE.Color(0x8796a8);
function setMeshLook(mesh, mode) {
  const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
  for (const m of mats) {
    if (!m || !("emissive" in m)) continue;
    if (!originalMat.has(m)) {
      originalMat.set(m, {
        emissive: m.emissive.clone(),
        intensity: m.emissiveIntensity ?? 1,
        base: m.color ? m.color.clone() : null,
        opacity: m.opacity,
        transparent: m.transparent,
        depthWrite: m.depthWrite,
      });
    }
    const o = originalMat.get(m);
    m.transparent = o.transparent;
    m.opacity = o.opacity;
    m.depthWrite = o.depthWrite;
    if (o.base) m.color.copy(o.base);
    m.emissive.copy(o.emissive);
    m.emissiveIntensity = o.intensity;
    if (mode === "lift" && o.base && !/visor/i.test(m.name || "")) {
      const lum = 0.2126 * o.base.r + 0.7152 * o.base.g + 0.0722 * o.base.b;
      if (lum < 0.06) m.color.lerp(LIFT_COLOR, 0.55 - lum * 4);
    }
    if (mode === "ghost") {
      m.transparent = true;
      m.opacity = Math.min(o.opacity, 1) * 0.025;
      if (o.base) m.color.multiplyScalar(0.5);
      m.depthWrite = false;
      m.emissiveIntensity = 0;
    } else if (mode === "dim") {
      if (o.base) m.color.multiplyScalar(0.45);
      m.emissiveIntensity = o.intensity * 0.4;
    } else if (mode === "select" || mode === "part" || mode === "hover") {
      const hex = mode === "part" ? 0xf2a93b : 0x38d9f5;
      m.emissive.setHex(hex);
      m.emissiveIntensity = mode === "select" ? 0.9 : mode === "part" ? 0.65 : 0.38;
      // 半透明外殼只微亮，不要變成一整顆實心色塊
      if (m.userData?.isGlass) {
        m.emissiveIntensity *= 0.25;
        m.opacity = Math.min(o.opacity + 0.06, 0.32);
      }
    }
    m.needsUpdate = true;
  }
}

function refreshHighlights() {
  // 模型裡有些裝飾網格（發光環等）不在零件清單，單獨拆開時一樣要淡化
  if (currentModelRoot) {
    currentModelRoot.traverse((o) => {
      if (!o.isMesh || o.userData.partMeta) return;
      setMeshLook(o, state.iso || (state.highlightedPartId && !state.selectedObjectName) ? "ghost" : null);
    });
  }
  const sel = state.selectedObjectName;
  const pid = state.highlightedPartId;
  const anyFocus = Boolean(sel || pid);
  for (const [name, entry] of partNodeMap.entries()) {
    const ghost = state.iso && !entry.meshes.some((m) => isoMeshes.has(m));
    for (const m of entry.meshes) {
      if (ghost) setMeshLook(m, "ghost");
      else if (name === sel) setMeshLook(m, "select");
      else if (!sel && pid && entry.meta.part_id === pid) setMeshLook(m, "part");
      else if (!sel && pid) setMeshLook(m, "ghost");
      else if (m === hoveredMesh) setMeshLook(m, "hover");
      else setMeshLook(m, state.iso ? "lift" : anyFocus ? "dim" : null);
    }
  }
}

// ---------- 點選 ----------
const raycaster = new THREE.Raycaster();
const pointer = new THREE.Vector2();

function isGlassMesh(mesh) {
  const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
  return mats.every((m) => m?.userData?.isGlass);
}

function pickHits(clientX, clientY) {
  if (!pickableMeshes.length) return [];
  camera.updateMatrixWorld();
  currentModelRoot?.updateMatrixWorld(true);
  const rect = el.canvas.getBoundingClientRect();
  pointer.x = ((clientX - rect.left) / rect.width) * 2 - 1;
  pointer.y = -((clientY - rect.top) / rect.height) * 2 + 1;
  raycaster.setFromCamera(pointer, camera);
  const list = state.iso ? pickableMeshes.filter((m) => isoMeshes.has(m)) : pickableMeshes.filter((m) => m.visible && (!m.parent || m.parent.visible));
  return raycaster.intersectObjects(list, false);
}

// 半透明外殼看起來像空的，點下去選後面看得見的零件；後面沒東西才選外殼
function pickAt(clientX, clientY) {
  const hits = pickHits(clientX, clientY);
  if (!hits.length) return null;
  const solid = hits.find((h) => !isGlassMesh(h.object));
  return (solid || hits[0]).object;
}

function worldToClient(v) {
  const rect = el.canvas.getBoundingClientRect();
  const p = v.clone().project(camera);
  return {
    x: rect.left + ((p.x + 1) / 2) * rect.width,
    y: rect.top + ((1 - p.y) / 2) * rect.height,
    inView: Math.abs(p.x) <= 1 && Math.abs(p.y) <= 1 && p.z >= -1 && p.z <= 1,
  };
}

// 自我檢查：每個零件找一個面向相機的三角形，投影到螢幕再打射線，射線要穿過同一件
function pickSelfCheck(maxParts = 500) {
  const out = { checked: 0, ok: 0, firstHit: 0, misses: [] };
  camera.updateMatrixWorld();
  currentModelRoot?.updateMatrixWorld(true);
  const camPos = new THREE.Vector3().setFromMatrixPosition(camera.matrixWorld);
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
  const n = new THREE.Vector3(), m = new THREE.Vector3(), toCam = new THREE.Vector3();
  for (const [name, entry] of partNodeMap.entries()) {
    if (out.checked >= maxParts) break;
    const mesh = entry.meshes.find((x) => x.visible && pickableMeshes.includes(x));
    const pos = mesh?.geometry?.attributes?.position;
    if (!pos) continue;
    const idx = mesh.geometry.index;
    const triCount = idx ? idx.count / 3 : pos.count / 3;
    let found = null;
    for (let k = 0; k < Math.min(triCount, 60) && !found; k++) {
      const t = Math.floor((k * triCount) / Math.min(triCount, 60));
      a.fromBufferAttribute(pos, idx ? idx.getX(t * 3) : t * 3).applyMatrix4(mesh.matrixWorld);
      b.fromBufferAttribute(pos, idx ? idx.getX(t * 3 + 1) : t * 3 + 1).applyMatrix4(mesh.matrixWorld);
      c.fromBufferAttribute(pos, idx ? idx.getX(t * 3 + 2) : t * 3 + 2).applyMatrix4(mesh.matrixWorld);
      n.subVectors(c, b).cross(m.subVectors(a, b));
      if (n.lengthSq() < 1e-14) continue;
      const mid = a.clone().add(b).add(c).multiplyScalar(1 / 3);
      toCam.subVectors(camPos, mid);
      if (n.normalize().dot(toCam.normalize()) < 0.3) continue;
      const s = worldToClient(mid);
      if (s.inView) found = s;
    }
    if (!found) continue;
    out.checked += 1;
    const hits = pickHits(found.x, found.y);
    if (hits.some((h) => h.object.userData.partMeta?.name === name)) out.ok += 1;
    else if (out.misses.length < 10) out.misses.push({ name, x: Math.round(found.x), y: Math.round(found.y), got: hits[0]?.object.userData.partMeta?.name ?? null });
    if (hits[0]?.object.userData.partMeta?.name === name) out.firstHit += 1;
  }
  out.pass = out.checked > 0 && out.ok === out.checked;
  return out;
}

function setupPointerPicking() {
  let downX = 0;
  let downY = 0;
  el.canvas.addEventListener("pointerdown", (e) => { downX = e.clientX; downY = e.clientY; });

  el.canvas.addEventListener("pointermove", (e) => {
    const hit = pickAt(e.clientX, e.clientY);
    if (hit !== hoveredMesh) {
      hoveredMesh = hit;
      refreshHighlights();
    }
    if (hit && hit.userData.partMeta) {
      const meta = hit.userData.partMeta;
      const rect = el.viewerStage.getBoundingClientRect();
      el.tooltip.textContent = zhOnly(meta.part_zh) && meta.part_zh !== meta.label_zh ? `${meta.label_zh}（${meta.part_zh}）` : meta.label_zh;
      el.tooltip.style.left = `${Math.min(e.clientX - rect.left + 14, rect.width - 270)}px`;
      el.tooltip.style.top = `${Math.max(e.clientY - rect.top - 36, 8)}px`;
      el.tooltip.hidden = false;
      el.canvas.style.cursor = "pointer";
    } else {
      el.tooltip.hidden = true;
      el.canvas.style.cursor = "grab";
    }
  });

  el.canvas.addEventListener("pointerleave", () => {
    hoveredMesh = null;
    el.tooltip.hidden = true;
    refreshHighlights();
  });

  el.canvas.addEventListener("pointerup", (e) => {
    if (Math.hypot(e.clientX - downX, e.clientY - downY) > 6) return; // 在拖曳旋轉
    const hit = pickAt(e.clientX, e.clientY);
    if (hit && hit.userData.partMeta) selectPartByName(hit.userData.partMeta.name);
  });
}

// ---------- 線束：沿著各關節的驅動板接過去，拆開時跟著拉長 ----------
// 每條：[ [assembly, 零件名尾碼 或 ""], ... ]，meta 用模型裡原本那條線束的資料
function cableRoutes(robotId) {
  const R = [];
  if (robotId === "quadruped") {
    for (const P of ["FL", "FR", "RL", "RR"]) {
      R.push({ meta: `${P}_leg_harness`, pts: [["body/controller", ""], [`leg_${P}/hip_abduct`, "driver"], [`leg_${P}/hip_pitch`, "driver"], [`leg_${P}/knee_motor`, "driver"]] });
    }
    R.push({ meta: "body_harness", pts: [["body/battery", "bms_board"], ["body/controller", ""], ["body/compute", "compute_board"], ["head/lidar", ""]] });
    R.push({ meta: "body_harness", pts: [["body/compute", "compute_board"], ["head/camera", ""]] });
  } else if (robotId === "humanoid") {
    for (const [L, side] of [["L", "left"], ["R", "right"]]) {
      const arm = `${side}_arm`;
      R.push({ meta: `${L}_arm_harness`, pts: [["torso/compute", ""], [`${arm}/shoulder_pitch`, "driver"], [`${arm}/shoulder_roll`, "driver"], [`${arm}/shoulder_yaw`, "driver"], [`${arm}/elbow`, "driver"], [`${arm}/wrist_roll`, "driver"], [`${arm}/wrist_1`, "driver"], [`${side}_hand`, ""]] });
      const leg = `${side}_leg`;
      R.push({ meta: `${L}_leg_harness`, pts: [["pelvis/waist_yaw", "driver"], [`${leg}/hip_yaw`, "driver"], [`${leg}/hip_roll`, "driver"], [`${leg}/hip_pitch`, "driver"], [`${leg}/knee`, "driver"], [`${leg}/ankle_1`, "driver"]] });
    }
    R.push({ meta: "torso_harness", pts: [["pelvis/waist_yaw", "driver"], ["pelvis/waist_roll", "driver"], ["pelvis/waist_pitch", "driver"], ["torso/battery", ""], ["torso/compute", ""]], back: true });
  } else if (robotId === "wheeled") {
    R.push({ meta: "__wheeled_harness", pts: [["power_bay/battery", ""], ["power_bay/bms", ""], ["compute_bay/controller", ""], ["mobility/drive_L", "driver"]] });
    R.push({ meta: "__wheeled_harness", pts: [["compute_bay/controller", ""], ["mobility/drive_R", "driver"]] });
    R.push({ meta: "__wheeled_harness", pts: [["compute_bay/compute", ""], ["perception/lidar_front", ""]] });
    R.push({ meta: "__wheeled_harness", pts: [["compute_bay/compute", ""], ["perception/lidar_rear", ""]] });
    R.push({ meta: "__wheeled_harness", pts: [["compute_bay/compute", ""], ["perception/camera_L", ""]] });
    R.push({ meta: "__wheeled_harness", pts: [["compute_bay/compute", ""], ["perception/camera_R", ""]] });
  }
  return R;
}

// 這幾個是模型裡畫得太草的線束，換成上面的即時線束
const REPLACED_HARNESS = /^(FL|FR|RL|RR)_leg_harness$|^body_harness$|^[LR]_(arm|leg)_harness$|^torso_harness$/;

const CABLE_MAT = new THREE.MeshStandardMaterial({ color: 0x1d2229, metalness: 0.1, roughness: 0.55 });
const CABLE_STRIPE = new THREE.MeshStandardMaterial({ color: 0xd08a2c, metalness: 0.1, roughness: 0.5 });
const PLUG_MAT = new THREE.MeshStandardMaterial({ color: 0xb8c2cc, metalness: 0.85, roughness: 0.3 });
let cableRadius = 0.005;
let modelAxis = new THREE.Vector3();

function anchorEntry(robotData, asm, suffix) {
  const objs = robotData.objects.filter((o) => o.assembly === asm);
  const o = (suffix && objs.find((x) => x.name === suffix || x.name.endsWith("." + suffix))) || objs[0];
  return o ? partNodeMap.get(o.name) : null;
}

function buildCables(robotData, modelHeight) {
  cableGroup = new THREE.Group();
  cableGroup.name = "__cables";
  scene.add(cableGroup);
  cables = [];
  cableRadius = Math.min(Math.max(modelHeight * 0.0038, 0.0032), 0.008);

  for (const route of cableRoutes(robotData.id)) {
    const anchors = route.pts.map(([a, s]) => anchorEntry(robotData, a, s)).filter(Boolean);
    if (anchors.length < 2) continue;
    let entry = partNodeMap.get(route.meta);
    if (!entry) {
      // 模型裡沒有線束（輪型）：補一筆線束資料讓它也能點
      const meta = { name: route.meta, part_id: "harness", group: "structure", part_zh: "線束與連接器", label_zh: "動力與訊號線束", assembly: "harness", module_zh: "", spec_idx: -1, explode_l1: [0, 0, 0], explode_l2: [0, 0, 0] };
      robotData.objects.push(meta);
      entry = { node: null, meta, baseLocalPos: new THREE.Vector3(), l1Local: new THREE.Vector3(), l2Local: new THREE.Vector3(), meshes: [] };
      partNodeMap.set(meta.name, entry);
    }
    const main = new THREE.Mesh(new THREE.BufferGeometry(), CABLE_MAT.clone());
    const stripe = new THREE.Mesh(new THREE.BufferGeometry(), CABLE_STRIPE.clone());
    const plugs = anchors.map(() => new THREE.Mesh(new THREE.CylinderGeometry(cableRadius * 2.1, cableRadius * 2.1, cableRadius * 5, 12), PLUG_MAT.clone()));
    for (const m of [main, stripe, ...plugs]) {
      m.userData.partMeta = entry.meta;
      entry.meshes.push(m);
      pickableMeshes.push(m);
      cableGroup.add(m);
    }
    cables.push({ anchors, main, stripe, plugs, back: Boolean(route.back) });
  }
  updateCables();
}

const _box = new THREE.Box3();
function anchorPoint(entry) {
  _box.setFromObject(entry.node);
  return _box.getCenter(new THREE.Vector3());
}

function updateCables() {
  if (!cables.length || (cableGroup && !cableGroup.visible)) return;
  for (const c of cables) {
    const P = c.anchors.map(anchorPoint);
    // 兩個接點中間往外拱一點，不要直直穿過馬達
    const ctrl = [P[0]];
    for (let i = 1; i < P.length; i++) {
      const a = P[i - 1], b = P[i];
      const mid = a.clone().add(b).multiplyScalar(0.5);
      // 軀幹中線上的線束往背後拱（模型正面是 +Z），不要往前凸出來
      const out = c.back ? new THREE.Vector3(0, 0, -1) : new THREE.Vector3(mid.x - modelAxis.x, 0, mid.z - modelAxis.z);
      if (out.lengthSq() < 1e-8) out.set(0, 0, -1);
      out.normalize();
      const len = a.distanceTo(b);
      mid.addScaledVector(out, Math.min(len * 0.22, cableRadius * 14) + cableRadius * 2);
      mid.y += Math.min(len * 0.06, cableRadius * 4);
      ctrl.push(mid, b);
    }
    const curve = new THREE.CatmullRomCurve3(ctrl, false, "centripetal");
    const segs = Math.max(24, ctrl.length * 14);
    c.main.geometry.dispose();
    c.main.geometry = new THREE.TubeGeometry(curve, segs, cableRadius, 10, false);
    // 第二條細線（橘色動力線）貼著主線束繞
    const twist = [];
    const frames = curve.computeFrenetFrames(segs, false);
    for (let i = 0; i <= segs; i++) {
      const t = i / segs;
      const ang = t * Math.PI * 2 * Math.max(3, ctrl.length * 1.5);
      const p = curve.getPointAt(t);
      p.addScaledVector(frames.normals[i], Math.cos(ang) * cableRadius * 1.05);
      p.addScaledVector(frames.binormals[i], Math.sin(ang) * cableRadius * 1.05);
      twist.push(p);
    }
    c.stripe.geometry.dispose();
    c.stripe.geometry = new THREE.TubeGeometry(new THREE.CatmullRomCurve3(twist), segs * 2, cableRadius * 0.42, 6, false);
    // 接頭：放在每個接點，朝線的方向
    P.forEach((p, i) => {
      const plug = c.plugs[i];
      const dirT = i === 0 ? curve.getTangentAt(0.001) : i === P.length - 1 ? curve.getTangentAt(0.999) : P[Math.min(i + 1, P.length - 1)].clone().sub(P[i - 1]).normalize();
      plug.position.copy(p);
      plug.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dirT.normalize());
    });
  }
}

function disposeCables() {
  if (!cableGroup) return;
  scene.remove(cableGroup);
  cableGroup.traverse((o) => {
    if (o.isMesh) {
      o.geometry?.dispose();
      o.material?.dispose?.();
    }
  });
  cableGroup = null;
  cables = [];
}

// ---------- 載入機器人 ----------
async function fetchRobotData(robotId) {
  if (state.robotCache.has(robotId)) return state.robotCache.get(robotId);
  const res = await fetch(`data/robots/${robotId}.json`);
  if (!res.ok) throw new Error(`無法載入 ${robotId} 資料（HTTP ${res.status}）`);
  const data = await res.json();
  state.robotCache.set(robotId, data);
  return data;
}

function disposeCurrentModel() {
  disposeCables();
  if (!currentModelRoot) return;
  scene.remove(currentModelRoot);
  currentModelRoot.traverse((obj) => {
    if (obj.isMesh) {
      obj.geometry?.dispose();
      (Array.isArray(obj.material) ? obj.material : [obj.material]).forEach((m) => m?.dispose?.());
    }
  });
  currentModelRoot = null;
  partNodeMap.clear();
  pickableMeshes = [];
  hoveredMesh = null;
  originalMat = new WeakMap();
}

async function switchRobot(robotId) {
  const token = ++loadToken;
  state.currentRobotId = robotId;
  state.selectedObjectName = null;
  state.highlightedPartId = null;
  state.explodeTarget = null;
  state.explodeValue = 0;
  state.iso = null;
  isoMeshes = new Set();
  el.toolbarWhole.hidden = false;
  el.toolbarIso.hidden = true;

  el.robotTabs.querySelectorAll(".robot-tab").forEach((btn) => {
    const active = btn.dataset.robot === robotId;
    btn.classList.toggle("active", active);
    btn.setAttribute("aria-selected", active ? "true" : "false");
  });

  state.chain?.setRobot(robotId); // 「誰賣整機」跟著換成同一種機器人

  const summary = state.site.robots.find((r) => r.id === robotId);
  if (summary) {
    el.viewerPoster.src = summary.poster;
    el.viewerPoster.alt = `${summary.name_zh} 組裝預覽圖`;
    el.viewerPoster.classList.remove("hidden");
    el.loadingText.textContent = `載入 ${summary.name_zh} 3D 模型（${summary.glb_mb} MB）…`;
    el.loading.classList.remove("hidden");
    renderGallery(summary);
  }

  const robotData = await fetchRobotData(robotId);
  if (token !== loadToken) return;
  state.currentRobotData = robotData;

  renderPartChips(robotData);
  renderOverviewCard(robotData);
  el.slider.value = "0";
  el.stageText.textContent = explodeLabel(0);
  el.segBtns.forEach((b) => b.classList.toggle("active", b.dataset.explode === "0"));

  disposeCurrentModel();
  try {
    const gltf = await gltfLoader.loadAsync(robotData.glb);
    if (token !== loadToken) return;

    const root = gltf.scene;
    cloneMaterialsForNode(root);
    scene.add(root);
    currentModelRoot = root;

    // 置中、底部貼齊地板
    root.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(root);
    const center = box.getCenter(new THREE.Vector3());
    root.position.x -= center.x;
    root.position.z -= center.z;
    root.position.y -= box.min.y;
    root.updateMatrixWorld(true);
    modelAxis.set(0, 0, 0);

    // GLTFLoader 會把節點名的「.」等符號拿掉，原名和處理後的名字都對照
    const objByName = new Map();
    for (const o of robotData.objects) {
      objByName.set(o.name, o);
      const sanitized = THREE.PropertyBinding.sanitizeNodeName(o.name);
      if (sanitized && !objByName.has(sanitized)) objByName.set(sanitized, o);
    }
    const parentInv = new THREE.Matrix4();
    const invRot = new THREE.Matrix3();

    root.traverse((node) => {
      const meta = objByName.get(node.name);
      if (!meta || partNodeMap.has(meta.name)) return;
      const l1Local = blenderVecToThreeWorld(meta.explode_l1);
      const l2Local = blenderVecToThreeWorld(meta.explode_l2);
      if (node.parent) {
        parentInv.copy(node.parent.matrixWorld).invert();
        invRot.setFromMatrix4(parentInv);
        l1Local.applyMatrix3(invRot);
        l2Local.applyMatrix3(invRot);
      }
      const replaced = REPLACED_HARNESS.test(meta.name);
      const meshes = [];
      const take = (ch) => {
        if (!ch.isMesh) return;
        ch.userData.partMeta = meta;
        if (replaced) { ch.visible = false; return; }
        meshes.push(ch);
        pickableMeshes.push(ch);
      };
      if (node.isMesh) take(node);
      else node.traverse(take);
      partNodeMap.set(meta.name, { node, meta, baseLocalPos: node.position.clone(), l1Local, l2Local, meshes });
    });

    buildCables(robotData, box.max.y - box.min.y);
    frameModel({ useDefaultDir: true, instant: true });
    refreshHighlights();

    el.loading.classList.add("hidden");
    el.viewerPoster.classList.add("hidden");
  } catch (err) {
    console.error("GLB 載入失敗：", err);
    el.loadingText.textContent = "3D 模型載入失敗，先顯示組裝圖（要用本機伺服器開，見 README.md）";
  }
}

// ---------- 零件類別 ----------
function renderPartChips(robotData) {
  const { parts, groups } = state.site.taxonomy;
  const placesOf = new Map();
  for (const o of robotData.objects) placesOf.set(o.part_id, (placesOf.get(o.part_id) || new Set()).add(o.assembly));
  el.partChips.innerHTML = Object.keys(robotData.part_id_counts)
    .map((pid) => {
      const cnt = placesOf.get(pid)?.size || 0;
      const p = parts[pid] || { zh: "其他零件", group: "structure" };
      const col = groups[p.group]?.color || "#8A93A3";
      return `<button type="button" class="part-chip" data-part-id="${esc(pid)}"><span class="chip-dot" style="background:${esc(col)}"></span><span>${esc(p.zh)}</span><span class="chip-count" title="${cnt} 個部位用到">${cnt}</span></button>`;
    })
    .join("");
  el.partChips.querySelectorAll(".part-chip").forEach((btn) => {
    btn.addEventListener("click", () => selectByPartId(btn.dataset.partId));
  });
}

// ---------- 右欄：總覽 ----------
function specBrief(sp) {
  if (!sp) return "";
  return [sp.motor_type, sp.transmission].filter((v) => filled(v) && !/^未公開/.test(v)).join("＋");
}

function renderOverviewCard(robotData) {
  // 關節模組清單：有中文模組名、兩個零件以上的 assembly，依規格表的部位分組
  const seen = new Set();
  const groupsByRegion = new Map();
  for (const o of robotData.objects) {
    if (seen.has(o.assembly)) continue;
    seen.add(o.assembly);
    const info = moduleInfo(robotData, o.assembly);
    if (info.objs.length < 2 || !zhOnly(info.name)) continue;
    const region = info.spec?.region && zhOnly(info.spec.region) ? info.spec.region : info.region;
    if (!groupsByRegion.has(region)) groupsByRegion.set(region, []);
    groupsByRegion.get(region).push(info);
  }

  const listHtml = [...groupsByRegion.entries()]
    .map(([region, list]) => `
      <div class="module-region">${esc(region)}</div>
      ${list
        .map((info) => `
        <button type="button" class="module-row" data-assembly="${esc(info.assembly)}">
          <span class="module-name">${esc(info.name)}</span>
          <span class="module-go">單獨拆開</span>
          <span class="module-sub">${esc(specBrief(info.spec) || `${info.objs.length} 個構件`)}</span>
        </button>`)
        .join("")}`)
    .join("");

  setStagePick("");
  el.partCardBody.innerHTML = `
    <div class="card-kicker">整機</div>
    <h3 class="card-title">${esc(robotData.name_zh)}</h3>
    <p class="card-lead">${esc(robotData.summary)}</p>
    <ol class="howto">
      <li>下方按「整機拆開」看各模組怎麼分開</li>
      <li>點模型上的零件，這裡會出現它的規格和供應商</li>
      <li>想看單一關節裡面，點下面清單的「單獨拆開」</li>
    </ol>
    <div class="card-section">
      <h4 class="card-section-title">關節模組（${seen.size ? [...groupsByRegion.values()].reduce((a, l) => a + l.length, 0) : 0} 個）</h4>
      ${listHtml || `<div class="empty-note">這個機型沒有可單獨拆開的模組。</div>`}
    </div>
  `;
  el.partCardBody.querySelectorAll(".module-row").forEach((btn) => {
    btn.addEventListener("click", () => {
      enterIso(btn.dataset.assembly);
      const first = robotData.objects.find((o) => o.assembly === btn.dataset.assembly);
      if (first) selectPartByName(first.name);
    });
  });
}

// 供應商標籤：做的是零件、模組或只是轉投資，先講清楚再標進度
function statusHtml(s) {
  return `<span class="status-set">${s.role ? `<span class="role-tag">${esc(s.role)}</span>` : ""}${s.status ? `<span class="status-badge status-${esc(s.status)}">${esc(s.status)}</span>` : ""}</span>`;
}

// 單欄版面（平板以下）：卡片在模型下面，用模型底部的按鈕帶過去
const isStacked = () => window.matchMedia("(max-width: 1180px)").matches;
function setStagePick(name) {
  el.stagePick.hidden = !name;
  if (name) el.stagePick.innerHTML = `<b>${esc(name)}</b><span>看規格與供應商 ↓</span>`;
}

// ---------- 右欄：零件卡 ----------
function dofText(sp) {
  const d = Number(sp.dof);
  const q = Number(sp.qty);
  if (!d) return "";
  if (q > 1) return `每組 ${d} 軸 × ${q} 組＝${d * q} 軸`;
  return `${d} 軸`;
}

// 規格文字小工具：只在括號外面切、括號內容變淡、抓數字
function splitTop(str, seps = "；") {
  const out = [];
  let depth = 0, cur = "";
  for (const ch of String(str ?? "")) {
    if (ch === "（") depth++;
    else if (ch === "）" && depth > 0) depth--;
    if (depth === 0 && seps.includes(ch)) { if (cur.trim()) out.push(cur.trim()); cur = ""; continue; }
    cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

function stripParen(s) {
  let t = String(s ?? ""), prev;
  do { prev = t; t = t.replace(/（[^（）]*）/g, ""); } while (t !== prev);
  return t.split("（")[0].trim();
}

function shortText(v) { return stripParen(splitTop(v, "；")[0] || ""); }

function hedgeOf(v) {
  const s = String(v ?? "");
  return /估/.test(s) ? "估" : /可能|推定/.test(s) ? "可能" : "";
}

function softParenHtml(s) {
  let out = "", buf = "", depth = 0;
  for (const ch of String(s ?? "")) {
    if (ch === "（") { if (depth === 0) { out += esc(buf); buf = ""; } depth++; buf += ch; continue; }
    if (ch === "）" && depth > 0) {
      depth--; buf += ch;
      if (depth === 0) { out += `<span class="soft">${esc(buf)}</span>`; buf = ""; }
      continue;
    }
    buf += ch;
  }
  return out + (depth ? `<span class="soft">${esc(buf)}</span>` : esc(buf));
}

const NUM_RE = "\\d[\\d,.]*(?:\\s*～\\s*\\d[\\d,.]*)?";
const STAT_RE = {
  force: new RegExp(`(?:約\\s*)?${NUM_RE}\\s*(?:N·m|kN|N)(?![A-Za-z·/])`),
  ratio: /\d+(?:\.\d+)?\s*[:：]\s*\d+(?:\.\d+)?(?:\s*～\s*\d+(?:\.\d+)?\s*[:：]\s*\d+(?:\.\d+)?)?/,
  lead: new RegExp(`(?<=導程\\s*)${NUM_RE}\\s*mm`),
  power: new RegExp(`(?:約\\s*)?${NUM_RE}\\s*k?W(?![A-Za-z])`),
  price: /(?:US\$|NT\$|RMB\s?)\s?\d[\d,.]*(?:\s*～\s*\d[\d,.]*)?/,
};
const PRICE_RE_G = new RegExp(STAT_RE.price.source, "g");

// 從欄位裡找第一個符合的數字，順便拆出前後的說明
function pickStat(v, re) {
  if (!filled(v)) return null;
  for (const chunk of splitTop(v, "；、")) {
    if (/^未公開|^同/.test(chunk)) continue;
    const m = chunk.match(re);
    if (!m) continue;
    const pre = stripParen(chunk.slice(0, m.index)).replace(/[：:]\s*$/, "").replace(/估/g, "").trim();
    const post = stripParen(chunk.slice(m.index + m[0].length)).trim();
    const value = m[0].replace(/\s+/g, " ").trim().replace(/ (?=(?:N·m|kN|N|kW|W|mm)$)/, "\u00a0");
    return { value, pre, post, hedge: hedgeOf(chunk) || (/估/.test(v) ? "估" : ""), chunk, est: /估/.test(chunk) };
  }
  return null;
}

function kpiTile(label, st, wide = false) {
  const shortPost = st.post && st.post.length <= 4 ? st.post : "";
  const sub = [st.pre, shortPost ? "" : st.post, st.hedge && !(st.hedge === "估" && /估/.test(label)) ? st.hedge : ""].filter(Boolean).join("・");
  return `<div class="kpi${wide ? " kpi-wide" : ""}">
    <div class="kpi-label">${esc(label)}</div>
    <div class="kpi-value">${esc(st.value)}${shortPost ? `<span class="kpi-unit">${esc(shortPost)}</span>` : ""}</div>
    ${sub ? `<div class="kpi-sub">${esc(sub)}</div>` : ""}
  </div>`;
}

function buildKpiHtml(sp) {
  const tiles = [];
  const d = Number(sp.dof), q = Number(sp.qty);
  if (d) tiles.push(kpiTile("自由度", { value: `${d} 軸`, pre: q > 1 ? `每組，共 ${q} 組＝${d * q} 軸` : "", post: "", hedge: "" }));
  const force = pickStat(sp.torque, STAT_RE.force);
  if (force) tiles.push(kpiTile(/N·m/.test(force.value) ? "扭矩" : "推力", force));
  const ratio = pickStat(sp.ratio, STAT_RE.ratio);
  const lead = !ratio && pickStat(sp.ratio, STAT_RE.lead);
  if (ratio) tiles.push(kpiTile("減速比", ratio));
  else if (lead) tiles.push(kpiTile("導程", { ...lead, pre: lead.pre.replace(/導程/g, "").trim() }));
  const power = filled(sp.motor_type) && pickStat(sp.motor_spec, STAT_RE.power);
  if (power) tiles.push(kpiTile("馬達功率", power));
  // 整機成本（／台、整機、BOM）不是零件單價，不放重點卡；價格不只一個時註明下面還有
  const price = pickStat(sp.price_est, STAT_RE.price);
  if (price && !/整機|BOM|／台/.test(price.chunk)) {
    const n = (String(sp.price_est).match(PRICE_RE_G) || []).length;
    if (n > 1) price.pre = [price.pre, `另有 ${n - 1} 個價格見下方`].filter(Boolean).join("，");
    tiles.push(kpiTile(price.est ? "單價 估" : "單價", price, tiles.length % 2 === 0));
  }
  return tiles.length ? `<div class="kpi-row">${tiles.join("")}</div>` : "";
}

const CHAIN_ARROW = `<svg class="chain-arrow" viewBox="0 0 22 14" width="22" height="14" aria-hidden="true"><path d="M1 7h17M13 2l6 5-6 5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>`;

// 馬達 → 減速／傳動 → 輸出；編碼器、軸承掛在下面
function chainHtml(src, { withEncoder = true } = {}) {
  const nodes = [];
  if (filled(src.motor_type)) nodes.push({ cap: "馬達", v: src.motor_type });
  if (filled(src.transmission)) nodes.push({ cap: "傳動", v: src.transmission });
  if (!nodes.length) return "";
  if (filled(src.actuation)) nodes.push({ cap: "輸出", v: src.actuation });
  const tags = [
    withEncoder && filled(src.encoder) ? ["編碼器", src.encoder] : null,
    filled(src.bearing) ? ["軸承", src.bearing] : null,
  ].filter(Boolean);
  return `<div class="chain">${nodes
    .map((n) => {
      const h = hedgeOf(splitTop(n.v, "；")[0]);
      return `<div class="chain-node${h ? " is-hedge" : ""}">
        <div class="chain-cap">${esc(n.cap)}</div>
        <div class="chain-main">${esc(shortText(n.v))}${h ? `<span class="chain-hedge">${esc(h)}</span>` : ""}</div>
      </div>`;
    })
    .join(CHAIN_ARROW)}</div>
    ${tags.length ? `<div class="chain-tags">${tags.map(([k, v]) => `<span class="chain-tag"><span class="chain-tag-k">${esc(k)}</span>${softParenHtml(splitTop(v, "；")[0].replace(/（[^（）]{17,}）/g, ""))}</span>`).join("")}</div>` : ""}`;
}

function chipsHtml(title, items) {
  const list = items.filter((t) => filled(t) && !/^未公開/.test(t));
  if (!list.length) return "";
  return `<div class="spec-block"><div class="spec-block-title">${esc(title)}</div>
    <div class="spec-chips">${list.map((t) => `<span class="spec-chip">${softParenHtml(t)}</span>`).join("")}</div></div>`;
}

const DIFF_LEAD_SKIP = /^(一般|業界|部分|中載|重載|輕載|輕中載|高規|另一)/;
function diffItemHtml(t) {
  const m = t.match(/^(?:[一-鿿]{1,3}\s)?(?:[A-Za-z]|\d+[A-Za-z])[A-Za-z0-9\-.]*(?:[\s／/](?:[A-Za-z]|\d)[A-Za-z0-9\-.]*)*/);
  if (m && !DIFF_LEAD_SKIP.test(m[0])) return `<b>${esc(m[0])}</b>${softParenHtml(t.slice(m[0].length))}`;
  const c = t.match(/^[^：（]{1,8}：/);
  if (c) return `<b>${esc(c[0])}</b>${softParenHtml(t.slice(c[0].length))}`;
  return softParenHtml(t);
}

function diffNoteHtml(v, open = false) {
  if (!filled(v)) return "";
  const items = splitTop(v, "；");
  return `<details class="spec-more"${open ? " open" : ""}><summary>看各家做法（${items.length} 則）</summary>
    <ul class="diff-list">${items.map((t) => `<li>${diffItemHtml(t)}</li>`).join("")}</ul></details>`;
}

function fullTextHtml(rows) {
  const list = rows.filter(([, v]) => filled(v) && v !== "未公開");
  if (!list.length) return "";
  return `<details class="spec-more"><summary>看完整規格文字（${list.length} 項）</summary>
    <table class="spec-table"><tbody>${list.map(([k, v]) => `<tr><th>${esc(k)}</th><td>${softParenHtml(v)}</td></tr>`).join("")}</tbody></table></details>`;
}

// 感測、運算、電源這種整機共用一列的規格，每個零件只留跟自己有關的段落
const PART_SPEC_RE = {
  camera: /相機|視覺|感測合計/,
  lidar: /光達|雷射|感測合計/,
  sensor_imu: /IMU|感測合計/,
  compute: /運算|主控|電腦|Jetson/,
  controller: /控制|安全|同角色/,
  driver: /伺服|驅動/,
  battery: /電池|充電|Wh|mAh|工作電壓/,
  bms_power: /BMS|電源|電壓|供電/,
  comm: /通訊|Wi-Fi|乙太/,
  cooling: /散熱|風扇/,
  harness: /線|氣管/,
  structure_frame: /法蘭|占地|重 |kg|橡膠|足/,
};
const isSharedSpec = (sp) => /非關節/.test(sp?.region || "");
function specForPart(sp, partId) {
  if (!isSharedSpec(sp)) return sp;
  const re = PART_SPEC_RE[partId];
  const keep = (v, seps) => (filled(v) && re ? splitTop(v, seps).filter((s) => re.test(s.replace(/（[^）]*）/g, ""))).join("；") : "");
  const own = keep(sp.other_sensor, "；、");
  const isSensor = ["camera", "lidar", "sensor_imu"].includes(partId);
  return {
    ...sp,
    motor_spec: [keep(sp.motor_spec, "；、"), isSensor ? "" : own].filter(Boolean).join("；"),
    other_sensor: isSensor ? own : "",
    price_est: keep(sp.price_est, "；"),
    diff_note: keep(sp.diff_note, "；"),
  };
}

function noSpecText(meta) {
  if (meta.part_id === "harness") return "這是線束，沒有關節規格。";
  if (meta.part_id === "structure_frame") return "這是結構件，沒有關節規格。";
  return "還沒有整理到這個零件的規格。";
}

function buildSpecHtml(sp, routeHtml = "", emptyText = "這個部位的規格還沒有公開資料。") {
  if (!sp) return `<div class="empty-note">${emptyText}</div>${routeHtml}`;
  const rows = [
    ["自由度", dofText(sp)],
    ["致動類型", sp.actuation],
    ["馬達型式", sp.motor_type],
    ["馬達規格", sp.motor_spec],
    ["減速／傳動", sp.transmission],
    ["減速比／導程", sp.ratio],
    ["扭矩／推力", sp.torque],
    ["軸承", sp.bearing],
    ["編碼器", sp.encoder],
    ["其他感測", sp.other_sensor],
  ];
  const hasAny = [...rows, ["", sp.price_est], ["", sp.diff_note]].some(([, v]) => filled(v) && v !== "未公開");
  if (!hasAny) return `<div class="empty-note">${emptyText}</div>${routeHtml}`;

  const chain = chainHtml(sp);
  const force = pickStat(sp.torque, STAT_RE.force);
  const perf = splitTop(sp.torque, "；、").filter((t) => !force || t !== force.chunk);
  const sensors = [...(!chain && filled(sp.encoder) ? [`編碼器：${sp.encoder}`] : []), ...splitTop(sp.other_sensor, "；、")];
  const facts = chain ? [] : [filled(sp.actuation) ? `致動：${sp.actuation}` : "", filled(sp.bearing) ? `軸承：${sp.bearing}` : ""];
  const prices = filled(sp.price_est) ? splitTop(sp.price_est, "；") : [];

  const kpi = buildKpiHtml(sp);
  const blocks = [
    chipsHtml("結構", facts),
    chipsHtml(filled(sp.motor_type) ? "馬達規格" : "重點", splitTop(sp.motor_spec, "；、")),
    chipsHtml("性能", perf),
    chipsHtml("感測", sensors),
  ].join("");
  const onlyDiff = !kpi && !chain && !blocks.trim() && !prices.length;

  return `
    ${kpi}
    ${chain ? `<div class="spec-block"><div class="spec-block-title">傳動路徑</div>${chain}${routeHtml}</div>` : routeHtml}
    ${blocks}
    ${prices.length ? `<div class="spec-block"><div class="spec-block-title">單價估</div>
      <div class="price-tags">${prices.map((t) => `<span class="price-tag">${softParenHtml(t).replace(PRICE_RE_G, "<b>$&</b>")}</span>`).join("")}</div></div>` : ""}
    ${diffNoteHtml(sp.diff_note, onlyDiff)}
    ${chain || force || filled(sp.ratio) ? fullTextHtml(rows) : ""}`;
}

function renderPartCard(meta) {
  const robotData = state.currentRobotData;
  const { groups } = state.site.taxonomy;
  const groupInfo = groups[meta.group] || { zh: "", color: "#8A93A3" };
  const sp = meta.spec_idx >= 0 ? specForPart(robotData.specs[meta.spec_idx], meta.part_id) : null;
  let locationZh = sp && !(isSharedSpec(sp) && meta.place_zh) ? [sp.region, sp.joint].filter(Boolean).join("｜") : meta.place_zh || (zhOnly(meta.module_zh) ? meta.module_zh : "");
  if (!zhOnly(locationZh)) locationZh = "";
  const info = meta.assembly && meta.assembly !== "harness" ? moduleInfo(robotData, meta.assembly) : null;

  const allSups = state.suppliers.by_part_id[meta.part_id] || [];
  const twSups = allSups.filter((s) => s.is_tw);
  const glSups = allSups.filter((s) => !s.is_tw);
  const supRows = (list) =>
    list
      .map((s) => `
      <div class="sup-row">
        <div><span class="sup-company">${esc(s.company)}</span>${s.ticker && s.ticker !== "未上市" ? `<span class="sup-ticker">${esc(s.ticker)}</span>` : ""}</div>
        ${statusHtml(s)}
        ${s.product ? `<div class="sup-desc">${esc(s.product)}</div>` : ""}
      </div>`)
      .join("");
  let supHtml = "";
  if (!allSups.length) supHtml = `<div class="empty-note">還沒有「${esc(meta.part_zh)}」的供應商資料。</div>`;
  else {
    if (twSups.length) supHtml += `<div class="sup-group-label">台股 ${twSups.length} 家</div>${supRows(twSups)}`;
    if (glSups.length) supHtml += `<div class="sup-group-label">全球 ${glSups.length} 家</div>${supRows(glSups)}`;
  }

  let handExtraHtml = "";
  if (robotData.id === "humanoid" && robotData.hand_specs?.length && (meta.assembly.includes("hand") || meta.part_id.startsWith("hand_") || meta.part_id === "motor_coreless" || meta.part_id === "screw_micro")) {
    const h = robotData.hand_specs[0];
    handExtraHtml = `
      <div class="card-section">
        <h4 class="card-section-title">靈巧手驅動</h4>
        <div class="hand-where"><b>${esc(h.region)}</b>${softParenHtml(h.joint)}</div>
        ${chainHtml({ motor_type: h.motor_type, transmission: h.transmission, actuation: h.actuation }, { withEncoder: false })}
        ${fullTextHtml([["致動", h.actuation], ["馬達", h.motor_type], ["傳動", h.transmission]])}
      </div>`;
  }

  let actionHtml = "";
  if (state.iso && info && state.iso.assembly === info.assembly) {
    actionHtml = "";
  } else if (info && info.objs.length > 1) {
    actionHtml = `<button type="button" class="primary-btn card-action" data-iso="${esc(info.assembly)}">單獨拆開「${esc(info.name)}」（${info.objs.length} 個構件）</button>`;
  } else if (info && meta.part_id !== "harness") {
    actionHtml = `<button type="button" class="ghost-btn card-action" data-iso="${esc(info.assembly)}">只看這個零件</button>`;
  }

  setStagePick(stripParen(meta.label_zh) || meta.part_zh);
  el.partCardBody.innerHTML = `
    <div class="card-kicker"><span class="chip-dot" style="background:${esc(groupInfo.color)}"></span><span>${esc(groupInfo.zh)}${zhOnly(meta.part_zh) ? `｜${esc(meta.part_zh)}` : ""}</span></div>
    <h3 class="card-title">${esc(meta.label_zh)}</h3>
    ${locationZh ? `<div class="card-meta"><span><b>部位</b>${esc(locationZh)}</span></div>` : ""}
    ${actionHtml}
    <div class="card-section">
      <h4 class="card-section-title">規格</h4>
      ${buildSpecHtml(sp, routeLinksHtml(meta), noSpecText(meta))}
    </div>
    ${handExtraHtml}
    <div class="card-section">
      <h4 class="card-section-title">供應商（${allSups.length} 家）</h4>
      ${supHtml}
    </div>
    <div class="card-section"><button type="button" class="ghost-btn" id="btn-back-overview">回到整機總覽</button></div>
  `;
  el.partCardBody.querySelector("[data-iso]")?.addEventListener("click", (e) => {
    enterIso(e.currentTarget.dataset.iso);
    renderPartCard(meta);
  });
  el.partCardBody.querySelector("#btn-back-overview")?.addEventListener("click", clearSelection);
  el.partCardBody.querySelectorAll("[data-route-branch]").forEach((b) =>
    b.addEventListener("click", () => selectRoute(b.dataset.routeBranch, b.dataset.routeOpt, { scroll: true })));
}

function clearSelection() {
  state.selectedObjectName = null;
  state.highlightedPartId = null;
  updateActiveChip(null);
  exitIso();
  refreshHighlights();
  if (state.currentRobotData) renderOverviewCard(state.currentRobotData);
}

function selectByPartId(partId) {
  const robotData = state.currentRobotData;
  if (!robotData) return;
  if (state.iso) exitIso();
  if (state.highlightedPartId === partId) { clearSelection(); return; }
  state.highlightedPartId = partId;
  state.selectedObjectName = null;
  updateActiveChip(partId);
  refreshHighlights();
  renderCategoryCard(robotData, partId);
}

// 一個部位裡，這類零件在模型上畫了哪些構件
function pieceText(objs) {
  const names = [...new Set(objs.map((o) => stripParen(o.label_zh || "").split(/[：／]/).pop().trim()).filter((s) => s && zhOnly(s)))];
  if (!names.length) return `模型畫了 ${objs.length} 個構件`;
  return `構件：${names.slice(0, 4).join("、")}${names.length > 4 ? ` 等 ${names.length} 種` : ""}`;
}

// 類別卡：這類零件用在幾個部位、分布在哪些關節、供應商
function renderCategoryCard(robotData, partId) {
  const { parts, groups } = state.site.taxonomy;
  const p = parts[partId] || { zh: "其他零件", group: "structure" };
  const g = groups[p.group] || { zh: "", color: "#8A93A3" };
  const objs = robotData.objects.filter((o) => o.part_id === partId);
  const byAsm = new Map();
  for (const o of objs) byAsm.set(o.assembly, [...(byAsm.get(o.assembly) || []), o]);
  const byRegion = new Map();
  for (const [asm, list] of byAsm) {
    const info = moduleInfo(robotData, asm);
    const region = info.spec?.region && zhOnly(info.spec.region) ? info.spec.region : info.region;
    if (!byRegion.has(region)) byRegion.set(region, []);
    byRegion.get(region).push({ info, list });
  }
  const listHtml = [...byRegion.entries()].map(([region, list]) => `
    <div class="module-region">${esc(region)}</div>
    ${list.map(({ info, list: own }) => `
      <button type="button" class="module-row" data-assembly="${esc(info.assembly)}">
        <span class="module-name">${esc(zhOnly(info.name) ? info.name : "未命名部位")}</span>
        <span class="module-go">${info.objs.length > 1 ? "單獨拆開" : "只看這個"}</span>
        <span class="module-sub">${esc(pieceText(own))}</span>
      </button>`).join("")}`).join("");
  const allSups = state.suppliers.by_part_id[partId] || [];
  const supRows = (list) => list.map((s) => `
    <div class="sup-row">
      <div><span class="sup-company">${esc(s.company)}</span>${s.ticker && s.ticker !== "未上市" ? `<span class="sup-ticker">${esc(s.ticker)}</span>` : ""}</div>
      ${statusHtml(s)}
      ${s.product ? `<div class="sup-desc">${esc(s.product)}</div>` : ""}
    </div>`).join("");
  const tw = allSups.filter((s) => s.is_tw), gl = allSups.filter((s) => !s.is_tw);
  setStagePick(p.zh);
  el.partCardBody.innerHTML = `
    <div class="card-kicker"><span class="chip-dot" style="background:${esc(g.color)}"></span><span>${esc(g.zh)}</span></div>
    <h3 class="card-title">${esc(p.zh)}</h3>
    <p class="card-lead">這台有 <b>${byAsm.size} 個部位</b>用到${esc(p.zh)}，模型上亮金色的就是。點下面的部位可以單獨拆開看它裝在哪。</p>
    <p class="card-lead soft">部位下面寫的是模型畫出來的構件，不是要買幾顆。</p>
    <div class="card-section"><h4 class="card-section-title">分布位置</h4>${listHtml}</div>
    <div class="card-section"><h4 class="card-section-title">供應商（${allSups.length} 家）</h4>
      ${allSups.length ? `${tw.length ? `<div class="sup-group-label">台股 ${tw.length} 家</div>${supRows(tw)}` : ""}${gl.length ? `<div class="sup-group-label">全球 ${gl.length} 家</div>${supRows(gl)}` : ""}` : `<div class="empty-note">還沒有這類零件的供應商資料。</div>`}
    </div>
    <div class="card-section"><button type="button" class="ghost-btn" id="btn-back-overview">回到整機總覽</button></div>`;
  el.partCardBody.querySelectorAll(".module-row").forEach((btn) => {
    btn.addEventListener("click", () => {
      const asm = btn.dataset.assembly;
      const target = robotData.objects.find((o) => o.assembly === asm && o.part_id === partId) || robotData.objects.find((o) => o.assembly === asm);
      state.highlightedPartId = null;
      updateActiveChip(null);
      enterIso(asm);
      if (target) selectPartByName(target.name);
    });
  });
  el.partCardBody.querySelector("#btn-back-overview")?.addEventListener("click", clearSelection);
}

function selectPartByName(objectName) {
  const robotData = state.currentRobotData;
  if (!robotData) return;
  const meta = robotData.objects.find((o) => o.name === objectName);
  if (!meta) return;
  state.selectedObjectName = objectName;
  state.highlightedPartId = null;
  updateActiveChip(null);
  refreshHighlights();
  renderPartCard(meta);
}

function updateActiveChip(partId) {
  el.partChips.querySelectorAll(".part-chip").forEach((btn) => btn.classList.toggle("active", btn.dataset.partId === partId));
}

// ---------- 解剖圖 ----------
function renderGallery(summary) {
  el.galleryTitleName.textContent = summary.name_zh;
  el.galleryGrid.innerHTML = summary.gallery
    .map((g) => `
      <figure class="gallery-card" data-src="${esc(g.file)}" data-title="${esc(summary.name_zh)}：${esc(g.title)}">
        <img src="${esc(g.file)}" alt="${esc(summary.name_zh)} ${esc(g.title)}" loading="lazy" />
        <figcaption class="gallery-caption">${esc(g.title)}</figcaption>
      </figure>`)
    .join("");
  el.galleryGrid.querySelectorAll(".gallery-card").forEach((card) => {
    card.addEventListener("click", () => {
      el.lightboxImg.src = card.dataset.src;
      el.lightboxImg.alt = card.dataset.title;
      el.lightboxCaption.textContent = card.dataset.title;
      openLightbox();
    });
  });
}

// 放大檢視：手機一開就放到看得清標註的大小，可以拖動、雙指縮放
const LB_READABLE = 1400; // 圖寬幾 px 時標註讀得到
const lb = { fit: 0, w: 0 };
function setLightboxWidth(w, cx = 0.5, cy = 0.5) {
  const box = el.lightboxScroll;
  const img = el.lightboxImg;
  const old = img.clientWidth || 1;
  const px = cx * box.clientWidth;
  const py = cy * box.clientHeight;
  const fx = (box.scrollLeft + px) / old;
  const fy = (box.scrollTop + py) / (img.clientHeight || 1);
  lb.w = Math.max(lb.fit, Math.min(w, Math.max(img.naturalWidth, lb.fit * 2)));
  img.style.width = `${lb.w}px`;
  box.scrollLeft = fx * img.clientWidth - px;
  box.scrollTop = fy * img.clientHeight - py;
}
function openLightbox() {
  el.lightbox.hidden = false;
  const img = el.lightboxImg;
  const start = () => {
    lb.fit = Math.min(window.innerWidth * 0.96, (window.innerHeight * 0.78 * img.naturalWidth) / img.naturalHeight);
    img.style.width = `${lb.fit}px`;
    setLightboxWidth(window.innerWidth <= 1000 ? LB_READABLE : lb.fit);
  };
  if (img.complete && img.naturalWidth) start();
  else img.onload = start;
}
function bindLightbox() {
  const box = el.lightboxScroll;
  el.lightbox.querySelectorAll("[data-zoom]").forEach((b) => b.addEventListener("click", () => {
    setLightboxWidth(b.dataset.zoom === "fit" ? lb.fit : lb.w * (b.dataset.zoom === "in" ? 1.4 : 1 / 1.4));
  }));
  let pinch = null;
  const span = (t) => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
  box.addEventListener("touchstart", (e) => { if (e.touches.length === 2) pinch = { d: span(e.touches), w: lb.w }; }, { passive: true });
  box.addEventListener("touchmove", (e) => {
    if (!pinch || e.touches.length !== 2) return;
    e.preventDefault();
    const r = box.getBoundingClientRect();
    const [a, b] = e.touches;
    setLightboxWidth((pinch.w * span(e.touches)) / pinch.d, ((a.clientX + b.clientX) / 2 - r.left) / r.width, ((a.clientY + b.clientY) / 2 - r.top) / r.height);
  }, { passive: false });
  box.addEventListener("touchend", (e) => { if (e.touches.length < 2) pinch = null; });
}

// ---------- 技術路線比較 ----------
const ROUTE_TIER_CLS = { 主流: "main", 新路線: "new" };
const routeTierCls = (t) => ROUTE_TIER_CLS[t] || "rare";

// 沒列供應商有兩種：本來就不用買零件，或是還沒整理到廠商
const noSupplierText = (o) => (o.rel === "0" ? "不用另買零件" : "還沒列代表廠商");

function routeDots(s) {
  if (s.score == null) return `<span class="rt-na">${esc(s.label || "—")}</span>`;
  return `<span class="rt-dots" role="img" aria-label="${s.score} 分（滿分 5）">${[1, 2, 3, 4, 5].map((i) => `<i class="${i <= s.score ? "on" : ""}"></i>`).join("")}</span>`;
}

function routePriceHtml(price) {
  return softParenHtml(price).replace(PRICE_RE_G, "<b>$&</b>");
}

// 相對價：同一分岔點裡挑一種當 1，其他寫倍數
function routeRelHtml(o) {
  if (!o.rel) return "";
  const txt = o.rel === "1" ? "1 倍（基準）" : o.rel === "0" ? "不用另買" : `約 ${o.rel.replace("（估）", "")} 倍${o.rel.includes("估") ? "（估）" : ""}`;
  return `<span class="rt-rel${o.rel === "1" ? " is-base" : ""}">${esc(txt)}</span>${o.rel_note ? `<span class="rt-rel-note">${esc(o.rel_note)}</span>` : ""}`;
}

// 零件屬於哪些分岔點；cur 是這個零件本身用的選項（判斷不出就不標）
function routeBranchesForPart(meta) {
  if (!state.routes) return [];
  const rid = state.currentRobotId;
  const out = [];
  for (const br of state.routes.branches) {
    const byChip = br.options.find((o) => o.chips.some((c) => c.robot === rid && c.name === meta.name));
    const byAsm = br.options.find((o) => o.part_id === meta.part_id && o.chips.some((c) => c.robot === rid && c.assembly === meta.assembly));
    const samePid = br.options.filter((o) => o.part_id === meta.part_id);
    const cur = byChip || byAsm || (samePid.length === 1 ? samePid[0] : null);
    if (cur || br.part_ids.includes(meta.part_id)) out.push({ br, cur });
  }
  return out;
}

function routeLinksHtml(meta) {
  return routeBranchesForPart(meta)
    .map(({ br, cur }) => `<div class="route-alt"><span class="route-alt-k">其他選擇（${esc(br.name)}）</span>${br.options
      .map((o) => `<button type="button" class="route-alt-btn${cur && cur.id === o.id ? " is-cur" : ""}" data-route-branch="${esc(br.id)}" data-route-opt="${esc(o.id)}"${cur && cur.id === o.id ? ` aria-current="true" title="這個零件用的做法"` : ""}>${esc(o.name)}</button>`)
      .join("")}</div>`)
    .join("");
}

function selectRoute(branchId, optId, { scroll = false } = {}) {
  if (!state.routes?.branches.length) return;
  const br = state.routes.branches.find((b) => b.id === branchId) || state.routes.branches[0];
  state.routeBranch = br.id;
  state.routeOpt = br.options.some((o) => o.id === optId) ? optId : br.options[0].id;
  renderRoutes();
  if (scroll) document.getElementById("section-routes").scrollIntoView({ behavior: "smooth" });
}

// 晶片：捲回 3D 區、切機型、拆開那個模組、選中零件
async function goToPart(robotId, name, assembly) {
  document.getElementById("section-viewer").scrollIntoView({ behavior: "smooth" });
  if (state.currentRobotId !== robotId || state.currentRobotData?.id !== robotId || !currentModelRoot) await switchRobot(robotId);
  if (state.currentRobotId !== robotId || state.currentRobotData?.id !== robotId) return;
  if (assembly && state.iso?.assembly !== assembly) enterIso(assembly);
  selectPartByName(name);
}

function renderRoutes() {
  const branches = state.routes.branches;
  const br = branches.find((b) => b.id === state.routeBranch) || branches[0];
  const opt = br.options.find((o) => o.id === state.routeOpt) || br.options[0];
  const robotName = (id) => state.site.robots.find((r) => r.id === id)?.name_zh || id;
  const sel = (o) => (o.id === opt.id ? "is-sel" : "");

  el.routesNav.innerHTML = branches
    .map((b, i) => `<button type="button" class="routes-nav-btn${b.id === br.id ? " active" : ""}" role="tab" aria-selected="${b.id === br.id}" data-branch="${esc(b.id)}"><span class="routes-nav-no">${i + 1}</span><span class="routes-nav-name">${esc(b.name)}</span><span class="routes-nav-count">${b.options.length} 種</span></button>`)
    .join("");

  const tree = `<div class="rt-tree">
      <div class="rt-root"><span class="rt-root-k">分岔點</span><b>${esc(br.name)}</b></div>
      <div class="rt-leaves">${br.options
        .map((o) => `<button type="button" class="rt-leaf${o.id === opt.id ? " active" : ""}" data-opt="${esc(o.id)}" aria-pressed="${o.id === opt.id}"><span class="rt-leaf-name">${esc(o.name)}</span><span class="rt-tier rt-tier-${routeTierCls(o.tier)}">${esc(o.tier)}</span></button>`)
        .join("")}</div>
    </div>`;

  const twCell = (o) => {
    const tw = o.suppliers.filter((s) => s.is_tw);
    if (!tw.length) return `<span class="rt-na">${o.suppliers.length ? "沒有台股廠商" : noSupplierText(o)}</span>`;
    return `<span class="rt-tw-list">${tw.map((s) => `<span>${esc(s.company)}${s.ticker ? ` <span class="rt-ticker">${esc(s.ticker)}</span>` : ""}</span>`).join("")}</span>`;
  };

  const matrix = `<div class="rt-matrix-wrap"><table class="rt-matrix">
      <thead><tr><th class="rt-corner">比較項目</th>${br.options.map((o) => `<th class="${sel(o)}"><button type="button" class="rt-col-btn" data-opt="${esc(o.id)}">${softParenHtml(o.name)}</button></th>`).join("")}</tr></thead>
      <tbody>${br.dims
        .map((d, di) => `<tr><th>${esc(d)}</th>${br.options
          .map((o) => {
            const s = o.scores[di] || { score: null, label: "" };
            return `<td class="${sel(o)}">${routeDots(s)}${s.label && s.score != null ? `<span class="rt-cell-label">${softParenHtml(s.label)}</span>` : ""}</td>`;
          })
          .join("")}</tr>`)
        .join("")}
        <tr class="rt-row-extra"><th>價格倍數</th>${br.options.map((o) => `<td class="${sel(o)}">${routeRelHtml(o)}</td>`).join("")}</tr>
        <tr class="rt-row-extra"><th>查到的售價</th>${br.options.map((o) => `<td class="${sel(o)}"><span class="rt-cell-text">${routePriceHtml(o.price)}</span></td>`).join("")}</tr>
        <tr class="rt-row-extra"><th>代表台股</th>${br.options.map((o) => `<td class="${sel(o)}">${twCell(o)}</td>`).join("")}</tr>
      </tbody></table></div>
    <p class="rt-legend">圓點越多越好（成本優勢越多＝越便宜），是同一分岔點內的相對比較；點欄位名稱看該選項的細節${br.price_basis ? `<br>「價格倍數」的算法：${softParenHtml(br.price_basis)}<br>「查到的售價」各是一種規格，大小不同，不能拿來相除回推倍數` : ""}</p>`;

  const tw = opt.suppliers.filter((s) => s.is_tw), gl = opt.suppliers.filter((s) => !s.is_tw);
  const supPill = (s) => `<span class="rt-sup"><b>${esc(s.company)}</b>${s.ticker ? `<span class="rt-ticker">${esc(s.ticker)}</span>` : ""}${!s.is_tw && s.market ? `<span class="rt-market">${esc(s.market)}</span>` : ""}</span>`;
  const supHtml = opt.suppliers.length
    ? `<div class="rt-sup-row"><span class="rt-sup-k is-tw">台股</span>${tw.length ? tw.map(supPill).join("") : `<span class="rt-na">本站資料沒有台股廠商</span>`}</div>
       ${gl.length ? `<div class="rt-sup-row"><span class="rt-sup-k">全球</span>${gl.map(supPill).join("")}</div>` : ""}`
    : `<div class="rt-na">${noSupplierText(opt)}</div>`;

  const chips = opt.chips.length
    ? `<div class="rt-chips">${opt.chips.map((c) => `<button type="button" class="rt-chip" data-robot="${esc(c.robot)}" data-name="${esc(c.name)}" data-asm="${esc(c.assembly || "")}"><span class="rt-chip-robot">${esc(robotName(c.robot))}</span><span>${esc(c.label.replace(/^\S+\s/, ""))}</span></button>`).join("")}</div>`
    : `<div class="rt-na">本站六類模型沒有用這種做法</div>`;

  const scoreList = `<ul class="rt-scores">${br.dims
    .map((d, di) => {
      const s = opt.scores[di] || { score: null, label: "" };
      return `<li><span class="rt-scores-k">${esc(d)}</span>${routeDots(s)}${s.label && s.score != null ? `<span class="rt-scores-v">${softParenHtml(s.label)}</span>` : ""}</li>`;
    })
    .join("")}</ul>`;

  const detail = `<article class="rt-detail" id="rt-detail">
      <div class="rt-detail-head"><h3>${esc(opt.name)}</h3><span class="rt-tier rt-tier-${routeTierCls(opt.tier)}">${esc(opt.tier)}</span></div>
      <p class="rt-lead">${softParenHtml(opt.lead)}</p>
      <div class="rt-pc">
        <div><div class="rt-pc-k is-pro">優點</div><ul class="rt-pros">${opt.pros.map((t) => `<li>${softParenHtml(t)}</li>`).join("")}</ul></div>
        <div><div class="rt-pc-k is-con">缺點</div><ul class="rt-cons">${opt.cons.map((t) => `<li>${softParenHtml(t)}</li>`).join("")}</ul></div>
      </div>
      ${scoreList}
      <div class="rt-facts">
        <div class="rt-fact"><div class="rt-fact-k">價格倍數</div><div class="rt-fact-v">${routeRelHtml(opt)}</div><div class="rt-fact-k rt-fact-k2">查到的售價（單一規格，不能拿來回推倍數）</div><div class="rt-fact-v">${routePriceHtml(opt.price)}${opt.price_other && opt.rel !== "0" ? `<span class="rt-price-other">其他參考（出廠價、量產試算）：${routePriceHtml(opt.price_other)}</span>` : ""}</div></div>
        <div class="rt-fact"><div class="rt-fact-k">誰在用</div><div class="rt-fact-v">${softParenHtml(opt.users)}</div></div>
      </div>
      <div class="rt-sub-title">點機型，到 3D 模型看這個零件</div>
      ${chips}
      <div class="rt-sub-title">代表供應商</div>
      ${supHtml}
      ${state.suppliers.by_part_id[opt.part_id]?.length ? `<button type="button" class="ghost-btn rt-all-sup" data-all-sup="${esc(opt.part_id)}">看${esc(state.site.taxonomy.parts[opt.part_id]?.zh || "這個零件")}的完整供應商名單</button>` : ""}
    </article>`;

  el.routesBody.innerHTML = `
    <div class="rt-head"><h3 class="rt-title">${esc(br.name)}</h3><p class="rt-sub">${softParenHtml(br.lead)}</p></div>
    ${tree}
    ${matrix}
    ${detail}
    ${br.howto ? `<div class="rt-howto"><span class="rt-howto-k">怎麼選</span>${softParenHtml(br.howto)}</div>` : ""}`;

  el.routesNav.querySelectorAll("[data-branch]").forEach((b) => b.addEventListener("click", () => selectRoute(b.dataset.branch)));
  el.routesBody.querySelectorAll("[data-opt]").forEach((b) => b.addEventListener("click", () => selectRoute(br.id, b.dataset.opt)));
  el.routesBody.querySelector("[data-all-sup]")?.addEventListener("click", (e) => state.chain?.selectPart(e.currentTarget.dataset.allSup, true));
  el.routesBody.querySelectorAll(".rt-chip").forEach((b) => b.addEventListener("click", () => goToPart(b.dataset.robot, b.dataset.name, b.dataset.asm)));
}

// ---------- 比較表 ----------
function renderCompareTable() {
  const robots = state.site.robots;
  const rows = [
    ["自由度", (r) => r.compare.dof],
    ["主要致動", (r) => r.compare.actuation],
    ["減速路線", (r) => r.compare.reducer],
    ["感測器", (r) => r.compare.sensors],
    ["負載級距", (r) => r.compare.typical_load],
    ["應用場景", (r) => r.compare.apps],
  ];
  el.compareTable.innerHTML = `
    <thead><tr><th></th>${robots.map((r) => `<th><button type="button" class="compare-robot-btn" data-jump-robot="${esc(r.id)}">${esc(r.name_zh)}<span class="compare-sub">${esc(r.tag)}</span></button></th>`).join("")}</tr></thead>
    <tbody>${rows.map(([label, fn]) => `<tr><th>${esc(label)}</th>${robots.map((r) => `<td>${esc(fn(r))}</td>`).join("")}</tr>`).join("")}</tbody>`;
  el.compareTable.querySelectorAll("[data-jump-robot]").forEach((btn) => {
    btn.addEventListener("click", () => {
      switchRobot(btn.dataset.jumpRobot);
      document.getElementById("section-viewer").scrollIntoView({ behavior: "smooth" });
    });
  });
}

// ---------- 事件與啟動 ----------
function bindEvents() {
  el.slider.addEventListener("input", () => {
    state.explodeTarget = null;
    applyExplode(Number(el.slider.value));
  });
  el.slider.addEventListener("change", () => frameModel());

  el.segBtns.forEach((btn) => {
    btn.addEventListener("click", () => {
      const target = Number(btn.dataset.explode);
      if (Math.abs(target - state.explodeValue) < 0.6) frameModel();
      else state.explodeTarget = target;
    });
  });

  el.isoSlider.addEventListener("input", () => {
    if (!state.iso) return;
    state.iso.target = null;
    applyIso(Number(el.isoSlider.value));
  });
  el.isoSlider.addEventListener("change", () => frameModel());
  el.isoExit.addEventListener("click", () => {
    exitIso();
    const sel = state.selectedObjectName && state.currentRobotData?.objects.find((o) => o.name === state.selectedObjectName);
    if (sel) renderPartCard(sel);
  });

  el.resetCamBtn.addEventListener("click", () => frameModel({ useDefaultDir: true }));
  el.panBtn.addEventListener("click", () => {
    const on = el.panBtn.getAttribute("aria-pressed") !== "true";
    el.panBtn.setAttribute("aria-pressed", on ? "true" : "false");
    controls.mouseButtons.LEFT = on ? THREE.MOUSE.PAN : THREE.MOUSE.ROTATE;
    controls.touches.ONE = on ? THREE.TOUCH.PAN : THREE.TOUCH.ROTATE;
  });

  el.stagePick.addEventListener("click", () => el.partCardBody.scrollIntoView({ behavior: "smooth" }));
  bindLightbox();
  el.lightboxClose.addEventListener("click", () => { el.lightbox.hidden = true; });
  el.lightbox.addEventListener("click", (e) => { if (e.target === el.lightbox) el.lightbox.hidden = true; });
  window.addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    if (!el.lightbox.hidden) el.lightbox.hidden = true;
    else if (state.iso) el.isoExit.click();
  });
}

// 供應鏈區塊點「用在哪種機器人」：跳到 3D，把同類零件亮起來
async function showPartIn3D(robotId, partId) {
  document.getElementById("section-viewer").scrollIntoView({ behavior: "smooth" });
  if (state.currentRobotId !== robotId || !currentModelRoot) await switchRobot(robotId);
  if (state.currentRobotId === robotId && state.highlightedPartId !== partId) selectByPartId(partId);
}

async function bootstrap() {
  const [site, suppliers, routes, makers, tw] = await Promise.all(
    ["site", "suppliers", "routes", "makers", "tw"].map((n) => fetch(`data/${n}.json`).then((r) => r.json())));
  Object.assign(state, { site, suppliers, routes });

  el.robotTabs.innerHTML = state.site.robots
    .map((r) => `<button type="button" class="robot-tab" role="tab" data-robot="${esc(r.id)}" aria-selected="false"><span class="robot-tab-title">${esc(r.name_zh)}</span><span class="robot-tab-sub">${esc(r.tag)}</span></button>`)
    .join("");
  el.robotTabs.querySelectorAll(".robot-tab").forEach((btn) => btn.addEventListener("click", () => switchRobot(btn.dataset.robot)));

  const totalParts = state.site.robots.reduce((acc, r) => acc + r.object_count, 0);
  const totalSups = Object.values(state.suppliers.by_part_id).reduce((acc, arr) => acc + arr.length, 0);
  el.footerStats.textContent = `6 類機器人、${totalParts} 個 3D 構件、${totalSups} 筆供應商資料`;

  initThree();
  bindEvents();
  renderCompareTable();
  selectRoute(state.routes.branches[0].id);
  state.chain = initChain({ site, suppliers, makers, tw, showPartIn3D });

  await switchRobot("humanoid");

  // 給自動化驗證用的介面
  window.__ROBOT_APP__ = {
    switchRobot,
    applyExplode,
    selectPartByName,
    enterIso,
    exitIso,
    pickNameAt: (x, y) => pickAt(x, y)?.userData.partMeta?.name ?? null,
    projectPart: (name) => {
      const entry = partNodeMap.get(name);
      if (!entry?.node) return null;
      const box = new THREE.Box3().setFromObject(entry.node);
      return worldToClient(box.getCenter(new THREE.Vector3()));
    },
    pickSelfCheck,
    selectRoute,
    getRoute: () => ({ branch: state.routeBranch, opt: state.routeOpt }),
    partNames: () => [...partNodeMap.keys()],
    getState: () => ({
      robotId: state.currentRobotId,
      explodeValue: state.explodeValue,
      iso: state.iso ? { ...state.iso } : null,
      cables: cables.length,
      partNodes: partNodeMap.size,
      pickableMeshes: pickableMeshes.length,
      selectedObjectName: state.selectedObjectName,
      posterHidden: el.viewerPoster.classList.contains("hidden"),
      loadingHidden: el.loading.classList.contains("hidden"),
    }),
  };
}

bootstrap().catch((err) => {
  console.error("網頁初始化失敗：", err);
  el.loadingText.textContent = "初始化失敗，要用本機伺服器開（見 README.md）";
});
