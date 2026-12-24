"use strict";


let bills = [];
let loadId = 0;
let pending = 0;
let queue = Promise.resolve(); // saves run one at a time, in the order typed

const sum = (list, field) => list.reduce((total, b) => total + (b[field] ?? 0), 0);
const billTotal = (b) => Object.keys(FIELDS).reduce((total, f) => total + (b[f] ?? 0), 0);

function amountInput(bill, field) {
  const input = document.createElement("input");
  input.className = "amount";
  input.dir = "ltr";
  input.inputMode = "decimal";
  input.autocomplete = "off";
  input.placeholder = "—";
  input.setAttribute("aria-label", `${FIELDS[field]}، ${bill.name}`);
  input.value = input.defaultValue = bill[field] ?? "";
  input.addEventListener("change", () => save(input, bill, field));
  input.addEventListener("focus", () => input.select());
  input.addEventListener("keydown", (event) => {
    if (event.key !== "Enter") return;
    // Go down the column, then to the top of the next one, like paper bills in a pile.
    const inputs = [...document.querySelectorAll(`[data-field="${field}"]`)];
    const next = inputs[inputs.indexOf(input) + 1];
    if (next) next.focus();
    else input.blur();
  });
  input.dataset.field = field;
  return input;
}

function render() {
  $("rows").replaceChildren(
    ...bills.map((b) => {
      const row = document.createElement("tr");
      cell(row, null).append(unitBadge(b));
      cell(row, b.name, "name");
      for (const field of Object.keys(FIELDS)) {
        cell(row, null, "", FIELDS[field]).append(amountInput(b, field));
      }
      b.totalCell = cell(row, money(billTotal(b)), "num total", "المجموع").firstChild;
      return row;
    })
  );
  $("message").textContent = bills.length ? "" : "لا يوجد عقد يشمل هذا الشهر.";
  renderTotals();
}

function renderTotals() {
  for (const b of bills) b.totalCell.textContent = money(billTotal(b));
  const row = document.createElement("tr");
  cell(row, "مجموع كل السكان", "grand-label").colSpan = 2;
  for (const field of Object.keys(FIELDS)) cell(row, money(sum(bills, field)), "num", FIELDS[field]);
  cell(row, money(bills.reduce((t, b) => t + billTotal(b), 0)), "num grand", "المجموع العام");
  $("totals").replaceChildren(...(bills.length ? [row] : []));

  const missing = bills.reduce((n, b) => n + (b.water === null) + (b.electricity === null), 0);
  $("missing").textContent = !bills.length ? "" : missing ? `فواتير لم تُدخل بعد: ${missing}` : "كل الفواتير مُدخلة";
}

function save(input, bill, field) {
  const typed = input.value;
  const path = `/api/bills/${period}/${bill.tenant_id}`;
  pending++;
  queue = queue.then(async () => {
    try {
      const { value } = await api("PUT", path, { [field]: toLatinDigits(typed) });
      bill[field] = value;
      if (input.value === typed) input.value = value ?? "";
      input.defaultValue = value ?? "";
      input.removeAttribute("aria-invalid");
      if (!document.querySelector(".amount[aria-invalid]")) $("save-error").textContent = "";
      if (input.isConnected) renderTotals();
      toast("تم الحفظ");
    } catch (error) {
      input.setAttribute("aria-invalid", "true");
      $("save-error").textContent = `لم يُحفظ المبلغ (${FIELDS[field]}، ${bill.name}): ${error.message}`;
    } finally {
      pending--;
    }
  });
}

async function load() {
  const id = ++loadId;
  await queue;
  try {
    const data = await api("GET", `/api/bills/${period}`);
    if (id !== loadId) return; // another month was chosen meanwhile
    bills = data;
    render();
  } catch (error) {
    if (id !== loadId) return;
    bills = [];
    render();
    $("message").textContent = error.message;
  }
}

// Stay on the month while one of its amounts is refused, so it is not lost.
setupMonth(load, () => {
  const unsaved = document.querySelector(".amount[aria-invalid]");
  unsaved?.focus();
  return !unsaved;
});
window.addEventListener("beforeunload", (event) => {
  const active = document.activeElement;
  const typing = active?.matches?.(".amount") && active.value !== active.defaultValue;
  if (pending || typing || document.querySelector(".amount[aria-invalid]")) event.preventDefault();
});
