"use strict";

const form = $("expense-form");
const dialog = $("form-dialog");

let expenses = [];
let editingId = null;

const sum = (list) => money(Math.round(list.reduce((t, e) => t + e.amount, 0) * 1000) / 1000);

function renderRow(e) {
  const row = document.createElement("tr");
  cell(row, e.name, "name");
  cell(row, money(e.amount), "num total", "المبلغ");
  cell(row, e.expense_date, "num", "التاريخ");
  cell(row, null, "end").append(
    linkButton("تعديل", `تعديل ${e.name}`, () => openForm(e)),
    linkButton("حذف", `حذف ${e.name}`, () =>
      confirmDelete(`سيتم حذف ${e.name} (${money(e.amount)}). لا يمكن التراجع عن الحذف.`, async () => {
        await api("DELETE", `/api/expenses/${e.id}`);
        toast("تم حذف المصروف");
        await load();
      }), true)
  );
  return row;
}

async function load() {
  try {
    expenses = await api("GET", "/api/expenses");
    $("rows").replaceChildren(...expenses.map(renderRow));
    $("message").textContent = expenses.length ? "" : "لا توجد مصاريف مسجلة.";
    const month = localToday().slice(0, 7);
    $("sum-month").textContent = sum(expenses.filter((e) => e.expense_date.startsWith(month)));
    $("sum-all").textContent = sum(expenses);
  } catch (error) {
    $("rows").replaceChildren();
    $("message").textContent = error.message;
  }
}

function openForm(e) {
  editingId = e ? e.id : null;
  form.reset();
  showFieldError(form, $("form-error"), "");
  $("form-title").textContent = e ? "تعديل المصروف" : "إضافة مصروف";
  if (e) for (const key of ["name", "amount", "expense_date"]) form.elements[key].value = e[key];
  else form.elements.expense_date.value = localToday();
  dialog.showModal();
  form.elements.name.focus();
}

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  const button = form.querySelector("[type=submit]");
  if (button.disabled) return;
  const data = Object.fromEntries(new FormData(form));
  data.amount = toLatinDigits(data.amount);
  button.disabled = true;
  try {
    await api(editingId ? "PUT" : "POST", editingId ? `/api/expenses/${editingId}` : "/api/expenses", data);
    dialog.close();
    toast("تم حفظ المصروف");
    await load();
  } catch (error) {
    showFieldError(form, $("form-error"), error.message, error.field);
  } finally {
    button.disabled = false;
  }
});

document.querySelector("[data-close]").addEventListener("click", () => dialog.close());
$("add-btn").addEventListener("click", () => openForm(null));

load();
