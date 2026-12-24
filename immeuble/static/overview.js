"use strict";

const MONEY = {
  rent: "الإيجار", water: "الماء", electricity: "الكهرباء", due: "المجموع",
  paid: "المدفوع", remaining: "الباقي", arrears: "ديون سابقة",
};
let loadId = 0;

// The unit is in the note under the table, which keeps ten columns readable.
const plain = (n) => money(n).replace(" د.ت", "");

// Isolated, so Arabic around a date or phone number does not reorder its parts.
const ltr = (text) => (text ? `\u2066${text}\u2069` : "—");

function moneyClass(field, value) {
  if (field === "due") return "num total";
  if ((field === "remaining" || field === "arrears") && value > 0) return "num ended";
  return "num";
}

function renderRow(u, bill) {
  const row = document.createElement("tr");
  cell(row, null).append(unitBadge(u));
  if (!u.tenant_id) {
    cell(row, "شاغرة", "vacant").colSpan = 9;
    return row;
  }
  const name = cell(row, u.name, "name");
  note(name, `بطاقة التعريف: ${ltr(u.id_card)}`);
  note(name, `الهاتف: ${ltr(u.phone)}`);
  if (u.notes) note(name, u.notes);
  const contract = cell(row, null, "num contract", "العقد");
  note(contract, `من ${ltr(u.start_date)}`);
  note(contract, `إلى ${ltr(u.end_date)}`);
  if (!bill) {
    cell(row, "عقده لا يشمل هذا الشهر", "vacant").colSpan = 7;
    return row;
  }
  for (const [field, label] of Object.entries(MONEY)) {
    if (bill[field] === null) cell(row, "لم تُدخل", "vacant", label);
    else cell(row, plain(bill[field]), moneyClass(field, bill[field]), label);
  }
  return row;
}

function renderTotals(bills) {
  const row = document.createElement("tr");
  cell(row, "مجموع كل السكان", "grand-label").colSpan = 3;
  for (const [field, label] of Object.entries(MONEY)) {
    cell(row, plain(bills.reduce((t, b) => t + (b[field] ?? 0), 0)), "num", label);
  }
  $("totals").replaceChildren(row);
}

async function load() {
  const id = ++loadId;
  try {
    const [units, bills] = await Promise.all([api("GET", "/api/units"), api("GET", `/api/bills/${period}`)]);
    if (id !== loadId) return;
    const byTenant = new Map(bills.map((b) => [b.tenant_id, b]));
    $("rows").replaceChildren(...units.map((u) => renderRow(u, byTenant.get(u.tenant_id))));
    $("message").textContent = "";
    renderTotals(bills);
  } catch (error) {
    if (id !== loadId) return;
    $("rows").replaceChildren();
    $("totals").replaceChildren();
    $("message").textContent = error.message;
  }
}

setupMonth(load);
