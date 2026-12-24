"use strict";

const dialog = $("pay-dialog");
const payForm = $("pay-form");

let bills = [];
let filter = "all";
let openId = null; // resident shown in the dialog
let loadId = 0;

function status(b) {
  if (b.remaining <= 0) return ["مدفوع", "paid"];
  if (period < localToday().slice(0, 7)) return ["متأخر", "late"];
  return b.paid > 0 ? ["دفع جزءاً", "part"] : ["لم يدفع", "unpaid"];
}

// One part of the month (rent, water or electricity): its amount, then paid or not.
function itemCell(row, b, field) {
  if (b[field] === null && !(b.left[field] < 0)) {
    cell(row, "لم تُدخل", "vacant", FIELDS[field]);
    return;
  }
  const td = cell(row, money(b[field] ?? 0), "num", FIELDS[field]);
  const left = b.left[field];
  if (left < 0) note(td, `زائد ${money(-left)}`, "part-note");
  else if (left === 0) note(td, "مدفوع", "paid-note");
  else if (left < b[field]) note(td, `بقي ${money(left)}`, "part-note");
  else note(td, "لم يُدفع");
}

function renderRow(b) {
  const row = document.createElement("tr");
  cell(row, null).append(unitBadge(b));
  const name = cell(row, b.name, "name");
  if (b.arrears) note(name, `عليه ${money(b.arrears)} من أشهر سابقة`, "late-note");
  for (const field of Object.keys(FIELDS)) itemCell(row, b, field);
  const [text, kind] = status(b);
  const badge = document.createElement("span");
  badge.className = `status ${kind}`;
  badge.textContent = text;
  const remaining = cell(row, b.remaining ? money(b.remaining) : null, "num total", "الباقي");
  remaining.append(badge);
  const button = document.createElement("button");
  button.type = "button";
  button.className = "link";
  button.textContent = b.remaining > 0 ? "تسجيل دفعة" : "عرض الدفعات";
  button.setAttribute("aria-label", `${button.textContent}، ${b.name}`);
  button.addEventListener("click", () => openPay(b.tenant_id));
  cell(row, null, "end").append(button);
  return row;
}

function render() {
  const shown = bills.filter((b) => filter === "all" || (filter === "paid") === (b.remaining <= 0));
  $("rows").replaceChildren(...shown.map(renderRow));
  $("message").textContent = shown.length
    ? ""
    : !bills.length ? "لا يوجد عقد يشمل هذا الشهر."
    : filter === "paid" ? "لم يكمل أحد الدفع بعد." : "الجميع دفعوا كل ما عليهم.";

  const total = (field) => bills.reduce((t, b) => t + b[field], 0);
  const row = document.createElement("tr");
  cell(row, "مجموع كل السكان", "grand-label").colSpan = 2;
  for (const field of Object.keys(FIELDS)) {
    const td = cell(row, money(total(field)), "num", FIELDS[field]);
    note(td, `بقي ${money(bills.reduce((t, b) => t + Math.max(b.left[field], 0), 0))}`);
  }
  cell(row, money(total("remaining")), "num grand", "الباقي");
  cell(row, null, "filler");
  $("totals").replaceChildren(...(bills.length ? [row] : []));

  const paid = bills.filter((b) => b.remaining <= 0).length;
  const arrears = total("arrears");
  $("progress").textContent = !bills.length ? "" :
    `أكمل الدفع ${paid} من ${bills.length}، والمدفوع ${money(total("paid"))} من ${money(total("due"))}` + (arrears ? `، وديون الأشهر السابقة ${money(arrears)}` : "");
}

async function load() {
  const id = ++loadId;
  try {
    const data = await api("GET", `/api/bills/${period}`);
    if (id !== loadId) return;
    bills = data;
    render();
  } catch (error) {
    if (id !== loadId) return;
    bills = [];
    render();
    $("message").textContent = error.message;
  }
}

function showError(message, field) {
  for (const el of payForm.elements) el.removeAttribute("aria-invalid");
  $("pay-error").textContent = message;
  const input = field && payForm.elements[field];
  if (input && !input.disabled) {
    input.setAttribute("aria-invalid", "true");
    input.focus();
  }
}

function paymentItem(p) {
  const item = document.createElement("li");
  const text = document.createElement("span");
  text.textContent = `${FIELDS[p.item] ?? p.item}: ${money(p.amount)} بتاريخ `;
  const day = document.createElement("bdi");
  day.textContent = p.date;
  text.append(day);
  const button = document.createElement("button");
  button.type = "button";
  button.className = "link danger";
  button.textContent = "حذف";
  button.addEventListener("click", async () => {
    // The second click confirms.
    if (!button.dataset.sure) {
      button.dataset.sure = "1";
      button.textContent = "تأكيد الحذف";
      return;
    }
    button.disabled = true;
    try {
      await api("DELETE", `/api/payments/${p.id}`);
      toast("تم حذف الدفعة");
      await load();
      fillDialog();
    } catch (error) {
      button.disabled = false;
      showError(error.message);
    }
  });
  item.append(text, button);
  return item;
}

function payItem(b, field) {
  const line = document.createElement("div");
  line.className = "pay-item";
  const label = document.createElement("label");
  const check = document.createElement("input");
  check.type = "checkbox";
  check.checked = true;
  label.append(check, FIELDS[field]);
  const amount = document.createElement("input");
  amount.className = "amount";
  amount.name = field;
  amount.dir = "ltr";
  amount.inputMode = "decimal";
  amount.autocomplete = "off";
  amount.value = b.left[field];
  amount.setAttribute("aria-label", `المبلغ المدفوع، ${FIELDS[field]}`);
  check.addEventListener("change", () => {
    amount.disabled = !check.checked; // disabled amounts are not sent
    updateSubmit();
  });
  amount.addEventListener("input", updateSubmit);
  line.append(label, amount);
  return line;
}

const chosenAmounts = () =>
  Object.fromEntries(
    [...$("pay-items").querySelectorAll(".amount:enabled")].map((i) => [i.name, toLatinDigits(i.value)])
  );

// The button names the money being recorded, so a forgotten tick is noticed.
function updateSubmit() {
  const values = Object.values(chosenAmounts());
  const sum = values.reduce((t, v) => t + Number(v.replace(/\s/g, "").replace(",", ".")), 0);
  $("pay-submit").disabled = !values.length;
  $("pay-submit").textContent = values.length && Number.isFinite(sum) ? `تسجيل ${money(sum)}` : "تسجيل الدفعة";
}

function fillDialog() {
  const b = bills.find((x) => x.tenant_id === openId);
  if (!b) return dialog.close();
  showError("");
  $("pay-title").textContent = `${b.name}، ${monthName()}`;
  $("pay-due").textContent = money(b.due);
  $("pay-paid").textContent = money(b.paid);
  $("pay-remaining").textContent = money(b.remaining);
  $("pay-list").replaceChildren(...b.payments.map(paymentItem));
  payForm.hidden = b.remaining <= 0;
  $("pay-done").hidden = !payForm.hidden;
  $("pay-items").replaceChildren(...Object.keys(FIELDS).filter((f) => b.left[f] > 0).map((f) => payItem(b, f)));
  updateSubmit();
  payForm.elements.date.value = localToday();
}

function openPay(id) {
  openId = id;
  fillDialog();
  dialog.showModal();
  if (!payForm.hidden) $("pay-submit").focus();
}

payForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const button = payForm.querySelector("[type=submit]");
  if (button.disabled) return;
  button.disabled = true;
  try {
    await api("POST", `/api/payments/${period}/${openId}`, {
      amounts: chosenAmounts(),
      date: payForm.elements.date.value,
    });
    dialog.close();
    toast("تم تسجيل الدفعة");
    await load();
  } catch (error) {
    showError(error.message, error.field);
  } finally {
    button.disabled = false;
  }
});

document.querySelectorAll("[data-close]").forEach((b) => b.addEventListener("click", () => dialog.close()));
document.querySelectorAll("[data-filter]").forEach((b) =>
  b.addEventListener("click", () => {
    filter = b.dataset.filter;
    document.querySelectorAll("[data-filter]").forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
    render();
  })
);

setupMonth(load);
