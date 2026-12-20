// 誰賣整機、零件供應鏈、台股一覽：三個區塊共用同一份資料，互相點得過去
export function esc(str) {
  return String(str ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

const $ = (id) => document.getElementById(id);
const blank = (v) => !v || ["—", "未公開", "未點名"].includes(v);
const code = (t) => (t && t !== "未上市" ? `<span class="sup-ticker">${esc(t)}</span>` : "");
const badge = (s) => (s ? `<span class="status-badge status-${esc(s)}">${esc(s)}</span>` : "");
// 供應商在這個零件扮演的角色；兼兩種的用「、」隔開
const ROLE_NOTE = {
  成品: "做整個零件", 零件: "只做其中一部分", 模組: "連同別的零件組成一套", 晶片: "做裡面的晶片", 材料: "供應原料", 設備: "賣加工機台",
  代工: "幫別人生產", 軟體: "做軟體系統", 自用: "做給自家產品用", 整機: "賣整台機器人", 轉投資: "投資的公司在做",
};
const tag = (r) => `<span class="role-tag${r === "成品" ? " is-whole" : ""}" title="${esc(ROLE_NOTE[r] || "")}">${esc(r)}</span>`;
const roleTag = (s) => (s.role ? s.role.split("、").map(tag).join("") : "");
export const roleAndStatus = (s) => `<span class="status-set">${roleTag(s)}${badge(s.status)}</span>`;
const roleKey = (list) => {
  const has = new Set(list.flatMap((s) => s.role.split("、")));
  return has.size ? `<p class="role-key">${Object.keys(ROLE_NOTE).filter((r) => has.has(r)).map((r) => `<span>${tag(r)}${ROLE_NOTE[r]}</span>`).join("")}</p>` : "";
};
const isNarrow = () => window.matchMedia("(max-width: 1000px)").matches;
const REL_ORDER = { 確認: 0, 可能: 1, 自製: 2 };

export function initChain({ site, suppliers, makers, tw, showPartIn3D }) {
  const partZh = (pid) => site.taxonomy.parts[pid]?.zh || pid;
  const groupOf = {};
  suppliers.groups.forEach((g) => g.part_ids.forEach((pid) => { groupOf[pid] = g; }));
  const twBy = new Map(tw.map((t) => [t.ticker || t.company, t]));
  const twKey = (x) => (twBy.has(x.ticker) ? x.ticker : twBy.has(x.company.split("（")[0]) ? x.company.split("（")[0] : "");
  const ui = { robot: "humanoid", maker: {}, part: "reducer_harmonic", twGroup: "", twAll: false };

  const jump = (id) => $(id).scrollIntoView({ behavior: "smooth" });

  // ---------- 誰賣整機 ----------
  function renderMakers() {
    $("maker-tabs").innerHTML = site.robots
      .map((r) => `<button type="button" role="tab" aria-selected="${r.id === ui.robot}" class="chapter-tab ${r.id === ui.robot ? "active" : ""}" data-robot="${esc(r.id)}">${esc(r.name_zh)} <span class="tab-n">${makers[r.id].makers.length}</span></button>`)
      .join("");
    const d = makers[ui.robot];
    $("maker-head").innerHTML = [["重點", d.head], ["台股", d.tw]].filter(([, v]) => v)
      .map(([k, v]) => `<p><b>${k}</b>${esc(v)}</p>`).join("")
      + (d.part_tw?.length ? `<div class="maker-head-parts"><b>做零件的台股</b><div class="chip-row">${d.part_tw.map((t) => supplierChip({ ...t, supplier: t.company, market: "台" })).join("")}</div></div>` : "");
    const cur = d.makers.find((m) => m.name === ui.maker[ui.robot]) || d.makers[0];
    if (!cur) { $("maker-list").innerHTML = $("maker-detail").innerHTML = ""; return; }
    $("maker-list").innerHTML = d.makers.map((m) => `
      <button type="button" class="maker-row ${m === cur ? "active" : ""}" data-maker="${esc(m.name)}" aria-pressed="${m === cur}">
        <span class="maker-top"><span class="mk mk-${esc(m.market)}">${esc(m.market)}</span><b>${esc(m.name)}</b>${code(m.ticker)}${badge(m.status)}</span>
        <span class="maker-point">${esc(m.point)}</span>
      </button>`).join("");
    renderMakerDetail(cur);
  }

  function supplierChip(p) {
    if (p.rel === "自製") return `<span class="chip-sup is-self">自己做${p.note ? `<small>${esc(p.note)}</small>` : ""}</span>`;
    const key = p.market === "台" ? twKey({ ticker: p.ticker, company: p.supplier }) : "";
    const cls = `chip-sup ${p.market === "台" ? "is-tw" : ""} ${p.rel === "可能" ? "is-maybe" : ""}`;
    const inner = `${esc(p.supplier)}${p.market === "台" && p.ticker ? ` ${esc(p.ticker)}` : ""}${p.rel === "可能" ? "<em>可能</em>" : ""}${p.note ? `<small>${esc(p.note)}</small>` : ""}`;
    return key ? `<button type="button" class="${cls}" data-tw="${esc(key)}">${inner}</button>` : `<span class="${cls}">${inner}</span>`;
  }

  function renderMakerDetail(m) {
    const facts = [["機型", m.model], ["出貨／市占", m.volume], ["售價", m.price]].filter(([, v]) => !blank(v));
    const byPart = new Map();
    m.parts.forEach((p) => byPart.set(p.part_id, [...(byPart.get(p.part_id) || []), p]));
    const rows = suppliers.groups.flatMap((g) => {
      const pids = g.part_ids.filter((pid) => byPart.has(pid));
      return pids.map((pid, i) => `
        <tr>${i === 0 ? `<th rowspan="${pids.length}" class="sc-group">${esc(g.zh)}</th>` : ""}
          <td class="sc-part"><button type="button" class="link-btn" data-part="${esc(pid)}">${esc(partZh(pid))}</button></td>
          <td><div class="chip-row">${byPart.get(pid).sort((a, b) => REL_ORDER[a.rel] - REL_ORDER[b.rel] || (b.market === "台") - (a.market === "台")).map(supplierChip).join("")}</div></td></tr>`);
    });
    // 沒公開供應商的零件：列出有在做這個零件的台廠（不代表供貨給這家）
    const robotParts = new Set(site.robots.find((r) => r.id === ui.robot).part_ids);
    const openRows = suppliers.groups.flatMap((g) => g.part_ids).filter((pid) => robotParts.has(pid) && !byPart.has(pid)).map((pid) => {
      const makersTw = (suppliers.by_part_id[pid] || []).filter((s) => s.is_tw && s.status !== "可能" && !["轉投資", "整機"].includes(s.role) && twKey(s));
      return makersTw.length ? `<li><button type="button" class="link-btn" data-part="${esc(pid)}">${esc(partZh(pid))}</button>
        <div class="chip-row">${makersTw.map((s) => `<button type="button" class="ghost-chip" data-tw="${esc(twKey(s))}">${esc(s.company.split("（")[0])}${s.ticker && s.ticker !== "未上市" ? ` ${esc(s.ticker)}` : ""}<em>${esc(s.role)}</em></button>`).join("")}</div></li>` : "";
    }).filter(Boolean);
    const twLinks = m.tw_links.length ? `<p class="maker-tw"><b>相關台股</b>${m.tw_links.map((t) => {
      const c = (t.match(/\d{4}/) || [""])[0];
      return twBy.has(c) ? `<button type="button" class="chip-sup is-tw" data-tw="${c}">${esc(t)}</button>` : `<span class="chip-sup is-tw">${esc(t)}</span>`;
    }).join("")}</p>` : "";
    $("maker-detail").innerHTML = `
      <div class="maker-title"><h3>${esc(m.name)}</h3>${code(m.ticker)}${badge(m.status)}</div>
      <dl class="maker-facts">${facts.map(([k, v]) => `<div><dt>${k}</dt><dd>${esc(v)}</dd></div>`).join("")}</dl>
      ${twLinks}
      ${rows.length ? `<h4 class="maker-sub">底下的零件誰供應</h4>
        <table class="sc-table"><tbody>${rows.join("")}</tbody></table>`
        : `<p class="maker-none">這家還沒公開零件是跟誰買的。</p>`}
      ${openRows.length ? `<h4 class="maker-sub">其他零件：供應商沒公開，有在做的台廠</h4>
        <p class="soft maker-warn">這些台廠有能力做，不代表已經供貨給${esc(m.name)}</p>
        <ul class="open-list">${openRows.join("")}</ul>` : ""}`;
  }

  // ---------- 零件供應鏈 ----------
  function renderPartNav() {
    $("part-nav").innerHTML = suppliers.groups.map((g) => `
      <div class="pn-group"><span class="pn-label">${esc(g.zh)}</span>
        <div class="pn-items">${g.part_ids.map((pid) => {
          const n = (suppliers.by_part_id[pid] || []).filter((s) => s.is_tw).length;
          return `<button type="button" class="pn-btn ${pid === ui.part ? "active" : ""}" data-part="${esc(pid)}" aria-pressed="${pid === ui.part}">${esc(partZh(pid))}<span class="pn-n ${n ? "" : "zero"}">台 ${n}</span></button>`;
        }).join("")}</div></div>`).join("");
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

  function supplierRow(items, showPart) {
    const s = items[0];
    const key = s.is_tw ? twKey(s) : "";
    const t = key ? twBy.get(key) : null;
    const top = t?.mix[0];
    return `<li class="ps-row">
      <div class="ps-name"><span class="mk mk-${esc(s.market)}">${esc(s.is_tw ? "台" : s.market || "—")}</span>${key ? `<button type="button" class="link-btn sup-company" data-tw="${esc(key)}">${esc(s.company)}</button>` : `<span class="sup-company">${esc(s.company)}</span>`}${code(s.ticker)}${showPart ? `<span class="count-badge">${items.length} 筆零件</span>` : roleAndStatus(s)}</div>
      ${items.map((x) => `${showPart ? `<div class="ps-item"><button type="button" class="link-btn ps-part" data-part="${esc(x.part_id)}">${esc(partZh(x.part_id))}</button>${roleAndStatus(x)}</div>` : ""}
      ${x.product ? `<p>${esc(x.product)}</p>` : ""}
      ${blank(x.customers) ? "" : `<p class="ps-sub"><b>給誰</b>${esc(x.customers)}</p>`}`).join("")}
      ${top ? `<p class="ps-sub"><b>營收</b>最大宗是${esc(top.k)} ${esc(top.t)}（${esc(t.period)}）${blank(t.robot_pct) || t.robot_pct.startsWith("沒") ? "" : `；機器人${esc(t.robot_pct)}`}</p>` : ""}
    </li>`;
  }

  function renderPartBody() {
    const q = $("supply-search").value.trim().toLowerCase();
    const st = $("supply-status-filter").value;
    const pass = (s) => (!st || s.status === st) && (!q || `${s.company} ${s.ticker} ${partZh(s.part_id)} ${s.subcat} ${s.market} ${s.product} ${s.customers}`.toLowerCase().includes(q));
    const all = (q ? Object.values(suppliers.by_part_id).flat() : suppliers.by_part_id[ui.part] || []).filter(pass);
    const t = byCompany(all.filter((s) => s.is_tw)), g = byCompany(all.filter((s) => !s.is_tw));
    const n = t.length + g.length;
    const found = q ? `找到 ${n} 家廠商、${all.length} 筆零件` : `${partZh(ui.part)}：${st} ${n} 家`;
    $("supply-split").classList.toggle("is-searching", !!q);
    $("supply-result").hidden = !q && !st;
    $("supply-result").innerHTML = n ? `<b>${esc(found)}</b><span>看結果 ↓</span>` : "<b>沒有符合的廠商</b>";
    const usedIn = site.robots.filter((r) => r.part_ids.includes(ui.part));
    const head = q
      ? `<h3>搜尋「${esc(q)}」</h3><p class="pb-what">全部零件裡${found}</p>`
      : `<h3>${esc(partZh(ui.part))}</h3><p class="pb-what">${esc(suppliers.what[ui.part])}</p>
         ${usedIn.length ? `<p class="pb-used"><b>用在</b>${usedIn.map((r) => `<button type="button" class="ghost-chip" data-3d="${esc(r.id)}" title="在 3D 模型上看這個零件">${esc(r.name_zh)}</button>`).join("")}</p>` : ""}`;
    const col = (title, list, empty) => `<section class="ps-col"><h4>${title}<span class="count-badge">${list.length} 家</span></h4>${list.length ? `<ul>${list.map((items) => supplierRow(items, !!q)).join("")}</ul>` : `<div class="empty-note">${empty}</div>`}</section>`;
    $("part-body").innerHTML = `${head}${roleKey(all)}<div class="ps-cols">${col("台股與台灣廠商", t, st || q ? "沒有符合條件的台灣廠商。" : "這個零件還沒找到台灣廠商。")}${col("國外廠商", g, "沒有符合條件的國外廠商。")}</div>`;
  }

  function selectPart(pid, scroll) {
    ui.part = pid;
    $("supply-search").value = "";
    renderPartNav();
    renderPartBody();
    if (scroll) jump(isNarrow() ? "part-body" : "section-supply");
  }

  // ---------- 台股一覽 ----------
  const TW_FIRST = 12;
  // 有公布機器人占比的排前面（高到低），其餘照原本順序（進度、代號）
  const pctOf = (t) => (blank(t.robot_pct) || t.robot_pct.startsWith("沒") ? -1 : Number((t.robot_pct.match(/(\d+(?:\.\d+)?)\s*(?:[%～])/) || [0, 0])[1]));
  const twSorted = [...tw].sort((a, b) => pctOf(b) - pctOf(a));

  function mixHtml(t) {
    if (!t.mix.length) return `<span class="soft">${t.listing === "未上市" ? "未上市，營收沒公開" : "沒找到各產品的占比"}</span>`;
    return `<div class="mix-bar" aria-hidden="true">${t.mix.map((m, i) => `<i class="mix-${Math.min(i, 5)}" style="width:${Math.min(100, m.v)}%"></i>`).join("")}</div>
      <ul class="mix-list">${t.mix.map((m, i) => `<li><i class="mix-${Math.min(i, 5)}"></i>${esc(m.k)} <b>${esc(m.t)}</b></li>`).join("")}</ul>
      <span class="soft">${esc(t.period)}</span>`;
  }

  function renderTw() {
    const q = $("tw-search").value.trim().toLowerCase();
    const st = $("tw-status-filter").value;
    const partHit = (p) => st && p.status === st && (!ui.twGroup || ui.twGroup === "maker" || groupOf[p.part_id]?.id === ui.twGroup);
    const list = twSorted.filter((t) => (!st || t.status === st || t.parts.some(partHit))
      && (!ui.twGroup || (ui.twGroup === "maker" ? t.robots.length : t.parts.some((p) => groupOf[p.part_id]?.id === ui.twGroup)))
      && (!q || `${t.company} ${t.ticker} ${t.biz} ${t.does} ${t.for} ${t.mix.map((m) => m.k).join(" ")} ${t.parts.map((p) => partZh(p.part_id)).join(" ")}`.toLowerCase().includes(q)));
    const groups = [["", "全部"], ["maker", "賣整機"], ...suppliers.groups.filter((g) => tw.some((t) => t.parts.some((p) => groupOf[p.part_id] === g))).map((g) => [g.id, g.zh])];
    $("tw-tabs").innerHTML = groups.map(([id, zh]) => `<button type="button" class="chapter-tab ${id === ui.twGroup ? "active" : ""}" aria-pressed="${id === ui.twGroup}" data-group="${id}">${esc(zh)}</button>`).join("");
    $("tw-count").textContent = `${list.length} 家`;
    const shown = ui.twAll ? list : list.slice(0, TW_FIRST);
    $("tw-more").hidden = shown.length === list.length;
    $("tw-more").textContent = `看全部 ${list.length} 家`;
    $("tw-body").innerHTML = shown.map((t) => `
      <tr id="tw-${esc(t.ticker || t.company)}">
        <th><span class="tw-name">${esc(t.company)}</span>${code(t.ticker)}<span class="tw-listing">${esc(t.listing)}</span><p>${esc(t.biz)}</p></th>
        <td data-label="營收占比">${mixHtml(t)}</td>
        <td data-label="機器人占營收" class="tw-pct">${blank(t.robot_pct) || t.robot_pct.startsWith("沒") ? `<span class="soft">${esc(t.robot_pct || "沒公布")}</span>` : `<b>${esc(t.robot_pct)}</b>${t.robot_period ? `<span class="soft">${esc(t.robot_period)}</span>` : ""}`}</td>
        <td data-label="機器人做什麼">${t.status ? `<span class="tw-stage">機器人業務${badge(t.status)}</span>` : ""}${esc(t.does)}${blank(t.for) ? "" : `<p class="ps-sub"><b>給誰</b>${esc(t.for)}</p>`}
          ${t.parts.length ? `<div class="chip-row">${t.parts.map((p) => `<button type="button" class="ghost-chip${partHit(p) ? " is-match" : ""}" data-part="${esc(p.part_id)}">${esc(partZh(p.part_id))}<em>${esc([p.role, p.status].filter(Boolean).join("・"))}</em></button>`).join("")}</div>` : ""}</td>
      </tr>`).join("") || `<tr><td colspan="4"><div class="empty-note">沒有符合條件的公司。</div></td></tr>`;
  }

  function showTw(key) {
    ui.twGroup = "";
    $("tw-search").value = "";
    $("tw-status-filter").value = "";
    ui.twAll = true;
    renderTw();
    const row = $(`tw-${key}`);
    if (!row) return;
    row.scrollIntoView({ behavior: "smooth", block: "center" });
    row.classList.add("is-hit");
    setTimeout(() => row.classList.remove("is-hit"), 2600);
  }

  // ---------- 事件 ----------
  const on = (id, fn) => $(id).addEventListener("click", (e) => { const b = e.target.closest("button"); if (b) fn(b.dataset, b); });
  const shared = (d) => {
    if (d.tw) showTw(d.tw);
    else if (d.part) selectPart(d.part, true);
    else if (d["3d"]) showPartIn3D(d["3d"], ui.part);
  };
  on("maker-tabs", (d) => { ui.robot = d.robot; renderMakers(); });
  on("maker-list", (d) => {
    ui.maker[ui.robot] = d.maker;
    renderMakers();
    if (window.matchMedia("(max-width: 1000px)").matches) $("maker-detail").scrollIntoView({ behavior: "smooth" });
  });
  on("maker-head", shared);
  on("maker-detail", shared);
  on("part-nav", (d) => {
    selectPart(d.part);
    if (window.matchMedia("(max-width: 1000px)").matches) $("part-body").scrollIntoView({ behavior: "smooth" });
  });
  $("part-body").addEventListener("click", (e) => { const b = e.target.closest("button"); if (b) shared({ tw: b.dataset.tw, part: b.dataset.part, "3d": b.getAttribute("data-3d") }); });
  on("tw-body", shared);
  on("tw-tabs", (d) => { ui.twGroup = d.group; renderTw(); });
  $("tw-more").addEventListener("click", () => { ui.twAll = true; renderTw(); });
  $("supply-search").addEventListener("input", renderPartBody);
  $("supply-status-filter").addEventListener("change", renderPartBody);
  $("tw-search").addEventListener("input", renderTw);
  $("tw-status-filter").addEventListener("change", renderTw);

  $("supply-result").addEventListener("click", () => jump("part-body"));

  renderMakers();
  renderPartNav();
  renderPartBody();
  renderTw();
  const setRobot = (id) => { if (ui.robot !== id && makers[id]) { ui.robot = id; renderMakers(); } };
  return { selectPart, showTw, setRobot };
}
