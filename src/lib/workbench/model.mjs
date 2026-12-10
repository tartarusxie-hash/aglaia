export const DOCUMENT_VERSION = 1;
export const ELEMENT_TYPES = new Set(["text", "button", "rect", "image"]);
export const clone = (value) => structuredClone(value);
export const uid = (prefix = "node") => `${prefix}_${crypto.randomUUID()}`;
const timestamp = () => new Date().toISOString();

const defaults = {
  text: { name: "文本", width: 280, height: 80, text: "双击编辑文本", fill: "transparent", color: "#18181b", fontSize: 24 },
  button: { name: "按钮", width: 160, height: 48, text: "开始探索", fill: "#18181b", color: "#ffffff", fontSize: 15, radius: 8 },
  rect: { name: "矩形", width: 240, height: 160, fill: "#e4e4e7", color: "#18181b", radius: 0 },
  image: { name: "图片", width: 320, height: 240, fill: "#f4f4f5", src: "/brand/mascot-standing.jpg", alt: "Aglaia 项目图片", radius: 0 },
};

export function createElement(type, patch = {}) {
  if (!ELEMENT_TYPES.has(type)) throw new Error(`Unsupported element type: ${type}`);
  return {
    id: uid(type), type, name: defaults[type].name,
    x: 48, y: 48, width: defaults[type].width, height: defaults[type].height,
    rotation: 0, opacity: 100, visible: true, locked: false,
    fill: defaults[type].fill, color: defaults[type].color || "#18181b",
    fontSize: defaults[type].fontSize || 16, fontWeight: type === "button" ? 600 : 400,
    radius: defaults[type].radius || 0, borderWidth: 0, borderColor: "#d4d4d8",
    shadow: "none", text: defaults[type].text || "", src: defaults[type].src || "", alt: defaults[type].alt || "",
    ...patch, id: patch.id || uid(type),
  };
}

export function createDocument(name = "未命名项目") {
  const pageId = uid("page");
  const now = timestamp();
  return {
    version: DOCUMENT_VERSION, id: uid("project"), name,
    createdAt: now, updatedAt: now, activePageId: pageId,
    pages: [{ id: pageId, name: "首页", width: 390, height: 844, background: "#ffffff", elements: [] }],
    prototypeLinks: [],
  };
}

function withPage(doc, pageId, updater) {
  return { ...clone(doc), pages: doc.pages.map((page) => page.id === pageId ? updater(clone(page)) : clone(page)), updatedAt: timestamp() };
}
export function addElement(doc, element, pageId = doc.activePageId) {
  return withPage(doc, pageId, (page) => { page.elements.push(clone(element)); return page; });
}
export function updateElement(doc, id, patch) {
  return withPage(doc, doc.activePageId, (page) => {
    page.elements = page.elements.map((element) => element.id === id ? { ...element, ...clone(patch), id: element.id } : element);
    return page;
  });
}
export function deleteElement(doc, id) {
  const next = withPage(doc, doc.activePageId, (page) => { page.elements = page.elements.filter((element) => element.id !== id); return page; });
  next.prototypeLinks = next.prototypeLinks.filter((link) => link.sourceId !== id);
  return next;
}
export function duplicateElement(doc, id) {
  const page = doc.pages.find((item) => item.id === doc.activePageId);
  const source = page?.elements.find((element) => element.id === id);
  if (!source) return clone(doc);
  const copy = { ...clone(source), id: uid(source.type), name: `${source.name} 副本`, x: source.x + 16, y: source.y + 16 };
  return addElement(doc, copy);
}
export function addPage(doc, name = `页面 ${doc.pages.length + 1}`) {
  const next = clone(doc);
  const page = { id: uid("page"), name, width: 390, height: 844, background: "#ffffff", elements: [] };
  next.pages.push(page); next.activePageId = page.id; next.updatedAt = timestamp();
  return next;
}
export function updatePage(doc, pageId, patch) {
  return withPage(doc, pageId, (page) => ({ ...page, ...clone(patch), id: page.id }));
}
export function deletePage(doc, pageId) {
  if (doc.pages.length <= 1) return clone(doc);
  const next = clone(doc);
  const removedElementIds = new Set(next.pages.find((page) => page.id === pageId)?.elements.map((element) => element.id) || []);
  next.pages = next.pages.filter((page) => page.id !== pageId);
  next.prototypeLinks = next.prototypeLinks.filter((link) => link.targetPageId !== pageId && !removedElementIds.has(link.sourceId));
  if (next.activePageId === pageId) next.activePageId = next.pages[0].id;
  next.updatedAt = timestamp();
  return next;
}
export function connectPrototype(doc, sourceId, targetPageId) {
  const next = clone(doc);
  next.prototypeLinks = next.prototypeLinks.filter((link) => link.sourceId !== sourceId);
  next.prototypeLinks.push({ id: uid("link"), sourceId, targetPageId, trigger: "click" });
  next.updatedAt = timestamp();
  return next;
}

export class EditorHistory {
  constructor(document, limit = 100) { this.past = []; this.present = clone(document); this.future = []; this.limit = limit; }
  get canUndo() { return this.past.length > 0; }
  get canRedo() { return this.future.length > 0; }
  commit(document) {
    this.past.push(clone(this.present));
    if (this.past.length > this.limit) this.past.shift();
    this.present = clone(document); this.future = [];
    return this.present;
  }
  undo() {
    if (!this.canUndo) return this.present;
    this.future.push(clone(this.present)); this.present = this.past.pop();
    return this.present;
  }
  redo() {
    if (!this.canRedo) return this.present;
    this.past.push(clone(this.present)); this.present = this.future.pop();
    return this.present;
  }
}

export function validateDocument(doc) {
  if (!doc || doc.version !== DOCUMENT_VERSION || typeof doc.id !== "string" || !Array.isArray(doc.pages) || !doc.pages.length || !Array.isArray(doc.prototypeLinks)) return false;
  const pageIds = new Set(doc.pages.map((page) => page.id));
  if (pageIds.size !== doc.pages.length || !pageIds.has(doc.activePageId)) return false;
  const elementIds = new Set();
  for (const page of doc.pages) {
    if (!page.id || !Array.isArray(page.elements) || !Number.isFinite(page.width) || !Number.isFinite(page.height)) return false;
    for (const element of page.elements) {
      if (!element || typeof element.id !== "string" || elementIds.has(element.id) || !ELEMENT_TYPES.has(element.type)) return false;
      if (![element.x, element.y, element.width, element.height].every(Number.isFinite) || element.width <= 0 || element.height <= 0) return false;
      elementIds.add(element.id);
    }
  }
  return doc.prototypeLinks.every((link) => elementIds.has(link.sourceId) && pageIds.has(link.targetPageId));
}
