// 號碼球＋引線：跟組立圖一樣排在模型外圍，跟著 3D 轉，互不壓到，被擋住就淡掉
import * as THREE from "three";

const SVG = "http://www.w3.org/2000/svg";

export function createBalloons({ layer, svg, camera, size, floor, blocked, onPick, onHover }) {
  let items = [];
  let rows = null; // true＝排上下兩排，false＝排左右兩欄
  let settle = 0; // 還要再跑幾秒才停
  let cursor = 0;
  let visible = false;
  const p = new THREE.Vector3(), n = new THREE.Vector3(), q = new THREE.Vector3();
  const nm = new THREE.Matrix3();

  // 從網格表面抽幾個點，引線要落在看得到的表面上，不是落在圓環中間的洞
  function sampleMesh(mesh) {
    const pos = mesh.geometry.attributes.position, idx = mesh.geometry.index;
    if (!pos) return [];
    const tri = (idx ? idx.count : pos.count) / 3;
    const N = Math.min(tri, 60), out = [];
    const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
    for (let k = 0; k < N; k++) {
      const t = Math.floor((k * tri) / N) * 3;
      a.fromBufferAttribute(pos, idx ? idx.getX(t) : t);
      b.fromBufferAttribute(pos, idx ? idx.getX(t + 1) : t + 1);
      c.fromBufferAttribute(pos, idx ? idx.getX(t + 2) : t + 2);
      const nor = new THREE.Vector3().subVectors(b, a).cross(q.subVectors(c, a));
      if (nor.lengthSq() < 1e-20) continue;
      out.push({ p: a.clone().add(b).add(c).multiplyScalar(1 / 3), n: nor.normalize() });
    }
    return out;
  }

  const toScreen = (v, w, h) => { q.copy(v).project(camera); return [((q.x + 1) / 2) * w, ((1 - q.y) / 2) * h]; };
  const worldOf = (inst, s) => p.copy(s.p).applyMatrix4(inst.mesh.matrixWorld);
  function facing(inst, s) {
    nm.getNormalMatrix(inst.mesh.matrixWorld);
    n.copy(s.n).applyMatrix3(nm).normalize();
    return n.dot(q.copy(camera.position).sub(worldOf(inst, s)).normalize());
  }
  // 朝著鏡頭的點，離零件中心越近越前面
  function ranked(inst, w, h) {
    const b = inst.mesh.geometry.boundingBox || (inst.mesh.geometry.computeBoundingBox(), inst.mesh.geometry.boundingBox);
    const [cx, cy] = toScreen(b.getCenter(new THREE.Vector3()).applyMatrix4(inst.mesh.matrixWorld), w, h);
    return inst.samples.map((s) => {
      if (facing(inst, s) < 0.2) return null;
      const [x, y] = toScreen(worldOf(inst, s), w, h);
      return { s, d: Math.hypot(x - cx, y - cy) };
    }).filter(Boolean).sort((a, b2) => a.d - b2.d).map((r) => r.s);
  }

  function setItems(list) {
    layer.innerHTML = "";
    svg.innerHTML = "";
    rows = null;
    items = list.map((it) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "balloon";
      btn.tabIndex = -1; // 鍵盤走右邊的零件表，同一件事不用停兩次
      btn.setAttribute("aria-label", `${it.no} ${it.name}`);
      btn.innerHTML = `<span>${it.no}</span>`;
      btn.addEventListener("click", () => onPick(it.key));
      btn.addEventListener("pointerenter", () => { hover(it.key); onHover(it.key, btn); });
      btn.addEventListener("pointerleave", () => { hover(null); onHover(null); });
      layer.append(btn);
      const g = document.createElementNS(SVG, "g");
      const line = document.createElementNS(SVG, "line"), dot = document.createElementNS(SVG, "circle");
      dot.setAttribute("r", "3");
      g.append(line, dot);
      svg.append(g);
      const insts = it.insts.map((mesh) => ({ mesh, samples: sampleMesh(mesh), s: null, x: 0, y: 0, miss: 0, blocked: false }));
      return { ...it, insts, btn, g, line, dot, side: 0, lean: 0, rank: 0, inst: insts[0], x: null, y: null, tx: 0, ty: 0, ox: 0, oy: 0, hidden: false };
    });
    settle = 2;
  }

  // 每個零件現在指的點投影到畫面
  function project(w, h) {
    for (const it of items) {
      for (const k of it.insts) {
        if (!k.s || facing(k, k.s) < 0.08) k.s = ranked(k, w, h)[0] || k.samples[0];
        if (!k.s) continue;
        [k.x, k.y] = toScreen(worldOf(k, k.s), w, h);
      }
    }
  }

  // 分兩邊：明顯偏一邊的留在那邊，中間的補到少的那邊
  function assign(box) {
    const ac = rows ? "y" : "x", al = rows ? "x" : "y";
    const lo = rows ? box.y0 : box.x0, hi = rows ? box.y1 : box.x1;
    const mid = (lo + hi) / 2, ext = Math.max(1, hi - lo);
    const mean = (it) => it.insts.reduce((a, k) => a + k[ac], 0) / it.insts.length;
    for (const it of items) it.lean = it.insts.length > 1 ? 0 : (mean(it) - mid) / ext;
    if (items.some((it) => !it.side)) {
      const cnt = { "-1": 0, 1: 0 };
      for (const it of [...items].sort((a, b) => a.inst[al] - b.inst[al])) {
        it.side = Math.abs(it.lean) > 0.16 ? Math.sign(it.lean) : cnt[-1] <= cnt[1] ? -1 : 1;
        cnt[it.side]++;
      }
      while (Math.abs(cnt[-1] - cnt[1]) > 2) {
        const from = cnt[-1] > cnt[1] ? -1 : 1;
        const it = items.filter((i) => i.side === from).sort((a, b) => Math.abs(a.lean) - Math.abs(b.lean))[0];
        it.side = -from; cnt[from]--; cnt[-from]++;
      }
      return;
    }
    // 轉到另一面了才換邊
    for (const it of items) {
      if (Math.abs(it.lean) < 0.24 || Math.sign(it.lean) === it.side) continue;
      const other = items.filter((i) => i.side === -it.side).length;
      if (other - (items.length - other) < 2) it.side = -it.side;
    }
  }

  // 同一欄裡排開，間隔至少 gap
  function spread(list, key, lo, hi, gap) {
    list.sort((a, b) => a.inst[key] + a.rank * 6 - b.inst[key] - b.rank * 6);
    gap = Math.min(gap, (hi - lo) / Math.max(1, list.length - 1));
    const pos = list.map((it) => Math.min(hi, Math.max(lo, it.inst[key])));
    for (let i = 1; i < pos.length; i++) pos[i] = Math.max(pos[i], pos[i - 1] + gap);
    if (pos.length && pos[pos.length - 1] > hi) pos[pos.length - 1] = hi;
    for (let i = pos.length - 2; i >= 0; i--) pos[i] = Math.min(pos[i], pos[i + 1] - gap);
    list.forEach((it, i) => { it.rank = i; it[key === "x" ? "tx" : "ty"] = pos[i]; });
  }

  function layout(box, w, h) {
    const small = w < 600;
    const wide = (box.x1 - box.x0) / Math.max(1, box.y1 - box.y0);
    const next = rows === null ? wide > 1.25 : rows ? wide > 1.05 : wide > 1.5;
    if (next !== rows) { rows = next; items.forEach((it) => { it.side = 0; it.rank = 0; }); }
    assign(box);
    const ac = rows ? "y" : "x";
    for (const it of items) {
      if (it.insts.length < 2) continue;
      // 左欄指最左邊那個、右欄指最右邊那個；擋住了就換沒擋住的
      const cand = it.insts.filter((k) => !k.blocked);
      const best = (cand.length ? cand : it.insts).reduce((a, k) => (it.side * (k[ac] - a[ac]) > 0 ? k : a));
      if (best !== it.inst && (it.inst.blocked || it.side * (best[ac] - it.inst[ac]) > 14)) { it.ox += it.inst.x - best.x; it.oy += it.inst.y - best.y; it.inst = best; }
    }
    const pad = small ? 24 : 30, off = small ? 34 : 62, gap = small ? 45 : 42;
    const top = small ? 74 : 72, bottom = h - Math.max(small ? 44 : 52, floor()); // 上面讓給按鈕、下面讓給操作提示
    const A = items.filter((it) => it.side < 0), B = items.filter((it) => it.side > 0);
    if (rows) {
      const ya = Math.max(top, box.y0 - off), yb = Math.min(bottom, box.y1 + off);
      A.forEach((it) => { it.ty = ya; }); B.forEach((it) => { it.ty = yb; });
      spread(A, "x", pad, w - pad, gap); spread(B, "x", pad, w - pad, gap);
    } else {
      const xa = Math.max(pad, Math.min(w * 0.42, box.x0 - off)), xb = Math.min(w - pad, Math.max(w * 0.58, box.x1 + off));
      A.forEach((it) => { it.tx = xa; }); B.forEach((it) => { it.tx = xb; });
      spread(A, "y", pad, bottom, gap); spread(B, "y", top, bottom, gap);
    }
  }

  // 一格只查一顆有沒有被擋，被擋就換兩個點試試；連試幾次都不行才算擋住
  function checkOne(w, h) {
    if (!items.length) return;
    const it = items[cursor++ % items.length];
    const test = (k) => {
      const free = (s) => s && !blocked(worldOf(k, s).clone(), it.family);
      let ok = free(k.s) ? k.s : null;
      if (!ok) {
        const all = ranked(k, w, h), step = Math.ceil(all.length / 8);
        ok = [0, 1].map((i) => all[((k.miss * 2 + i) % 8) * step]).find(free);
      }
      if (ok && ok !== k.s) {
        const [x, y] = toScreen(worldOf(k, ok), w, h);
        if (k === it.inst) { it.ox += k.x - x; it.oy += k.y - y; }
        Object.assign(k, { s: ok, x, y });
      }
      k.miss = ok ? 0 : k.miss + 1;
      k.blocked = k.miss > 3;
    };
    it.insts.forEach(test);
    it.hidden = it.insts.every((k) => k.blocked);
  }

  function draw(dt, r) {
    const ease = 1 - Math.exp(-dt * 12), fade = Math.exp(-dt * 14);
    for (const it of items) {
      if (it.x === null) { it.x = it.tx; it.y = it.ty; }
      it.x += (it.tx - it.x) * ease; it.y += (it.ty - it.y) * ease;
      it.ox *= fade; it.oy *= fade;
      const ax = it.inst.x + it.ox, ay = it.inst.y + it.oy;
      const d = Math.hypot(ax - it.x, ay - it.y) || 1;
      it.btn.style.transform = `translate(${it.x.toFixed(1)}px, ${it.y.toFixed(1)}px)`;
      it.line.setAttribute("x1", (it.x + ((ax - it.x) / d) * r).toFixed(1));
      it.line.setAttribute("y1", (it.y + ((ay - it.y) / d) * r).toFixed(1));
      it.line.setAttribute("x2", ax.toFixed(1)); it.line.setAttribute("y2", ay.toFixed(1));
      it.dot.setAttribute("cx", ax.toFixed(1)); it.dot.setAttribute("cy", ay.toFixed(1));
      for (const e of [it.btn, it.g]) e.classList.toggle("is-hidden", it.hidden);
    }
  }

  function step(moved, dt, screenBox) {
    if (!items.length || !screenBox) return;
    if (moved) settle = Math.max(settle, 1.2);
    if (settle <= 0 || !visible) return;
    settle -= dt;
    const { w, h } = size();
    if (!w || !h) return;
    project(w, h);
    checkOne(w, h);
    layout(screenBox(), w, h);
    draw(dt, w < 600 ? 14 : 15);
  }

  const toggle = (key, cls) => items.forEach((it) => { for (const e of [it.btn, it.g]) e.classList.toggle(cls, it.key === key); });
  function hover(key) { toggle(key, "is-hover"); }

  return {
    setItems,
    step,
    hover,
    reset() { rows = null; settle = 1; items.forEach((it) => { it.x = null; }); },
    show(on) {
      if (on === visible) return;
      visible = on;
      layer.classList.toggle("is-on", on);
      svg.classList.toggle("is-on", on);
      settle = 1.5;
    },
    // active＝選到的那顆，muted＝不相干、要退到後面的
    mark(active, muted) {
      toggle(active, "is-active");
      items.forEach((it) => { for (const e of [it.btn, it.g]) e.classList.toggle("is-muted", Boolean(muted?.has(it.key))); });
    },
    report: () => items.map((it) => ({ no: it.no, name: it.name, x: Math.round(it.x), y: Math.round(it.y), ax: Math.round(it.inst.x), ay: Math.round(it.inst.y), side: it.side, hidden: it.hidden, mesh: it.inst.mesh.userData.partMeta?.name })),
  };
}
