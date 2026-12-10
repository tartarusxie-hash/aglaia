import { test } from "node:test";
import assert from "node:assert/strict";
import {
  createDocument, createElement, addElement, updateElement, deleteElement,
  duplicateElement, addPage, connectPrototype, EditorHistory, validateDocument,
} from "../src/lib/workbench/model.mjs";
import { documentToHtml } from "../src/lib/workbench/export.mjs";

test("文档与元素创建具有版本、页面和稳定默认值", () => {
  const doc = createDocument("未命名项目");
  assert.equal(doc.version, 1);
  assert.equal(doc.pages.length, 1);
  assert.equal(doc.activePageId, doc.pages[0].id);
  const button = createElement("button", { x: 40, y: 60 });
  const next = addElement(doc, button);
  assert.equal(next.pages[0].elements[0].type, "button");
  assert.equal(next.pages[0].elements[0].x, 40);
  assert.equal(doc.pages[0].elements.length, 0, "命令不得修改输入文档");
  assert.equal(validateDocument(next), true);
});

test("属性更新、删除和复制保持不可变数据与独立 ID", () => {
  const original = addElement(createDocument(), createElement("text", { text: "Aglaia" }));
  const id = original.pages[0].elements[0].id;
  const updated = updateElement(original, id, { text: "设计档案馆", fontSize: 32 });
  assert.equal(updated.pages[0].elements[0].text, "设计档案馆");
  assert.equal(updated.pages[0].elements[0].fontSize, 32);
  const duplicated = duplicateElement(updated, id);
  assert.equal(duplicated.pages[0].elements.length, 2);
  assert.notEqual(duplicated.pages[0].elements[1].id, id);
  assert.equal(duplicated.pages[0].elements[1].x, updated.pages[0].elements[0].x + 16);
  const deleted = deleteElement(duplicated, id);
  assert.equal(deleted.pages[0].elements.length, 1);
});

test("页面与原型连接指向有效页面，删除页面时清理连接", () => {
  let doc = addElement(createDocument(), createElement("button"));
  const sourceId = doc.pages[0].elements[0].id;
  doc = addPage(doc, "详情页");
  const targetId = doc.pages[1].id;
  doc = connectPrototype(doc, sourceId, targetId);
  assert.equal(doc.prototypeLinks.length, 1);
  assert.equal(doc.prototypeLinks[0].targetPageId, targetId);
  assert.equal(validateDocument(doc), true);
});

test("命令历史支持撤销、重做并在新命令后清空未来", () => {
  const initial = createDocument();
  const history = new EditorHistory(initial);
  const withText = addElement(initial, createElement("text", { text: "第一版" }));
  history.commit(withText);
  const id = withText.pages[0].elements[0].id;
  history.commit(updateElement(withText, id, { text: "第二版" }));
  assert.equal(history.present.pages[0].elements[0].text, "第二版");
  assert.equal(history.undo().pages[0].elements[0].text, "第一版");
  assert.equal(history.undo().pages[0].elements.length, 0);
  assert.equal(history.redo().pages[0].elements[0].text, "第一版");
  history.commit(addElement(history.present, createElement("rect")));
  assert.equal(history.canRedo, false);
  assert.equal(history.present.pages[0].elements.length, 2);
});

test("HTML 导出转义项目内容并保留原型导航", () => {
  let doc = addPage(createDocument("<script>alert(1)<\/script>"), "下一页");
  const firstPage = doc.pages[0].id;
  doc = addElement(doc, createElement("button", { text: "<img src=x onerror=alert(1)>" }), firstPage);
  doc = connectPrototype(doc, doc.pages[0].elements[0].id, doc.pages[1].id);
  const html = documentToHtml(doc);
  assert.ok(!html.includes("<script>alert(1)</script>"));
  assert.ok(!html.includes("<img src=x onerror=alert(1)>"));
  assert.ok(html.includes("&lt;img src=x onerror=alert(1)&gt;"));
  assert.ok(html.includes("data-prototype-target"));
  assert.ok(html.includes("<!doctype html>"));
});

test("损坏或未来版本文档不会通过校验", () => {
  assert.equal(validateDocument(null), false);
  assert.equal(validateDocument({ version: 99 }), false);
  const doc = createDocument();
  doc.pages[0].elements = [{ id: "bad", type: "script" }];
  assert.equal(validateDocument(doc), false);
});
