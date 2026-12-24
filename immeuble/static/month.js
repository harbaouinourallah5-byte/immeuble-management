"use strict";

// The month picker, shared by the bills and payments pages. The chosen month is
// remembered in this tab so both pages show the same one.
const validMonth = (value) => /^\d{4}-(0[1-9]|1[0-2])$/.test(value ?? "");

let period = sessionStorage.getItem("month");
if (!validMonth(period)) period = localToday().slice(0, 7);

function monthName(value = period) {
  const [year, month] = value.split("-").map(Number);
  return new Intl.DateTimeFormat(FRENCH ? "fr-FR" : "ar-TN-u-nu-latn", { month: "long", year: "numeric" }).format(new Date(year, month - 1, 1));
}

function monthAfter(value, step) {
  const [year, month] = value.split("-").map(Number);
  const index = year * 12 + month - 1 + step;
  return `${String(Math.floor(index / 12)).padStart(4, "0")}-${String((index % 12) + 1).padStart(2, "0")}`;
}

function setupMonth(load, canLeave = () => true) {
  const input = $("month");
  const title = $("month-title").dataset.title;

  function show(value) {
    period = value;
    sessionStorage.setItem("month", period);
    input.value = period;
    $("month-title").textContent = `${title} ${monthName()}`;
    load();
  }
  async function change(value) {
    if (!validMonth(value)) return;
    if (await canLeave()) show(value);
    else input.value = period;
  }
  $("prev").addEventListener("click", () => change(monthAfter(period, -1)));
  $("next").addEventListener("click", () => change(monthAfter(period, 1)));
  input.addEventListener("change", () => change(input.value));
  show(period);
}
