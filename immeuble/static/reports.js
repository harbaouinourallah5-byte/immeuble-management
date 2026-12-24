"use strict";

const dinars = (n) =>
  `${n.toLocaleString("en-US", { maximumFractionDigits: 3 }).replace(/,/g, "\u202f").replace(".", ",")} DT`;

function renderRow(m) {
  const row = document.createElement("tr");
  const name = monthName(m.period);
  cell(row, name[0].toUpperCase() + name.slice(1), "name");
  cell(row, dinars(m.due), "num", "Total");
  cell(row, dinars(m.paid), "num", "Payé");
  cell(row, dinars(m.remaining), m.remaining > 0 ? "num ended" : "num", "Reste");
  cell(row, m.has_text ? "Écrites" : "—", m.has_text ? "" : "vacant", "Observations");
  const open = document.createElement("a");
  open.className = "link";
  open.href = `/reports/${m.period}`;
  open.textContent = "Ouvrir";
  open.setAttribute("aria-label", `Ouvrir le rapport : ${name}`);
  cell(row, null, "end").append(open);
  return row;
}

$("month").value = period;
$("open-form").addEventListener("submit", (event) => {
  event.preventDefault();
  if (validMonth($("month").value)) location.href = `/reports/${$("month").value}`;
});

api("GET", "/api/reports").then(
  (months) => {
    $("rows").replaceChildren(...months.map(renderRow));
    $("message").textContent = "";
  },
  (error) => { $("message").textContent = error.message; }
);
