// 3D 右邊那一欄：零件表 → 單獨拆開的關節 → 某一個零件 → 某一類零件
import { state } from "./state.js";
import { $, badge, code, esc, roleTag, softParenHtml, stripParen, zhOnly } from "./text.js";
import { moduleInfo, pieceName, specBrief } from "./bom.js";
import { buildSpec, chainHtml, fullTextHtml, isSharedSpec, noSpecText, specForPart } from "./spec.js";
import { routeLinksHtml } from "./routes.js";

const body = $("part-card-body");
const partOf = (pid) => state.site.taxonomy.parts[pid] || { zh: "其他零件", group: "structure" };
const groupOf = (asm) => state.bom.find((g) => g.asms.has(asm));
const back = (text) => `<button type="button" class="back" data-act="back"><svg viewBox="0 0 12 12" width="12" height="12" aria-hidden="true"><path d="M8 1 3 6l5 5" fill="none" stroke="currentColor" stroke-width="1.8"/></svg>${text}</button>`;

// ---------- 供應商 ----------
function supplierList(pid) {
  const all = state.suppliers.by_part_id[pid] || [];
  if (!all.length) return `<p class="empty">還沒有「${esc(partOf(pid).zh)}」的供應商資料。</p>`;
  const row = (s) => {
    const key = s.is_tw ? state.twKey(s) : "";
    const name = `${esc(s.company)}`;
    return `<li><p class="sup-line">${key ? `<button type="button" class="link" data-tw="${esc(key)}">${name}</button>` : `<b>${name}</b>`}${code(s.ticker)}<span class="role-set">${roleTag(s.role)}${badge(s.status)}</span></p>${s.product ? `<p class="sup-desc">${softParenHtml(s.product)}</p>` : ""}</li>`;
  };
  const tw = all.filter((s) => s.is_tw), gl = all.filter((s) => !s.is_tw);
  const FIRST = 4;
  return `${tw.length ? `<h5 class="sup-head is-tw">台股 ${tw.length} 家</h5><ul class="sup-list">${tw.map(row).join("")}</ul>` : `<p class="empty">還沒找到台灣廠商。</p>`}
    ${gl.length ? `<h5 class="sup-head">全球 ${gl.length} 家</h5><ul class="sup-list">${gl.slice(0, FIRST).map(row).join("")}</ul>
      ${gl.length > FIRST ? `<details class="more"><summary>其他 ${gl.length - FIRST} 家國外廠商</summary><ul class="sup-list">${gl.slice(FIRST).map(row).join("")}</ul></details>` : ""}` : ""}`;
}

// ---------- 整機零件表 ----------
const go = (n) => (n > 1 ? `拆開 ${n} 件` : "單獨看");
function moduleRow(m) {
  const info = m.sides[0];
  const brief = specBrief(info.spec) || [...new Set(info.objs.map((o) => stripParen(pieceName(o))))].slice(0, 3).join("、");
  const same = brief === m.name;
  return `<button type="button" class="mod" data-iso="${esc(info.assembly)}"><span class="mod-name">${softParenHtml(m.name)}</span>${same ? "" : `<span class="mod-sub">${softParenHtml(brief)}</span>`}<span class="mod-go">${go(info.objs.length)}</span></button>`;
}

function listView(r) {
  return `<header class="panel-head">
      <h2 class="card-title">${esc(r.name_zh)}零件表</h2>
      <p class="panel-lead">${esc(r.summary)}</p>
      <p class="panel-tip">點一列，或點模型上的號碼，看它裡面有什麼、誰在做。</p>
    </header>
    <ol class="bom">${state.bom.map((g) => {
      const open = g.key === state.focusKey;
      return `<li class="${open ? "is-open" : ""}"><button type="button" class="bom-row" data-group="${g.key}" aria-expanded="${open}">
          <span class="no">${g.no}</span><span class="bom-name">${esc(g.name)}</span><span class="bom-qty">${esc(g.qty)}</span><span class="bom-sub">${softParenHtml(g.brief)}</span></button>
        ${open ? `<div class="bom-open">${g.modules.map(moduleRow).join("")}</div>` : ""}</li>`;
    }).join("")}</ol>`;
}

// ---------- 單獨拆開一個關節 ----------
function handHtml(r, asm) {
  if (r.id !== "humanoid" || !r.hand_specs?.length || !/hand/.test(asm)) return "";
  const h = r.hand_specs[0];
  return `<section class="card-section"><h3>靈巧手驅動</h3>
    <p><b>${esc(h.region)}</b>　${softParenHtml(h.joint)}</p>
    ${chainHtml(h, { withEncoder: false }).replace(/<p class="chain-tag">[\s\S]*?<\/p>/g, "")}
    ${fullTextHtml([["致動", h.actuation], ["馬達", h.motor_type], ["傳動", h.transmission]])}</section>`;
}

function jointView(r) {
  const iso = state.iso;
  const info = moduleInfo(r, iso.assembly);
  const g = groupOf(iso.assembly);
  const sides = g?.modules.find((m) => m.base === info.base)?.sides || [];
  const shared = isSharedSpec(info.spec);
  const spec = shared ? null : buildSpec(info.spec);
  const place = info.spec ? [info.spec.region, info.spec.joint].filter(zhOnly).join("　") : "";
  const rowHtml = (x) => {
    const open = x.key === iso.openKey;
    const sel = state.selectedObjectName;
    const n = (state.suppliers.by_part_id[x.part_id] || []).filter((s) => s.is_tw).length;
    const own = shared ? buildSpec(specForPart(info.spec, x.part_id)) : null;
    const what = state.suppliers.what[x.part_id];
    const pieces = x.objs.length > 1 ? x.objs.map(pieceName).join("、") : x.split ? "" : pieceName(x.objs[0]) === x.name ? "" : pieceName(x.objs[0]);
    return `<li class="${open ? "is-open" : ""}"><button type="button" class="bom-row" data-row="${x.key}" aria-expanded="${open}">
        <span class="no">${x.no}</span><span class="bom-name">${softParenHtml(x.name)}</span><span class="bom-qty${n ? " is-tw" : ""}">${n ? `台股 ${n} 家` : "沒有台股"}</span>${pieces ? `<span class="bom-sub">${softParenHtml(pieces)}</span>` : ""}</button>
      ${open ? `<div class="bom-open is-part">
        ${what ? `<p>${esc(what)}</p>` : ""}
        ${x.objs.length > 1 ? `<div class="pieces" aria-label="只亮其中一件">${x.objs.map((o) => `<button type="button" class="chip" data-piece="${esc(o.name)}" aria-pressed="${o.name === sel}">${esc(pieceName(o))}</button>`).join("")}</div>` : ""}
        ${own ? own.top + own.rest : ""}
        ${routeLinksHtml(x.objs.find((o) => o.name === sel) || x.objs[0])}
        ${supplierList(x.part_id)}</div>` : ""}</li>`;
  };
  return `<header class="panel-head">
      ${back("回整機零件表")}
      <h2 class="card-title">${g ? `<span class="no is-on">${g.no}</span>` : ""}${softParenHtml(info.fullName)}</h2>
      ${place && place !== info.fullName ? `<p class="panel-lead">${softParenHtml(place)}</p>` : ""}
      ${sides.length > 1 ? `<div class="sides" role="group" aria-label="看哪一邊">${sides.map((s) => `<button type="button" class="chip" data-side="${esc(s.assembly)}" aria-pressed="${s.assembly === iso.assembly}">${esc(s.side)}</button>`).join("")}</div>` : ""}
    </header>
    ${spec ? `<section class="card-section">${spec.top}</section>` : ""}
    <section class="card-section"><h3>裡面的零件</h3><ol class="bom">${iso.rows.map(rowHtml).join("")}</ol></section>
    ${handHtml(r, iso.assembly)}
    ${spec?.rest.trim() ? `<section class="card-section"><h3>規格細節</h3>${spec.rest}</section>` : ""}
    ${!spec && !shared ? `<p class="empty">${info.spec ? "這個部位的規格還沒有公開資料。" : esc(noSpecText(info.objs[0]))}</p>` : ""}`;
}

// ---------- 在整機上點到一個零件 ----------
function partView(r, meta) {
  const g = groupOf(meta.assembly);
  const sp = meta.spec_idx >= 0 ? specForPart(r.specs[meta.spec_idx], meta.part_id) : null;
  let place = sp && !(isSharedSpec(sp) && meta.place_zh) ? [sp.region, sp.joint].filter(Boolean).join("　") : meta.place_zh || (zhOnly(meta.module_zh) ? meta.module_zh : "");
  if (!zhOnly(place)) place = "";
  const info = meta.assembly !== "harness" ? moduleInfo(r, meta.assembly) : null;
  const spec = buildSpec(sp);
  const more = info && info.objs.length > 1;
  return `<header class="panel-head">
      ${back("回整機零件表")}
      <h2 class="card-title">${g ? `<span class="no is-on">${g.no}</span>` : ""}${softParenHtml(meta.label_zh)}</h2>
      <p class="panel-lead">${[zhOnly(meta.part_zh) && meta.part_zh !== meta.label_zh ? esc(meta.part_zh) : "", place ? softParenHtml(place) : ""].filter(Boolean).join("，裝在")}</p>
      ${info ? `<button type="button" class="${more ? "primary-btn" : "ghost-btn"} wide" data-iso="${esc(info.assembly)}" data-pick="${esc(meta.name)}">${more ? `單獨拆開「${esc(info.fullName)}」（${info.objs.length} 件）` : "只看這個零件"}</button>` : ""}
    </header>
    ${spec ? `<section class="card-section">${spec.top}${routeLinksHtml(meta)}${spec.rest}</section>` : `<p class="empty">${esc(sp ? "這個部位的規格還沒有公開資料。" : noSpecText(meta))}</p>${routeLinksHtml(meta)}`}
    ${/^hand_|^motor_coreless$|^screw_micro$/.test(meta.part_id) ? handHtml(r, "hand") : ""}
    <section class="card-section"><h3>誰在做${esc(partOf(meta.part_id).zh)}</h3>${supplierList(meta.part_id)}</section>`;
}

// ---------- 某一類零件分布在哪 ----------
function categoryView(r, pid) {
  const p = partOf(pid);
  const has = (s) => s.objs.some((o) => o.part_id === pid);
  const total = new Set(r.objects.filter((o) => o.part_id === pid).map((o) => o.assembly)).size;
  const rows = state.bom.flatMap((g) => g.modules.map((m) => ({ g, m, sides: m.sides.filter(has) })).filter((x) => x.sides.length));
  return `<header class="panel-head">
      ${back("回整機零件表")}
      <h2 class="card-title">${esc(p.zh)}</h2>
      <p class="panel-lead">這台有 <b>${total} 個部位</b>用到${esc(p.zh)}，模型上亮金色的就是。</p>
    </header>
    <section class="card-section"><h3>裝在哪裡</h3>
      <ul class="bom">${rows.map(({ g, m, sides }) => {
        const own = sides[0].objs.filter((o) => o.part_id === pid);
        const names = [...new Set(own.map((o) => stripParen(pieceName(o))))];
        return `<li><button type="button" class="bom-row" data-iso="${esc(sides[0].assembly)}" data-pick="${esc(own[0].name)}"><span class="no">${g.no}</span><span class="bom-name">${softParenHtml(m.name)}</span><span class="bom-qty">${sides.length > 1 ? sides.map((s) => esc(s.side)).join("、") : ""}</span><span class="bom-sub">${esc(names.join("、"))}</span></button></li>`;
      }).join("")}</ul>
      <p class="soft">名稱下面寫的是模型畫出來的構件，不是要買幾顆。</p></section>
    <section class="card-section"><h3>誰在做</h3>${supplierList(pid)}</section>`;
}

// ---------- 重畫 ----------
export function renderPanel({ top = true } = {}) {
  const r = state.currentRobotData;
  if (!r) return;
  // 鍵盤停在哪顆鈕，重畫完要停回去
  const act = document.activeElement?.closest?.("#part-card-body button");
  const sig = act && [...act.attributes].find((a) => a.name.startsWith("data-"));
  const meta = state.selectedObjectName && r.objects.find((o) => o.name === state.selectedObjectName);
  body.innerHTML = state.iso ? jointView(r) : meta ? partView(r, meta) : state.highlightedPartId ? categoryView(r, state.highlightedPartId) : listView(r);
  const box = body.parentElement;
  if (top) box.scrollTop = 0;
  const open = body.querySelector(".is-open");
  if (open && box.scrollHeight > box.clientHeight + 4) {
    const a = box.getBoundingClientRect(), b = open.getBoundingClientRect();
    if (b.bottom > a.bottom || b.top < a.top) box.scrollTop += b.top - a.top - 12;
  }
  if (act) {
    const same = sig && body.querySelector(`button[${sig.name}="${CSS.escape(sig.value)}"]`);
    (same || open?.querySelector("button") || body.querySelector("button"))?.focus({ preventScroll: true });
  }
}

export function bindPanel(on) {
  body.addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    const d = b.dataset;
    if (d.act === "back") on.back();
    else if (d.group) on.focus(d.group);
    else if (d.iso) on.iso(d.iso, d.pick);
    else if (d.side) on.side(d.side);
    else if (d.row) on.row(d.row);
    else if (d.piece) on.piece(d.piece);
    else if (d.tw) on.tw(d.tw);
    else if (d.routeBranch) on.route(d.routeBranch, d.routeOpt);
  });
  const key = (e) => { const b = e.target.closest?.("[data-group], [data-row]"); return b?.dataset.group || b?.dataset.row || null; };
  body.addEventListener("pointerover", (e) => on.hover(key(e)));
  body.addEventListener("pointerleave", () => on.hover(null));
}

// 模型上的號碼球滑過去，右邊同號碼那列也亮
export function hoverRow(key) {
  body.querySelectorAll("[data-group], [data-row]").forEach((b) => b.classList.toggle("is-hover", Boolean(key) && (b.dataset.group === key || b.dataset.row === key)));
}
