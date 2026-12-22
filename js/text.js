// 文字小工具：每一區都會用到
export const $ = (id) => document.getElementById(id);

export function esc(str) {
  return String(str ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

export function zhOnly(str) {
  const s = String(str ?? "");
  return Boolean(s) && !s.includes("_") && /[一-鿿]/.test(s);
}

// 欄位是空的、「—」就不顯示
export function filled(v) {
  const s = String(v ?? "").trim();
  return Boolean(s) && !/^[—\-–／/\s]+$/.test(s);
}

export const blank = (v) => !v || ["—", "未公開", "未點名"].includes(v);

// 只在括號外面切
export function splitTop(str, seps = "；") {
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

export function stripParen(s) {
  let t = String(s ?? ""), prev;
  do { prev = t; t = t.replace(/（[^（）]*）/g, ""); } while (t !== prev);
  return t.split("（")[0].trim();
}

export function hedgeOf(v) {
  const s = String(v ?? "");
  return /估/.test(s) ? "估" : /可能|推定/.test(s) ? "可能" : "";
}

// 括號裡的說明變小字
export function softParenHtml(s) {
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

// 進度：同一條明度階，走得越前面越實；「可能」用虛線框
const STAGE = { 量產: 1, 小量: 2, 試產: 3, 送樣: 3, 開發: 4, 可能: "maybe" };
export const stageCls = (s) => `st-${STAGE[s] || 4}`;
export const badge = (s) => (s ? `<span class="st ${stageCls(s)}">${esc(s)}</span>` : "");
export const code = (t) => (t && t !== "未上市" ? `<span class="ticker">${esc(t)}</span>` : "");

// 供應商在這個零件扮演的角色；兼兩種的用「、」隔開
export const ROLE_NOTE = {
  成品: "做整個零件", 零件: "只做其中一部分", 模組: "連同別的零件組成一套", 晶片: "做裡面的晶片", 材料: "供應原料", 設備: "賣加工機台",
  代工: "幫別人生產", 軟體: "做軟體系統", 自用: "做給自家產品用", 整機: "賣整台機器人", 轉投資: "投資的公司在做",
};
export const roleTag = (r) => (r ? `<span class="role" title="${esc(r.split("、").map((x) => ROLE_NOTE[x] || x).join("、"))}">${esc(r)}</span>` : "");
export const roleAndStatus = (s) => `<span class="role-set">${roleTag(s.role)}${badge(s.status)}</span>`;

// 圖：先用 WebP，沒產過的退回 PNG（見 main 的 error 監聽）
export const webp = (png, w) => png.replace(/\.png$/, `-${w}.webp`);
export const thumbOf = (robot) => robot.poster.replace(/[^/]+$/, "thumb.webp");
