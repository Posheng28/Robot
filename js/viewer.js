// 3D 檢視器：載入模型、拆開、單獨拆開、亮起、點選、線束
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import { state } from "./state.js";
import { createBalloons } from "./balloons.js";

const stage = document.getElementById("viewer-stage");
const canvas = document.getElementById("three-canvas");
const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

let renderer, scene, camera, controls, gltfLoader, balloons;
let currentModelRoot = null;
let partNodeMap = new Map(); // objectName -> { node, meta, baseLocalPos, l1Local, l2Local, meshes }
let pickableMeshes = [];
let hoveredMesh = null;
let originalMat = new WeakMap();
let isoMeshes = new Set();
let cableGroup = null;
let cables = []; // { anchors: [entry...], meshes, meta }
let hooks = {}; // onPick(零件名)、onHover、onExplode、onIso、onBalloon、onBalloonHover

// Blender (+Z 朝上) 向量轉 three.js (+Y 朝上)
function blenderVecToThreeWorld(vec) {
  return new THREE.Vector3(Number(vec?.[0] || 0), Number(vec?.[2] || 0), -Number(vec?.[1] || 0));
}

// ---------- 場景 ----------
let dirty = true; // 有變才重畫，停著不吃顯示卡
let onScreen = true;
const invalidate = () => { dirty = true; };

export function initViewer(h) {
  hooks = h;
  renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: "high-performance" });
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 0.95;
  renderer.outputColorSpace = THREE.SRGBColorSpace;

  scene = new THREE.Scene();
  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  pmrem.dispose();

  camera = new THREE.PerspectiveCamera(40, 16 / 9, 0.01, 200);
  camera.position.set(2.4, 1.5, 2.4);

  controls = new OrbitControls(camera, canvas);
  controls.enableDamping = true;
  controls.dampingFactor = 0.07;
  controls.minDistance = 0.05;
  controls.maxDistance = 30;
  controls.target.set(0, 0.8, 0);
  controls.addEventListener("start", () => { camTween = null; stopIntro(); });
  // 平移：右鍵、中鍵、Shift／Ctrl＋拖曳都可以；觸控板用「平移」鈕切換
  controls.screenSpacePanning = true;
  controls.mouseButtons = { LEFT: THREE.MOUSE.ROTATE, MIDDLE: THREE.MOUSE.PAN, RIGHT: THREE.MOUSE.PAN };
  canvas.addEventListener("contextmenu", (e) => e.preventDefault());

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
  balloons = createBalloons({
    layer: document.getElementById("balloon-layer"),
    svg: document.getElementById("balloon-lines"),
    camera,
    size: () => ({ w: canvas.clientWidth, h: canvas.clientHeight }),
    floor: () => { const bar = document.getElementById("stage-pick"); return bar.offsetHeight ? bar.offsetHeight + 34 : 0; }, // 底下那條亮著時讓開
    blocked: isBlocked,
    onPick: (key) => { stopIntro(); hooks.onBalloon(key); },
    onHover: (key, btn) => hooks.onBalloonHover(key, btn),
  });

  resizeViewer();
  new ResizeObserver(resizeViewer).observe(canvas);
  window.addEventListener("resize", resizeViewer); // 換螢幕、縮放比例變了也要重算
  new IntersectionObserver((es) => { onScreen = es[es.length - 1].isIntersecting; if (onScreen) invalidate(); }).observe(stage);
  setupPointerPicking();
  animate(performance.now());
}

function resizeViewer() {
  const w = canvas.clientWidth || 800;
  const h = canvas.clientHeight || 600;
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  const narrower = Math.abs(w / h - camera.aspect) > 0.05;
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  renderer.setSize(w, h, false);
  balloons?.reset();
  if (narrower) frameModel({ instant: true });
  invalidate();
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

export function frameModel(opts = {}) {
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
  const W = canvas.clientWidth || 800, H = canvas.clientHeight || 600;
  const small = W < 600;

  // 用暫時的相機投影幾次，把外框調到畫面中間；四周留位置給號碼球
  const tmp = camera.clone();
  const target = center.clone();
  let dist = box.getSize(new THREE.Vector3()).length() / 2 / Math.min(tanV, tanH) + 0.01;
  const p = new THREE.Vector3();
  for (let iter = 0; iter < 8; iter++) {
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
    const wide = (x1 - x0) * W > (y1 - y0) * H * 1.25; // 扁的模型，號碼球排上下兩排
    const mx = wide ? (small ? 18 : 40) : (small ? 62 : 96);
    const my = wide ? (small ? 92 : 108) : (small ? 30 : 42);
    const s = Math.max((y1 - y0) / (2 * (1 - (2 * my) / H)), (x1 - x0) / (2 * (1 - (2 * mx) / W)));
    dist *= s;
    if (Math.abs(s - 1) < 0.01) break;
  }
  dist = Math.max(dist, controls.minDistance);
  const pos = target.clone().addScaledVector(dir, dist);
  controls.maxDistance = Math.max(30, dist * 2.5);

  if (opts.instant || reduceMotion) {
    camTween = null;
    camera.position.copy(pos);
    controls.target.copy(target);
    controls.update();
    camera.updateMatrixWorld();
    invalidate();
  } else {
    camTween = { fromPos: camera.position.clone(), fromTarget: controls.target.clone(), toPos: pos, toTarget: target, t: 0 };
  }
}

export const resetView = () => frameModel({ useDefaultDir: true });

export function setPanMode(on) {
  controls.mouseButtons.LEFT = on ? THREE.MOUSE.PAN : THREE.MOUSE.ROTATE;
  controls.touches.ONE = on ? THREE.TOUCH.PAN : THREE.TOUCH.ROTATE;
}

function stepCamTween(dt) {
  if (!camTween) return;
  camTween.t = Math.min(1, camTween.t + dt * 2.4);
  const k = 1 - Math.pow(1 - camTween.t, 3);
  camera.position.lerpVectors(camTween.fromPos, camTween.toPos, k);
  controls.target.lerpVectors(camTween.fromTarget, camTween.toTarget, k);
  if (camTween.t >= 1) camTween = null;
  invalidate();
}

// ---------- 拆開 ----------
const ISO_GAIN = 1.25; // 單獨拆開時拉得比全部拆開再開一點
const INTRO_AT = 35; // 一進來自動拆到這裡，號碼球就出現
const BALLOON_FROM = 8; // 拆開到這裡才放號碼球，組裝好的樣子保持乾淨
let intro = null;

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
  balloons.show(iso ? iso.value >= BALLOON_FROM || isoMeshes.size < 2 || iso.flat : state.explodeValue >= BALLOON_FROM);
  invalidate();
}

export function applyExplode(val) {
  state.explodeValue = Math.max(0, Math.min(200, val));
  placeParts();
  hooks.onExplode(state.explodeValue);
}

// 滑桿直接拉、按鈕則是動畫過去
export function dragExplode(val) { stopIntro(); state.explodeTarget = null; applyExplode(val); }
export function explodeTo(val) {
  stopIntro();
  if (reduceMotion) { applyExplode(val); frameModel(); return; }
  if (Math.abs(val - state.explodeValue) < 0.6) frameModel();
  else state.explodeTarget = val;
}

function applyIso(val) {
  if (!state.iso) return;
  state.iso.value = Math.max(0, Math.min(100, val));
  placeParts();
  hooks.onIso(state.iso);
}
export function dragIso(val) { if (!state.iso) return; state.iso.target = null; applyIso(val); }

function stopIntro() { intro = null; }
function stepExplode(now, dt) {
  const ease = 1 - Math.exp(-dt * 9);
  if (state.iso && state.iso.target !== null) {
    const d = state.iso.target - state.iso.value;
    if (Math.abs(d) < 0.5) { applyIso(state.iso.target); state.iso.target = null; frameModel(); }
    else applyIso(state.iso.value + d * ease);
  } else if (intro) {
    intro.start ??= now + 350;
    const t = Math.min(1, Math.max(0, (now - intro.start) / 1500));
    applyExplode(INTRO_AT * (1 - Math.pow(1 - t, 3)));
    if (t >= 1) intro = null;
  } else if (state.explodeTarget !== null) {
    const d = state.explodeTarget - state.explodeValue;
    if (Math.abs(d) < 0.6) { applyExplode(state.explodeTarget); state.explodeTarget = null; frameModel(); }
    else applyExplode(state.explodeValue + d * ease);
  }
}

let last = 0;
function animate(now) {
  requestAnimationFrame(animate);
  const dt = Math.min(0.1, (now - last) / 1000 || 0.016);
  last = now;
  if (!onScreen) return;
  stepExplode(now, dt);
  stepCamTween(dt);
  if (controls.update()) invalidate();
  const moved = dirty;
  dirty = false;
  if (moved) renderer.render(scene, camera);
  balloons.step(moved, dt, currentModelRoot ? screenBox : null);
}

// 模型在畫面上的外框，號碼球排在它外面
const _c = new THREE.Vector3();
// 模型在畫面上的外框。一千多個網格，四格算一次就夠，轉動才順
let boxTick = 0, lastBox = null;
function screenBox() {
  if (lastBox && boxTick++ % 4) return lastBox;
  const W = canvas.clientWidth, H = canvas.clientHeight;
  const r = { x0: Infinity, x1: -Infinity, y0: Infinity, y1: -Infinity };
  for (const m of state.iso ? isoMeshes : pickableMeshes) {
    const b = m.geometry.boundingBox || (m.geometry.computeBoundingBox(), m.geometry.boundingBox);
    for (let i = 0; i < 8; i++) {
      _c.set(i & 1 ? b.max.x : b.min.x, i & 2 ? b.max.y : b.min.y, i & 4 ? b.max.z : b.min.z).applyMatrix4(m.matrixWorld).project(camera);
      const x = ((_c.x + 1) / 2) * W, y = ((1 - _c.y) / 2) * H;
      r.x0 = Math.min(r.x0, x); r.x1 = Math.max(r.x1, x); r.y0 = Math.min(r.y0, y); r.y1 = Math.max(r.y1, y);
    }
  }
  lastBox = r;
  return r;
}

// ---------- 號碼球要指哪一塊 ----------
// 挑這組裡最大的實心網格；都是透明外殼就挑外殼
function mainMesh(names) {
  let best = null, size = -1;
  for (const name of names) {
    for (const m of partNodeMap.get(name)?.meshes || []) {
      if (!m.visible) continue;
      const b = m.geometry.boundingBox || (m.geometry.computeBoundingBox(), m.geometry.boundingBox);
      const s = b.getSize(_c).length() * m.getWorldScale(new THREE.Vector3()).x * (isGlassMesh(m) ? 0.01 : 1);
      if (s > size) { size = s; best = m; }
    }
  }
  return best;
}
const meshesOf = (names) => new Set(names.flatMap((n) => partNodeMap.get(n)?.meshes || []));

function refreshBalloons() {
  lastBox = null;
  const objs = state.currentRobotData?.objects || [];
  const namesIn = (asm) => objs.filter((o) => o.assembly === asm).map((o) => o.name);
  const rows = state.iso
    ? state.iso.rows.map((r) => ({ key: r.key, no: r.no, name: r.name, insts: [mainMesh(r.objs.map((o) => o.name))], family: meshesOf(r.objs.map((o) => o.name)) }))
    : state.bom.map((g) => ({
      key: g.key, no: g.no, name: g.name,
      insts: g.rep.sides.map((s) => mainMesh(namesIn(s.assembly))),
      family: meshesOf([...g.asms].flatMap(namesIn)),
    }));
  balloons.setItems(rows.map((r) => ({ ...r, insts: r.insts.filter(Boolean) })).filter((r) => r.insts.length));
  placeParts();
}
export const markBalloons = (active, muted) => { balloons.mark(active, muted); };
export const hoverBalloon = (key) => balloons.hover(key);

// 鏡頭到那一點之間有沒有別的實心零件擋住
const _dir = new THREE.Vector3();
const blockRay = new THREE.Raycaster();
function isBlocked(point, family) {
  _dir.copy(point).sub(camera.position);
  const d = _dir.length();
  blockRay.set(camera.position, _dir.normalize());
  blockRay.near = camera.near;
  blockRay.far = d * 0.995;
  const list = (state.iso ? [...isoMeshes] : pickableMeshes).filter((m) => m.visible && !m.userData.cable && !family.has(m) && !isGlassMesh(m));
  return blockRay.intersectObjects(list, false).length > 0;
}

// ---------- 單獨拆開 ----------
export function enterIso(assembly, objs, rows) {
  state.explodeTarget = null;
  stopIntro();
  const flat = objs.every((o) => !o.explode_l2.some((v) => Math.abs(v) > 1e-4));
  state.iso = { assembly, value: 0, target: objs.length > 1 && !flat ? 100 : null, rows, flat };
  isoMeshes = new Set();
  for (const o of objs) partNodeMap.get(o.name)?.meshes.forEach((m) => isoMeshes.add(m));
  if (cableGroup) cableGroup.visible = objs.some((o) => partNodeMap.get(o.name)?.meshes.some((m) => m.userData.cable));
  refreshBalloons();
  applyIso(reduceMotion && state.iso.target ? 100 : 0);
  if (reduceMotion) state.iso.target = null;
  refreshHighlights();
  frameModel();
}

export function exitIso() {
  if (!state.iso) return;
  state.iso = null;
  isoMeshes = new Set();
  if (cableGroup) cableGroup.visible = true;
  refreshBalloons();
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

// mode：null 原樣、"select" 選中、"part" 同類、"hover"、"dim" 變暗、"ghost" 幾乎透明、"lift" 提亮太黑的
const LIFT_COLOR = new THREE.Color(0x8796a8);
const GOLD = 0xf2a93b;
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
    const wasTransparent = m.transparent;
    m.transparent = o.transparent;
    m.opacity = o.opacity;
    m.depthWrite = o.depthWrite;
    if (o.base) m.color.copy(o.base);
    m.emissive.copy(o.emissive);
    m.emissiveIntensity = o.intensity;
    if ((mode === "lift" || mode === "select") && o.base && !/visor/i.test(m.name || "")) {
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
      m.transparent = true;
      m.opacity = o.opacity * 0.22;
      if (o.base) m.color.multiplyScalar(0.6);
      m.emissiveIntensity = o.intensity * 0.3;
    } else if (mode === "select" || mode === "part" || mode === "hover") {
      m.emissive.setHex(mode === "hover" ? 0x9fb6cc : GOLD);
      m.emissiveIntensity = mode === "select" ? 0.5 : mode === "part" ? 0.6 : 0.28;
      // 半透明外殼只微亮，不要變成一整顆實心色塊
      if (m.userData?.isGlass) {
        m.emissiveIntensity *= 0.25;
        m.opacity = Math.min(o.opacity + 0.06, 0.32);
      }
    }
    if (m.transparent !== wasTransparent) m.needsUpdate = true;
  }
}

// 亮哪些：點到的那件 ＞ 單獨拆開時選的那列 ＞ 零件表展開的那組 ＞ 同一類
export function refreshHighlights() {
  if (!currentModelRoot) return;
  const iso = state.iso;
  const pid = state.highlightedPartId;
  const row = iso?.rows.length > 1 && iso.rows.find((r) => r.key === iso.openKey); // 只有一件就不用染色
  const sel = state.selectedObjectName ? new Set([state.selectedObjectName]) : row ? new Set(row.objs.map((o) => o.name)) : null;
  const group = !iso && !sel && state.focusKey ? state.bom.find((g) => g.key === state.focusKey) : null;
  // 模型裡有些裝飾網格（發光環等）不在零件清單，跟著淡掉
  currentModelRoot.traverse((o) => {
    if (!o.isMesh || o.userData.partMeta) return;
    setMeshLook(o, iso || (pid && !sel) ? "ghost" : group || sel ? "dim" : null);
  });
  for (const [name, entry] of partNodeMap.entries()) {
    for (const m of entry.meshes) {
      let look = null;
      if (iso && !isoMeshes.has(m)) look = "ghost";
      else if (sel?.has(name)) look = "select";
      else if (m === hoveredMesh) look = "hover";
      else if (iso) look = "lift";
      else if (sel) look = "dim";
      else if (group) look = group.asms.has(entry.meta.assembly) ? "lift" : "dim";
      else if (pid) look = entry.meta.part_id === pid ? "part" : "ghost";
      setMeshLook(m, look);
    }
  }
  invalidate();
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
  const rect = canvas.getBoundingClientRect();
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
  const rect = canvas.getBoundingClientRect();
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
  let downX = 0, downY = 0, dragging = false;
  canvas.addEventListener("pointerdown", (e) => { downX = e.clientX; downY = e.clientY; dragging = true; stopIntro(); });
  window.addEventListener("pointerup", () => { dragging = false; });
  canvas.addEventListener("wheel", stopIntro, { passive: true });

  let queued = null;
  canvas.addEventListener("pointermove", (e) => {
    if (dragging) { hooks.onHover(null); return; }
    if (queued) { queued = e; return; }
    queued = e;
    requestAnimationFrame(() => {
      const ev = queued;
      queued = null;
      const hit = pickAt(ev.clientX, ev.clientY);
      if (hit !== hoveredMesh) { hoveredMesh = hit; refreshHighlights(); }
      hooks.onHover(hit?.userData.partMeta || null, ev);
      canvas.style.cursor = hit ? "pointer" : "grab";
    });
  });
  canvas.addEventListener("pointerleave", () => {
    hooks.onHover(null);
    if (hoveredMesh) { hoveredMesh = null; refreshHighlights(); }
  });
  canvas.addEventListener("pointerup", (e) => {
    if (Math.hypot(e.clientX - downX, e.clientY - downY) > 6) return; // 在拖曳旋轉
    const meta = pickAt(e.clientX, e.clientY)?.userData.partMeta;
    if (meta) hooks.onPick(meta.name);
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
      let meta = robotData.objects.find((o) => o.name === route.meta);
      if (!meta) {
        meta = { name: route.meta, part_id: "harness", group: "structure", part_zh: "線束與連接器", label_zh: "動力與訊號線束", assembly: "harness", module_zh: "", spec_idx: -1, explode_l1: [0, 0, 0], explode_l2: [0, 0, 0] };
        robotData.objects.push(meta);
      }
      entry = { node: null, meta, baseLocalPos: new THREE.Vector3(), l1Local: new THREE.Vector3(), l2Local: new THREE.Vector3(), meshes: [] };
      partNodeMap.set(meta.name, entry);
    }
    const main = new THREE.Mesh(new THREE.BufferGeometry(), CABLE_MAT.clone());
    const stripe = new THREE.Mesh(new THREE.BufferGeometry(), CABLE_STRIPE.clone());
    const plugs = anchors.map(() => new THREE.Mesh(new THREE.CylinderGeometry(cableRadius * 2.1, cableRadius * 2.1, cableRadius * 5, 12), PLUG_MAT.clone()));
    for (const m of [main, stripe, ...plugs]) {
      m.userData.partMeta = entry.meta;
      m.userData.cable = true;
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
function disposeCurrentModel() {
  disposeCables();
  balloons.setItems([]);
  if (!currentModelRoot) return;
  scene.remove(currentModelRoot);
  currentModelRoot.traverse((obj) => {
    if (!obj.isMesh) return;
    obj.geometry?.dispose();
    (Array.isArray(obj.material) ? obj.material : [obj.material]).forEach((m) => m?.dispose?.());
  });
  currentModelRoot = null;
  partNodeMap.clear();
  pickableMeshes = [];
  hoveredMesh = null;
  isoMeshes = new Set();
  originalMat = new WeakMap();
  invalidate();
}

export const hasModel = () => Boolean(currentModelRoot);
let introDone = false;

// alive() 回 false 表示使用者又換了一台，這次的結果丟掉
export async function loadModel(robotData, alive) {
  disposeCurrentModel();
  const gltf = await gltfLoader.loadAsync(robotData.glb);
  if (!alive()) return false;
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

  // 第一次進來自動拆開到 35% 就停；之後換機型沿用使用者拉到的位置
  const goal = introDone ? state.explodeValue : INTRO_AT;
  state.explodeValue = goal;
  placeParts();
  frameModel({ useDefaultDir: true, instant: true });
  if (!introDone && !reduceMotion) { intro = {}; state.explodeValue = 0; }
  introDone = true;
  refreshBalloons();
  applyExplode(state.explodeValue);
  refreshHighlights();
  return true;
}

// ---------- 給自動化檢查用 ----------
export const debug = {
  pickNameAt: (x, y) => pickAt(x, y)?.userData.partMeta?.name ?? null,
  projectPart: (name) => {
    const entry = partNodeMap.get(name);
    if (!entry?.node) return null;
    return worldToClient(new THREE.Box3().setFromObject(entry.node).getCenter(new THREE.Vector3()));
  },
  pickSelfCheck,
  partNames: () => [...partNodeMap.keys()],
  balloons: () => balloons.report(),
  counts: () => ({ cables: cables.length, partNodes: partNodeMap.size, pickableMeshes: pickableMeshes.length }),
};
