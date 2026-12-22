// 誰賣整機、零件供應鏈、台股一覽：三區共用同一份資料，互相點得過去
import { state } from "./state.js";
import { $, ROLE_NOTE, badge, blank, code, esc, hedgeOf, roleAndStatus, roleTag, softParenHtml, splitTop, stageCls, stripParen } from "./text.js";

const isNarrow = () => window.matchMedia("(max-width: 1000px)").matches;
const isPhone = () => window.matchMedia("(max-width: 600px)").matches;
const REL_ORDER = { 確認: 0, 可能: 1, 自製: 2 };
const LANES = ["量產", "小量", "送樣", "開發", ""]; // 空的＝沒公布進度

export function initChain({ site, suppliers, makers, tw, showPartIn3D }) {
  const partZh = (pid) => site.taxonomy.parts[pid]?.zh || pid;
  const groupOf = {};
  suppliers.groups.forEach((g) => g.part_ids.forEach((pid) => { groupOf[pid] = g; }));
  const twBy = new Map(tw.map((t) => [t.ticker || t.company, t]));
  const twKey = (x) => (twBy.has(x.ticker) ? x.ticker : twBy.has(x.company.split("（")[0]) ? x.company.split("（")[0] : "");
  state.twKey = twKey;
  const ui = { robot: "humanoid", maker: {}, part: "reducer_harmonic", twGroup: "", twAll: false, more: new Set() };
  const jump = (id) => $(id).scrollIntoView();

  // ---------- 誰賣整機 ----------
  const robotZh = () => site.robots.find((r) => r.id === ui.robot).name_zh;

  function lanesHtml(list) {
    const lanes = LANES.map((s) => [s, list.filter((t) => (LANES.includes(t.stage) ? t.stage : "") === s)]).filter(([, l]) => l.length);
    return `<h3>做零件的台股走到哪一步</h3><div class="lanes">${lanes.map(([s, l]) => `
      <section class="lane${l.length > 4 ? " is-big" : ""}"><h4 class="${s ? stageCls(s) : "st-none"}">${s || "沒公布進度"}<span>${l.length} 家</span></h4>
        <ul>${l.map((t) => {
          const key = twKey({ ticker: t.ticker, company: t.company });
          const inner = `<b>${esc(t.company)}</b>${code(t.ticker)}<span>${esc(t.note)}</span>`;
          return `<li>${key ? `<button type="button" class="lane-item" data-tw="${esc(key)}">${inner}</button>` : `<div class="lane-item">${inner}</div>`}</li>`;
        }).join("")}</ul></section>`).join("")}</div>`;
  }

  function renderMakers() {
    const d = makers[ui.robot];
    $("makers-robot").textContent = robotZh();
    $("maker-head").innerHTML = `<div class="two-lines">${[["重點", d.head], ["台股", d.tw]].filter(([, v]) => v).map(([k, v]) => `<p><b class="${k === "台股" ? "is-tw" : ""}">${k}</b>${esc(v)}</p>`).join("")}</div>
      ${d.part_tw?.length ? lanesHtml(d.part_tw) : ""}`;
    renderMakerList();
  }

  function renderMakerList() {
    const d = makers[ui.robot];
    const picked = d.makers.find((m) => m.name === ui.maker[ui.robot]);
    const cur = picked || (isNarrow() ? null : d.makers[0]); // 手機先收著，點了才在原地展開
    $("maker-list").innerHTML = d.makers.map((m) => `
      <li><button type="button" class="maker-row" data-maker="${esc(m.name)}" aria-pressed="${m === cur}">
        <span class="mk${m.market === "台" ? " is-tw" : ""}">${esc(m.market)}</span><span class="maker-name"><b>${esc(m.name)}</b>${code(m.ticker)}</span>${badge(m.status)}<span class="maker-point">${esc(m.point)}</span></button>
        ${m === cur && isNarrow() ? `<div class="maker-inline">${makerDetail(m)}</div>` : ""}</li>`).join("");
    $("maker-detail").innerHTML = cur && !isNarrow() ? makerDetail(cur) : "";
  }

  function supplierChip(p) {
    if (p.rel === "自製") return `<span class="sup is-self">自己做${p.note ? `<small>${esc(p.note)}</small>` : ""}</span>`;
    const isTw = p.market === "台";
    const key = isTw ? twKey({ ticker: p.ticker, company: p.supplier }) : "";
    const cls = `sup${isTw ? " is-tw" : ""}${p.rel === "可能" ? " is-maybe" : ""}`;
    const inner = `${esc(p.supplier)}${isTw && p.ticker ? ` ${esc(p.ticker)}` : ""}${p.rel === "可能" ? " <em>可能</em>" : ""}${p.note ? `<small>${esc(p.note)}</small>` : ""}`;
    return key ? `<button type="button" class="${cls}" data-tw="${esc(key)}">${inner}</button>` : `<span class="${cls}">${inner}</span>`;
  }

  function makerDetail(m) {
    const facts = [["機型", m.model], ["出貨／市占", m.volume], ["售價", m.price]].filter(([, v]) => !blank(v));
    const byPart = new Map();
    m.parts.forEach((p) => byPart.set(p.part_id, [...(byPart.get(p.part_id) || []), p]));
    const order = suppliers.groups.flatMap((g) => g.part_ids);
    const partBtn = (pid) => `<button type="button" class="link" data-part="${esc(pid)}">${esc(partZh(pid))}</button>`;
    const rows = suppliers.groups.flatMap((g) => g.part_ids.filter((pid) => byPart.has(pid)).map((pid, i) => `
      <div class="sc-row${i === 0 ? " is-first" : ""}"><span class="sc-group">${i === 0 ? esc(g.zh) : ""}</span><span class="sc-part">${partBtn(pid)}</span>
        <div class="sups">${byPart.get(pid).sort((a, b) => REL_ORDER[a.rel] - REL_ORDER[b.rel] || (b.market === "台") - (a.market === "台")).map(supplierChip).join("")}</div></div>`));
    // 沒公開供應商的零件：列出有在做這個零件的台廠（不代表供貨給這家）
    const robotParts = new Set(site.robots.find((r) => r.id === ui.robot).part_ids);
    const open = order.filter((pid) => robotParts.has(pid) && !byPart.has(pid)).map((pid) => {
      const list = (suppliers.by_part_id[pid] || []).filter((s) => s.is_tw && s.status !== "可能" && !["轉投資", "整機"].includes(s.role) && twKey(s));
      return list.length ? `<div class="sc-row is-open"><span class="sc-part">${partBtn(pid)}</span><div class="pieces">${list.map((s) => `<button type="button" class="chip" data-tw="${esc(twKey(s))}">${esc(s.company.split("（")[0])}${code(s.ticker)}<small>${esc(s.role)}</small></button>`).join("")}</div></div>` : "";
    }).filter(Boolean);
    const twLinks = m.tw_links.map((t) => {
      const c = (t.match(/\d{4}/) || [""])[0];
      return twBy.has(c) ? `<button type="button" class="sup is-tw" data-tw="${c}">${esc(t)}</button>` : `<span class="sup is-tw">${esc(t)}</span>`;
    }).join("");
    return `<div class="maker-title"><h3>${esc(m.name)}</h3>${code(m.ticker)}${badge(m.status)}</div>
      ${facts.length ? `<dl class="facts">${facts.map(([k, v]) => `<div><dt>${k}</dt><dd>${esc(v)}</dd></div>`).join("")}</dl>` : ""}
      ${twLinks ? `<div class="maker-tw"><b>相關台股</b><div class="sups">${twLinks}</div></div>` : ""}
      ${rows.length ? `<h4>底下的零件誰供應</h4><div class="sc">${rows.join("")}</div>
        <p class="sup-key"><span class="sup is-tw">台灣廠商</span><span class="sup">國外廠商</span><span class="sup is-maybe">還沒證實 <em>可能</em></span><span class="sup is-self">整機廠自己做</span></p>`
        : `<p class="empty">這家還沒公開零件是跟誰買的。</p>`}
      ${open.length ? `<details class="more"${isPhone() || rows.length > 4 ? "" : " open"}><summary>其他零件：供應商沒公開，有在做的台廠</summary>
        <p class="soft">這些台廠有能力做，不代表已經供貨給${/^[A-Za-z0-9]/.test(m.name) ? " " : ""}${esc(m.name)}。</p><div class="sc">${open.join("")}</div></details>` : ""}`;
  }

  // ---------- 零件供應鏈 ----------
  const twCount = (pid) => (suppliers.by_part_id[pid] || []).filter((s) => s.is_tw).length;
  function renderPartNav() {
    const g = groupOf[ui.part];
    $("part-groups").innerHTML = suppliers.groups.map((x) => `<button type="button" class="tab" aria-pressed="${x === g}" data-group="${esc(x.id)}">${esc(x.zh)}</button>`).join("");
    $("part-nav").innerHTML = g.part_ids.map((pid) => `<button type="button" class="subtab" data-part="${esc(pid)}" aria-pressed="${pid === ui.part}">${esc(partZh(pid))}<span class="${twCount(pid) ? "is-tw" : "soft"}">台股 ${twCount(pid)}</span></button>`).join("");
  }

  // 同一家公司的多筆零件併成一張，家數才不會算錯
  function byCompany(list) {
    const m = new Map();
    list.forEach((s) => {
      const k = (s.is_tw && twKey(s)) || (s.ticker && s.ticker !== "未上市" ? s.ticker : s.company);
      m.set(k, [...(m.get(k) || []), s]);
    });
    return [...m.values()];
  }

  const noPct = (t) => blank(t.robot_pct) || t.robot_pct.startsWith("沒");
  function supplierRow(items, showPart) {
    const s = items[0];
    const key = s.is_tw ? twKey(s) : "";
    const t = key ? twBy.get(key) : null;
    const top = t?.mix[0];
    return `<li>
      <p class="ps-name">${s.is_tw ? "" : `<span class="mk">${esc(s.market || "—")}</span>`}${key ? `<button type="button" class="link" data-tw="${esc(key)}">${esc(s.company)}</button>` : `<b>${esc(s.company)}</b>`}${code(s.ticker)}${showPart ? `<span class="soft">${items.length} 筆零件</span>` : roleAndStatus(s)}</p>
      ${items.map((x) => `${showPart ? `<p class="ps-item"><button type="button" class="link" data-part="${esc(x.part_id)}">${esc(partZh(x.part_id))}</button>${roleAndStatus(x)}</p>` : ""}
      ${x.product ? `<p>${softParenHtml(x.product)}</p>` : ""}
      ${blank(x.customers) ? "" : `<p class="ps-sub"><b>給誰</b>${softParenHtml(x.customers)}</p>`}`).join("")}
      ${top ? `<p class="ps-sub"><b>營收</b>最大宗是${esc(top.k)} ${esc(top.t)}（${esc(t.period)}）${noPct(t) ? "" : `；機器人${esc(t.robot_pct)}`}</p>` : ""}</li>`;
  }

  function roleKey(list) {
    const has = new Set(list.flatMap((s) => s.role.split("、")).filter(Boolean));
    return has.size ? `<p class="role-key">${Object.keys(ROLE_NOTE).filter((r) => has.has(r)).map((r) => `<span>${roleTag(r)}${ROLE_NOTE[r]}</span>`).join("")}</p>` : "";
  }

  function renderPartBody() {
    const q = $("supply-search").value.trim().toLowerCase();
    const st = $("supply-status-filter").value;
    const pass = (s) => (!st || s.status === st) && (!q || `${s.company} ${s.ticker} ${partZh(s.part_id)} ${s.subcat} ${s.market} ${s.product} ${s.customers}`.toLowerCase().includes(q));
    const all = (q ? Object.values(suppliers.by_part_id).flat() : suppliers.by_part_id[ui.part] || []).filter(pass);
    const t = byCompany(all.filter((s) => s.is_tw)), g = byCompany(all.filter((s) => !s.is_tw));
    $("supply-tabs").classList.toggle("is-off", !!q);
    const usedIn = site.robots.filter((r) => r.part_ids.includes(ui.part));
    const head = q
      ? `<div><h3>搜尋「${esc($("supply-search").value.trim())}」</h3><p>${t.length + g.length ? `全部零件裡找到 ${t.length + g.length} 家廠商、${all.length} 筆零件。` : "沒有符合的廠商，換公司名、代號或零件名試試。"}</p></div>`
      : `<div><h3>${esc(partZh(ui.part))}</h3><p>${esc(suppliers.what[ui.part])}</p></div>
         ${usedIn.length ? `<div class="used"><span>用在這幾種，點了到 3D 上看</span><div class="pieces">${usedIn.map((r) => `<button type="button" class="chip" data-show="${esc(r.id)}">${esc(r.name_zh)}</button>`).join("")}</div></div>` : ""}`;
    const FIRST = isPhone() ? 5 : 8;
    const col = (id, title, list, empty) => {
      const cut = ui.more.has(id) || list.length <= FIRST + 1 ? list.length : FIRST;
      return `<section class="ps-col${id === "tw" ? " is-tw" : ""}"><h4>${title}<span>${list.length} 家</span></h4>
        ${list.length ? `<ul>${list.slice(0, cut).map((x) => supplierRow(x, !!q)).join("")}</ul>${cut < list.length ? `<button type="button" class="ghost-btn" data-more="${id}">再看 ${list.length - cut} 家</button>` : ""}` : `<p class="empty">${empty}</p>`}</section>`;
    };
    $("part-body").innerHTML = `<div class="pb-head">${head}</div>${roleKey(all)}<div class="ps-cols">${col("tw", "台股與台灣廠商", t, st || q ? "沒有符合條件的台灣廠商。" : "這個零件還沒找到台灣廠商。")}${col("gl", "國外廠商", g, "沒有符合條件的國外廠商。")}</div>`;
  }

  function selectPart(pid, scroll) {
    ui.part = pid;
    ui.more.clear();
    $("supply-search").value = "";
    renderPartNav();
    renderPartBody();
    if (scroll) jump("section-supply");
  }

  // ---------- 台股一覽 ----------
  // 占比拆三塊：前面的話、數字、括號說明（原字不動，只分大小）
  function pctParts(t) {
    const s = t.robot_pct || "沒公布";
    const main = stripParen(s);
    const note = s.slice(main.length).trim();
    const m = main.match(/^(.*?)(\d+(?:\.\d+)?(?:\s*～\s*\d+(?:\.\d+)?)?\s*%)$/);
    const nums = m ? m[2].match(/\d+(?:\.\d+)?/g).map(Number) : [];
    return { none: noPct(t), pre: m ? m[1].trim() : "", big: m ? m[2] : main, note, lo: nums[0] ?? null, hi: nums.at(-1) ?? null, mixed: /合計/.test(main), hedge: hedgeOf(`${note}${t.robot_period || ""}`) === "估" };
  }
  const SORTS = {
    pct: (a, b) => (pctParts(b).hi ?? (noPct(b) ? -1 : 0)) - (pctParts(a).hi ?? (noPct(a) ? -1 : 0)),
    stage: () => 0, // 資料本來就照進度、代號排
    code: (a, b) => (a.ticker || "9999").localeCompare(b.ticker || "9999"),
  };

  function pctHtml(t) {
    const p = pctParts(t);
    const note = p.note || t.robot_period ? `<span class="pct-note">${esc(p.note.replace(/^（|）$/g, "").replace(/^估，/, ""))}${t.robot_period ? `<span class="soft">${esc(t.robot_period)}</span>` : ""}</span>` : "";
    if (p.none) return `<p class="pct is-none">沒公布</p>${note}`;
    return `<p class="pct${p.lo === null ? " is-word" : ""}">${p.pre ? `<small>${esc(p.pre)}</small>` : ""}<b>${esc(p.big)}</b>${p.hedge ? "<small>估</small>" : ""}</p>
      ${p.lo === null ? "" : `<span class="pct-bar${p.mixed ? " is-mixed" : ""}" aria-hidden="true"><i style="width:${p.hi}%"></i><b style="width:${p.lo}%"></b></span>`}${note}`;
  }

  function mixHtml(t) {
    if (!t.mix.length) return `<p class="soft">${t.listing === "未上市" ? "未上市，營收沒公開" : "沒找到各產品的占比"}</p>`;
    const li = (m, i) => `<li><i class="mix-${Math.min(i, 5)}"></i><span>${softParenHtml(m.k)}</span><b>${esc(m.t)}</b></li>`;
    const n = isPhone() ? 1 : 3; // 手機先放最大宗，其餘點開
    return `<div class="mix-bar" aria-hidden="true">${t.mix.map((m, i) => `<i class="mix-${Math.min(i, 5)}" style="width:${Math.min(100, m.v)}%"></i>`).join("")}</div>
      <ul class="mix-list">${t.mix.slice(0, n).map(li).join("")}</ul>
      ${t.mix.length > n ? `<details class="more"><summary>其他 ${t.mix.length - n} 項</summary><ul class="mix-list">${t.mix.slice(n).map((m, i) => li(m, i + n)).join("")}</ul></details>` : ""}
      ${t.period ? `<p class="soft mix-when">${esc(t.period)}</p>` : ""}`;
  }

  function renderTw() {
    const q = $("tw-search").value.trim().toLowerCase();
    const st = $("tw-status-filter").value;
    const partHit = (p) => st && p.status === st && (!ui.twGroup || ui.twGroup === "maker" || groupOf[p.part_id]?.id === ui.twGroup);
    const list = [...tw].sort(SORTS[$("tw-sort").value]).filter((t) => (!st || t.status === st || t.parts.some(partHit))
      && (!ui.twGroup || (ui.twGroup === "maker" ? t.robots.length : t.parts.some((p) => groupOf[p.part_id]?.id === ui.twGroup)))
      && (!q || `${t.company} ${t.ticker} ${t.biz} ${t.does} ${t.for} ${t.mix.map((m) => m.k).join(" ")} ${t.parts.map((p) => partZh(p.part_id)).join(" ")}`.toLowerCase().includes(q)));
    const groups = [["", "全部"], ["maker", "賣整機"], ...suppliers.groups.filter((g) => tw.some((t) => t.parts.some((p) => groupOf[p.part_id] === g))).map((g) => [g.id, g.zh])];
    $("tw-tabs").innerHTML = groups.map(([id, zh]) => `<button type="button" class="tab" aria-pressed="${id === ui.twGroup}" data-group="${id}">${esc(zh)}</button>`).join("");
    $("tw-count").textContent = `${list.length} 家`;
    const shown = ui.twAll ? list : list.slice(0, isPhone() ? 8 : 12);
    $("tw-more").hidden = shown.length === list.length;
    $("tw-more").textContent = `看全部 ${list.length} 家`;
    $("tw-body").innerHTML = shown.map((t) => `
      <li class="tw-row" id="tw-${esc(t.ticker || t.company)}">
        <div class="tw-co"><h3>${esc(t.company)}${code(t.ticker)}</h3><p>${esc(t.biz)}</p><span class="soft">${esc(t.listing)}</span></div>
        <div class="tw-pct"><span class="cell-k">機器人占營收</span>${pctHtml(t)}</div>
        <div class="tw-does"><p class="tw-stage"><span class="cell-k">機器人做什麼</span>${badge(t.status)}</p><p class="tw-what">${splitTop(t.does, "；").map((x) => `<span>${softParenHtml(x)}</span>`).join("")}</p>
          ${blank(t.for) ? "" : `<p class="ps-sub"><b>給誰</b>${softParenHtml(t.for)}</p>`}
          ${t.parts.length ? `<div class="pieces">${t.parts.map((p) => `<button type="button" class="chip${partHit(p) ? " is-match" : ""}" data-part="${esc(p.part_id)}">${esc(partZh(p.part_id))}<small>${esc([p.role, p.status].filter(Boolean).join("，"))}</small></button>`).join("")}</div>` : ""}</div>
        <div class="tw-mix"><span class="cell-k">營收從哪來</span>${mixHtml(t)}</div>
      </li>`).join("") || `<li class="empty">沒有符合條件的公司，換個條件試試。</li>`;
  }

  function showTw(key) {
    ui.twGroup = "";
    $("tw-search").value = "";
    $("tw-status-filter").value = "";
    ui.twAll = true;
    renderTw();
    const row = $(`tw-${key}`);
    if (!row) return;
    row.scrollIntoView({ block: row.offsetHeight > window.innerHeight * 0.6 ? "start" : "center" });
    row.classList.add("is-hit");
    setTimeout(() => row.classList.remove("is-hit"), 2600);
  }

  // ---------- 事件 ----------
  const onClick = (id, fn) => $(id).addEventListener("click", (e) => { const b = e.target.closest("button"); if (b) fn(b.dataset, b); });
  const shared = (d) => {
    if (d.tw) showTw(d.tw);
    else if (d.part) selectPart(d.part, true);
    else if (d.show) showPartIn3D(d.show, ui.part);
    else if (d.more) { ui.more.add(d.more); renderPartBody(); }
  };
  // 重畫後把鍵盤焦點放回同一顆
  const refocus = (id, attr, v) => $(id).querySelector(`[${attr}="${CSS.escape(v)}"]`)?.focus({ preventScroll: true });
  function pickMaker(d) {
    if (!d.maker) { shared(d); return; }
    const row = () => $("maker-list").querySelector(`[data-maker="${CSS.escape(d.maker)}"]`);
    const y = row().getBoundingClientRect().top;
    ui.maker[ui.robot] = isNarrow() && ui.maker[ui.robot] === d.maker ? "" : d.maker;
    renderMakerList();
    refocus("maker-list", "data-maker", d.maker);
    if (isNarrow()) window.scrollBy({ top: row().getBoundingClientRect().top - y, behavior: "instant" }); // 上一家收起來時，點的這列留在原位
  }
  onClick("maker-list", pickMaker);
  onClick("maker-head", shared);
  onClick("maker-detail", shared);
  onClick("part-groups", (d) => { selectPart(suppliers.groups.find((g) => g.id === d.group).part_ids[0]); refocus("part-groups", "data-group", d.group); });
  onClick("part-nav", (d) => { selectPart(d.part); refocus("part-nav", "data-part", d.part); });
  onClick("part-body", shared);
  onClick("tw-body", shared);
  onClick("tw-tabs", (d) => { ui.twGroup = d.group; renderTw(); refocus("tw-tabs", "data-group", d.group); });
  $("tw-more").addEventListener("click", () => { ui.twAll = true; renderTw(); });
  $("supply-search").addEventListener("input", () => { ui.more.clear(); renderPartBody(); });
  $("supply-status-filter").addEventListener("change", renderPartBody);
  $("tw-search").addEventListener("input", renderTw);
  for (const id of ["tw-status-filter", "tw-sort"]) $(id).addEventListener("change", renderTw);
  window.matchMedia("(max-width: 1000px)").addEventListener("change", renderMakerList);

  renderPartNav();
  renderPartBody();
  renderTw();
  return { selectPart, showTw, setRobot: (id) => { ui.robot = id; renderMakers(); } };
}
