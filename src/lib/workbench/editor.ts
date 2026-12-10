import {
  createDocument, createElement, addElement, updateElement, deleteElement,
  duplicateElement, addPage, updatePage, deletePage, connectPrototype,
  EditorHistory, validateDocument, clone,
} from "./model.mjs";
import { documentToHtml, elementCss } from "./export.mjs";
import { getLatestProject, saveProject } from "./store.mjs";

type WorkbenchDocument = ReturnType<typeof createDocument>;
type WorkbenchElement = WorkbenchDocument["pages"][number]["elements"][number];
type EditorMode = "design" | "prototype" | "inspect";
type CanvasTool = "select" | "hand";
type PointerAction = {
  type: "move" | "resize" | "pan" | "marquee";
  pointerId: number;
  startX: number;
  startY: number;
  initialDocument: WorkbenchDocument;
  initialElements?: Map<string, WorkbenchElement>;
  handle?: string;
  panX?: number;
  panY?: number;
};

const HANDLES = ["nw", "n", "ne", "e", "se", "s", "sw", "w"];
const NUMBER_PROPS = new Set(["x", "y", "width", "height", "rotation", "opacity", "fontSize", "fontWeight", "radius", "borderWidth"]);
const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));
const round = (value: number) => Math.round(value * 100) / 100;
const filename = (value: string) => value.trim().replace(/[\\/:*?"<>|]/g, "-").slice(0, 70) || "aglaia-project";

export function initWorkbench() {
  const app = $("workbench");
  if (!app || app.dataset.initialized) return;
  app.dataset.initialized = "true";
  const en = app.dataset.lang === "en";
  const text = (zh: string, english: string) => en ? english : zh;
  const viewport = $("wb-viewport");
  const world = $("wb-world");
  const pageElement = $("wb-page");
  const marquee = $("wb-marquee");
  const projectName = $<HTMLInputElement>("wb-project-name");
  let history = new EditorHistory(createDocument(en ? "Untitled project" : "未命名项目"));
  let selectedIds: string[] = [];
  let mode: EditorMode = "design";
  let tool: CanvasTool = "select";
  let zoom = 1;
  let panX = 0;
  let panY = 0;
  let spacePan = false;
  let pointerAction: PointerAction | null = null;
  let saveTimer = 0;
  let saveRevision = 0;
  let toastTimer = 0;
  let editingId: string | null = null;

  const doc = () => history.present as WorkbenchDocument;
  const currentPage = () => doc().pages.find((page) => page.id === doc().activePageId) || doc().pages[0];
  const selectedElements = () => currentPage().elements.filter((element) => selectedIds.includes(element.id));
  const primaryElement = () => selectedElements()[0];
  const elementName = (element: WorkbenchElement | undefined) => element?.name || text("未选择元素", "No element selected");
  const elementIcon = (type: string) => ({ text: "T", button: "▣", rect: "■", image: "▧" }[type] || "□");

  function toast(message: string) {
    const element = $("wb-toast");
    window.clearTimeout(toastTimer);
    element.textContent = message;
    element.classList.add("is-visible");
    toastTimer = window.setTimeout(() => element.classList.remove("is-visible"), 2800);
  }

  function setSaveStatus(label: string, state = "") {
    const status = $("wb-save-status");
    status.textContent = label;
    status.dataset.state = state;
  }

  async function saveNow() {
    window.clearTimeout(saveTimer);
    saveTimer = 0;
    const revision = ++saveRevision;
    setSaveStatus(text("保存中……", "Saving…"), "saving");
    try {
      await saveProject(clone(doc()));
      if (revision === saveRevision) setSaveStatus(text("已保存到此设备", "Saved to this device"), "saved");
    } catch (error) {
      console.error("Workbench save failed", error);
      if (revision === saveRevision) setSaveStatus(text("保存失败，请导出备份", "Save failed — export a backup"), "error");
    }
  }

  function queueSave() {
    setSaveStatus(text("等待保存……", "Changes pending…"), "pending");
    window.clearTimeout(saveTimer);
    saveTimer = window.setTimeout(saveNow, 450);
  }

  function sanitizeSelection() {
    const ids = new Set(currentPage().elements.map((element) => element.id));
    selectedIds = selectedIds.filter((id) => ids.has(id));
  }

  function commit(next: WorkbenchDocument, fit = false) {
    history.commit(next);
    sanitizeSelection();
    render();
    if (fit) requestAnimationFrame(fitCanvas);
    queueSave();
  }

  function setInput(input: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, value: unknown) {
    if (document.activeElement !== input) input.value = String(value ?? "");
  }

  function applyTransform() {
    const page = currentPage();
    world.style.width = `${page.width}px`;
    world.style.height = `${page.height}px`;
    world.style.transform = `translate(${round(panX - page.width * zoom / 2)}px, ${round(panY - page.height * zoom / 2)}px) scale(${zoom})`;
    $("wb-zoom-value").textContent = `${Math.round(zoom * 100)}%`;
  }

  function fitCanvas() {
    const page = currentPage();
    const bounds = viewport.getBoundingClientRect();
    if (!bounds.width || !bounds.height) return;
    zoom = clamp(Math.min((bounds.width - 88) / page.width, (bounds.height - 100) / page.height), 0.05, 1);
    panX = 0;
    panY = 8;
    applyTransform();
  }

  function setZoom(next: number) {
    zoom = clamp(next, 0.05, 4);
    applyTransform();
  }

  function safeImageSource(value: string) {
    try {
      const source = String(value || "");
      if (/^data:image\/(png|jpe?g|webp);base64,/i.test(source)) return source;
      const url = new URL(source, window.location.href);
      return ["http:", "https:"].includes(url.protocol) ? url.href : "";
    } catch { return ""; }
  }

  function makeCanvasElement(element: WorkbenchElement) {
    const node = document.createElement(element.type === "button" ? "button" : "div");
    node.className = "wb-canvas-element";
    if (doc().prototypeLinks.some((link) => link.sourceId === element.id)) node.classList.add("has-prototype");
    node.dataset.elementId = element.id;
    node.dataset.type = element.type;
    node.style.cssText = elementCss(element);
    node.setAttribute("aria-label", `${element.name}, ${element.type}`);
    node.setAttribute("role", "button");
    node.tabIndex = 0;
    if (element.type === "image") {
      const image = document.createElement("img");
      image.src = safeImageSource(element.src);
      image.alt = element.alt || "";
      image.draggable = false;
      node.append(image);
    } else if (element.type !== "rect") {
      node.textContent = element.text;
    }
    if (element.locked) node.dataset.locked = "true";
    return node;
  }

  function renderSelectionBoxes() {
    pageElement.querySelectorAll(".wb-selection-box").forEach((box) => box.remove());
    selectedElements().forEach((element) => {
      const box = document.createElement("div");
      box.className = "wb-selection-box";
      box.dataset.selectionFor = element.id;
      box.style.cssText = `left:${element.x}px;top:${element.y}px;width:${element.width}px;height:${element.height}px;transform:rotate(${element.rotation}deg)`;
      if (selectedIds.length === 1 && !element.locked) {
        HANDLES.forEach((handle) => {
          const control = document.createElement("button");
          control.type = "button";
          control.className = "wb-selection-handle";
          control.dataset.handle = handle;
          control.setAttribute("aria-label", text(`从 ${handle} 方向缩放`, `Resize from ${handle}`));
          control.tabIndex = -1;
          box.append(control);
        });
      }
      pageElement.append(box);
    });
  }

  function renderSelectionState() {
    renderLayers();
    renderSelectionBoxes();
    renderInspector();
    renderPrototype();
  }

  function renderCanvas() {
    const page = currentPage();
    pageElement.replaceChildren();
    pageElement.style.width = `${page.width}px`;
    pageElement.style.height = `${page.height}px`;
    pageElement.style.background = page.background;
    pageElement.dataset.pageName = page.name;
    page.elements.forEach((element) => {
      if (element.visible !== false) pageElement.append(makeCanvasElement(element));
    });
    renderSelectionBoxes();
    const empty = $("wb-canvas-empty");
    empty.hidden = page.elements.length > 0;
    if (!page.elements.length) {
      empty.querySelector("p")!.textContent = text("从资源面板开始创作", "Start with the Assets panel");
      empty.querySelector("span")!.textContent = text("添加文本、按钮、矩形或阿格莱亚图片。", "Add text, a button, a rectangle or Aglaia imagery.");
    }
    applyTransform();
  }

  function renderPages() {
    const list = $("wb-page-list");
    list.replaceChildren();
    doc().pages.forEach((page, index) => {
      const row = document.createElement("div");
      row.className = "wb-page-row";
      const button = document.createElement("button");
      button.type = "button";
      button.className = `wb-page-item${page.id === doc().activePageId ? " is-active" : ""}`;
      button.dataset.pageId = page.id;
      button.title = text("点击切换；双击重命名", "Click to switch; double-click to rename");
      const thumbnail = document.createElement("span");
      thumbnail.className = "wb-page-thumbnail";
      thumbnail.style.background = page.background;
      thumbnail.setAttribute("aria-hidden", "true");
      const name = document.createElement("span");
      name.textContent = page.name || text(`页面 ${index + 1}`, `Page ${index + 1}`);
      row.append(button);
      button.append(thumbnail, name);
      if (doc().pages.length > 1) {
        const remove = document.createElement("button");
        remove.type = "button";
        remove.className = "wb-page-delete";
        remove.dataset.deletePage = page.id;
        remove.setAttribute("aria-label", text(`删除${page.name}`, `Delete ${page.name}`));
        remove.textContent = "×";
        row.append(remove);
      }
      list.append(row);
    });
  }

  function renderLayers() {
    const page = currentPage();
    const list = $("wb-layer-list");
    list.replaceChildren();
    $("wb-layer-count").textContent = String(page.elements.length);
    [...page.elements].reverse().forEach((element) => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = `wb-layer-item${selectedIds.includes(element.id) ? " is-selected" : ""}`;
      button.dataset.layerId = element.id;
      const icon = document.createElement("span");
      icon.className = "wb-layer-icon";
      icon.textContent = elementIcon(element.type);
      icon.setAttribute("aria-hidden", "true");
      const name = document.createElement("span");
      name.textContent = element.name;
      button.append(icon, name);
      if (doc().prototypeLinks.some((link) => link.sourceId === element.id)) {
        const link = document.createElement("span");
        link.className = "wb-layer-prototype";
        link.textContent = "→";
        link.title = text("已添加原型连接", "Prototype connection added");
        button.append(link);
      }
      list.append(button);
    });
  }

  function renderInspector() {
    const page = currentPage();
    const selected = selectedElements();
    const element = primaryElement();
    $("wb-selected-name").textContent = selected.length > 1 ? text(`已选择 ${selected.length} 个元素`, `${selected.length} elements selected`) : elementName(element) || page.name;
    if (!element) $("wb-selected-name").textContent = page.name;
    $("wb-page-properties").hidden = Boolean(element);
    $("wb-element-properties").hidden = !element;
    setInput($<HTMLInputElement>("wb-page-width"), page.width);
    setInput($<HTMLInputElement>("wb-page-height"), page.height);
    setInput($<HTMLInputElement>("wb-page-background"), page.background);
    if (element) {
      document.querySelectorAll<HTMLInputElement | HTMLSelectElement>("[data-prop]").forEach((input) => {
        const property = input.dataset.prop!;
        setInput(input, element[property as keyof WorkbenchElement]);
        if (["fontSize", "fontWeight"].includes(property)) input.disabled = !["text", "button"].includes(element.type);
      });
      $("wb-content-properties").hidden = element.type === "rect";
      const textLabel = $<HTMLTextAreaElement>("wb-element-text").closest("label") as HTMLElement;
      textLabel.hidden = !["text", "button"].includes(element.type);
      $("wb-image-src-wrap").hidden = element.type !== "image";
      $("wb-image-alt-wrap").hidden = element.type !== "image";
      setInput($<HTMLTextAreaElement>("wb-element-text"), element.text);
      setInput($<HTMLInputElement>("wb-image-src"), element.src);
      setInput($<HTMLInputElement>("wb-image-alt"), element.alt);
    }
    $("wb-selection-status").textContent = selected.length
      ? selected.length === 1
        ? `${element!.name} · ${Math.round(element!.width)} × ${Math.round(element!.height)}`
        : text(`已选择 ${selected.length} 个元素`, `${selected.length} elements selected`)
      : `${page.name} · ${page.width} × ${page.height}`;
    const css = $<HTMLPreElement>("wb-css-output");
    css.hidden = !element;
    $("wb-inspect-empty").hidden = Boolean(element);
    css.querySelector("code")!.textContent = element ? `${elementCss(element).split(";").join(";\n")};` : "";
    $<HTMLButtonElement>("wb-copy-css").disabled = !element;
  }

  function renderPrototype() {
    const page = currentPage();
    const element = primaryElement();
    setInput($<HTMLInputElement>("wb-prototype-source"), selectedIds.length === 1 ? elementName(element) : text("请选择一个元素", "Select one element"));
    const target = $<HTMLSelectElement>("wb-prototype-target");
    const existing = element ? doc().prototypeLinks.find((link) => link.sourceId === element.id) : null;
    const previous = existing?.targetPageId || target.value;
    target.replaceChildren();
    const placeholder = document.createElement("option");
    placeholder.value = "";
    placeholder.textContent = text("选择目标页面", "Choose destination");
    target.append(placeholder);
    doc().pages.forEach((item) => {
      const option = document.createElement("option");
      option.value = item.id;
      option.textContent = item.name;
      target.append(option);
    });
    target.value = doc().pages.some((item) => item.id === previous) ? previous : "";
    $<HTMLButtonElement>("wb-connect-prototype").disabled = selectedIds.length !== 1;
    const links = $("wb-prototype-links");
    links.replaceChildren();
    const pageLinks = doc().prototypeLinks.filter((link) => page.elements.some((item) => item.id === link.sourceId));
    if (!pageLinks.length) {
      const empty = document.createElement("p");
      empty.className = "wb-panel-hint";
      empty.textContent = text("当前页面还没有交互连接。", "No interactions on this page yet.");
      links.append(empty);
    }
    pageLinks.forEach((link) => {
      const source = page.elements.find((item) => item.id === link.sourceId);
      const destination = doc().pages.find((item) => item.id === link.targetPageId);
      const row = document.createElement("div");
      row.className = "wb-prototype-link";
      const label = document.createElement("span");
      label.textContent = `${source?.name || "?"} → ${destination?.name || "?"}`;
      const remove = document.createElement("button");
      remove.type = "button";
      remove.dataset.removeLink = link.sourceId;
      remove.setAttribute("aria-label", text("移除交互连接", "Remove interaction"));
      remove.textContent = "×";
      row.append(label, remove);
      links.append(row);
    });
  }

  function render() {
    $("wb-undo").toggleAttribute("disabled", !history.canUndo);
    $("wb-redo").toggleAttribute("disabled", !history.canRedo);
    setInput(projectName, doc().name);
    document.title = `${doc().name} · Aglaia ${text("工作台", "Workbench")}`;
    renderPages();
    renderLayers();
    renderCanvas();
    renderInspector();
    renderPrototype();
    document.querySelectorAll<HTMLButtonElement>("[data-mode]").forEach((button) => {
      const active = button.dataset.mode === mode;
      button.classList.toggle("is-active", active);
      button.setAttribute("aria-pressed", String(active));
    });
    $("wb-design-panel").hidden = mode !== "design";
    $("wb-prototype-panel").hidden = mode !== "prototype";
    $("wb-inspect-panel").hidden = mode !== "inspect";
  }

  function addToCanvas(type: string, source?: string) {
    const page = currentPage();
    const count = page.elements.length;
    const element = createElement(type, source ? {
      name: text("阿格莱亚素材", "Aglaia image"),
      src: source,
      alt: text("阿格莱亚品牌素材", "Aglaia brand imagery"),
    } : {});
    element.x = Math.max(0, Math.round((page.width - element.width) / 2 + (count % 5) * 12));
    element.y = Math.max(0, Math.round((page.height - element.height) / 2 + (count % 5) * 12));
    commit(addElement(doc(), element));
    selectedIds = [element.id];
    setMode("design");
    render();
    toast(text("已添加到画布", "Added to canvas"));
  }

  function setMode(next: EditorMode) {
    mode = next;
    render();
  }

  function setTool(next: CanvasTool) {
    tool = next;
    viewport.classList.toggle("is-hand", tool === "hand");
    $("wb-tool-select").classList.toggle("is-active", tool === "select");
    $("wb-tool-hand").classList.toggle("is-active", tool === "hand");
    $("wb-tool-select").setAttribute("aria-pressed", String(tool === "select"));
    $("wb-tool-hand").setAttribute("aria-pressed", String(tool === "hand"));
  }

  function switchPage(id: string) {
    if (!doc().pages.some((page) => page.id === id) || id === doc().activePageId) return;
    history.present = { ...doc(), activePageId: id };
    selectedIds = [];
    render();
    fitCanvas();
    queueSave();
  }

  function removeSelection() {
    if (!selectedIds.length) return;
    let next = doc();
    selectedIds.forEach((id) => { next = deleteElement(next, id); });
    selectedIds = [];
    commit(next);
  }

  function duplicateSelection() {
    if (!selectedIds.length) return;
    let next = doc();
    const copies: string[] = [];
    selectedIds.forEach((id) => {
      const before = new Set(next.pages.find((item) => item.id === next.activePageId)!.elements.map((element) => element.id));
      next = duplicateElement(next, id);
      const page = next.pages.find((item) => item.id === next.activePageId)!;
      const copy = page.elements.find((element) => !before.has(element.id));
      if (copy) copies.push(copy.id);
    });
    selectedIds = copies;
    commit(next);
  }

  function alignSelection(alignment: string) {
    const elements = selectedElements();
    if (!elements.length) return;
    const page = currentPage();
    const bounds = elements.length === 1 ? { left: 0, top: 0, right: page.width, bottom: page.height } : {
      left: Math.min(...elements.map((item) => item.x)),
      top: Math.min(...elements.map((item) => item.y)),
      right: Math.max(...elements.map((item) => item.x + item.width)),
      bottom: Math.max(...elements.map((item) => item.y + item.height)),
    };
    let next = doc();
    elements.forEach((element) => {
      const patch: Record<string, number> = {};
      if (alignment === "left") patch.x = bounds.left;
      if (alignment === "center") patch.x = bounds.left + (bounds.right - bounds.left - element.width) / 2;
      if (alignment === "right") patch.x = bounds.right - element.width;
      if (alignment === "top") patch.y = bounds.top;
      if (alignment === "middle") patch.y = bounds.top + (bounds.bottom - bounds.top - element.height) / 2;
      if (alignment === "bottom") patch.y = bounds.bottom - element.height;
      next = updateElement(next, element.id, { x: round(patch.x ?? element.x), y: round(patch.y ?? element.y) });
    });
    commit(next);
  }

  function closeMobilePanels() {
    $("wb-left").classList.remove("is-open");
    $("wb-right").classList.remove("is-open");
    $("wb-panel-backdrop").hidden = true;
    document.querySelectorAll("[data-mobile-panel]").forEach((button) => button.classList.toggle("is-active", (button as HTMLElement).dataset.mobilePanel === "canvas"));
  }

  function openDialog(id: string) {
    closeMobilePanels();
    const dialog = $<HTMLDialogElement>(id);
    if (!dialog.open) dialog.showModal();
  }

  function showPreview() {
    $<HTMLIFrameElement>("wb-preview-frame").srcdoc = documentToHtml(doc());
    $("wb-preview-title").textContent = `${doc().name} · ${currentPage().name}`;
    openDialog("wb-preview-dialog");
  }

  function download(kind: "json" | "html") {
    const isJson = kind === "json";
    const contents = isJson ? JSON.stringify(doc(), null, 2) : documentToHtml(doc());
    const blob = new Blob([contents], { type: isJson ? "application/json;charset=utf-8" : "text/html;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `${filename(doc().name)}.${kind}`;
    document.body.append(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    toast(text(`已导出 ${kind.toUpperCase()} 文件`, `${kind.toUpperCase()} exported`));
  }

  async function copyText(value: string, success: string) {
    try {
      if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(value);
      else {
        const textarea = document.createElement("textarea");
        textarea.value = value;
        textarea.style.position = "fixed";
        textarea.style.opacity = "0";
        document.body.append(textarea);
        textarea.select();
        if (!document.execCommand("copy")) throw new Error("copy unavailable");
        textarea.remove();
      }
      toast(success);
    } catch { toast(text("复制失败，请改用下载文件", "Copy failed — download the file instead")); }
  }

  function canvasPoint(event: PointerEvent) {
    const bounds = pageElement.getBoundingClientRect();
    return { x: (event.clientX - bounds.left) / zoom, y: (event.clientY - bounds.top) / zoom };
  }

  function beginPointerAction(event: PointerEvent) {
    if (editingId || (event.button !== 0 && event.button !== 1)) return;
    const target = event.target as HTMLElement;
    const handle = target.closest<HTMLElement>("[data-handle]")?.dataset.handle;
    const elementNode = target.closest<HTMLElement>("[data-element-id]");
    const selectionNode = target.closest<HTMLElement>("[data-selection-for]");
    const wantsPan = tool === "hand" || spacePan || event.button === 1;
    if (wantsPan && !handle) {
      pointerAction = { type: "pan", pointerId: event.pointerId, startX: event.clientX, startY: event.clientY, initialDocument: clone(doc()), panX, panY };
    } else if (handle && selectedIds.length === 1) {
      const element = primaryElement();
      if (!element || element.locked) return;
      pointerAction = { type: "resize", pointerId: event.pointerId, startX: event.clientX, startY: event.clientY, initialDocument: clone(doc()), initialElements: new Map([[element.id, clone(element)]]), handle };
    } else if (elementNode || selectionNode) {
      const id = (elementNode?.dataset.elementId || selectionNode?.dataset.selectionFor)!;
      const previousSelection = selectedIds.join(",");
      if (event.shiftKey) selectedIds = selectedIds.includes(id) ? selectedIds.filter((item) => item !== id) : [...selectedIds, id];
      else if (!selectedIds.includes(id)) selectedIds = [id];
      if (previousSelection !== selectedIds.join(",")) renderSelectionState();
      const element = primaryElement();
      if (!selectedIds.includes(id) || !element || element.locked) return;
      const initialElements = new Map(selectedElements().filter((item) => !item.locked).map((item) => [item.id, clone(item)]));
      pointerAction = { type: "move", pointerId: event.pointerId, startX: event.clientX, startY: event.clientY, initialDocument: clone(doc()), initialElements };
    } else if (!wantsPan) {
      if (!event.shiftKey) selectedIds = [];
      renderSelectionState();
      pointerAction = { type: "marquee", pointerId: event.pointerId, startX: event.clientX, startY: event.clientY, initialDocument: clone(doc()) };
      const bounds = viewport.getBoundingClientRect();
      marquee.hidden = false;
      marquee.style.left = `${event.clientX - bounds.left}px`;
      marquee.style.top = `${event.clientY - bounds.top}px`;
      marquee.style.width = "0";
      marquee.style.height = "0";
    }
    if (pointerAction) {
      event.preventDefault();
      viewport.setPointerCapture(event.pointerId);
      viewport.classList.toggle("is-panning", pointerAction.type === "pan");
    }
  }

  function movePointerAction(event: PointerEvent) {
    const action = pointerAction;
    if (!action || action.pointerId !== event.pointerId) return;
    const dx = (event.clientX - action.startX) / zoom;
    const dy = (event.clientY - action.startY) / zoom;
    if (action.type === "pan") {
      panX = action.panX! + event.clientX - action.startX;
      panY = action.panY! + event.clientY - action.startY;
      applyTransform();
      return;
    }
    if (action.type === "marquee") {
      const bounds = viewport.getBoundingClientRect();
      const left = Math.min(action.startX, event.clientX) - bounds.left;
      const top = Math.min(action.startY, event.clientY) - bounds.top;
      marquee.style.left = `${left}px`;
      marquee.style.top = `${top}px`;
      marquee.style.width = `${Math.abs(event.clientX - action.startX)}px`;
      marquee.style.height = `${Math.abs(event.clientY - action.startY)}px`;
      return;
    }
    let next = action.initialDocument;
    action.initialElements!.forEach((initial, id) => {
      if (action.type === "move") {
        next = updateElement(next, id, { x: round(initial.x + dx), y: round(initial.y + dy) });
      } else {
        let x = initial.x;
        let y = initial.y;
        let width = initial.width;
        let height = initial.height;
        if (action.handle!.includes("e")) width = Math.max(8, initial.width + dx);
        if (action.handle!.includes("s")) height = Math.max(8, initial.height + dy);
        if (action.handle!.includes("w")) {
          width = Math.max(8, initial.width - dx);
          x = initial.x + initial.width - width;
        }
        if (action.handle!.includes("n")) {
          height = Math.max(8, initial.height - dy);
          y = initial.y + initial.height - height;
        }
        next = updateElement(next, id, { x: round(x), y: round(y), width: round(width), height: round(height) });
      }
    });
    history.present = next;
    renderCanvas();
    renderInspector();
  }

  function endPointerAction(event: PointerEvent, cancelled = false) {
    const action = pointerAction;
    if (!action || action.pointerId !== event.pointerId) return;
    pointerAction = null;
    viewport.classList.remove("is-panning");
    if (viewport.hasPointerCapture(event.pointerId)) viewport.releasePointerCapture(event.pointerId);
    if (action.type === "marquee") {
      if (!cancelled) {
        const bounds = viewport.getBoundingClientRect();
        const selection = {
          left: Math.min(action.startX, event.clientX) - bounds.left,
          right: Math.max(action.startX, event.clientX) - bounds.left,
          top: Math.min(action.startY, event.clientY) - bounds.top,
          bottom: Math.max(action.startY, event.clientY) - bounds.top,
        };
        const hits = currentPage().elements.filter((element) => {
          const rect = pageElement.querySelector(`[data-element-id="${CSS.escape(element.id)}"]`)?.getBoundingClientRect();
          if (!rect) return false;
          return rect.left < bounds.left + selection.right && rect.right > bounds.left + selection.left && rect.top < bounds.top + selection.bottom && rect.bottom > bounds.top + selection.top;
        }).map((element) => element.id);
        selectedIds = event.shiftKey ? [...new Set([...selectedIds, ...hits])] : hits;
      }
      marquee.hidden = true;
      render();
      return;
    }
    if (action.type === "move" || action.type === "resize") {
      const finalDocument = history.present;
      history.present = action.initialDocument;
      if (!cancelled && JSON.stringify(finalDocument) !== JSON.stringify(action.initialDocument)) commit(finalDocument);
      else if (cancelled) render();
    }
  }

  function startInlineEdit(node: HTMLElement) {
    const id = node.dataset.elementId!;
    const element = currentPage().elements.find((item) => item.id === id);
    if (!element || !["text", "button"].includes(element.type) || element.locked) return;
    selectedIds = [id];
    editingId = id;
    node.contentEditable = "plaintext-only";
    if (node.contentEditable !== "plaintext-only") node.contentEditable = "true";
    node.classList.add("is-editing");
    node.dataset.initialText = element.text;
    node.focus();
    const range = document.createRange();
    range.selectNodeContents(node);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
  }

  function finishInlineEdit(node: HTMLElement) {
    if (!editingId || node.dataset.elementId !== editingId) return;
    const id = editingId;
    editingId = null;
    node.contentEditable = "false";
    node.classList.remove("is-editing");
    const value = node.textContent || "";
    if (value !== node.dataset.initialText) commit(updateElement(doc(), id, { text: value }));
    else render();
  }

  function handleKeyboard(event: KeyboardEvent) {
    const target = event.target as HTMLElement;
    const editing = target.matches("input, textarea, select, [contenteditable='true'], [contenteditable='plaintext-only']");
    if (event.key === " " && !editing) {
      spacePan = true;
      viewport.classList.add("is-space-pan");
      event.preventDefault();
      return;
    }
    if (editing || document.querySelector("dialog[open]")) return;
    const command = event.metaKey || event.ctrlKey;
    if (command && event.key.toLowerCase() === "z") {
      event.preventDefault();
      history = event.shiftKey ? (history.redo(), history) : (history.undo(), history);
      sanitizeSelection();
      render();
      queueSave();
    } else if (command && event.key.toLowerCase() === "d") {
      event.preventDefault();
      duplicateSelection();
    } else if (command && event.key === "0") {
      event.preventDefault();
      fitCanvas();
    } else if (command && event.key.toLowerCase() === "a") {
      event.preventDefault();
      selectedIds = currentPage().elements.map((element) => element.id);
      render();
    } else if (["Delete", "Backspace"].includes(event.key)) {
      event.preventDefault();
      removeSelection();
    } else if (event.key.startsWith("Arrow") && selectedIds.length) {
      event.preventDefault();
      const distance = event.shiftKey ? 10 : 1;
      const dx = event.key === "ArrowLeft" ? -distance : event.key === "ArrowRight" ? distance : 0;
      const dy = event.key === "ArrowUp" ? -distance : event.key === "ArrowDown" ? distance : 0;
      let next = doc();
      selectedElements().forEach((element) => { next = updateElement(next, element.id, { x: element.x + dx, y: element.y + dy }); });
      commit(next);
    } else if (event.key.toLowerCase() === "v") setTool("select");
    else if (event.key.toLowerCase() === "h") setTool("hand");
    else if (event.key === "Escape") {
      selectedIds = [];
      setTool("select");
      closeMobilePanels();
      render();
    } else if (event.key === "?") openDialog("wb-help-dialog");
  }

  function bindEvents() {
    $("wb-add-page").addEventListener("click", () => {
      const pageNumber = doc().pages.length + 1;
      commit(addPage(doc(), text(`页面 ${pageNumber}`, `Page ${pageNumber}`)), true);
      selectedIds = [];
      render();
    });
    $("wb-page-list").addEventListener("click", (event) => {
      const target = event.target as HTMLElement;
      const remove = target.closest<HTMLElement>("[data-delete-page]");
      if (remove) {
        const page = doc().pages.find((item) => item.id === remove.dataset.deletePage)!;
        if (page.elements.length && !window.confirm(text(`删除“${page.name}”及其中的元素？`, `Delete “${page.name}” and its elements?`))) return;
        commit(deletePage(doc(), page.id));
        selectedIds = [];
        render();
        fitCanvas();
        return;
      }
      const button = target.closest<HTMLElement>("[data-page-id]");
      if (button) switchPage(button.dataset.pageId!);
    });
    $("wb-page-list").addEventListener("dblclick", (event) => {
      const button = (event.target as HTMLElement).closest<HTMLElement>("[data-page-id]");
      if (!button) return;
      const page = doc().pages.find((item) => item.id === button.dataset.pageId)!;
      const name = window.prompt(text("页面名称", "Page name"), page.name)?.trim();
      if (name) commit(updatePage(doc(), page.id, { name: name.slice(0, 80) }));
    });
    $("wb-layer-list").addEventListener("click", (event) => {
      const button = (event.target as HTMLElement).closest<HTMLElement>("[data-layer-id]");
      if (!button) return;
      const id = button.dataset.layerId!;
      selectedIds = (event as MouseEvent).shiftKey ? (selectedIds.includes(id) ? selectedIds.filter((item) => item !== id) : [...selectedIds, id]) : [id];
      render();
    });
    document.querySelectorAll<HTMLButtonElement>("[data-left-tab]").forEach((button) => {
      button.addEventListener("click", () => {
        document.querySelectorAll<HTMLButtonElement>("[data-left-tab]").forEach((tab) => tab.setAttribute("aria-selected", String(tab === button)));
        document.querySelectorAll<HTMLElement>("[data-left-panel]").forEach((panel) => { panel.hidden = panel.dataset.leftPanel !== button.dataset.leftTab; });
      });
    });
    document.querySelectorAll<HTMLButtonElement>("[data-add-element]").forEach((button) => button.addEventListener("click", () => {
      addToCanvas(button.dataset.addElement!);
      closeMobilePanels();
    }));
    document.querySelectorAll<HTMLButtonElement>("[data-asset-src]").forEach((button) => button.addEventListener("click", () => {
      addToCanvas("image", button.dataset.assetSrc);
      closeMobilePanels();
    }));
    document.querySelectorAll<HTMLButtonElement>("[data-mode]").forEach((button) => button.addEventListener("click", () => setMode(button.dataset.mode as EditorMode)));
    projectName.addEventListener("change", () => {
      const name = projectName.value.trim().slice(0, 80) || text("未命名项目", "Untitled project");
      commit({ ...doc(), name, updatedAt: new Date().toISOString() });
    });
    ["width", "height", "background"].forEach((property) => {
      $(`wb-page-${property}`).addEventListener("change", (event) => {
        const input = event.target as HTMLInputElement;
        const value = property === "background" ? input.value : clamp(Number(input.value) || currentPage()[property], 240, 3000);
        commit(updatePage(doc(), doc().activePageId, { [property]: value }), property !== "background");
      });
    });
    document.querySelectorAll<HTMLInputElement | HTMLSelectElement>("[data-prop]").forEach((input) => input.addEventListener("change", () => {
      const element = primaryElement();
      if (!element) return;
      const property = input.dataset.prop!;
      let value: string | number = input.value;
      if (NUMBER_PROPS.has(property)) {
        value = Number(input.value);
        if (!Number.isFinite(value)) return;
        if (["width", "height"].includes(property)) value = Math.max(1, value);
        if (property === "opacity") value = clamp(value, 0, 100);
      }
      commit(updateElement(doc(), element.id, { [property]: value }));
    }));
    $("wb-element-text").addEventListener("change", (event) => {
      const element = primaryElement();
      if (element) commit(updateElement(doc(), element.id, { text: (event.target as HTMLTextAreaElement).value }));
    });
    ["src", "alt"].forEach((property) => $(`wb-image-${property}`).addEventListener("change", (event) => {
      const element = primaryElement();
      if (element) commit(updateElement(doc(), element.id, { [property]: (event.target as HTMLInputElement).value }));
    }));
    document.querySelectorAll<HTMLButtonElement>("[data-align]").forEach((button) => button.addEventListener("click", () => alignSelection(button.dataset.align!)));
    $("wb-delete").addEventListener("click", removeSelection);
    $("wb-duplicate").addEventListener("click", duplicateSelection);
    $("wb-undo").addEventListener("click", () => { history.undo(); sanitizeSelection(); render(); queueSave(); });
    $("wb-redo").addEventListener("click", () => { history.redo(); sanitizeSelection(); render(); queueSave(); });
    $("wb-device-size").addEventListener("change", (event) => {
      const [width, height] = (event.target as HTMLSelectElement).value.split("x").map(Number);
      commit(updatePage(doc(), doc().activePageId, { width, height }), true);
    });
    $("wb-tool-select").addEventListener("click", () => setTool("select"));
    $("wb-tool-hand").addEventListener("click", () => setTool("hand"));
    $("wb-toggle-grid").addEventListener("click", (event) => {
      const active = viewport.classList.toggle("has-grid");
      (event.currentTarget as HTMLButtonElement).classList.toggle("is-active", active);
      (event.currentTarget as HTMLButtonElement).setAttribute("aria-pressed", String(active));
    });
    $("wb-zoom-in").addEventListener("click", () => setZoom(zoom * 1.2));
    $("wb-zoom-out").addEventListener("click", () => setZoom(zoom / 1.2));
    $("wb-zoom-fit").addEventListener("click", fitCanvas);
    $("wb-zoom-value").addEventListener("click", fitCanvas);
    viewport.addEventListener("pointerdown", beginPointerAction);
    viewport.addEventListener("pointermove", movePointerAction);
    viewport.addEventListener("pointerup", (event) => endPointerAction(event));
    viewport.addEventListener("pointercancel", (event) => endPointerAction(event, true));
    viewport.addEventListener("dblclick", (event) => {
      const target = (document.elementFromPoint(event.clientX, event.clientY) || event.target) as HTMLElement;
      const selection = target.closest<HTMLElement>("[data-selection-for]");
      const node = target.closest<HTMLElement>(".wb-canvas-element") || (selection ? pageElement.querySelector<HTMLElement>(`[data-element-id="${CSS.escape(selection.dataset.selectionFor!)}"]`) : null);
      if (node) startInlineEdit(node);
    });
    viewport.addEventListener("focusout", (event) => {
      const node = (event.target as HTMLElement).closest<HTMLElement>(".is-editing");
      if (node) finishInlineEdit(node);
    });
    viewport.addEventListener("keydown", (event) => {
      const node = (event.target as HTMLElement).closest<HTMLElement>(".is-editing");
      if (!node) return;
      if (event.key === "Escape") {
        node.textContent = node.dataset.initialText || "";
        node.blur();
      } else if (event.key === "Enter" && (node.dataset.type === "button" || event.metaKey || event.ctrlKey)) {
        event.preventDefault();
        node.blur();
      }
      event.stopPropagation();
    });
    viewport.addEventListener("wheel", (event) => {
      if (event.ctrlKey || event.metaKey) {
        event.preventDefault();
        setZoom(zoom * (event.deltaY > 0 ? 0.92 : 1.08));
      } else if (tool === "hand" || spacePan) {
        event.preventDefault();
        panX -= event.deltaX;
        panY -= event.deltaY;
        applyTransform();
      }
    }, { passive: false });
    $("wb-connect-prototype").addEventListener("click", () => {
      const element = primaryElement();
      const target = $<HTMLSelectElement>("wb-prototype-target").value;
      if (!element || selectedIds.length !== 1 || !target) {
        toast(text("请先选择元素和目标页面", "Select an element and destination first"));
        return;
      }
      commit(connectPrototype(doc(), element.id, target));
      toast(text("已添加点击连接，可在预览中验证", "Click interaction added — test it in Preview"));
    });
    $("wb-prototype-links").addEventListener("click", (event) => {
      const button = (event.target as HTMLElement).closest<HTMLElement>("[data-remove-link]");
      if (!button) return;
      const next = clone(doc());
      next.prototypeLinks = next.prototypeLinks.filter((link) => link.sourceId !== button.dataset.removeLink);
      next.updatedAt = new Date().toISOString();
      commit(next);
    });
    $("wb-preview").addEventListener("click", showPreview);
    $("wb-preview-close").addEventListener("click", () => $<HTMLDialogElement>("wb-preview-dialog").close());
    $("wb-preview-size").addEventListener("change", (event) => { $<HTMLIFrameElement>("wb-preview-frame").dataset.size = (event.target as HTMLSelectElement).value; });
    ["wb-share", "wb-export"].forEach((id) => $(id).addEventListener("click", () => openDialog("wb-export-dialog")));
    $("wb-download-json").addEventListener("click", () => download("json"));
    $("wb-download-html").addEventListener("click", () => download("html"));
    $("wb-copy-json").addEventListener("click", () => copyText(JSON.stringify(doc(), null, 2), text("项目 JSON 已复制", "Project JSON copied")));
    $("wb-copy-css").addEventListener("click", () => {
      if (primaryElement()) copyText(elementCss(primaryElement()!), text("CSS 已复制", "CSS copied"));
    });
    $("wb-more-help").addEventListener("click", () => openDialog("wb-help-dialog"));
    document.querySelectorAll<HTMLButtonElement>("[data-mobile-panel]").forEach((button) => button.addEventListener("click", () => {
      const panel = button.dataset.mobilePanel;
      if (panel === "canvas") closeMobilePanels();
      else {
        const opening = !$(panel === "left" ? "wb-left" : "wb-right").classList.contains("is-open");
        closeMobilePanels();
        if (opening) {
          $(panel === "left" ? "wb-left" : "wb-right").classList.add("is-open");
          $("wb-panel-backdrop").hidden = false;
          button.classList.add("is-active");
        }
      }
    }));
    $("wb-panel-backdrop").addEventListener("click", closeMobilePanels);
    document.addEventListener("keydown", handleKeyboard);
    document.addEventListener("keyup", (event) => {
      if (event.key === " ") {
        spacePan = false;
        viewport.classList.remove("is-space-pan");
      }
    });
    document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") void saveNow(); });
    window.addEventListener("resize", applyTransform);
    window.addEventListener("blur", () => {
      spacePan = false;
      viewport.classList.remove("is-space-pan");
      if (pointerAction) {
        const action = pointerAction;
        history.present = action.initialDocument;
        pointerAction = null;
        marquee.hidden = true;
        render();
      }
    });
  }

  async function open() {
    bindEvents();
    try {
      const saved = await getLatestProject();
      if (saved && validateDocument(saved)) history = new EditorHistory(saved);
      else if (saved) toast(text("本地项目已损坏，已创建安全的新项目", "The local project was invalid; a safe new project was created"));
    } catch (error) {
      console.error("Workbench storage unavailable", error);
      setSaveStatus(text("本地存储不可用，请导出备份", "Local storage unavailable — export a backup"), "error");
      toast(text("浏览器存储不可用，请及时导出项目备份", "Browser storage is unavailable; export a project backup"));
    }
    render();
    requestAnimationFrame(() => {
      fitCanvas();
      $("wb-loading").classList.add("is-done");
      window.setTimeout(() => { $("wb-loading").hidden = true; }, 200);
    });
  }

  void open();
}
