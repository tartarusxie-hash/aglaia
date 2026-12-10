const DB_NAME = "aglaia-workbench";
const STORE_NAME = "projects";
const LAST_PROJECT_KEY = "aglaia.workbench.last-project";
function openDatabase() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        const store = db.createObjectStore(STORE_NAME, { keyPath: "id" });
        store.createIndex("updatedAt", "updatedAt");
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error("数据库被其他标签页阻塞"));
  });
}
async function transaction(mode, action) {
  const db = await openDatabase();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, mode);
      const request = action(tx.objectStore(STORE_NAME));
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
      tx.onabort = () => reject(tx.error || new Error("项目存储事务已中止"));
    });
  } finally { db.close(); }
}
export async function saveProject(document) {
  await transaction("readwrite", (store) => store.put(document));
  localStorage.setItem(LAST_PROJECT_KEY, document.id);
  return document;
}
export async function getProject(id) {
  return transaction("readonly", (store) => store.get(id));
}
export async function getLatestProject() {
  const lastId = localStorage.getItem(LAST_PROJECT_KEY);
  if (lastId) {
    const last = await getProject(lastId);
    if (last) return last;
  }
  const projects = await transaction("readonly", (store) => store.getAll());
  return projects.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0] || null;
}
export async function deleteProject(id) {
  await transaction("readwrite", (store) => store.delete(id));
  if (localStorage.getItem(LAST_PROJECT_KEY) === id) localStorage.removeItem(LAST_PROJECT_KEY);
}
