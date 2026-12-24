"use strict";

// Helpers shared by all pages.
const $ = (id) => document.getElementById(id);

const FRENCH = document.documentElement.lang === "fr";

let toastTimer;

async function api(method, path, body) {
  let response;
  try {
    response = await fetch(path, {
      method,
      headers: body ? { "Content-Type": "application/json" } : {},
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new Error(FRENCH
      ? "Connexion au serveur impossible. Vérifiez que le programme est ouvert."
      : "تعذر الاتصال بالخادم. تأكد أن البرنامج يعمل.");
  }
  const data = await response.json().catch(() => ({}));
  if (response.status === 401) location.href = "/login";
  if (!response.ok) {
    const error = new Error(data.error || (FRENCH ? "Une erreur est survenue." : "حدث خطأ غير متوقع."));
    error.field = data.field;
    throw error;
  }
  return data;
}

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
