"use strict";

const form = $("tenant-form");
const formDialog = $("form-dialog");
const deleteDialog = $("delete-dialog");

let units = [];
let filter = "all";
let editingId = null;
let deletingId = null;

// Arabic-Indic digits and letter variants should not hide a match.
const normalize = (s) =>
  String(s ?? "")
    .toLowerCase()
    .replace(/[٠-٩]/g, (d) => "٠١٢٣٤٥٦٧٨٩".indexOf(d))
    .replace(/[\u064B-\u0652\u0640]/g, "")
    .replace(/[أإآ]/g, "ا")
    .replace(/ى/g, "ي")
    .replace(/ة/g, "ه")
    .replace(/\s+/g, " ")
    .trim();

function renderRow(u) {
  const row = document.createElement("tr");
  cell(row, null).append(unitBadge(u));

  if (!u.tenant_id) {
    cell(row, "شاغرة", "vacant").colSpan = 6;
    cell(row, null, "end").append(
      linkButton("إضافة ساكن", `إضافة ساكن في ${u.unit_name}`, () => openForm(null, u.unit_id))
    );
    return row;
  }

  const name = cell(row, u.name, "name");
  if (u.notes) {
    const note = document.createElement("small");
    note.textContent = u.notes;
    name.append(note);
  }
  cell(row, u.id_card, "num", "بطاقة التعريف");
  cell(row, u.phone, "num", "الهاتف");
  cell(row, money(u.rent), "num", "الإيجار الشهري");
  cell(row, u.start_date, "num", "بداية العقد");
  const ended = u.end_date && u.end_date < localToday();
  cell(row, ended ? `${u.end_date} (انتهى)` : u.end_date, ended ? "num ended" : "num", "نهاية العقد");
  cell(row, null, "end").append(
    linkButton("تعديل", `تعديل ${u.name}`, () => openForm(u)),
    linkButton("حذف", `حذف ${u.name}`, () => openDelete(u), true)
  );
  return row;
}

function render() {
  const query = normalize($("search").value);
  const shown = units.filter((u) => {
    if (filter === "vacant" && u.tenant_id) return false;
    if ((filter === "شقة" || filter === "محل") && u.unit_type !== filter) return false;
    return !query || [u.unit_name, u.name, u.id_card, u.phone].some((v) => normalize(v).includes(query));
  });
  $("rows").replaceChildren(...shown.map(renderRow));
  $("message").textContent = shown.length ? "" : query ? "لا توجد نتائج لهذا البحث." : "لا توجد وحدات في هذه القائمة.";

  const occupied = units.filter((u) => u.tenant_id);
  const flats = units.filter((u) => u.unit_type === "شقة").length;
  $("building-size").textContent = `${flats} شقة و${units.length - flats} محلات`;
  $("sum-occupied").textContent = `${occupied.length} من ${units.length}`;
  $("sum-vacant").textContent = units.length - occupied.length;
  $("sum-rent").textContent = money(occupied.reduce((sum, u) => sum + u.rent, 0));
  $("add-btn").disabled = occupied.length === units.length;
  $("add-btn").title = $("add-btn").disabled ? "جميع الوحدات مشغولة" : "";
}

async function load() {
  try {
    units = await api("GET", "/api/units");
    render();
  } catch (error) {
    $("rows").replaceChildren();
    $("message").textContent = error.message;
  }
}

function showFormError(message, field) {
  for (const el of form.elements) el.removeAttribute("aria-invalid");
  $("form-error").textContent = message;
  const input = field && form.elements[field];
  if (input) {
    input.setAttribute("aria-invalid", "true");
    input.focus();
  }
}

function openForm(tenant, unitId) {
  editingId = tenant ? tenant.tenant_id : null;
  form.reset();
  showFormError("");
  $("form-title").textContent = tenant ? "تعديل بيانات الساكن" : "إضافة ساكن";
  const available = units.filter((u) => !u.tenant_id || u.tenant_id === editingId);
  form.elements.unit_id.replaceChildren(...available.map((u) => new Option(u.unit_name, u.unit_id)));
  if (tenant) {
    for (const key of ["name", "id_card", "phone", "unit_id", "rent", "start_date", "end_date", "notes"]) {
      form.elements[key].value = tenant[key] ?? "";
    }
  } else {
    if (unitId) form.elements.unit_id.value = unitId;
    form.elements.start_date.value = localToday();
  }
  formDialog.showModal();
  form.elements.name.focus();
}

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  const button = form.querySelector("[type=submit]");
  if (button.disabled) return;
  // A half-typed date reads as empty; do not save it silently as "no date".
  for (const key of ["start_date", "end_date"]) {
    if (form.elements[key].validity.badInput) return showFormError("التاريخ غير مكتمل.", key);
  }
  const data = Object.fromEntries(new FormData(form));
  data.unit_id = Number(data.unit_id);
  for (const key of ["rent", "id_card", "phone"]) data[key] = toLatinDigits(data[key]);
  button.disabled = true;
  try {
    await api(editingId ? "PUT" : "POST", editingId ? `/api/tenants/${editingId}` : "/api/tenants", data);
    formDialog.close();
    toast("تم حفظ بيانات الساكن");
    await load();
  } catch (error) {
    showFormError(error.message, error.field);
  } finally {
    button.disabled = false;
  }
});

function openDelete(u) {
  deletingId = u.tenant_id;
  $("delete-error").textContent = "";
  const payments =
    (u.payment_count ? ` وسجل دفعاته (عددها ${u.payment_count})` : "") +
    (u.bill_count ? ` وحساباته الشهرية (عددها ${u.bill_count})` : "");
  $("delete-text").textContent = `سيتم حذف ${u.name} من ${u.unit_name}${payments}. لا يمكن التراجع عن الحذف.`;
  deleteDialog.showModal();
}

$("delete-confirm").addEventListener("click", async (event) => {
  const button = event.currentTarget;
  button.disabled = true;
  try {
    await api("DELETE", `/api/tenants/${deletingId}`);
    deleteDialog.close();
    toast("تم حذف الساكن");
    await load();
  } catch (error) {
    $("delete-error").textContent = error.message;
  } finally {
    button.disabled = false;
  }
});

document.querySelectorAll("[data-close]").forEach((b) =>
  b.addEventListener("click", () => b.closest("dialog").close())
);
document.querySelectorAll("[data-filter]").forEach((b) =>
  b.addEventListener("click", () => {
    filter = b.dataset.filter;
    document.querySelectorAll("[data-filter]").forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
    render();
  })
);
$("search").addEventListener("input", render);
$("add-btn").addEventListener("click", () => openForm(null));

load();
