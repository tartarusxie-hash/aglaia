const escapeHtml = (value) => String(value ?? "").replace(/[&<>"']/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character]);
const number = (value, fallback = 0) => Number.isFinite(Number(value)) ? Number(value) : fallback;
const color = (value, fallback = "transparent") => /^(#[\da-f]{3,8}|rgba?\([\d\s.,%]+\)|transparent)$/i.test(String(value)) ? value : fallback;
const shadow = (value) => ({ none: "none", sm: "0 1px 3px rgb(0 0 0 / .12)", md: "0 8px 24px rgb(0 0 0 / .12)", lg: "0 20px 50px rgb(0 0 0 / .16)" })[value] || "none";
function imageUrl(value) {
  const src = String(value || "");
  if (/^data:image\/(png|jpe?g|webp);base64,/i.test(src)) return src;
  try {
    const url = new URL(src, "https://aglaia.design");
    return url.protocol === "https:" ? url.href : "";
  } catch { return ""; }
}
export function elementCss(element) {
  return [
    `left:${number(element.x)}px`, `top:${number(element.y)}px`, `width:${number(element.width, 1)}px`, `height:${number(element.height, 1)}px`,
    `opacity:${Math.max(0, Math.min(100, number(element.opacity, 100))) / 100}`,
    `transform:rotate(${number(element.rotation)}deg)`, `background:${color(element.fill)}`, `color:${color(element.color, "#18181b")}`,
    `font-size:${number(element.fontSize, 16)}px`, `font-weight:${number(element.fontWeight, 400)}`,
    `border-radius:${number(element.radius)}px`, `border:${number(element.borderWidth)}px solid ${color(element.borderColor, "#d4d4d8")}`,
    `box-shadow:${shadow(element.shadow)}`,
  ].join(";");
}
function renderElement(element, links) {
  const link = links.find((item) => item.sourceId === element.id);
  const common = `class="aglaia-element aglaia-${element.type}" style="${elementCss(element)}" ${link ? `data-prototype-target="${escapeHtml(link.targetPageId)}"` : ""}`;
  if (element.type === "image") return `<img ${common} src="${escapeHtml(imageUrl(element.src))}" alt="${escapeHtml(element.alt)}" />`;
  if (element.type === "rect") return `<div ${common} aria-hidden="true"></div>`;
  if (element.type === "button") return `<button type="button" ${common}>${escapeHtml(element.text)}</button>`;
  return `<div ${common}>${escapeHtml(element.text).replace(/\n/g, "<br />")}</div>`;
}
export function documentToHtml(doc) {
  const pages = doc.pages.map((page) => `<section class="aglaia-page" data-page-id="${escapeHtml(page.id)}" ${page.id === doc.activePageId ? "" : "hidden"} style="width:${number(page.width, 390)}px;height:${number(page.height, 844)}px;background:${color(page.background, "#ffffff")}" aria-label="${escapeHtml(page.name)}">${page.elements.filter((element) => element.visible !== false).map((element) => renderElement(element, doc.prototypeLinks)).join("")}</section>`).join("\n");
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8" /><meta name="viewport" content="width=device-width,initial-scale=1" /><title>${escapeHtml(doc.name)} · Aglaia</title>
<style>*{box-sizing:border-box}body{margin:0;min-height:100vh;display:grid;place-items:start center;padding:24px;background:#e4e4e7;font-family:Inter,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}.aglaia-page{position:relative;overflow:hidden;box-shadow:0 12px 50px rgb(0 0 0/.12)}.aglaia-element{position:absolute;margin:0;white-space:pre-wrap;overflow-wrap:anywhere}.aglaia-text{display:flex;align-items:center;line-height:1.35}.aglaia-button{cursor:pointer;display:grid;place-items:center;line-height:1.2}.aglaia-image{object-fit:cover}.aglaia-element[data-prototype-target]{cursor:pointer}[hidden]{display:none!important}@media(max-width:600px){body{padding:0}.aglaia-page{max-width:100vw}}</style></head>
<body>${pages}<script>document.addEventListener("click",function(event){const trigger=event.target.closest("[data-prototype-target]");if(!trigger)return;document.querySelectorAll(".aglaia-page").forEach(function(page){page.hidden=page.dataset.pageId!==trigger.dataset.prototypeTarget});window.scrollTo(0,0)});<\/script></body></html>`;
}
