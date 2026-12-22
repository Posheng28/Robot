// 定格圖與放大檢視：格子裡用小張 WebP，放大才載原本的 PNG
import { $, esc, softParenHtml, webp } from "./text.js";

export function renderGallery(robot) {
  $("gallery-grid").innerHTML = robot.gallery.map((g) => `
    <li><button type="button" class="shot" data-src="${esc(g.file)}" data-title="${esc(robot.name_zh)}：${esc(g.title)}" aria-label="放大看${esc(g.title)}">
      <img src="${esc(webp(g.file, 640))}" srcset="${esc(webp(g.file, 640))} 640w, ${esc(webp(g.file, 1600))} 1600w" sizes="(max-width: 600px) 46vw, 340px" width="1600" height="900" alt="${esc(robot.name_zh)} ${esc(g.title)}" loading="lazy" />
      <span>${softParenHtml(g.title)}</span></button></li>`).join("");
}

const READABLE = 1400; // 圖寬幾 px 時標註讀得到
const lb = { fit: 0, w: 0, from: null };

function setWidth(w, cx = 0.5, cy = 0.5) {
  const box = $("lightbox-scroll"), img = $("lightbox-img");
  const old = img.clientWidth || 1;
  const px = cx * box.clientWidth, py = cy * box.clientHeight;
  const fx = (box.scrollLeft + px) / old, fy = (box.scrollTop + py) / (img.clientHeight || 1);
  lb.w = Math.max(lb.fit, Math.min(w, Math.max(1920, lb.fit * 2)));
  img.style.width = `${lb.w}px`;
  box.scrollLeft = fx * img.clientWidth - px;
  box.scrollTop = fy * img.clientHeight - py;
}

function open(btn) {
  const img = $("lightbox-img");
  lb.from = btn;
  $("lightbox-caption").textContent = btn.dataset.title;
  img.alt = btn.dataset.title;
  img.src = webp(btn.dataset.src, 1600); // 先看 WebP，原圖載好再換上去
  const full = new Image();
  full.onload = () => { if (lb.from === btn && !$("lightbox").hidden) img.src = full.src; };
  full.src = btn.dataset.src;
  $("lightbox").hidden = false;
  document.body.style.overflow = "hidden";
  lb.fit = Math.min(window.innerWidth * 0.96, (window.innerHeight * 0.78 * 16) / 9);
  img.style.width = `${lb.fit}px`;
  setWidth(window.innerWidth <= 1000 ? READABLE : lb.fit); // 手機一開就放到看得清標註
  $("lightbox-close").focus();
}

function close() {
  $("lightbox").hidden = true;
  document.body.style.overflow = "";
  lb.from?.focus({ preventScroll: true });
  lb.from = null;
}

export function initGallery() {
  const box = $("lightbox-scroll"), root = $("lightbox");
  $("gallery-grid").addEventListener("click", (e) => { const b = e.target.closest(".shot"); if (b) open(b); });
  $("lightbox-close").addEventListener("click", close);
  root.addEventListener("click", (e) => { if (e.target === root) close(); });
  root.querySelectorAll("[data-zoom]").forEach((b) => b.addEventListener("click", () => {
    setWidth(b.dataset.zoom === "fit" ? lb.fit : lb.w * (b.dataset.zoom === "in" ? 1.4 : 1 / 1.4));
  }));
  root.addEventListener("keydown", (e) => {
    if (e.key === "Escape") { e.stopPropagation(); close(); return; }
    if (e.key !== "Tab") return;
    // 焦點留在放大檢視裡
    const f = [...root.querySelectorAll("button")], i = f.indexOf(document.activeElement);
    e.preventDefault();
    f[(i + (e.shiftKey ? -1 : 1) + f.length) % f.length].focus();
  });
  let pinch = null;
  const span = (t) => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
  box.addEventListener("touchstart", (e) => { if (e.touches.length === 2) pinch = { d: span(e.touches), w: lb.w }; }, { passive: true });
  box.addEventListener("touchmove", (e) => {
    if (!pinch || e.touches.length !== 2) return;
    e.preventDefault();
    const r = box.getBoundingClientRect(), [a, b] = e.touches;
    setWidth((pinch.w * span(e.touches)) / pinch.d, ((a.clientX + b.clientX) / 2 - r.left) / r.width, ((a.clientY + b.clientY) / 2 - r.top) / r.height);
  }, { passive: false });
  box.addEventListener("touchend", (e) => { if (e.touches.length < 2) pinch = null; });
}
