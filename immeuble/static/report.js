"use strict";

// The month comes from the address: every month has its own page, /reports/2026-12.
period = location.pathname.split("/").pop();
sessionStorage.setItem("month", period);

const text = $("text");
let saved = "";
let queue = Promise.resolve(true);

const companies = $("companies");
const typedCompanies = () => ({
  water: toLatinDigits(companies.elements.water.value.trim()),
  electricity: toLatinDigits(companies.elements.electricity.value.trim()),
});
let savedCompanies = JSON.stringify(typedCompanies());

const unsaved = () => text.value.trim() !== saved || JSON.stringify(typedCompanies()) !== savedCompanies;

function show(editing) {
  $("read").hidden = editing;
  $("write").hidden = !editing;
  $("read-text").textContent = saved;
}

// Saves run one after another; the result says whether the text is safe.
function save() {
  queue = queue.then(async () => {
    const typed = text.value.trim();
    if (typed === saved) return true;
    try {
      await api("PUT", `/api/report/${period}`, { text: typed });
      saved = typed;
      $("save-error").textContent = "";
      toast("Enregistré");
      return true;
    } catch (error) {
      $("save-error").textContent = `Le texte n'est pas enregistré : ${error.message}`;
      return false;
    }
  });
  return queue;
}

// What was paid to the companies: the small table follows at once.
function saveCompanies() {
  queue = queue.then(async () => {
    const typed = typedCompanies();
    if (JSON.stringify(typed) === savedCompanies) return true;
    try {
      const data = await api("PUT", `/api/report/${period}/companies`, typed);
      savedCompanies = JSON.stringify(typed);
      $("summary").innerHTML = data.summary;
      showFieldError(companies, $("companies-error"), "");
      toast("Enregistré");
      return true;
    } catch (error) {
      showFieldError(companies, $("companies-error"), error.message, error.field);
      return false;
    }
  });
  return queue;
}

const saveAll = async () => (await save()) && (await saveCompanies());

async function load() {
  $("pdf").disabled = true;
  try {
    const data = await api("GET", `/api/report/${period}`);
    $("sums").innerHTML = data.sums; // both built and escaped by report.py
    $("table").innerHTML = data.table;
    $("summary").innerHTML = data.summary;
    for (const field of ["water", "electricity"]) {
      companies.elements[field].value = String(data.companies[field] ?? "").replace(".", ",");
    }
    savedCompanies = JSON.stringify(typedCompanies());
    text.value = saved = data.text;
    show(!saved);
    $("pdf").disabled = false;
  } catch (error) {
    $("save-error").textContent = error.message;
  }
}

async function downloadPdf() {
  const button = $("pdf");
  button.disabled = true;
  button.textContent = "Préparation du PDF…";
  try {
    if (!(await saveAll())) return;
    const response = await fetch(`/api/report/${period}/pdf`).catch(() => null);
    if (response?.status === 401) location.href = "/login";
    if (response?.status === 501) {
      location.href = `/reports/${period}/print`; // no PDF maker on this server: the phone makes it
      return;
    }
    if (!response?.ok) {
      const data = await response?.json().catch(() => null);
      throw new Error(data?.error || "Le PDF n'a pas pu être créé. Vérifiez que le programme est ouvert.");
    }
    const link = document.createElement("a");
    link.href = URL.createObjectURL(await response.blob());
    link.download = `Rapport-${period}.pdf`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 60000);
    $("save-error").textContent = "";
    toast("PDF téléchargé");
  } catch (error) {
    $("save-error").textContent = error.message;
  } finally {
    button.disabled = false;
    button.textContent = "Télécharger le PDF";
  }
}

$("month-title").textContent = `Rapport : ${monthName()}`;
document.title = `Immeuble Ennajah | Rapport ${monthName()}`;
$("prev").href = `/reports/${monthAfter(period, -1)}`;
$("next").href = `/reports/${monthAfter(period, 1)}`;

$("edit").addEventListener("click", () => {
  show(true);
  text.focus();
});
$("save").addEventListener("click", async () => {
  if (await save()) show(!saved);
});
$("pdf").addEventListener("click", downloadPdf);
text.addEventListener("change", save);
companies.addEventListener("change", saveCompanies);
companies.addEventListener("submit", (event) => {
  event.preventDefault();
  saveCompanies();
});
// A link on this page waits for the paragraph to be saved.
document.addEventListener("click", async (event) => {
  const link = event.target.closest("a[href]");
  if (!link || link.download || event.ctrlKey || event.shiftKey || event.metaKey) return;
  event.preventDefault();
  if (await saveAll()) location.href = link.href;
});
window.addEventListener("beforeunload", (event) => {
  if (unsaved()) event.preventDefault();
});

load();
