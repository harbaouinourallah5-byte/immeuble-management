"use strict";

const form = $("kridi-form");
const dialog = $("form-dialog");
const KEYS = ["person_name", "amount", "paid", "credit_date", "notes"];

let credits = [];
let filter = "all";
let editingId = null;

const remaining = (c) => c.amount - c.paid;
const owed = (direction) =>
  credits.filter((c) => c.direction === direction).reduce((t, c) => t + remaining(c), 0);

function renderRow(c) {
  const row = document.createElement("tr");
  const badge = document.createElement("span");
  badge.className = `status ${c.direction}`;
  badge.textContent = c.direction === "given" ? "أعطيت إلى" : "أخذت من";
  cell(row, null).append(badge);
  const name = cell(row, c.person_name, "name");
  if (c.notes) note(name, c.notes);
  cell(row, money(c.amount), "num", "المبلغ");
  cell(row, money(c.paid), "num", "سُدِّد منه");
  const left = cell(row, money(remaining(c)), "num total", "الباقي");
  if (remaining(c) <= 0) note(left, "مُسدَّد", "paid-note");
  cell(row, c.credit_date, "num", "التاريخ");
  cell(row, null, "end").append(
    linkButton("تعديل", `تعديل كريدي ${c.person_name}`, () => openForm(c)),
    linkButton("حذف", `حذف كريدي ${c.person_name}`, () =>
      confirmDelete(`سيتم حذف كريدي ${c.person_name} (${money(c.amount)}). لا يمكن التراجع عن الحذف.`, async () => {
        await api("DELETE", `/api/credits/${c.id}`);
        toast("تم حذف الكريدي");
        await load();
      }), true)
  );
  return row;
}

function render() {
  const shown = credits.filter((c) => filter === "all" || c.direction === filter);
  $("rows").replaceChildren(...shown.map(renderRow));
  $("message").textContent = shown.length ? "" : "لا يوجد كريدي مسجل هنا.";
  $("sum-given").textContent = money(owed("given"));
  $("sum-taken").textContent = money(owed("taken"));
}

async function load() {
  try {
    credits = await api("GET", "/api/credits");
    render();
  } catch (error) {
    $("rows").replaceChildren();
    $("message").textContent = error.message;
  }
}

function labelPerson() {
  $("person-label").textContent = form.elements.direction.value === "taken" ? "أخذت من" : "أعطيت إلى";
}

function openForm(c) {
  editingId = c ? c.id : null;
  form.reset();
  showFieldError(form, $("form-error"), "");
  $("form-title").textContent = c ? "تعديل الكريدي" : "إضافة كريدي";
  form.elements.direction.value = c ? c.direction : filter === "taken" ? "taken" : "given";
  if (c) for (const key of KEYS) form.elements[key].value = c[key] ?? "";
  else form.elements.credit_date.value = localToday();
  labelPerson();
  dialog.showModal();
  form.elements.person_name.focus();
}

form.addEventListener("change", labelPerson);
form.addEventListener("submit", async (event) => {
  event.preventDefault();
  const button = form.querySelector("[type=submit]");
  if (button.disabled) return;
  if (form.elements.credit_date.validity.badInput) {
    return showFieldError(form, $("form-error"), "التاريخ غير مكتمل.", "credit_date");
  }
  const data = Object.fromEntries(new FormData(form));
  for (const key of ["amount", "paid"]) data[key] = toLatinDigits(data[key]);
  button.disabled = true;
  try {
    await api(editingId ? "PUT" : "POST", editingId ? `/api/credits/${editingId}` : "/api/credits", data);
    dialog.close();
    toast("تم حفظ الكريدي");
    await load();
  } catch (error) {
    showFieldError(form, $("form-error"), error.message, error.field);
  } finally {
    button.disabled = false;
  }
});

document.querySelector("[data-close]").addEventListener("click", () => dialog.close());
document.querySelectorAll("[data-filter]").forEach((b) =>
  b.addEventListener("click", () => {
    filter = b.dataset.filter;
    document.querySelectorAll("[data-filter]").forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
    render();
  })
);
$("add-btn").addEventListener("click", () => openForm(null));

load();
