// 規格欄位 → 看得懂的規格區塊：重點數字、傳動路徑、各家做法
import { esc, filled, hedgeOf, softParenHtml, splitTop, stripParen } from "./text.js";

const shortText = (v) => stripParen(splitTop(v, "；")[0] || "");

function dofText(sp) {
  const d = Number(sp.dof);
  const q = Number(sp.qty);
  if (!d) return "";
  if (q > 1) return `每組 ${d} 軸 × ${q} 組＝${d * q} 軸`;
  return `${d} 軸`;
}

const NUM_RE = "\\d[\\d,.]*(?:\\s*～\\s*\\d[\\d,.]*)?";
const STAT_RE = {
  force: new RegExp(`(?:約\\s*)?${NUM_RE}\\s*(?:N·m|kN|N)(?![A-Za-z·/])`),
  ratio: /\d+(?:\.\d+)?\s*[:：]\s*\d+(?:\.\d+)?(?:\s*～\s*\d+(?:\.\d+)?\s*[:：]\s*\d+(?:\.\d+)?)?/,
  lead: new RegExp(`(?<=導程\\s*)${NUM_RE}\\s*mm`),
  power: new RegExp(`(?:約\\s*)?${NUM_RE}\\s*k?W(?![A-Za-z])`),
  price: /(?:US\$|NT\$|RMB\s?)\s?\d[\d,.]*(?:\s*～\s*\d[\d,.]*)?/,
};
export const PRICE_RE_G = new RegExp(STAT_RE.price.source, "g");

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

function kpiTile(label, st) {
  const shortPost = st.post && st.post.length <= 4 ? st.post : "";
  const sub = [st.pre, shortPost ? "" : st.post, st.hedge && !(st.hedge === "估" && /估/.test(label)) ? st.hedge : ""].filter(Boolean).join("，");
  return `<div><dt>${esc(label)}</dt><dd><b>${esc(st.value)}</b>${shortPost ? ` ${esc(shortPost)}` : ""}${sub ? `<span class="soft">${esc(sub)}</span>` : ""}</dd></div>`;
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
    tiles.push(kpiTile(price.est ? "單價（估）" : "單價", price));
  }
  return tiles.length ? `<dl class="kpi">${tiles.join("")}</dl>` : "";
}

// 馬達 → 減速／傳動 → 輸出；編碼器、軸承掛在下面
export function chainHtml(src, { withEncoder = true } = {}) {
  const nodes = [];
  if (filled(src.motor_type)) nodes.push({ cap: "馬達", v: src.motor_type });
  if (filled(src.transmission)) nodes.push({ cap: "傳動", v: src.transmission });
  if (!nodes.length) return "";
  if (filled(src.actuation)) nodes.push({ cap: "輸出", v: src.actuation });
  const tags = [
    withEncoder && filled(src.encoder) ? ["編碼器", src.encoder] : null,
    filled(src.bearing) ? ["軸承", src.bearing] : null,
  ].filter(Boolean);
  return `<ol class="chain">${nodes
    .map((n) => {
      const h = hedgeOf(splitTop(n.v, "；")[0]);
      return `<li class="${h ? "is-hedge" : ""}"><span>${esc(n.cap)}</span>${esc(shortText(n.v))}${h ? ` <em>${esc(h)}</em>` : ""}</li>`;
    })
    .join("")}</ol>
    ${tags.map(([k, v]) => `<p class="chain-tag"><span>${esc(k)}</span>${softParenHtml(splitTop(v, "；")[0].replace(/（[^（）]{17,}）/g, ""))}</p>`).join("")}`;
}

function listHtml(title, items) {
  const list = items.filter((t) => filled(t) && !/^未公開/.test(t));
  if (!list.length) return "";
  return `<div class="spec-block"><h4>${esc(title)}</h4><ul class="spec-list">${list.map((t) => `<li>${softParenHtml(t)}</li>`).join("")}</ul></div>`;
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
    <ul class="spec-list">${items.map((t) => `<li>${diffItemHtml(t)}</li>`).join("")}</ul></details>`;
}

export function fullTextHtml(rows) {
  const list = rows.filter(([, v]) => filled(v) && v !== "未公開");
  if (!list.length) return "";
  return `<details class="spec-more"><summary>看完整規格文字（${list.length} 項）</summary>
    <dl class="spec-table">${list.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${softParenHtml(v)}</dd></div>`).join("")}</dl></details>`;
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
export const isSharedSpec = (sp) => /非關節/.test(sp?.region || "");
export function specForPart(sp, partId) {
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

export function noSpecText(meta) {
  if (meta.part_id === "harness") return "這是線束，沒有關節規格。";
  if (meta.part_id === "structure_frame") return "這是結構件，沒有關節規格。";
  return "還沒有整理到這個零件的規格。";
}

// 分兩段：top 是重點數字和傳動路徑，rest 是其餘細節
export function buildSpec(sp) {
  if (!sp) return null;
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
  if (![...rows, ["", sp.price_est], ["", sp.diff_note]].some(([, v]) => filled(v) && v !== "未公開")) return null;

  const chain = chainHtml(sp);
  const force = pickStat(sp.torque, STAT_RE.force);
  const perf = splitTop(sp.torque, "；、").filter((t) => !force || t !== force.chunk);
  const sensors = [...(!chain && filled(sp.encoder) ? [`編碼器：${sp.encoder}`] : []), ...splitTop(sp.other_sensor, "；、")];
  const facts = chain ? [] : [filled(sp.actuation) ? `致動：${sp.actuation}` : "", filled(sp.bearing) ? `軸承：${sp.bearing}` : ""];
  const prices = filled(sp.price_est) ? splitTop(sp.price_est, "；") : [];
  const kpi = buildKpiHtml(sp);
  const blocks = [
    listHtml("結構", facts),
    listHtml(filled(sp.motor_type) ? "馬達規格" : "重點", splitTop(sp.motor_spec, "；、")),
    listHtml("性能", perf),
    listHtml("感測", sensors),
  ].join("");
  return {
    top: `${kpi}${chain ? `<div class="spec-block"><h4>傳動路徑</h4>${chain}</div>` : ""}`,
    rest: `${blocks}
      ${prices.length ? `<div class="spec-block"><h4>單價估</h4><ul class="spec-list">${prices.map((t) => `<li>${softParenHtml(t).replace(PRICE_RE_G, "<b>$&</b>")}</li>`).join("")}</ul></div>` : ""}
      ${diffNoteHtml(sp.diff_note, !kpi && !chain && !blocks && !prices.length)}
      ${chain || force || filled(sp.ratio) ? fullTextHtml(rows) : ""}`,
  };
}
