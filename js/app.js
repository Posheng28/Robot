import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";

// ---------- 全域狀態 ----------
const state = {
  site: null,
  suppliers: null,
  robotCache: new Map(),
  currentRobotId: "humanoid",
  currentRobotData: null,
  currentChapterId: "motor",
  explodeValue: 0, // 0 ~ 200 (0~100: L1, 100~200: L1+L2)
  explodeTarget: null,
  selectedObjectName: null,
  highlightedPartId: null,
};

// ---------- Three.js 核心 ----------
let renderer, scene, camera, controls, gltfLoader;
let currentModelRoot = null;
let partNodeMap = new Map(); // objectName -> { node, meta, baseLocalPos, l1Local, l2Local, meshes }
let pickableMeshes = [];
let hoveredMesh = null;
let originalEmissive = new WeakMap();
let defaultCameraPos = new THREE.Vector3(2.4, 1.5, 2.4);
let defaultTarget = new THREE.Vector3(0, 0.8, 0);
let loadToken = 0;

// DOM 參考
const el = {
  robotTabs: document.getElementById("robot-tabs"),
  viewerStage: document.getElementById("viewer-stage"),
  viewerPoster: document.getElementById("viewer-poster"),
  canvas: document.getElementById("three-canvas"),
  hudName: document.getElementById("hud-robot-name"),
  hudTag: document.getElementById("hud-robot-tag"),
  loading: document.getElementById("viewer-loading"),
  loadingText: document.getElementById("viewer-loading-text"),
  tooltip: document.getElementById("hover-tooltip"),
  slider: document.getElementById("explode-slider"),
  stageText: document.getElementById("explode-stage-text"),
  presetBtns: Array.from(document.querySelectorAll(".preset-btn")),
  resetCamBtn: document.getElementById("btn-reset-cam"),
  clearSelBtn: document.getElementById("btn-clear-sel"),
  partChips: document.getElementById("robot-part-chips"),
  partCardBody: document.getElementById("part-card-body"),
  galleryTitleName: document.getElementById("gallery-robot-name"),
  galleryGrid: document.getElementById("gallery-grid"),
  compareTable: document.getElementById("compare-table"),
  chapterTabs: document.getElementById("supply-chapter-tabs"),
  chapterSummary: document.getElementById("supply-chapter-summary"),
  supplySearch: document.getElementById("supply-search"),
  supplyStatus: document.getElementById("supply-status-filter"),
  twBadge: document.getElementById("tw-count-badge"),
  glBadge: document.getElementById("global-count-badge"),
  twList: document.getElementById("supply-tw-list"),
  glList: document.getElementById("supply-global-list"),
  footerStats: document.getElementById("footer-stats"),
  lightbox: document.getElementById("lightbox"),
  lightboxImg: document.getElementById("lightbox-img"),
  lightboxCaption: document.getElementById("lightbox-caption"),
  lightboxClose: document.getElementById("lightbox-close"),
};

function esc(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

// 只放行含中文、沒有底線的字（擋掉 structure_frame 這類內部代號）
function zhOnly(str) {
  const s = String(str ?? "");
  return Boolean(s) && !s.includes("_") && /[\u4e00-\u9fff]/.test(s);
}

// Blender (+Z 朝上) 向量轉 glTF / Three.js (+Y 朝上) 世界向量
function blenderVecToThreeWorld(vec) {
  const bx = Number(vec?.[0] || 0);
  const by = Number(vec?.[1] || 0);
  const bz = Number(vec?.[2] || 0);
  return new THREE.Vector3(bx, bz, -by);
}

// ---------- 初始化 3D 場景 ----------
function initThree() {
  renderer = new THREE.WebGLRenderer({
    canvas: el.canvas,
    antialias: true,
    alpha: true,
    powerPreference: "high-performance",
  });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 0.95;
  renderer.outputColorSpace = THREE.SRGBColorSpace;

  scene = new THREE.Scene();

  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  pmrem.dispose();

  camera = new THREE.PerspectiveCamera(40, 16 / 9, 0.01, 200);
  camera.position.copy(defaultCameraPos);

  controls = new OrbitControls(camera, el.canvas);
  controls.enableDamping = true;
  controls.dampingFactor = 0.07;
  controls.minDistance = 0.2;
  controls.maxDistance = 30;
  controls.target.copy(defaultTarget);
  // 使用者自己拖曳時，取消正在跑的取景動畫
  controls.addEventListener("start", () => { camTween = null; });

  // 三點補光（配合 RoomEnvironment 呈現深色金屬與發光線圈細節）
  const hemi = new THREE.HemisphereLight(0xaad8ff, 0x101c30, 0.9);
  scene.add(hemi);

  const keyLight = new THREE.DirectionalLight(0xeef6ff, 1.8);
  keyLight.position.set(4, 7, 5);
  scene.add(keyLight);

  const rimLight = new THREE.DirectionalLight(0x38d9f5, 1.1);
  rimLight.position.set(-5, 3, -4);
  scene.add(rimLight);

  // 科技感底部輔助網格
  const grid = new THREE.GridHelper(6, 24, 0x226e8a, 0x102740);
  grid.position.y = -0.002;
  grid.material.transparent = true;
  grid.material.opacity = 0.45;
  grid.name = "__stage_grid";
  scene.add(grid);

  gltfLoader = new GLTFLoader();

  resizeViewer();
  window.addEventListener("resize", resizeViewer);
  // 版面變動（捲軸出現、右欄內容變寬）不會觸發 window resize，直接盯 canvas
  if (window.ResizeObserver) new ResizeObserver(() => resizeViewer()).observe(el.canvas);
  setupPointerPicking();
  animate();
}

function resizeViewer() {
  if (!renderer || !camera) return;
  // 用 canvas 實際大小（手機版 canvas 不佔滿整個 stage）
  const w = el.canvas.clientWidth || el.viewerStage.clientWidth || 800;
  const h = el.canvas.clientHeight || el.viewerStage.clientHeight || 600;
  // 縮放瀏覽器或換螢幕時 devicePixelRatio 會變，要跟著改，不然畫面糊、緩衝區跟畫面尺寸對不上
  const pr = Math.min(window.devicePixelRatio || 1, 2);
  if (renderer.getPixelRatio() !== pr) renderer.setPixelRatio(pr);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  renderer.setSize(w, h, false);
}

// ---------- 取景：依目前（含爆炸位移）的外框把整台框進畫面 ----------
const DEFAULT_VIEW_DIR = new THREE.Vector3(0.68, 0.34, 0.72).normalize();
let camTween = null;

// 畫面上下被 HUD 蓋住的高度（px），取景時避開
function overlayInsets() {
  const c = el.canvas.getBoundingClientRect();
  const top = document.querySelector(".viewer-hud-top")?.getBoundingClientRect();
  const bot = document.querySelector(".viewer-hud-bottom")?.getBoundingClientRect();
  const topPx = top && top.bottom > c.top && top.top < c.bottom ? top.bottom - c.top : 0;
  const botPx = bot && bot.top < c.bottom && bot.bottom > c.top ? c.bottom - bot.top : 0;
  return { h: c.height || 1, topPx: Math.max(0, topPx), botPx: Math.max(0, botPx) };
}

// 每個網格外框的 8 個角（世界座標），比整台的外框貼合，爆炸後手臂伸出去也不會把取景撐大
function framePoints() {
  const pts = [];
  currentModelRoot.updateMatrixWorld(true);
  currentModelRoot.traverse((o) => {
    if (!o.isMesh || !o.geometry) return;
    if (!o.geometry.boundingBox) o.geometry.computeBoundingBox();
    const b = o.geometry.boundingBox;
    for (let i = 0; i < 8; i++) {
      pts.push(new THREE.Vector3(i & 1 ? b.max.x : b.min.x, i & 2 ? b.max.y : b.min.y, i & 4 ? b.max.z : b.min.z).applyMatrix4(o.matrixWorld));
    }
  });
  return pts;
}

// 模型高度占可用高度（扣掉上下 HUD）的比例；寬度上限另外抓
const FRAME_FILL_Y = 0.78;
const FRAME_FILL_X = 0.9;

function frameModel(opts = {}) {
  if (!currentModelRoot) return;
  const pts = framePoints();
  if (!pts.length) return;
  const box = new THREE.Box3().setFromPoints(pts);
  const center = box.getCenter(new THREE.Vector3());

  const dir = opts.useDefaultDir
    ? DEFAULT_VIEW_DIR.clone()
    : camera.position.clone().sub(controls.target).normalize();
  if (dir.lengthSq() < 1e-6) dir.copy(DEFAULT_VIEW_DIR);
  const right = new THREE.Vector3().crossVectors(new THREE.Vector3(0, 1, 0), dir);
  if (right.lengthSq() < 1e-6) right.set(1, 0, 0);
  right.normalize();
  const up = new THREE.Vector3().crossVectors(dir, right).normalize();

  // 可用的垂直範圍（NDC -1~1），扣掉上下 HUD
  const ins = overlayInsets();
  let yMin = -1 + (2 * ins.botPx) / ins.h;
  let yMax = 1 - (2 * ins.topPx) / ins.h;
  if (yMax - yMin < 0.6) { yMin = -1; yMax = 1; }
  const bandMid = (yMax + yMin) / 2;

  const tanV = Math.tan((camera.fov * Math.PI) / 360);
  const tanH = tanV * camera.aspect;

  // 用一台暫時的相機投影幾次，把模型的螢幕外框調到可用範圍的中間、占 FRAME_FILL 比例
  const tmp = camera.clone();
  const target = center.clone();
  let dist = (box.getSize(new THREE.Vector3()).length() / 2) / Math.min(tanV, tanH) + 0.01;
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
    // 中心對齊：NDC 偏多少就把 target 平移多少（在 target 那個深度換算成世界長度）
    target.addScaledVector(right, ((x0 + x1) / 2) * dist * tanH);
    target.addScaledVector(up, ((y0 + y1) / 2 - bandMid) * dist * tanV);
    const s = Math.max((y1 - y0) / (FRAME_FILL_Y * (yMax - yMin)), (x1 - x0) / (FRAME_FILL_X * 2));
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
    camTween = {
      fromPos: camera.position.clone(),
      fromTarget: controls.target.clone(),
      toPos: pos,
      toTarget: target,
      t: 0,
    };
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

// ---------- 爆炸位移計算與更新 ----------
function applyExplode(val) {
  state.explodeValue = Math.max(0, Math.min(200, val));
  const t1 = Math.min(state.explodeValue / 100, 1);
  const t2 = Math.max((state.explodeValue - 100) / 100, 0);

  for (const entry of partNodeMap.values()) {
    entry.node.position.copy(entry.baseLocalPos);
    if (t1 > 0) entry.node.position.addScaledVector(entry.l1Local, t1);
    if (t2 > 0) entry.node.position.addScaledVector(entry.l2Local, t2);
  }

  el.slider.value = String(Math.round(state.explodeValue));
  if (state.explodeValue <= 1) {
    el.stageText.textContent = "組裝狀態（0%）";
  } else if (state.explodeValue < 100) {
    el.stageText.textContent = `整機爆炸 L1 展開中（${Math.round(state.explodeValue)}%）`;
  } else if (state.explodeValue === 100) {
    el.stageText.textContent = "整機爆炸 L1（100%）";
  } else if (state.explodeValue < 200) {
    el.stageText.textContent = `關節模組爆炸 L2 展開中（${Math.round(state.explodeValue - 100)}%）`;
  } else {
    el.stageText.textContent = "關節模組爆炸 L2（完全展開）";
  }

  el.presetBtns.forEach((btn) => {
    const target = Number(btn.dataset.explode);
    btn.classList.toggle("active", Math.abs(state.explodeValue - target) <= 2);
  });
}

function animate() {
  requestAnimationFrame(animate);
  if (state.explodeTarget !== null) {
    const diff = state.explodeTarget - state.explodeValue;
    if (Math.abs(diff) < 0.6) {
      applyExplode(state.explodeTarget);
      state.explodeTarget = null;
      frameModel(); // 展開／收合完成後重新框住整台
    } else {
      applyExplode(state.explodeValue + diff * 0.16);
    }
  }
  stepCamTween();
  controls.update();
  renderer.render(scene, camera);
}

// ---------- 材質高亮與 Raycaster 點擊 ----------
function cloneMaterialsForNode(root) {
  // 確保每個零件網格擁有獨立材質實例，點選高亮才不會連帶染色同材質的其他零件；
  // 同時調整全息半透明外殼透明度，使內部馬達、減速機與軸承清晰透視。
  const tune = (m) => {
    const c = m.clone();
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
    if (Array.isArray(obj.material)) {
      obj.material = obj.material.map(tune);
    } else {
      obj.material = tune(obj.material);
    }
  });
}

function setMeshHighlight(mesh, colorHex, intensity, dim) {
  const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
  for (const m of mats) {
    if (!m || !("emissive" in m)) continue;
    if (!originalEmissive.has(m)) {
      originalEmissive.set(m, {
        color: m.emissive.clone(),
        intensity: m.emissiveIntensity ?? 1,
        base: m.color ? m.color.clone() : null,
        opacity: m.opacity,
      });
    }
    const orig = originalEmissive.get(m);
    if (m.userData?.isGlass) m.opacity = colorHex === null ? orig.opacity : Math.max(orig.opacity, 0.5);
    if (orig.base) {
      m.color.copy(orig.base);
      if (dim) m.color.multiplyScalar(0.45);
    }
    if (colorHex === null) {
      m.emissive.copy(orig.color);
      m.emissiveIntensity = dim ? orig.intensity * 0.4 : orig.intensity;
    } else {
      m.emissive.setHex(colorHex);
      m.emissiveIntensity = intensity;
    }
  }
}

function refreshHighlights() {
  // 點單一零件：只亮那一件，其他稍微變暗；點類別快選：整類亮金色
  const sel = state.selectedObjectName;
  const pid = state.highlightedPartId;
  const anyFocus = Boolean(sel || pid);
  for (const [name, entry] of partNodeMap.entries()) {
    const isSelected = name === sel;
    const isPartMatch = !sel && pid && entry.meta.part_id === pid;
    for (const m of entry.meshes) {
      if (isSelected) {
        setMeshHighlight(m, 0x38d9f5, 0.9, false);
      } else if (isPartMatch) {
        setMeshHighlight(m, 0xf2a93b, 0.65, false);
      } else if (m === hoveredMesh) {
        setMeshHighlight(m, 0x38d9f5, 0.38, anyFocus);
      } else {
        setMeshHighlight(m, null, 0, anyFocus);
      }
    }
  }
}

const raycaster = new THREE.Raycaster();
const pointer = new THREE.Vector2();

function isGlassMesh(mesh) {
  const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
  return mats.every((m) => m?.userData?.isGlass);
}

function pickHits(clientX, clientY) {
  if (!pickableMeshes.length) return [];
  // 射線要用「下一張畫面」同一組矩陣：取景、爆炸可能剛改過位置但還沒 render
  camera.updateMatrixWorld();
  currentModelRoot?.updateMatrixWorld(true);
  const rect = el.canvas.getBoundingClientRect();
  pointer.x = ((clientX - rect.left) / rect.width) * 2 - 1;
  pointer.y = -((clientY - rect.top) / rect.height) * 2 + 1;
  raycaster.setFromCamera(pointer, camera);
  return raycaster.intersectObjects(pickableMeshes, false);
}

// 半透明外殼看起來像空的，點下去要選到後面看得見的零件；後面沒東西才選外殼
function pickAt(clientX, clientY) {
  const hits = pickHits(clientX, clientY);
  if (!hits.length) return null;
  const solid = hits.find((h) => !isGlassMesh(h.object));
  return (solid || hits[0]).object;
}

// 世界座標 → 螢幕座標（clientX/Y），自我檢查用
function worldToClient(v) {
  const rect = el.canvas.getBoundingClientRect();
  const p = v.clone().project(camera);
  return {
    x: rect.left + ((p.x + 1) / 2) * rect.width,
    y: rect.top + ((1 - p.y) / 2) * rect.height,
    inView: Math.abs(p.x) <= 1 && Math.abs(p.y) <= 1 && p.z >= -1 && p.z <= 1,
  };
}

// 自我檢查：每個零件找一個「面向相機」的三角形，把中心點投影到螢幕，
// 再從那個螢幕座標打射線，射線一定要穿過同一件（被別件擋住沒關係，只看有沒有穿過）。
// 投影和點選用的是同一套相機數學，ok 應該等於 checked；對不上就是相機／畫布尺寸不同步。
function pickSelfCheck(maxParts = 500) {
  const out = { checked: 0, ok: 0, firstHit: 0, misses: [] };
  camera.updateMatrixWorld();
  currentModelRoot?.updateMatrixWorld(true);
  const camPos = new THREE.Vector3().setFromMatrixPosition(camera.matrixWorld);
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
  const n = new THREE.Vector3(), m = new THREE.Vector3(), toCam = new THREE.Vector3();
  for (const [name, entry] of partNodeMap.entries()) {
    if (out.checked >= maxParts) break;
    const mesh = entry.meshes[0];
    const pos = mesh?.geometry?.attributes?.position;
    if (!pos) continue;
    const idx = mesh.geometry.index;
    const triCount = idx ? idx.count / 3 : pos.count / 3;
    let found = null;
    for (let k = 0; k < Math.min(triCount, 60) && !found; k++) {
      const t = Math.floor((k * triCount) / Math.min(triCount, 60));
      const i0 = idx ? idx.getX(t * 3) : t * 3;
      a.fromBufferAttribute(pos, i0).applyMatrix4(mesh.matrixWorld);
      b.fromBufferAttribute(pos, idx ? idx.getX(t * 3 + 1) : t * 3 + 1).applyMatrix4(mesh.matrixWorld);
      c.fromBufferAttribute(pos, idx ? idx.getX(t * 3 + 2) : t * 3 + 2).applyMatrix4(mesh.matrixWorld);
      n.subVectors(c, b).cross(m.subVectors(a, b));
      if (n.lengthSq() < 1e-14) continue;
      const mid = a.clone().add(b).add(c).multiplyScalar(1 / 3);
      toCam.subVectors(camPos, mid);
      // 只挑正對相機、角度不要太斜的三角形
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

  el.canvas.addEventListener("pointerdown", (e) => {
    downX = e.clientX;
    downY = e.clientY;
  });

  el.canvas.addEventListener("pointermove", (e) => {
    const hit = pickAt(e.clientX, e.clientY);
    if (hit !== hoveredMesh) {
      hoveredMesh = hit;
      refreshHighlights();
    }
    if (hit && hit.userData.partMeta) {
      const meta = hit.userData.partMeta;
      const rect = el.viewerStage.getBoundingClientRect();
      el.tooltip.textContent = `${meta.label_zh}（${meta.part_zh}）`;
      el.tooltip.style.left = `${Math.min(e.clientX - rect.left + 14, rect.width - 260)}px`;
      el.tooltip.style.top = `${Math.max(e.clientY - rect.top - 36, 12)}px`;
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
    const dist = Math.hypot(e.clientX - downX, e.clientY - downY);
    if (dist > 6) return; // 使用者在拖曳旋轉，不是點擊
    const hit = pickAt(e.clientX, e.clientY);
    if (hit && hit.userData.partMeta) {
      selectPartByName(hit.userData.partMeta.name);
    }
  });
}

// ---------- 載入指定機器人 ----------
async function fetchRobotData(robotId) {
  if (state.robotCache.has(robotId)) return state.robotCache.get(robotId);
  const res = await fetch(`data/robots/${robotId}.json`);
  if (!res.ok) throw new Error(`無法載入 ${robotId} 資料（HTTP ${res.status}）`);
  const data = await res.json();
  state.robotCache.set(robotId, data);
  return data;
}

function disposeCurrentModel() {
  if (!currentModelRoot) return;
  scene.remove(currentModelRoot);
  currentModelRoot.traverse((obj) => {
    if (obj.isMesh) {
      obj.geometry?.dispose();
      const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
      mats.forEach((m) => m?.dispose?.());
    }
  });
  currentModelRoot = null;
  partNodeMap.clear();
  pickableMeshes = [];
  hoveredMesh = null;
  originalEmissive = new WeakMap();
}

async function switchRobot(robotId) {
  const token = ++loadToken;
  state.currentRobotId = robotId;
  state.selectedObjectName = null;
  state.highlightedPartId = null;
  state.explodeTarget = null;
  state.explodeValue = 0;

  // 更新頁籤樣式
  el.robotTabs.querySelectorAll(".robot-tab").forEach((btn) => {
    const active = btn.dataset.robot === robotId;
    btn.classList.toggle("active", active);
    btn.setAttribute("aria-selected", active ? "true" : "false");
  });

  const summary = state.site.robots.find((r) => r.id === robotId);
  if (summary) {
    // 3D 載入前先顯示 assembled.png
    el.viewerPoster.src = summary.poster;
    el.viewerPoster.alt = `${summary.name_zh} 組裝預覽圖`;
    el.viewerPoster.classList.remove("hidden");
    el.hudName.textContent = summary.name_zh;
    el.hudTag.textContent = summary.tag;
    el.loadingText.textContent = `載入 ${summary.name_zh} 3D 模型（${summary.glb_mb} MB）…`;
    el.loading.classList.remove("hidden");
    renderGallery(summary);
  }

  const robotData = await fetchRobotData(robotId);
  if (token !== loadToken) return;
  state.currentRobotData = robotData;

  renderPartChips(robotData);
  renderRobotOverviewCard(robotData);
  applyExplode(0);

  // 載入 GLB
  disposeCurrentModel();
  try {
    const gltf = await gltfLoader.loadAsync(robotData.glb);
    if (token !== loadToken) return;

    const root = gltf.scene;
    cloneMaterialsForNode(root);
    scene.add(root);
    currentModelRoot = root;

    // 置中並使底部貼齊 Y=0 地板網格
    root.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(root);
    const size = box.getSize(new THREE.Vector3());
    const center = box.getCenter(new THREE.Vector3());
    root.position.x -= center.x;
    root.position.z -= center.z;
    root.position.y -= box.min.y;
    root.updateMatrixWorld(true);

    // 對應 parts.json 物件與計算精準 local 爆炸位移
    // 注意：Three.js GLTFLoader 會以 PropertyBinding.sanitizeNodeName 移除節點名中的 '.' 等符號，
    // 故同時建立原始名稱與 sanitize 後名稱的對照表以 100% 匹配全部零件節點。
    const objByName = new Map();
    for (const o of robotData.objects) {
      objByName.set(o.name, o);
      const sanitized = THREE.PropertyBinding.sanitizeNodeName(o.name);
      if (sanitized && !objByName.has(sanitized)) {
        objByName.set(sanitized, o);
      }
    }
    const parentWorldMat = new THREE.Matrix4();
    const invParentRotScale = new THREE.Matrix3();

    root.traverse((node) => {
      const meta = objByName.get(node.name);
      if (!meta || partNodeMap.has(meta.name)) return;

      const wL1 = blenderVecToThreeWorld(meta.explode_l1);
      const wL2 = blenderVecToThreeWorld(meta.explode_l2);

      // 將世界空間爆炸位移轉換至 node.parent 區域空間（確保任何旋轉父節點都沿正確世界軸展開）
      let l1Local = wL1.clone();
      let l2Local = wL2.clone();
      if (node.parent) {
        parentWorldMat.copy(node.parent.matrixWorld).invert();
        invParentRotScale.setFromMatrix4(parentWorldMat);
        l1Local.applyMatrix3(invParentRotScale);
        l2Local.applyMatrix3(invParentRotScale);
      }

      const meshes = [];
      if (node.isMesh) {
        node.userData.partMeta = meta;
        meshes.push(node);
        pickableMeshes.push(node);
      } else {
        node.traverse((ch) => {
          if (ch.isMesh) {
            ch.userData.partMeta = meta;
            meshes.push(ch);
            pickableMeshes.push(ch);
          }
        });
      }

      partNodeMap.set(meta.name, {
        node,
        meta,
        baseLocalPos: node.position.clone(),
        l1Local,
        l2Local,
        meshes,
      });
    });

    // 依組裝狀態的外框取景
    frameModel({ useDefaultDir: true, instant: true });

    el.loading.classList.add("hidden");
    el.viewerPoster.classList.add("hidden");
  } catch (err) {
    console.error("GLB 載入失敗：", err);
    el.loadingText.textContent = "3D 模型載入失敗，目前顯示靜態組裝圖（請確認以本機伺服器開啟）";
  }
}

// ---------- UI 渲染：零件類別快選與右側零件卡 ----------
function renderPartChips(robotData) {
  const { parts, groups } = state.site.taxonomy;
  const entries = Object.entries(robotData.part_id_counts);
  el.partChips.innerHTML = entries
    .map(([pid, cnt]) => {
      const p = parts[pid] || { zh: "其他零件", group: "structure" };
      const col = groups[p.group]?.color || "#8A93A3";
      return `
        <button type="button" class="part-chip" data-part-id="${esc(pid)}">
          <span class="chip-dot" style="background:${esc(col)}"></span>
          <span>${esc(p.zh)}</span>
          <span style="color:var(--text-muted)">×${cnt}</span>
        </button>
      `;
    })
    .join("");

  el.partChips.querySelectorAll(".part-chip").forEach((btn) => {
    btn.addEventListener("click", () => {
      const pid = btn.dataset.partId;
      selectByPartId(pid);
    });
  });
}

function renderRobotOverviewCard(robotData) {
  const specRowsHtml = robotData.specs
    .map(
      (sp, idx) => `
      <button type="button" class="spec-row-btn" data-spec-idx="${idx}">
        <div style="font-weight:700;color:var(--cyan)">${esc(sp.region)}｜${esc(sp.joint)}</div>
        <div style="font-size:15px;color:var(--text-sub);margin-top:2px">
          ${esc(sp.motor_type || sp.actuation || "—")} ${sp.transmission ? "／" + esc(sp.transmission) : ""}
        </div>
      </button>
    `
    )
    .join("");

  el.partCardBody.innerHTML = `
    <div class="card-kicker">整機拆解總覽</div>
    <h3 class="card-title">${esc(robotData.name_zh)}</h3>
    <div class="card-meta-row">
      <span class="meta-pill">${esc(robotData.name_en)}</span>
      <span class="meta-pill">3D 零件 ${robotData.object_count} 件</span>
      <span class="meta-pill">規格關節 ${robotData.specs.length} 項</span>
    </div>
    <p style="margin:0 0 12px;color:var(--text-sub)">${esc(robotData.summary)}</p>
    <div class="empty-note">
      在左側 3D 模型點擊任一零件，或點下方關節／類別快選，即可檢視該部位的馬達、減速機、軸承、編碼器規格與全球／台股供應商。
    </div>
    <div class="card-section">
      <h4 class="card-section-title">本機型關節與模組規格索引</h4>
      <div class="spec-selector-list">${specRowsHtml}</div>
    </div>
  `;

  el.partCardBody.querySelectorAll(".spec-row-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const idx = Number(btn.dataset.specIdx);
      const matchObj = robotData.objects.find((o) => o.spec_idx === idx);
      if (matchObj) {
        selectPartByName(matchObj.name);
      } else {
        renderSpecOnlyCard(robotData, idx);
      }
    });
  });
}

function renderSpecOnlyCard(robotData, specIdx) {
  const sp = robotData.specs[specIdx];
  if (!sp) return;
  el.partCardBody.innerHTML = `
    <div class="card-kicker">關節規格詳情</div>
    <h3 class="card-title">${esc(sp.region)} — ${esc(sp.joint)}</h3>
    ${buildSpecHtml(sp)}
  `;
}

function selectByPartId(partId) {
  const robotData = state.currentRobotData;
  if (!robotData) return;
  state.highlightedPartId = partId;
  const firstObj = robotData.objects.find((o) => o.part_id === partId);
  // 類別快選：整類高亮，不單獨選某一件
  state.selectedObjectName = null;
  updateActiveChip(partId);
  refreshHighlights();
  if (firstObj) {
    renderPartCard(firstObj);
  }
}

function selectPartByName(objectName) {
  const robotData = state.currentRobotData;
  if (!robotData) return;
  const meta = robotData.objects.find((o) => o.name === objectName);
  if (!meta) return;
  // 點單一零件：只亮這一件
  state.selectedObjectName = objectName;
  state.highlightedPartId = null;
  updateActiveChip(null);
  refreshHighlights();
  renderPartCard(meta);
}

function updateActiveChip(partId) {
  el.partChips.querySelectorAll(".part-chip").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.partId === partId);
  });
}

function buildSpecHtml(sp) {
  if (!sp) {
    return `<div class="empty-note">此部位無對應規格列。</div>`;
  }
  const fields = [
    ["對應部位與關節", `${sp.region}｜${sp.joint}${sp.dof ? `（${sp.dof} DoF × ${sp.qty || 1}）` : ""}`],
    ["致動類型", sp.actuation],
    ["馬達型式", sp.motor_type],
    ["馬達規格", sp.motor_spec],
    ["減速或傳動型式", sp.transmission],
    ["減速比或導程", sp.ratio],
    ["輸出扭矩或推力", sp.torque],
    ["軸承", sp.bearing],
    ["編碼器", sp.encoder],
    ["其他感測器", sp.other_sensor],
    ["單價估", sp.price_est],
    ["機型做法差異", sp.diff_note],
  ].filter(([, v]) => v && v !== "—" && v !== "-");

  return `
    <div class="spec-kv-list">
      ${fields
        .map(
          ([k, v]) => `
        <div class="spec-kv">
          <span class="spec-k">${esc(k)}</span>
          <span class="spec-v">${esc(v)}</span>
        </div>
      `
        )
        .join("")}
    </div>
  `;
}

function renderPartCard(meta) {
  const robotData = state.currentRobotData;
  const { groups } = state.site.taxonomy;
  const groupInfo = groups[meta.group] || { zh: "", color: "#38d9f5" };
  const sp = meta.spec_idx >= 0 ? robotData.specs[meta.spec_idx] : null;
  // 部位：用規格表的「部位｜關節」中文，對不到才用 module 轉的中文，都沒有就不顯示
  let locationZh = "";
  if (sp && (sp.region || sp.joint)) {
    locationZh = [sp.region, sp.joint].filter(Boolean).join("｜");
  } else if (zhOnly(meta.module_zh)) {
    locationZh = meta.module_zh;
  }
  if (!zhOnly(locationZh)) locationZh = "";
  const allSups = state.suppliers.by_part_id[meta.part_id] || [];
  const twSups = allSups.filter((s) => s.is_tw);
  const glSups = allSups.filter((s) => !s.is_tw);

  const renderSupMini = (list) =>
    list
      .map(
        (s) => `
      <div class="mini-sup-item">
        <div class="mini-sup-top">
          <div>
            <span class="sup-company">${esc(s.company)}</span>
            ${s.ticker && s.ticker !== "未上市" ? `<span class="sup-ticker">${esc(s.ticker)}</span>` : ""}
          </div>
          <span class="status-badge status-${esc(s.status)}">${esc(s.status)}</span>
        </div>
        <div class="sup-desc">${esc(s.market)}${s.product ? "｜" + esc(s.product) : ""}</div>
      </div>
    `
      )
      .join("");

  let supHtml = "";
  if (allSups.length === 0) {
    supHtml = `<div class="empty-note">目前還沒有「${esc(meta.part_zh)}」的供應商資料。</div>`;
  } else {
    if (twSups.length) {
      supHtml += `
        <div class="mini-sup-group">
          <div class="mini-sup-label">台股供應商（${twSups.length} 家）</div>
          ${renderSupMini(twSups)}
        </div>
      `;
    }
    if (glSups.length) {
      supHtml += `
        <div class="mini-sup-group">
          <div class="mini-sup-label">全球供應商（${glSups.length} 家）</div>
          ${renderSupMini(glSups)}
        </div>
      `;
    }
  }

  // 若點到人形靈巧手，附加顯示靈巧手結構摘要
  let handExtraHtml = "";
  if (robotData.id === "humanoid" && robotData.hand_specs?.length && (meta.assembly.includes("hand") || meta.part_id.startsWith("hand_") || meta.part_id === "motor_coreless" || meta.part_id === "screw_micro")) {
    const firstHand = robotData.hand_specs[0];
    handExtraHtml = `
      <div class="card-section">
        <h4 class="card-section-title">靈巧手驅動補充（雙手 44 DoF）</h4>
        <div class="spec-kv">
          <span class="spec-k">${esc(firstHand.region)}｜${esc(firstHand.joint)}</span>
          <span class="spec-v">${esc(firstHand.actuation)}；馬達：${esc(firstHand.motor_type)}；傳動：${esc(firstHand.transmission)}</span>
        </div>
      </div>
    `;
  }

  el.partCardBody.innerHTML = `
    <div class="card-kicker">
      <span class="chip-dot" style="background:${esc(groupInfo.color)}"></span>
      <span>${esc(groupInfo.zh)}</span>
    </div>
    <h3 class="card-title">${esc(meta.label_zh)}</h3>
    <div class="card-meta-row">
      ${zhOnly(meta.part_zh) ? `<span class="meta-pill">類別：${esc(meta.part_zh)}</span>` : ""}
      ${locationZh ? `<span class="meta-pill">部位：${esc(locationZh)}</span>` : ""}
    </div>

    <div class="card-section">
      <h4 class="card-section-title">
        <span>關節與模組規格（${esc(robotData.name_zh)}）</span>
      </h4>
      ${buildSpecHtml(sp)}
    </div>

    ${handExtraHtml}

    <div class="card-section">
      <h4 class="card-section-title">
        <span>全球與台股供應商（${allSups.length} 家）</span>
      </h4>
      ${supHtml}
    </div>
  `;
}

// ---------- UI 渲染：靜態圖庫與燈箱 ----------
function renderGallery(summary) {
  el.galleryTitleName.textContent = summary.name_zh;
  el.galleryGrid.innerHTML = summary.gallery
    .map(
      (g) => `
      <article class="gallery-card" data-src="${esc(g.file)}" data-title="${esc(summary.name_zh)} — ${esc(g.title)}">
        <img src="${esc(g.file)}" alt="${esc(summary.name_zh)} ${esc(g.title)}" loading="lazy" />
        <div class="gallery-caption">${esc(g.title)}</div>
      </article>
    `
    )
    .join("");

  el.galleryGrid.querySelectorAll(".gallery-card").forEach((card) => {
    card.addEventListener("click", () => {
      el.lightboxImg.src = card.dataset.src;
      el.lightboxImg.alt = card.dataset.title;
      el.lightboxCaption.textContent = card.dataset.title;
      el.lightbox.hidden = false;
    });
  });
}

// ---------- UI 渲染：六類比較表 ----------
function renderCompareTable() {
  const robots = state.site.robots;
  const rows = [
    ["自由度", (r) => r.compare.dof],
    ["主要致動", (r) => r.compare.actuation],
    ["減速路線", (r) => r.compare.reducer],
    ["感測器配置", (r) => r.compare.sensors],
    ["代表負載與級距", (r) => r.compare.typical_load],
    ["典型應用場景", (r) => r.compare.apps],
  ];

  const thead = `
    <thead>
      <tr>
        <th>比較維度</th>
        ${robots
          .map(
            (r) => `
          <th>
            <button type="button" class="compare-robot-btn" data-jump-robot="${esc(r.id)}">
              ${esc(r.name_zh)}
              <span class="compare-sub">${esc(r.tag)}</span>
            </button>
          </th>
        `
          )
          .join("")}
      </tr>
    </thead>
  `;

  const tbody = `
    <tbody>
      ${rows
        .map(
          ([label, fn]) => `
        <tr>
          <th>${esc(label)}</th>
          ${robots.map((r) => `<td>${esc(fn(r))}</td>`).join("")}
        </tr>
      `
        )
        .join("")}
    </tbody>
  `;

  el.compareTable.innerHTML = thead + tbody;
  el.compareTable.querySelectorAll("[data-jump-robot]").forEach((btn) => {
    btn.addEventListener("click", () => {
      switchRobot(btn.dataset.jumpRobot);
      document.getElementById("section-viewer").scrollIntoView({ behavior: "smooth" });
    });
  });
}

// ---------- UI 渲染：七大供應鏈章 ----------
function renderSupplyChapterTabs() {
  el.chapterTabs.innerHTML = state.suppliers.chapters
    .map(
      (ch) => `
      <button type="button" class="chapter-tab ${ch.id === state.currentChapterId ? "active" : ""}" data-chapter="${esc(ch.id)}">
        ${esc(ch.zh)}（${ch.tw_count + ch.global_count}）
      </button>
    `
    )
    .join("");

  el.chapterTabs.querySelectorAll(".chapter-tab").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.currentChapterId = btn.dataset.chapter;
      el.chapterTabs.querySelectorAll(".chapter-tab").forEach((b) => {
        b.classList.toggle("active", b.dataset.chapter === state.currentChapterId);
      });
      renderSupplyLists();
    });
  });
}

function renderSupplyLists() {
  const ch = state.suppliers.chapters.find((c) => c.id === state.currentChapterId);
  if (!ch) return;

  const q = el.supplySearch.value.trim().toLowerCase();
  const statusFilter = el.supplyStatus.value;

  const filterFn = (item) => {
    if (statusFilter && item.status !== statusFilter) return false;
    if (!q) return true;
    const hay = `${item.company} ${item.ticker} ${item.part_zh} ${item.subcat} ${item.market} ${item.product} ${item.customers}`.toLowerCase();
    return hay.includes(q);
  };

  const twFiltered = ch.tw.filter(filterFn);
  const glFiltered = ch.global.filter(filterFn);

  el.chapterSummary.textContent = `${ch.zh}：${ch.desc}。`;
  el.twBadge.textContent = `${twFiltered.length} 家`;
  el.glBadge.textContent = `${glFiltered.length} 家`;

  const cardTpl = (item, showMarket) => `
    <article class="supply-card">
      <div class="supply-card-head">
        <div>
          <span class="sup-company">${esc(item.company)}</span>
          ${item.ticker && item.ticker !== "未上市" ? `<span class="sup-ticker">${esc(item.ticker)}</span>` : ""}
        </div>
        <span class="status-badge status-${esc(item.status)}">${esc(item.status)}</span>
      </div>
      <div>
        <span class="supply-part-tag">${esc(item.part_zh)}</span>
        ${showMarket && item.market ? `<span style="font-size:15px;color:var(--text-muted)">${esc(item.market)}</span>` : ""}
      </div>
      ${item.product ? `<p class="supply-meta-line">產品：${esc(item.product)}</p>` : ""}
      ${item.customers && item.customers !== "未公開" ? `<p class="supply-meta-line">客戶／機型：${esc(item.customers)}</p>` : ""}
    </article>
  `;

  el.twList.innerHTML = twFiltered.length
    ? twFiltered.map((x) => cardTpl(x, false)).join("")
    : `<div class="empty-note">無符合篩選條件的台股廠商。</div>`;

  el.glList.innerHTML = glFiltered.length
    ? glFiltered.map((x) => cardTpl(x, true)).join("")
    : `<div class="empty-note">無符合篩選條件的全球廠商。</div>`;
}

// ---------- 事件綁定與啟動 ----------
function bindEvents() {
  el.slider.addEventListener("input", () => {
    state.explodeTarget = null;
    applyExplode(Number(el.slider.value));
  });
  // 放開滑桿時重新取景
  el.slider.addEventListener("change", () => frameModel());

  el.presetBtns.forEach((btn) => {
    btn.addEventListener("click", () => {
      const target = Number(btn.dataset.explode);
      if (Math.abs(target - state.explodeValue) < 0.6) {
        frameModel(); // 已在該狀態，直接重新取景
      } else {
        state.explodeTarget = target;
      }
    });
  });

  el.resetCamBtn.addEventListener("click", () => {
    frameModel({ useDefaultDir: true });
  });

  el.clearSelBtn.addEventListener("click", () => {
    state.selectedObjectName = null;
    state.highlightedPartId = null;
    updateActiveChip(null);
    refreshHighlights();
    if (state.currentRobotData) {
      renderRobotOverviewCard(state.currentRobotData);
    }
  });

  el.supplySearch.addEventListener("input", renderSupplyLists);
  el.supplyStatus.addEventListener("change", renderSupplyLists);

  el.lightboxClose.addEventListener("click", () => { el.lightbox.hidden = true; });
  el.lightbox.addEventListener("click", (e) => {
    if (e.target === el.lightbox) el.lightbox.hidden = true;
  });
  window.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !el.lightbox.hidden) el.lightbox.hidden = true;
  });
}

async function bootstrap() {
  const [siteRes, supRes] = await Promise.all([
    fetch("data/site.json"),
    fetch("data/suppliers.json"),
  ]);
  state.site = await siteRes.json();
  state.suppliers = await supRes.json();

  // 建立六類機器人頁籤
  el.robotTabs.innerHTML = state.site.robots
    .map(
      (r) => `
      <button type="button" class="robot-tab" role="tab" data-robot="${esc(r.id)}" aria-selected="false">
        <span class="robot-tab-title">${esc(r.name_zh)}</span>
        <span class="robot-tab-sub">${esc(r.tag)}</span>
      </button>
    `
    )
    .join("");

  el.robotTabs.querySelectorAll(".robot-tab").forEach((btn) => {
    btn.addEventListener("click", () => switchRobot(btn.dataset.robot));
  });

  // 統計頁尾
  const totalParts = state.site.robots.reduce((acc, r) => acc + r.object_count, 0);
  const totalSups = Object.values(state.suppliers.by_part_id).reduce((acc, arr) => acc + arr.length, 0);
  el.footerStats.textContent = `涵蓋 6 類機器人、${totalParts} 件 3D 拆解物件、${totalSups} 筆零件供應商資料`;

  initThree();
  bindEvents();
  renderCompareTable();
  renderSupplyChapterTabs();
  renderSupplyLists();

  // 預設載入第一類（人形機器人）
  await switchRobot("humanoid");

  // 暴露輕量檢驗介面供自動化驗證使用（不影響使用者）
  window.__ROBOT_APP__ = {
    switchRobot,
    applyExplode,
    selectPartByName,
    pickNameAt: (x, y) => pickAt(x, y)?.userData.partMeta?.name ?? null,
    projectPart: (name) => {
      const entry = partNodeMap.get(name);
      if (!entry) return null;
      const box = new THREE.Box3().setFromObject(entry.node);
      return worldToClient(box.getCenter(new THREE.Vector3()));
    },
    pickSelfCheck,
    partNames: () => [...partNodeMap.keys()],
    getState: () => ({
      robotId: state.currentRobotId,
      explodeValue: state.explodeValue,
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
  el.loadingText.textContent = "初始化失敗，請確認以本機 HTTP 伺服器開啟（詳見 README.md）。";
});
