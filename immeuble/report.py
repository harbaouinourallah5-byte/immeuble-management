# -*- coding: utf-8 -*-
"""The monthly report for the owner, in French: one table, used by the page and the PDF."""

import os
import subprocess
import tempfile
import threading
from datetime import date
from html import escape
from pathlib import Path

BUILDING = "Immeuble Ennajah"
MONTHS = ("janvier", "février", "mars", "avril", "mai", "juin", "juillet", "août",
          "septembre", "octobre", "novembre", "décembre")
UNIT_TYPES = {"شقة": "Appartement", "محل": "Local"}
AMOUNTS = (("rent", "Loyer"), ("water", "Eau"), ("electricity", "Électricité"), ("due", "Total"),
           ("paid", "Payé"), ("remaining", "Reste"), ("arrears", "Dettes antérieures"))

# Fixed widths (percent of the page) keep every amount exactly under its title.
WIDTHS = (10, 14, 7.5, 8, 8.5) + (6.5,) * 7 + (6.5,)

PDF_STYLE = """
@page { size: A4 landscape; margin: 10mm; }
body { margin: 0; font: 8.5pt/1.35 "Segoe UI", Arial, sans-serif; color: #16302f; }
header { display: flex; justify-content: space-between; align-items: end;
         border-bottom: 2.5pt solid #0f4c4a; padding-bottom: 5pt; margin-bottom: 8pt; }
h1 { margin: 0; font-size: 17pt; color: #0f4c4a; line-height: 1.2; }
header p { margin: 0; font-size: 10pt; text-align: right; }
.sums { display: flex; gap: 6pt; margin: 0 0 8pt; }
.sums div { flex: 1; border: .75pt solid #9fb5b0; border-radius: 3pt; padding: 4pt 8pt; }
.sums dt { color: #566b69; font-size: 8pt; }
.sums dd { margin: 0; font-size: 13pt; font-weight: 700; }
table { width: 100%; table-layout: fixed; border-collapse: collapse; font-variant-numeric: tabular-nums; }
th, td { border: .5pt solid #9fb5b0; padding: 2.5pt 3pt; text-align: center; vertical-align: middle;
         overflow-wrap: anywhere; }
th { background: #0f4c4a; color: #fff; font-size: 7.5pt; line-height: 1.2; overflow-wrap: normal; }
th.name, td.name { text-align: left; padding-left: 5pt; }
tr { break-inside: avoid; }
td.num { white-space: nowrap; }
td.dates { font-size: 7.5pt; line-height: 1.15; padding-block: 1.5pt; }
.vacant { color: #566b69; }
.owed { color: #a9302a; font-weight: 700; }
.paid { color: #1c5a2c; font-weight: 700; }
tr.total td { background: #dcebe8; font-weight: 700; border-top: 1.5pt solid #0f4c4a; padding-block: 5pt; }
.unit-note { color: #566b69; font-size: 7.5pt; margin: 3pt 0 0; }
.closing { break-inside: avoid; margin-top: 10pt; }
.accounts { display: flex; align-items: flex-start; gap: 12pt; margin-bottom: 10pt; }
.account.expenses { width: 100%; margin-bottom: 10pt; }
.closing-note { color: #566b69; font-size: 8.5pt; margin: 4pt 0 0; }
.account { table-layout: auto; border: .75pt solid #9fb5b0; }
.account caption { text-align: left; font-size: 10.5pt; font-weight: 700; color: #0f4c4a; padding-bottom: 3pt; }
.account th, .account td { border: 0; border-top: .5pt solid #d5dedb; padding: 3pt 7pt; font-size: 9pt; }
.account th { background: none; color: inherit; font-weight: 400; text-align: left; }
.account td { text-align: right; white-space: nowrap; }
.account .result th, .account .result td { background: #dcebe8; border-top: 1.5pt solid #0f4c4a; font-size: 10pt; font-weight: 700; }
.final .result th, .final .result td { font-size: 13pt; padding-block: 6pt; }
.final.gain .result th, .final.gain .result td { background: #d9efdd; color: #1c5a2c; }
.final.loss .result th, .final.loss .result td { background: #f8e5e3; color: #a9302a; }
h2 { font-size: 11.5pt; margin: 10pt 0 3pt; color: #0f4c4a; break-after: avoid; }
.text { unicode-bidi: plaintext; text-align: start; white-space: pre-wrap; overflow-wrap: anywhere;
        font-size: 10pt; margin: 0; }
"""


class PdfError(Exception):
    pass


def month_name(period):
    year, month = period.split("-")
    return f"{MONTHS[int(month) - 1]} {year}"


def of_month(period):
    name = month_name(period)
    return f"d'{name}" if name[0] in "ao" else f"de {name}"


def french_date(iso):
    return "/".join(reversed(iso.split("-"))) if iso else "—"


def amount(value):
    text = f"{value:,.3f}".rstrip("0").rstrip(".")
    return text.replace(",", "\u202f").replace(".", ",")


def unit_name(unit):
    kind, _, number = unit["unit_name"].partition(" ")
    return f"{UNIT_TYPES[kind]} {number}" if kind in UNIT_TYPES else unit["unit_name"]


def status(bill, period):
    if bill["remaining"] <= 0:
        return "Payé", "paid"
    if period < date.today().strftime("%Y-%m"):
        return "En retard", "owed"
    return ("Partiel", "") if bill["paid"] > 0 else ("Non payé", "")


def render_table(period, units, bills):
    """Only units with a contract in that month. Every database value goes through escape()."""
    by_tenant = {b["tenant_id"]: b for b in bills}
    rows = []
    for u in units:
        bill = by_tenant.get(u["tenant_id"])
        if not bill:
            continue
        cells = [f'<td class="name">{escape(unit_name(u))}</td>',
                 f'<td class="name"><bdi>{escape(u["name"])}</bdi></td>']
        cells += [f"<td><bdi>{escape(u[key] or '—')}</bdi></td>" for key in ("id_card", "phone")]
        cells.append(f"<td class=dates>{escape(french_date(u['start_date']))}<br>{escape(french_date(u['end_date']))}</td>")
        for field, _ in AMOUNTS:
            if bill[field] is None:
                cells.append('<td class="num vacant">—</td>')
            else:
                owed = field in ("remaining", "arrears") and bill[field] > 0
                cells.append(f'<td class="num{" owed" if owed else ""}">{amount(bill[field])}</td>')
        text, kind = status(bill, period)
        cells.append(f'<td class="{kind}">{text}</td>')
        rows.append(f"<tr>{''.join(cells)}</tr>")
    if not rows:
        rows.append('<tr><td class="vacant" colspan="13">Aucun contrat ne couvre ce mois.</td></tr>')

    totals = "".join(f'<td class="num">{amount(sum(b[f] or 0 for b in bills))}</td>' for f, _ in AMOUNTS)
    # The total is a normal last row: a <tfoot> would repeat on every PDF page.
    rows.append(f'<tr class="total"><td class="name" colspan="5">Total général</td>{totals}<td></td></tr>')
    heads = "".join(f'<th scope="col"{" class=name" if label in ("Logement", "Locataire") else ""}>{label}</th>'
                    for label in ("Logement", "Locataire", "CIN", "Téléphone", "Contrat du / au",
                                  *(label for _, label in AMOUNTS), "Statut"))
    columns = "".join(f'<col width="{w}%">' for w in WIDTHS)
    return (f'<table class="report-table"><colgroup>{columns}</colgroup><thead><tr>{heads}</tr></thead>'
            f"<tbody>{''.join(rows)}</tbody></table>")


def render_sums(bills):
    boxes = (("Total du mois", "due"), ("Payé", "paid"), ("Reste à payer", "remaining"),
             ("Dettes antérieures", "arrears"))
    return '<dl class="sums">' + "".join(
        f"<div><dt>{label}</dt><dd>{amount(sum(b[field] for b in bills))} DT</dd></div>" for label, field in boxes
    ) + "</dl>"


def render_summary(bills, given, taken, water, electricity, expenses=()):
    """Three small accounts, then the month's result: residents + credits - companies - expenses (masarif).

    water and electricity are what was really paid to the companies, typed by hand
    for each month; None means not typed yet. They are not the residents' bills.
    """
    total = {f: sum(b[f] or 0 for b in bills) for f in ("rent", "water", "electricity", "due", "paid")}
    rent_paid = round(sum(p["amount"] for b in bills for p in b["payments"] if p["item"] == "rent"), 3)
    due = round(rent_paid + total["water"] + total["electricity"], 3)
    credits = given - taken
    companies = (water or 0) + (electricity or 0)
    spent = round(sum(e["amount"] for e in expenses), 3)
    result = round(due + credits - companies - spent, 3)
    received = round(total["paid"] + credits - companies - spent, 3)

    def signed(value, sign=""):
        if value is None:
            return "—"
        value = round(value, 3)
        if value < 0:
            sign, value = "−", -value
        return f"{sign} {amount(value)}" if sign and value else amount(value)

    def account(title, lines, label, value, kind=""):
        rows = "".join(f'<tr><th scope="row">{name}</th><td>{signed(number, sign)}</td></tr>'
                       for name, number, sign in lines)
        return (f'<table class="account {kind}"><caption>{title}</caption><tbody>{rows}'
                f'<tr class="result"><th scope="row">{label}</th><td>{value} DT</td></tr></tbody></table>')

    if result > 0:
        label, kind = "Bénéfice", "gain"
    elif result < 0:
        label, kind = "Perte", "loss"
    else:
        label, kind = "Ni bénéfice ni perte", ""
    notes = [f"En comptant seulement l’argent déjà reçu des locataires ({amount(total['paid'])} DT) : "
             f"{signed(received)} DT."]
    missing = [name for name, value in (("l’eau", water), ("l’électricité", electricity)) if value is None]
    if missing:
        notes.append(f"Montant payé pour {' et '.join(missing)} pas encore saisi.")

    lines = "".join(
        f'<tr><th scope="row">{french_date(e["expense_date"])} · <bdi>{escape(e["name"])}</bdi></th>'
        f'<td>{amount(e["amount"])}</td></tr>' for e in expenses
    ) or '<tr><th scope="row">Aucune dépense ce mois.</th><td>—</td></tr>'
    details = (f'<table class="account expenses"><caption>4. Dépenses (masarif)</caption><tbody>{lines}'
               f'<tr class="result"><th scope="row">Total dépenses</th><td>{signed(spent, "−")} DT</td></tr></tbody></table>')

    return ('<div class="closing"><div class="accounts">' + account("1. Locataires", (
        ("Loyers payés", rent_paid, ""),
        ("Factures d’eau", total["water"], "+"),
        ("Factures d’électricité", total["electricity"], "+"),
    ), "Total locataires", signed(due)) + account("2. Crédits", (
        ("Crédits donnés", given, "+"),
        ("Crédits reçus", taken, "−"),
    ), "Total crédits", signed(credits, "+")) + account("3. Sociétés", (
        ("Payé pour l’eau", water, "−"),
        ("Payé pour l’électricité", electricity, "−"),
    ), "Total sociétés", signed(companies, "−")) + "</div>" + details + account("Résultat du mois", (
        ("Total locataires", due, ""),
        ("Total crédits", credits, "+"),
        ("Total sociétés", companies, "−"),
        ("Total dépenses", spent, "−"),
    ), label, signed(result, "+"), f"final {kind}") + f'<p class="closing-note">{" ".join(notes)}</p></div>')


def render_document(period, sums, table, summary, text):
    remarks = f'<h2>Observations</h2><p class="text" dir="auto">{escape(text)}</p>' if text else ""
    return f"""<!DOCTYPE html>
<html lang="fr"><head><meta charset="utf-8"><title>{BUILDING} - Rapport {month_name(period)}</title>
<style>{PDF_STYLE}</style></head><body>
<header><h1>{BUILDING}</h1><p>Rapport du mois {of_month(period)}<br>
Établi le {date.today().strftime("%d/%m/%Y")}</p></header>
{sums}
{table}
<p class="unit-note">Montants en dinars tunisiens (DT). « — » : facture pas encore saisie.</p>
{summary}
{remarks}
</body></html>"""


def render_print_page(period, sums, table, summary, text):
    """The same document with a button: the phone itself saves it as a PDF."""
    bar = (f'<div class="bar"><a href="/reports/{period}">Retour</a>'
           '<button id="print" type="button">Enregistrer en PDF</button></div>')
    style = """<meta name="viewport" content="width=1100"><style>
.bar { display: flex; gap: 16px; align-items: center; justify-content: space-between; margin-bottom: 20px; font-size: 26px; }
.bar a { color: #0f4c4a; padding: 14px 0; }
.bar button { font: 600 26px "Segoe UI", Arial, sans-serif; padding: 16px 32px; border: 0; border-radius: 12px; background: #e3b04b; color: #2c2005; }
@media screen { body { padding: 20px; } }
@media print { .bar { display: none; } body { print-color-adjust: exact; -webkit-print-color-adjust: exact; } }
</style>"""
    page = render_document(period, sums, table, summary, text)
    page = page.replace(f"<title>{BUILDING} - Rapport {month_name(period)}</title>", f"<title>Rapport-{period}</title>", 1)
    return page.replace("</head><body>", f'{style}</head><body>{bar}', 1).replace(
        "</body></html>", '<script src="/print.js"></script></body></html>')


def find_browser():
    for variable in ("ProgramFiles(x86)", "ProgramFiles", "LocalAppData"):
        for relative in (r"Microsoft\Edge\Application\msedge.exe", r"Google\Chrome\Application\chrome.exe"):
            path = Path(os.environ.get(variable, "")) / relative
            if path.is_file():
                return path
    return None


_one_at_a_time = threading.Lock()


def make_pdf(document):
    """Print the page with the installed Edge or Chrome, which also shapes Arabic names correctly."""
    browser = find_browser()
    if not browser:
        raise PdfError("Microsoft Edge ou Google Chrome est nécessaire pour créer le PDF.")
    # The browser may hold its profile for a moment after closing; that must not fail the PDF.
    with _one_at_a_time, tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as folder:
        page, pdf = Path(folder) / "report.html", Path(folder) / "report.pdf"
        page.write_text(document, encoding="utf-8")
        try:
            subprocess.run(
                [str(browser), "--headless", "--disable-gpu", "--no-first-run", "--disable-extensions",
                 f"--user-data-dir={Path(folder) / 'profile'}", "--no-pdf-header-footer",
                 f"--print-to-pdf={pdf}", page.as_uri()],
                stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                timeout=45, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
            data = pdf.read_bytes()
        except (OSError, subprocess.TimeoutExpired) as e:
            raise PdfError("Le PDF n'a pas pu être créé. Réessayez.") from e
        finally:
            page.unlink(missing_ok=True)  # it holds personal data
    if not data.startswith(b"%PDF"):
        raise PdfError("Le PDF n'a pas pu être créé. Réessayez.")
    return data
