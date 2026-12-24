"use strict";

// Helpers shared by all pages.
const $ = (id) => document.getElementById(id);

const FRENCH = document.documentElement.lang === "fr";
const AUTH_PATHS = new Set(["/api/login", "/api/logout", "/api/password"]);

let toastTimer;

// --- Offline IndexedDB store & sync queue ---
const IDB_NAME = "immeuble_offline";
const IDB_VERSION = 1;
const ID_MAP_KEY = "immeuble_temp_id_map";
let idbPromise = null;
let syncPromise = null;
let syncStatusError = "";

function openOfflineDB() {
  if (idbPromise) return idbPromise;
  idbPromise = new Promise((resolve, reject) => {
    if (!("indexedDB" in window)) return reject(new Error("IndexedDB unavailable"));
    const req = indexedDB.open(IDB_NAME, IDB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains("cache")) db.createObjectStore("cache", { keyPath: "key" });
      if (!db.objectStoreNames.contains("queue")) db.createObjectStore("queue", { keyPath: "seq", autoIncrement: true });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return idbPromise;
}

async function idbRun(storeName, mode, fn) {
  const db = await openOfflineDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, mode);
    const store = tx.objectStore(storeName);
    const req = fn(store);
    let result;
    if (req) req.onsuccess = () => { result = req.result; };
    tx.oncomplete = () => resolve(result);
    tx.onerror = () => reject(tx.error);
  });
}

const cacheGet = (key) => idbRun("cache", "readonly", (s) => s.get(key)).then((r) => r?.data).catch(() => undefined);
const cachePut = (key, data) => idbRun("cache", "readwrite", (s) => s.put({ key, data, updatedAt: Date.now() })).catch(() => {});
const cacheAll = () => idbRun("cache", "readonly", (s) => s.getAll()).catch(() => []);
const queueAll = () => idbRun("queue", "readonly", (s) => s.getAll()).catch(() => []);
const queueAdd = (item) => idbRun("queue", "readwrite", (s) => s.add(item));
const queuePut = (item) => idbRun("queue", "readwrite", (s) => s.put(item));
const queueDelete = (seq) => idbRun("queue", "readwrite", (s) => s.delete(seq));

function loadIdMap() {
  try { return JSON.parse(localStorage.getItem(ID_MAP_KEY) || "{}"); } catch { return {}; }
}

function saveIdMap(map) {
  try {
    if (Object.keys(map).length) localStorage.setItem(ID_MAP_KEY, JSON.stringify(map));
    else localStorage.removeItem(ID_MAP_KEY);
  } catch { /* ignore */ }
}

function nextTempId() {
  return -(Date.now() * 100 + Math.floor(Math.random() * 100));
}

function parseOfflineAmount(raw, field) {
  const s = toLatinDigits(String(raw ?? "").trim()).replace(/\s/g, "").replace(",", ".");
  const n = Number(s);
  if (!s || !Number.isFinite(n) || n < 0) {
    const err = new Error(FRENCH ? "Montant invalide." : "أدخل مبلغاً صحيحاً.");
    err.field = field;
    throw err;
  }
  return Math.round(n * 1000) / 1000;
}

function recalcBill(bill) {
  const left = {};
  for (const f of ["rent", "water", "electricity"]) {
    const paidForField = bill.payments.filter((p) => p.item === f).reduce((t, p) => t + p.amount, 0);
    left[f] = Math.round(((bill[f] || 0) - paidForField) * 1000) / 1000;
  }
  bill.left = left;
  bill.due = Math.round(((bill.rent || 0) + (bill.water || 0) + (bill.electricity || 0)) * 1000) / 1000;
  bill.paid = Math.round(bill.payments.reduce((t, p) => t + p.amount, 0) * 1000) / 1000;
  bill.remaining = Math.round(Object.values(left).reduce((t, v) => t + Math.max(v, 0), 0) * 1000) / 1000;
}

async function cancelOfflineItem(resourcePrefix, tempId) {
  const items = await queueAll();
  for (const item of items) {
    if (item.tempId === tempId || item.path === `${resourcePrefix}/${tempId}`) {
      await queueDelete(item.seq);
    }
  }
}

async function applyOptimistic(method, path, body) {
  let m;

  // 1. PUT /api/bills/:period/:tenantId
  if (method === "PUT" && (m = path.match(/^\/api\/bills\/(\d{4}-\d{2})\/(-?\d+)$/))) {
    const [, period, tenantIdStr] = m;
    const tenantId = Number(tenantIdStr);
    const field = Object.keys(body || {})[0];
    if (!field || !["rent", "water", "electricity"].includes(field)) {
      throw new Error("بيانات غير صالحة.");
    }
    const raw = body[field];
    const value = (field !== "rent" && String(raw ?? "").trim() === "") ? null : parseOfflineAmount(raw, field);
    const cacheKey = `/api/bills/${period}`;
    const bills = await cacheGet(cacheKey);
    if (Array.isArray(bills)) {
      const bill = bills.find((b) => b.tenant_id === tenantId);
      if (bill) {
        bill[field] = value;
        recalcBill(bill);
        await cachePut(cacheKey, bills);
      }
    }
    return { response: { value }, queueItem: { method, path, body, createdAt: Date.now() } };
  }

  // 2. POST /api/payments/:period/:tenantId
  if (method === "POST" && (m = path.match(/^\/api\/payments\/(\d{4}-\d{2})\/(-?\d+)$/))) {
    const [, period, tenantIdStr] = m;
    const tenantId = Number(tenantIdStr);
    const amounts = body?.amounts;
    if (!amounts || !Object.keys(amounts).length) {
      throw new Error("اختر ما تم دفعه.");
    }
    const parsed = {};
    for (const [f, raw] of Object.entries(amounts)) {
      const val = parseOfflineAmount(raw, f);
      if (val === 0) {
        const err = new Error("أدخل مبلغاً أكبر من صفر.");
        err.field = f;
        throw err;
      }
      parsed[f] = val;
    }
    const paidOn = String(body?.date || "").trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(paidOn)) {
      const err = new Error("اختر تاريخ الدفع.");
      err.field = "date";
      throw err;
    }
    const cacheKey = `/api/bills/${period}`;
    const bills = await cacheGet(cacheKey);
    const paymentTempIds = {};
    if (Array.isArray(bills)) {
      const bill = bills.find((b) => b.tenant_id === tenantId);
      if (bill) {
        for (const [f, val] of Object.entries(parsed)) {
          if (val > bill.left[f]) {
            const leftStr = String(Math.max(bill.left[f], 0));
            const err = new Error(`المبلغ أكبر من الباقي (${leftStr} د.ت).`);
            err.field = f;
            throw err;
          }
        }
        let baseId = nextTempId();
        for (const [f, val] of Object.entries(parsed)) {
          const pid = baseId--;
          paymentTempIds[f] = pid;
          bill.payments.push({ id: pid, amount: val, date: paidOn, item: f });
        }
        recalcBill(bill);
        await cachePut(cacheKey, bills);
      }
    }
    return {
      response: { ok: true },
      queueItem: { method, path, body, createdAt: Date.now(), paymentTempIds },
    };
  }

  // 3. DELETE /api/payments/:paymentId
  if (method === "DELETE" && (m = path.match(/^\/api\/payments\/(-?\d+)$/))) {
    const paymentId = Number(m[1]);
    const all = await cacheAll();
    for (const entry of all) {
      if (entry.key.startsWith("/api/bills/") && Array.isArray(entry.data)) {
        let changed = false;
        for (const bill of entry.data) {
          const idx = bill.payments.findIndex((p) => p.id === paymentId);
          if (idx !== -1) {
            bill.payments.splice(idx, 1);
            recalcBill(bill);
            changed = true;
          }
        }
        if (changed) await cachePut(entry.key, entry.data);
      }
    }
    if (paymentId < 0) {
      const items = await queueAll();
      for (const item of items) {
        if (item.paymentTempIds) {
          for (const [f, pid] of Object.entries(item.paymentTempIds)) {
            if (pid === paymentId) {
              delete item.paymentTempIds[f];
              if (item.body?.amounts) delete item.body.amounts[f];
              if (!item.body?.amounts || !Object.keys(item.body.amounts).length) {
                await queueDelete(item.seq);
              } else {
                await queuePut(item);
              }
              return { response: { ok: true }, skipQueue: true };
            }
          }
        }
      }
      return { response: { ok: true }, skipQueue: true };
    }
    return { response: { ok: true }, queueItem: { method, path, body, createdAt: Date.now() } };
  }

  // 4. Tenants: POST /api/tenants, PUT /api/tenants/:id, DELETE /api/tenants/:id
  if (path === "/api/tenants" && method === "POST") {
    const tempId = nextTempId();
    const units = await cacheGet("/api/units");
    if (Array.isArray(units)) {
      const u = units.find((x) => x.unit_id === Number(body?.unit_id));
      if (u) {
        Object.assign(u, {
          tenant_id: tempId,
          name: body.name || "",
          phone: body.phone || "",
          rent: Number(String(body.rent || 0).replace(",", ".")) || 0,
          start_date: body.start_date || "",
          end_date: body.end_date || "",
          id_card: body.id_card || "",
          notes: body.notes || "",
          payment_count: 0,
          bill_count: 0,
        });
        await cachePut("/api/units", units);
      }
    }
    return { response: { id: tempId }, queueItem: { method, path, body, createdAt: Date.now(), tempId } };
  }

  if (method === "PUT" && (m = path.match(/^\/api\/tenants\/(-?\d+)$/))) {
    const id = Number(m[1]);
    const units = await cacheGet("/api/units");
    if (Array.isArray(units)) {
      const oldU = units.find((x) => x.tenant_id === id);
      const newU = units.find((x) => x.unit_id === Number(body?.unit_id)) || oldU;
      if (oldU && newU && oldU !== newU) {
        Object.assign(newU, {
          tenant_id: id,
          payment_count: oldU.payment_count || 0,
          bill_count: oldU.bill_count || 0,
        });
        for (const k of ["tenant_id", "name", "phone", "rent", "start_date", "end_date", "id_card", "notes", "payment_count", "bill_count"]) {
          oldU[k] = k.endsWith("_count") ? 0 : null;
        }
      }
      if (newU) {
        Object.assign(newU, {
          name: body.name || "",
          phone: body.phone || "",
          rent: Number(String(body.rent || 0).replace(",", ".")) || 0,
          start_date: body.start_date || "",
          end_date: body.end_date || "",
          id_card: body.id_card || "",
          notes: body.notes || "",
        });
        await cachePut("/api/units", units);
      }
    }
    return { response: { id }, queueItem: { method, path, body, createdAt: Date.now() } };
  }

  if (method === "DELETE" && (m = path.match(/^\/api\/tenants\/(-?\d+)$/))) {
    const id = Number(m[1]);
    const units = await cacheGet("/api/units");
    if (Array.isArray(units)) {
      const u = units.find((x) => x.tenant_id === id);
      if (u) {
        for (const k of ["tenant_id", "name", "phone", "rent", "start_date", "end_date", "id_card", "notes", "payment_count", "bill_count"]) {
          u[k] = k.endsWith("_count") ? 0 : null;
        }
        await cachePut("/api/units", units);
      }
    }
    if (id < 0) {
      await cancelOfflineItem("/api/tenants", id);
      return { response: { ok: true }, skipQueue: true };
    }
    return { response: { ok: true }, queueItem: { method, path, body, createdAt: Date.now() } };
  }

  // 5. Credits & Expenses
  if ((m = path.match(/^\/api\/(credits|expenses)(?:\/(-?\d+))?$/))) {
    const [, kind, idStr] = m;
    const cacheKey = `/api/${kind}`;
    const list = await cacheGet(cacheKey);
    if (method === "POST" && !idStr) {
      const tempId = nextTempId();
      if (Array.isArray(list)) {
        const rec = { ...body, id: tempId };
        if ("amount" in rec) rec.amount = parseOfflineAmount(rec.amount, "amount");
        if ("paid" in rec) rec.paid = parseOfflineAmount(rec.paid || 0, "paid");
        list.unshift(rec);
        await cachePut(cacheKey, list);
      }
      return { response: { id: tempId }, queueItem: { method, path, body, createdAt: Date.now(), tempId } };
    }
    const id = Number(idStr);
    if (method === "PUT" && idStr) {
      if (Array.isArray(list)) {
        const rec = list.find((x) => x.id === id);
        if (rec) {
          Object.assign(rec, body);
          if ("amount" in body) rec.amount = parseOfflineAmount(body.amount, "amount");
          if ("paid" in body) rec.paid = parseOfflineAmount(body.paid || 0, "paid");
          await cachePut(cacheKey, list);
        }
      }
      return { response: { id }, queueItem: { method, path, body, createdAt: Date.now() } };
    }
    if (method === "DELETE" && idStr) {
      if (Array.isArray(list)) {
        const next = list.filter((x) => x.id !== id);
        await cachePut(cacheKey, next);
      }
      if (id < 0) {
        await cancelOfflineItem(`/api/${kind}`, id);
        return { response: { ok: true }, skipQueue: true };
      }
      return { response: { ok: true }, queueItem: { method, path, body, createdAt: Date.now() } };
    }
  }

  // 6. Reports: PUT /api/report/:period and PUT /api/report/:period/companies
  if (method === "PUT" && (m = path.match(/^\/api\/report\/(\d{4}-\d{2})(\/companies)?$/))) {
    const [, period, isCompanies] = m;
    const cacheKey = `/api/report/${period}`;
    const cached = await cacheGet(cacheKey);
    if (isCompanies) {
      if (cached) {
        cached.companies = { ...body };
        await cachePut(cacheKey, cached);
      }
      return { response: { summary: cached?.summary || "" }, queueItem: { method, path, body, createdAt: Date.now() } };
    }
    if (cached) {
      cached.text = body?.text ?? "";
      await cachePut(cacheKey, cached);
    }
    return { response: { ok: true }, queueItem: { method, path, body, createdAt: Date.now() } };
  }

  return { response: { ok: true }, queueItem: { method, path, body, createdAt: Date.now() } };
}

function resolveQueuedPath(path, idMap) {
  return path.replace(/\/(-\d+)(?=\/|$)/g, (_, tid) => `/${idMap[tid] ?? tid}`);
}

async function doSyncQueue() {
  if (!navigator.onLine) return { synced: 0 };
  const items = await queueAll();
  if (!items.length) {
    saveIdMap({});
    return { synced: 0 };
  }
  const idMap = loadIdMap();
  let synced = 0;
  syncStatusError = "";
  updateOfflineBanner(true);

  for (const item of items) {
    const targetPath = resolveQueuedPath(item.path, idMap);
    let response;
    try {
      response = await fetch(targetPath, {
        method: item.method,
        headers: item.body ? { "Content-Type": "application/json" } : {},
        body: item.body ? JSON.stringify(item.body) : undefined,
      });
    } catch {
      // Still offline or connection dropped.
      break;
    }

    if (response.status === 401) {
      syncStatusError = FRENCH
        ? "Session expirée. Reconnectez-vous pour synchroniser."
        : "انتهت الجلسة. سجّل الدخول لمزامنة التغييرات.";
      break;
    }

    const data = await response.json().catch(() => ({}));
    if (response.ok) {
      if (item.tempId && data && data.id) {
        idMap[String(item.tempId)] = data.id;
        saveIdMap(idMap);
      }
      await queueDelete(item.seq);
      synced++;
    } else if (response.status >= 400 && response.status < 500) {
      // Validation / conflict error: drop the failing item so it doesn't block later items.
      await queueDelete(item.seq);
      syncStatusError = data.error || (FRENCH ? "Conflit lors de la synchronisation." : "تعذر مزامنة أحد التغييرات.");
    } else {
      break;
    }
  }

  const remaining = await queueAll();
  if (!remaining.length) saveIdMap({});
  updateOfflineBanner(false);
  if (synced > 0) {
    toast(FRENCH ? `Synchronisé (${synced})` : `تمت مزامنة ${synced} تغييرات`);
    window.dispatchEvent(new CustomEvent("immeuble-synced", { detail: { synced } }));
    if (typeof load === "function") load();
  }
  return { synced };
}

function syncQueue() {
  if (syncPromise) return syncPromise;
  const run = async () => {
    if (navigator.locks?.request) {
      return navigator.locks.request("immeuble_sync_lock", () => doSyncQueue());
    }
    return doSyncQueue();
  };
  syncPromise = run().finally(() => { syncPromise = null; });
  return syncPromise;
}

function ensureOfflineBar() {
  let bar = $("offline-bar");
  if (bar) return bar;
  bar = document.createElement("div");
  bar.id = "offline-bar";
  bar.className = "offline-bar";
  bar.setAttribute("role", "status");
  bar.hidden = true;
  const header = document.querySelector("header.top");
  if (header && header.parentNode) header.parentNode.insertBefore(bar, header.nextSibling);
  else document.body.prepend(bar);
  return bar;
}

async function updateOfflineBanner(syncing = false) {
  const bar = ensureOfflineBar();
  const pending = (await queueAll()).length;
  const online = navigator.onLine;

  if (online && pending === 0 && !syncStatusError) {
    bar.hidden = true;
    return;
  }

  bar.hidden = false;
  bar.classList.toggle("is-offline", !online);
  bar.replaceChildren();

  const text = document.createElement("span");
  if (!online) {
    text.textContent = FRENCH
      ? `Mode hors ligne${pending ? ` — ${pending} modification(s) en attente` : " — les modifications sont enregistrées localement"}`
      : `وضع عدم الاتصال${pending ? ` — ${pending} تغييرات بانتظار المزامنة` : " — التغييرات تُحفظ محلياً"}`;
  } else if (syncing) {
    text.textContent = FRENCH ? "Synchronisation en cours…" : "جارٍ مزامنة التغييرات…";
  } else if (syncStatusError) {
    text.textContent = syncStatusError;
  } else {
    text.textContent = FRENCH
      ? `${pending} modification(s) en attente de synchronisation`
      : `${pending} تغييرات بانتظار المزامنة`;
  }
  bar.append(text);

  if (online && pending > 0 && !syncing) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "offline-sync-btn";
    btn.textContent = FRENCH ? "Synchroniser" : "مزامنة الآن";
    btn.addEventListener("click", () => syncQueue());
    bar.append(btn);
  }
}

// --- Offline login verifier (salted SHA-256, never stores plaintext password) ---
async function sha256Hex(str) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(str));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function saveOfflineAuth(username, password) {
  if (!crypto?.subtle || !username || !password) return;
  const saltBytes = crypto.getRandomValues(new Uint8Array(16));
  const salt = [...saltBytes].map((b) => b.toString(16).padStart(2, "0")).join("");
  const hash = await sha256Hex(`${salt}:${username.trim().toLowerCase()}\0${password}`);
  await cachePut("__offline_auth", { salt, hash });
}

async function verifyOfflineAuth(username, password) {
  const saved = await cacheGet("__offline_auth");
  if (!saved) {
    throw new Error(FRENCH
      ? "Connectez-vous une première fois en ligne sur cet appareil."
      : "سجّل الدخول أولاً أثناء الاتصال بالإنترنت على هذا الجهاز.");
  }
  if (!crypto?.subtle) {
    throw new Error(FRENCH ? "Connexion impossible hors ligne." : "يتطلب هذا الإجراء اتصالاً بالإنترنت.");
  }
  const hash = await sha256Hex(`${saved.salt}:${String(username || "").trim().toLowerCase()}\0${password || ""}`);
  if (hash !== saved.hash) {
    const err = new Error(FRENCH ? "Identifiants incorrects." : "اسم المستخدم أو كلمة السر غير صحيحة.");
    err.field = "password";
    throw err;
  }
  return { ok: true };
}

async function warmOfflineData() {
  if (!navigator.onLine || location.pathname === "/login") return;
  try {
    if (sessionStorage.getItem("immeuble_warmed")) return;
    sessionStorage.setItem("immeuble_warmed", "1");
  } catch { /* ignore */ }
  const period = localToday().slice(0, 7);
  const endpoints = [
    "/api/units",
    `/api/bills/${period}`,
    "/api/credits",
    "/api/expenses",
    "/api/reports",
    `/api/report/${period}`,
    "/api/account",
  ];
  for (const ep of endpoints) {
    if (!navigator.onLine) break;
    try {
      const existing = await cacheGet(ep);
      if (existing !== undefined) continue;
      const res = await fetch(ep);
      if (res.ok) {
        const data = await res.json();
        await cachePut(ep, data);
      }
    } catch { /* ignore */ }
  }
}

async function api(method, path, body) {
  const isAuth = AUTH_PATHS.has(path);

  if (method === "GET") {
    if (navigator.onLine) {
      const pending = await queueAll();
      if (pending.length) await syncQueue();
      try {
        const response = await fetch(path);
        if (response.status === 401) {
          location.href = "/login";
          throw new Error(FRENCH ? "Session expirée." : "سجّل الدخول من جديد.");
        }
        const data = await response.json().catch(() => ({}));
        if (!response.ok) {
          const error = new Error(data.error || (FRENCH ? "Une erreur est survenue." : "حدث خطأ غير متوقع."));
          error.field = data.field;
          throw error;
        }
        await cachePut(path, data);
        updateOfflineBanner(false);
        return data;
      } catch (err) {
        if (err && err.field !== undefined) throw err;
        // Network failure: fall through to local cache.
      }
    }

    const cached = await cacheGet(path);
    updateOfflineBanner(false);
    if (cached !== undefined) return cached;
    throw new Error(FRENCH
      ? "Hors ligne et aucune donnée enregistrée localement."
      : "غير متصل بالإنترنت ولا توجد بيانات محفوظة محلياً.");
  }

  // Write request (POST / PUT / DELETE)
  if (isAuth) {
    if (path === "/api/login" && !navigator.onLine) {
      return verifyOfflineAuth(body?.username, body?.password);
    }
    let response;
    let networkFailed = false;
    try {
      response = await fetch(path, {
        method,
        headers: body ? { "Content-Type": "application/json" } : {},
        body: body ? JSON.stringify(body) : undefined,
      });
    } catch {
      networkFailed = true;
    }
    if (networkFailed) {
      if (path === "/api/login") {
        return verifyOfflineAuth(body?.username, body?.password);
      }
      throw new Error(FRENCH ? "Connexion impossible hors ligne." : "يتطلب هذا الإجراء اتصالاً بالإنترنت.");
    }
    const data = await response.json().catch(() => ({}));
    if (response.status === 401) location.href = "/login";
    if (!response.ok) {
      const error = new Error(data.error || (FRENCH ? "Une erreur est survenue." : "حدث خطأ غير متوقع."));
      error.field = data.field;
      throw error;
    }
    if (path === "/api/login" && body?.username && body?.password) {
      await saveOfflineAuth(body.username, body.password);
    } else if (path === "/api/password" && body?.username && body?.new_password) {
      await saveOfflineAuth(body.username, body.new_password);
    }
    return data;
  }

  const pending = await queueAll();
  if (navigator.onLine && pending.length === 0) {
    let response;
    let networkFailed = false;
    try {
      response = await fetch(path, {
        method,
        headers: body ? { "Content-Type": "application/json" } : {},
        body: body ? JSON.stringify(body) : undefined,
      });
    } catch {
      networkFailed = true;
    }
    if (!networkFailed) {
      if (response.status === 401) location.href = "/login";
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        const error = new Error(data.error || (FRENCH ? "Une erreur est survenue." : "حدث خطأ غير متوقع."));
        error.field = data.field;
        throw error;
      }
      return data;
    }
  }

  // Offline (or pending queue exists): validate & update local cache optimistically, then queue.
  const { response: optimistic, queueItem, skipQueue } = await applyOptimistic(method, path, body);
  if (!skipQueue && queueItem) {
    await queueAdd(queueItem);
  }
  updateOfflineBanner(false);
  return optimistic;
}

// Register Service Worker & wire online/offline listeners.
if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("/sw.js").then((reg) => {
    if (location.pathname !== "/login") {
      const sw = reg.active || reg.waiting || reg.installing;
      if (sw) sw.postMessage({ type: "WARM_CACHE" });
      navigator.serviceWorker.ready.then((r) => r.active?.postMessage({ type: "WARM_CACHE" }));
    }
  }).catch(() => {});
}

window.addEventListener("online", () => {
  updateOfflineBanner(false);
  syncQueue();
  warmOfflineData();
});
window.addEventListener("offline", () => updateOfflineBanner(false));
document.addEventListener("DOMContentLoaded", () => {
  updateOfflineBanner(false);
  if (navigator.onLine) {
    syncQueue();
    setTimeout(warmOfflineData, 600);
  }
});

// Thousands are split by a space: a comma would look like the decimal comma people type.
const money = (n) =>
  `${n.toLocaleString("en-US", { maximumFractionDigits: 3 }).replace(/,/g, "\u202f")} د.ت`;

const toLatinDigits = (s) => s.replace(/[٠-٩]/g, (d) => "٠١٢٣٤٥٦٧٨٩".indexOf(d)).replace(/٫/g, ".");

function localToday() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

// textContent everywhere: names and notes are never treated as HTML.
function cell(row, text, className = "", label = "") {
  const td = row.insertCell();
  td.className = className;
  if (label) td.dataset.label = label;
  if (text !== null) {
    const span = document.createElement("bdi");
    span.textContent = text || "—";
    td.append(span);
  }
  return td;
}

function toast(text) {
  $("toast").textContent = text;
  $("toast").classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => $("toast").classList.remove("show"), 3000);
}

const FIELDS = { rent: "الإيجار", water: "فاتورة الماء", electricity: "فاتورة الكهرباء" };

function unitBadge(u) {
  const badge = document.createElement("span");
  badge.className = u.unit_type === "محل" ? "unit shop" : "unit";
  badge.textContent = u.unit_name;
  return badge;
}

function linkButton(text, label, onClick, danger = false) {
  const b = document.createElement("button");
  b.type = "button";
  b.className = danger ? "link danger" : "link";
  b.textContent = text;
  b.setAttribute("aria-label", label);
  b.addEventListener("click", onClick);
  return b;
}

function note(parent, text, className = "") {
  const small = document.createElement("small");
  small.className = className;
  small.textContent = text;
  parent.append(small);
}

function showFieldError(form, output, message, field) {
  for (const el of form.elements) el.removeAttribute("aria-invalid");
  output.textContent = message;
  const input = field && form.elements[field];
  if (input instanceof HTMLElement) {
    input.setAttribute("aria-invalid", "true");
    input.focus();
  }
}

// Asks first; `remove` does the deletion and may throw an Error to show.
function confirmDelete(text, remove) {
  const box = document.createElement("dialog");
  box.className = "small";
  const question = document.createElement("p");
  question.textContent = text;
  const error = document.createElement("p");
  error.className = "error";
  error.setAttribute("role", "alert");
  const actions = document.createElement("div");
  actions.className = "actions";
  const yes = document.createElement("button");
  yes.type = "button";
  yes.className = "btn btn-danger";
  yes.textContent = "حذف نهائي";
  const no = document.createElement("button");
  no.type = "button";
  no.className = "btn btn-plain";
  no.textContent = "إلغاء";
  no.autofocus = true;
  no.addEventListener("click", () => box.close());
  yes.addEventListener("click", async () => {
    yes.disabled = true;
    try {
      await remove();
      box.close();
    } catch (e) {
      error.textContent = e.message;
      yes.disabled = false;
    }
  });
  box.addEventListener("close", () => box.remove());
  actions.append(yes, no);
  box.append(question, error, actions);
  document.body.append(box);
  box.showModal();
}

const PAGES = [
  ["/", "السكان"],
  ["/monthly", "الحساب الشهري"],
  ["/payments", "الدفعات"],
  ["/kridi", "الكريدي"],
  ["/masarif", "المصاريف"],
  ["/reports", "التقارير"],
  ["/overview", "كل المعلومات"],
  ["/settings", "الإعدادات"],
];
$("nav")?.append(
  ...PAGES.map(([href, text]) => {
    const a = document.createElement("a");
    a.href = href;
    a.textContent = text;
    if (location.pathname === href || (href !== "/" && location.pathname.startsWith(`${href}/`))) a.setAttribute("aria-current", "page");
    return a;
  })
);
