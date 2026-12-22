// 技術路線、六類比較
import { state } from "./state.js";
import { $, code, esc, softParenHtml, splitTop, stripParen, thumbOf } from "./text.js";
import { PRICE_RE_G } from "./spec.js";

const ui = { branch: null, opt: null };
let on = {};

// ---------- 給零件卡用：這個零件屬於哪個分岔點 ----------
function branchesFor(meta) {
  const rid = state.currentRobotId;
  const out = [];
  for (const br of state.routes?.branches || []) {
    const byChip = br.options.find((o) => o.chips.some((c) => c.robot === rid && c.name === meta.name));
    const byAsm = br.options.find((o) => o.part_id === meta.part_id && o.chips.some((c) => c.robot === rid && c.assembly === meta.assembly));
    const samePid = br.options.filter((o) => o.part_id === meta.part_id);
    const cur = byChip || byAsm || (samePid.length === 1 ? samePid[0] : null);
    if (cur || br.part_ids.includes(meta.part_id)) out.push({ br, cur });
  }
  return out;
}

export function routeLinksHtml(meta) {
  return branchesFor(meta).map(({ br, cur }) => `<div class="route-alt"><span>${esc(br.name)}有這幾種做法</span><div class="pieces">${br.options
    .map((o) => `<button type="button" class="chip" data-route-branch="${esc(br.id)}" data-route-opt="${esc(o.id)}"${cur?.id === o.id ? ` aria-current="true" title="這個零件用的做法"` : ""}>${esc(o.name)}</button>`)
    .join("")}</div></div>`).join("");
}

// ---------- 技術路線 ----------
// 沒列供應商有兩種：本來就不用買零件，或是還沒整理到廠商
const noSupplierText = (o) => (o.rel === "0" ? "不用另買零件" : "還沒列代表廠商");
const priceHtml = (t) => softParenHtml(t).replace(PRICE_RE_G, "<b>$&</b>");

function scoreHtml(s) {
  if (s.score == null) return `<span class="na">${esc(s.label || "—")}</span>`;
  return `<span class="dots" role="img" aria-label="${s.score} 分，滿分 5">${[1, 2, 3, 4, 5].map((i) => `<i class="${i <= s.score ? "on" : ""}"></i>`).join("")}</span><span class="score-n" aria-hidden="true" data-s="${s.score}">${s.score}</span>`;
}

function relText(o) {
  if (o.rel === "1") return "1 倍（基準）";
  if (o.rel === "0") return "不用另買";
  return `約 ${o.rel.replace("（估）", "")} 倍${o.rel.includes("估") ? "（估）" : ""}`;
}

// 倍數長條：深色到低標、淺色到高標；直線是 1 倍
function priceChart(br, opt) {
  const range = (o) => (o.rel.match(/\d+(?:\.\d+)?/g) || ["0"]).map(Number);
  const max = Math.max(...br.options.map((o) => range(o).at(-1)), 1);
  const pct = (n) => `${(n / max) * 100}%`;
  return `<section class="price" aria-label="價格倍數比較"><h3>價格差幾倍</h3>
    ${br.price_basis ? `<p class="soft">${softParenHtml(br.price_basis)}</p>` : ""}
    <ul class="price-list" style="--one:${pct(1)}">${br.options.map((o) => {
      const r = range(o), lo = r[0], hi = r.at(-1);
      return `<li class="${o.id === opt.id ? "is-sel" : ""}"><button type="button" class="price-row" data-opt="${esc(o.id)}">
        <span class="price-name">${esc(stripParen(o.name))}</span>
        <span class="price-bar"><i style="width:${pct(hi)}"></i><b style="width:${pct(lo)}"></b></span>
        <span class="price-x">${softParenHtml(relText(o))}</span>
        <span class="price-seen">${o.rel_note ? `${esc(o.rel_note)}；` : ""}${priceHtml(o.price)}</span></button></li>`;
    }).join("")}</ul>
    <p class="soft">灰字是查到的售價，各是一種規格，大小不同，不能拿來相除回推倍數。</p></section>`;
}

function routeDetail(opt) {
  const robotName = (id) => state.site.robots.find((r) => r.id === id)?.name_zh || id;
  const tw = opt.suppliers.filter((s) => s.is_tw), gl = opt.suppliers.filter((s) => !s.is_tw);
  const sup = (s) => `<li>${esc(s.company)}${code(s.ticker)}${!s.is_tw && s.market ? `<span class="soft">${esc(s.market)}</span>` : ""}</li>`;
  return `<section class="rt-detail" aria-live="polite">
    <h3>${softParenHtml(opt.name)} <span class="tier">${esc(opt.tier)}</span></h3>
    <p>${softParenHtml(opt.lead)}</p>
    <div class="rt-3">
    <div class="rt-pc">
      <div><h4>優點</h4><ul class="plus">${opt.pros.map((t) => `<li>${softParenHtml(t)}</li>`).join("")}</ul></div>
      <div><h4>缺點</h4><ul class="minus">${opt.cons.map((t) => `<li>${softParenHtml(t)}</li>`).join("")}</ul></div>
    </div>
    <div><h4>誰在用</h4><ul class="spec-list">${splitTop(opt.users, "；").map((t) => `<li>${softParenHtml(t)}</li>`).join("")}</ul>
    <h4>到 3D 模型上看</h4>
    ${opt.chips.length ? `<div class="pieces">${opt.chips.map((c) => `<button type="button" class="chip" data-robot="${esc(c.robot)}" data-name="${esc(c.name)}" data-asm="${esc(c.assembly || "")}">${esc(robotName(c.robot))}　${esc(c.label.replace(/^\S+\s/, ""))}</button>`).join("")}</div>` : `<p class="na">這六類模型沒有用這種做法</p>`}</div>
    <div>${opt.price_other && opt.rel !== "0" ? `<h4>其他參考價（出廠價、量產試算）</h4><ul class="spec-list">${splitTop(opt.price_other, "；").map((t) => `<li>${priceHtml(t)}</li>`).join("")}</ul>` : ""}
    <h4>代表供應商</h4>
    ${opt.suppliers.length ? `<ul class="name-list is-tw">${tw.length ? tw.map(sup).join("") : `<li class="na">沒有台股廠商</li>`}</ul>${gl.length ? `<ul class="name-list">${gl.map(sup).join("")}</ul>` : ""}` : `<p class="na">${noSupplierText(opt)}</p>`}
    ${state.suppliers.by_part_id[opt.part_id]?.length ? `<button type="button" class="ghost-btn" data-all-sup="${esc(opt.part_id)}">看${esc(state.site.taxonomy.parts[opt.part_id]?.zh || "這個零件")}的完整名單</button>` : ""}</div>
    </div>
  </section>`;
}

function renderRoutes() {
  const branches = state.routes.branches;
  const br = branches.find((b) => b.id === ui.branch) || branches[0];
  const opt = br.options.find((o) => o.id === ui.opt) || br.options[0];
  const sel = (o) => (o.id === opt.id ? "is-sel" : "");
  const twCell = (o) => {
    const tw = o.suppliers.filter((s) => s.is_tw);
    if (!tw.length) return `<span class="na">${o.suppliers.length ? "沒有台股廠商" : noSupplierText(o)}</span>`;
    return tw.map((s) => `<span class="tw-one">${softParenHtml(s.company)}${code(s.ticker)}</span>`).join("");
  };
  $("routes-nav").innerHTML = branches
    .map((b) => `<button type="button" class="tab" aria-pressed="${b.id === br.id}" data-branch="${esc(b.id)}">${esc(b.name)}</button>`).join("");

  $("routes-body").innerHTML = `
    <div class="rt-head"><p>${softParenHtml(br.lead)}</p>
      ${br.howto ? `<p class="rt-howto"><b>怎麼選</b>${splitTop(br.howto, "；").map((t) => `<span>${softParenHtml(t)}</span>`).join("")}</p>` : ""}</div>
    <table class="rt-matrix" style="--n:${br.options.length}">
      <thead><tr><td><span class="soft">點一種做法看細節</span></td>${br.options.map((o) => `<th scope="col" class="${sel(o)}"><button type="button" class="rt-pick" data-opt="${esc(o.id)}" aria-pressed="${o.id === opt.id}">${softParenHtml(o.name)}<span class="tier">${esc(o.tier)}</span></button></th>`).join("")}</tr></thead>
      <tbody>${br.dims.map((d, i) => `<tr><th scope="row">${esc(d)}</th>${br.options.map((o) => {
        const s = o.scores[i] || { score: null, label: "" };
        return `<td class="${sel(o)}">${scoreHtml(s)}${s.label && s.score != null ? `<span class="score-t">${softParenHtml(s.label)}</span>` : ""}</td>`;
      }).join("")}</tr>${/* 手機放不下說明字，選到的那欄另起一行 */ ""}<tr class="only-phone"><td colspan="${br.options.length + 1}">${esc(stripParen(opt.name))}：${softParenHtml(opt.scores[i]?.label || "—")}</td></tr>`).join("")}
        <tr class="rt-tw"><th scope="row">代表台股</th>${br.options.map((o) => `<td class="${sel(o)}">${twCell(o)}</td>`).join("")}</tr></tbody></table>
    <p class="soft rt-legend">滿分 5 分，越高越好；成本優勢越高代表越便宜。只跟同一張表裡的其他做法比。</p>
    ${routeDetail(opt)}${priceChart(br, opt)}`;
}

export function selectRoute(branchId, optId, { scroll = false } = {}) {
  const br = state.routes.branches.find((b) => b.id === branchId) || state.routes.branches[0];
  ui.branch = br.id;
  ui.opt = br.options.some((o) => o.id === optId) ? optId : br.options[0].id;
  const f = document.activeElement?.closest?.("#section-routes button");
  const mark = f && ["price-row", "rt-pick", "tab"].find((c) => f.classList.contains(c));
  renderRoutes();
  if (mark) document.querySelector(`#section-routes .${mark}[data-${mark === "tab" ? "branch" : "opt"}="${mark === "tab" ? br.id : ui.opt}"]`)?.focus({ preventScroll: true });
  if (scroll) $("section-routes").scrollIntoView();
}
export const getRoute = () => ({ branch: ui.branch, opt: ui.opt });

// ---------- 六類比較 ----------
// 每格先放大關鍵數字：把有數字的那一小句提到最前面，其餘照原文排在下面
const BIG = { dof: [/合計\s*(\d+～\d+)/, /^(\d+)/], typical_load: [/(\d[\d,]*(?:～[\d,]+)?\+?)(?=\s*kg)/] };
function bigCell(key, text) {
  const all = splitTop(text, "；，、");
  for (const re of BIG[key]) {
    const i = all.findIndex((t) => re.test(t));
    if (i < 0) continue;
    const num = all[i].match(re)[1], at = all[i].indexOf(num);
    const [, unit, rest] = all[i].slice(at + num.length).match(/^\s*([^（＋]*)(.*)$/);
    const pre = all[i].slice(0, at).trim();
    return `${pre ? `<span class="big-pre">${esc(pre)}</span>` : ""}<span class="big">${esc(num)}<small>${esc(unit)}</small></span>
      ${[rest, ...all.filter((_, k) => k !== i)].filter(Boolean).map((t) => `<span class="cmp-t">${softParenHtml(t)}</span>`).join("")}`;
  }
  return `<span class="cmp-t">${softParenHtml(text)}</span>`;
}
// 沒有數字的欄位拆成一項一行，掃得過去
const lines = (text, seps) => `<ul class="cmp-list">${splitTop(text, seps).map((t) => `<li>${softParenHtml(t)}</li>`).join("")}</ul>`;

export function renderCompare() {
  const robots = state.site.robots;
  const rows = [
    ["自由度", (c) => bigCell("dof", c.dof)],
    ["負載級距", (c) => bigCell("typical_load", c.typical_load)],
    ["主要致動", (c) => lines(c.actuation, "，；＋")],
    ["減速路線", (c) => lines(c.reducer, "、；")],
    ["感測器", (c) => lines(c.sensors, "、")],
    ["應用場景", (c) => lines(c.apps, "、")],
  ];
  const cur = (r) => (r.id === state.currentRobotId ? "is-sel" : "");
  $("compare-table").innerHTML = `
    <thead><tr><td></td>${robots.map((r) => `<th scope="col" class="${cur(r)}"><button type="button" class="cmp-robot" data-jump="${esc(r.id)}"><img src="${esc(thumbOf(r))}" width="360" height="270" alt="" loading="lazy" /><b>${esc(r.name_zh)}</b><span>${esc(r.tag)}</span></button></th>`).join("")}</tr></thead>
    <tbody>${rows.map(([k, fn]) => `<tr><th scope="row">${k}</th>${robots.map((r) => `<td class="${cur(r)}">${fn(r.compare)}</td>`).join("")}</tr>`).join("")}</tbody>`;
  const wrap = $("compare-table").parentElement;
  const col = $("compare-table").querySelector("th.is-sel");
  if (col && wrap.scrollWidth > wrap.clientWidth) wrap.scrollLeft = col.offsetLeft - 84;
}

export function initRoutes(h) {
  on = h;
  $("routes-nav").addEventListener("click", (e) => { const b = e.target.closest("button"); if (b) selectRoute(b.dataset.branch); });
  $("routes-body").addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    const d = b.dataset;
    if (d.opt) selectRoute(ui.branch, d.opt);
    else if (d.allSup) on.part(d.allSup);
    else if (d.robot) on.show3d(d.robot, d.name, d.asm);
  });
  $("compare-table").addEventListener("click", (e) => { const b = e.target.closest("[data-jump]"); if (b) on.robot(b.dataset.jump); });
  selectRoute(state.routes.branches[0].id);
}
