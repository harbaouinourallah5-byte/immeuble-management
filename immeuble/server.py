# -*- coding: utf-8 -*-
"""
موقع إدارة عمارة النجاح
Uses only Python's standard library, so Thonny's Python can run it as is.
Run: python server.py   ->   http://localhost:8000
"""

import argparse
import json
import math
import os
import re
import sqlite3
import threading
from contextlib import contextmanager
from datetime import date, datetime
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from http.cookies import CookieError, SimpleCookie
from pathlib import Path

import report
from auth import SESSION_SECONDS, Auth, TooManyAttempts

BASE_DIR = Path(__file__).resolve().parent
STATIC_DIR = BASE_DIR / "static"
DEFAULT_DB = BASE_DIR / "data" / "building_management.db"
MAX_BODY = 256 * 1024

STATIC_FILES = {
    "/": ("index.html", "text/html; charset=utf-8"),
    "/style.css": ("style.css", "text/css; charset=utf-8"),
    "/app.js": ("app.js", "text/javascript; charset=utf-8"),
    "/common.js": ("common.js", "text/javascript; charset=utf-8"),
    "/month.js": ("month.js", "text/javascript; charset=utf-8"),
    "/payments": ("payments.html", "text/html; charset=utf-8"),
    "/payments.js": ("payments.js", "text/javascript; charset=utf-8"),
    "/kridi": ("kridi.html", "text/html; charset=utf-8"),
    "/kridi.js": ("kridi.js", "text/javascript; charset=utf-8"),
    "/masarif": ("masarif.html", "text/html; charset=utf-8"),
    "/masarif.js": ("masarif.js", "text/javascript; charset=utf-8"),
    "/reports": ("reports.html", "text/html; charset=utf-8"),
    "/reports.js": ("reports.js", "text/javascript; charset=utf-8"),
    "/report.js": ("report.js", "text/javascript; charset=utf-8"),
    "/overview": ("overview.html", "text/html; charset=utf-8"),
    "/overview.js": ("overview.js", "text/javascript; charset=utf-8"),
    "/settings": ("settings.html", "text/html; charset=utf-8"),
    "/settings.js": ("settings.js", "text/javascript; charset=utf-8"),
    "/login": ("login.html", "text/html; charset=utf-8"),
    "/print.js": ("print.js", "text/javascript; charset=utf-8"),
    "/login.js": ("login.js", "text/javascript; charset=utf-8"),
    "/manifest.webmanifest": ("manifest.webmanifest", "application/manifest+json"),
    "/icon-180.png": ("icon-180.png", "image/png"),
    "/icon-192.png": ("icon-192.png", "image/png"),
    "/icon-512.png": ("icon-512.png", "image/png"),
    "/monthly": ("monthly.html", "text/html; charset=utf-8"),
    "/monthly.js": ("monthly.js", "text/javascript; charset=utf-8"),
    "/report.html": ("report.html", "text/html; charset=utf-8"),
    "/sw.js": ("sw.js", "text/javascript; charset=utf-8"),
}

# What the login page itself needs; none of it holds any data.
PUBLIC_PATHS = {"/login", "/login.js", "/common.js", "/style.css", "/manifest.webmanifest",
                "/icon-180.png", "/icon-192.png", "/icon-512.png", "/sw.js"}
COOKIE = "session"

PERIOD = r"[0-9]{4}-(?:0[1-9]|1[0-2])"
# What a month is made of; each one is billed and paid separately.
BILL_FIELDS = ("rent", "water", "electricity")

# Same tables as the original Thonny program, so its database opens unchanged.
# monthly_bills is new: rent is copied into it, so a later rent change does not
# rewrite past months. NULL water/electricity means the bill is not entered yet.
SCHEMA = """
CREATE TABLE IF NOT EXISTS units (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    unit_name TEXT NOT NULL UNIQUE,
    unit_type TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS tenants (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    unit_id INTEGER NOT NULL UNIQUE,
    name TEXT NOT NULL,
    phone TEXT DEFAULT '',
    rent REAL NOT NULL DEFAULT 0,
    start_date TEXT DEFAULT '',
    end_date TEXT DEFAULT '',
    id_card TEXT DEFAULT '',
    notes TEXT DEFAULT '',
    FOREIGN KEY(unit_id) REFERENCES units(id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS payments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    tenant_id INTEGER NOT NULL,
    period TEXT NOT NULL,
    amount REAL NOT NULL,
    payment_date TEXT NOT NULL,
    item TEXT NOT NULL DEFAULT 'rent',
    FOREIGN KEY(tenant_id) REFERENCES tenants(id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS monthly_bills (
    tenant_id INTEGER NOT NULL,
    period TEXT NOT NULL,
    rent REAL NOT NULL,
    water REAL,
    electricity REAL,
    PRIMARY KEY(tenant_id, period),
    FOREIGN KEY(tenant_id) REFERENCES tenants(id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS credits (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    person_name TEXT NOT NULL,
    amount REAL NOT NULL,
    credit_date TEXT DEFAULT '',
    notes TEXT DEFAULT '',
    direction TEXT NOT NULL DEFAULT 'given',
    paid REAL NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS expenses (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    amount REAL NOT NULL,
    expense_date TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS monthly_reports (
    period TEXT PRIMARY KEY,
    body TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS company_payments (
    period TEXT PRIMARY KEY,
    water REAL,
    electricity REAL
);
CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    expires REAL NOT NULL
);
"""


PG_SCHEMA = """
CREATE TABLE IF NOT EXISTS units (
    id SERIAL PRIMARY KEY,
    unit_name TEXT NOT NULL UNIQUE,
    unit_type TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS tenants (
    id SERIAL PRIMARY KEY,
    unit_id INTEGER NOT NULL UNIQUE REFERENCES units(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    phone TEXT DEFAULT '',
    rent DOUBLE PRECISION NOT NULL DEFAULT 0,
    start_date TEXT DEFAULT '',
    end_date TEXT DEFAULT '',
    id_card TEXT DEFAULT '',
    notes TEXT DEFAULT ''
);
CREATE TABLE IF NOT EXISTS payments (
    id SERIAL PRIMARY KEY,
    tenant_id INTEGER NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    period TEXT NOT NULL,
    amount DOUBLE PRECISION NOT NULL,
    payment_date TEXT NOT NULL,
    item TEXT NOT NULL DEFAULT 'rent'
);
CREATE TABLE IF NOT EXISTS monthly_bills (
    tenant_id INTEGER NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    period TEXT NOT NULL,
    rent DOUBLE PRECISION NOT NULL,
    water DOUBLE PRECISION,
    electricity DOUBLE PRECISION,
    PRIMARY KEY(tenant_id, period)
);
CREATE TABLE IF NOT EXISTS credits (
    id SERIAL PRIMARY KEY,
    person_name TEXT NOT NULL,
    amount DOUBLE PRECISION NOT NULL,
    credit_date TEXT DEFAULT '',
    notes TEXT DEFAULT '',
    direction TEXT NOT NULL DEFAULT 'given',
    paid DOUBLE PRECISION NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS expenses (
    id SERIAL PRIMARY KEY,
    name TEXT NOT NULL,
    amount DOUBLE PRECISION NOT NULL,
    expense_date TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS monthly_reports (
    period TEXT PRIMARY KEY,
    body TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS company_payments (
    period TEXT PRIMARY KEY,
    water DOUBLE PRECISION,
    electricity DOUBLE PRECISION
);
CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    expires DOUBLE PRECISION NOT NULL
);
"""


def in_month_sql(period):
    """Does tenant t's contract cover the month? (b is the month's saved bill, if any.)

    A month where a facture or a payment was recorded always counts, so that
    changing a contract date can never hide money. No end date means no end.
    """
    return f"""((substr(COALESCE(t.start_date, ''), 1, 7) <= {period}
          AND (COALESCE(t.end_date, '') = '' OR substr(t.end_date, 1, 7) >= {period}))
        OR COALESCE(b.water, 0) > 0 OR COALESCE(b.electricity, 0) > 0
        OR EXISTS (SELECT 1 FROM payments p WHERE p.tenant_id = t.id AND p.period = {period}))"""


def left_sql(field, is_pg=False):
    """What is left to pay of one part of a monthly_bills row named b."""
    expr = (f"COALESCE(b.{field}, 0) - COALESCE((SELECT SUM(p.amount) FROM payments p "
            f"WHERE p.tenant_id = b.tenant_id AND p.period = b.period AND p.item = '{field}'), 0)")
    if is_pg:
        return f"ROUND(({expr})::numeric, 3)::double precision"
    return f"ROUND({expr}, 3)"


class PgRow(dict):
    """Supports both dict-style (row['col'], dict(row)) and tuple-style (row[0]) access."""

    def __init__(self, columns, values):
        super().__init__(zip(columns, values))
        self._values = values

    def __getitem__(self, key):
        if isinstance(key, int):
            return self._values[key]
        return super().__getitem__(key)


class PgCursor:
    def __init__(self, cur):
        self._cur = cur
        self.rowcount = cur.rowcount
        self.lastrowid = None
        self._cols = [d[0] for d in cur.description] if cur.description else None

    def fetchone(self):
        row = self._cur.fetchone()
        if row is None:
            return None
        return PgRow(self._cols, row)

    def fetchall(self):
        if not self._cols:
            return []
        return [PgRow(self._cols, row) for row in self._cur.fetchall()]

    def __iter__(self):
        return iter(self.fetchall())


class PgConnection:
    """Thin adapter so Database and Auth can run the same queries against PostgreSQL."""

    def __init__(self, raw_con):
        self._con = raw_con

    @staticmethod
    def _adapt_sql(sql, params):
        if isinstance(params, dict):
            return re.sub(r":([A-Za-z_][A-Za-z0-9_]*)", r"%(\1)s", sql)
        return sql.replace("?", "%s")

    def execute(self, sql, params=()):
        adapted = self._adapt_sql(sql, params)
        is_returning_insert = bool(
            re.match(r"^\s*INSERT\s+INTO\s+(tenants|credits|expenses)\b", adapted, re.IGNORECASE)
            and "RETURNING" not in adapted.upper()
        )
        if is_returning_insert:
            adapted = adapted.rstrip().rstrip(";") + " RETURNING id"
        cur = self._con.cursor()
        cur.execute(adapted, params)
        wrapped = PgCursor(cur)
        if is_returning_insert:
            row = cur.fetchone()
            wrapped.lastrowid = row[0] if row else None
        return wrapped

    def executemany(self, sql, seq_of_params):
        adapted = sql.replace("?", "%s")
        cur = self._con.cursor()
        cur.executemany(adapted, seq_of_params)
        return PgCursor(cur)

    def executescript(self, script):
        cur = self._con.cursor()
        for stmt in script.split(";"):
            stmt = stmt.strip()
            if stmt:
                cur.execute(stmt)


class ApiError(Exception):
    def __init__(self, status, message, field=None):
        super().__init__(message)
        self.status = status
        self.message = message
        self.field = field


class Database:
    def __init__(self, path=None):
        self.dsn = os.environ.get("DATABASE_URL") or os.environ.get("POSTGRES_URL") or ""
        self.is_pg = bool(self.dsn)
        self._pg_con = None
        self._pg_lock = threading.Lock()
        if self.is_pg:
            import psycopg2
            self._pg = psycopg2
            self.integrity_error = psycopg2.IntegrityError
            self.path = None
        else:
            self._pg = None
            self.integrity_error = sqlite3.IntegrityError
            self.path = Path(path or DEFAULT_DB)
            self.path.parent.mkdir(parents=True, exist_ok=True)
        self._prepare()

    def _get_pg_con(self):
        if self._pg_con is None or self._pg_con.closed:
            self._pg_con = self._pg.connect(self.dsn)
        return self._pg_con

    @contextmanager
    def connect(self):
        if self.is_pg:
            with self._pg_lock:
                con = self._get_pg_con()
                try:
                    yield PgConnection(con)
                    con.commit()
                except self._pg.Error:
                    try:
                        con.rollback()
                    except Exception:
                        pass
                    self._pg_con = None
                    raise
                except Exception:
                    try:
                        con.rollback()
                    except Exception:
                        self._pg_con = None
                    raise
        else:
            con = sqlite3.connect(self.path)
            con.row_factory = sqlite3.Row
            con.execute("PRAGMA foreign_keys = ON")
            try:
                with con:  # commit, or roll back on error
                    yield con
            finally:
                con.close()

    def _prepare(self):
        with self.connect() as con:
            if self.is_pg:
                con.executescript(PG_SCHEMA)
            else:
                con.executescript(SCHEMA)

                # Migrate older databases whose expenses table used "title"
                # instead of the current application column name, "name".
                expense_columns = {r["name"] for r in con.execute("PRAGMA table_info(expenses)")}
                if "name" not in expense_columns and "title" in expense_columns:
                    con.execute("ALTER TABLE expenses RENAME COLUMN title TO name")
                elif "name" not in expense_columns:
                    con.execute("ALTER TABLE expenses ADD COLUMN name TEXT NOT NULL DEFAULT ''")

                columns = {r["name"] for r in con.execute("PRAGMA table_info(tenants)")}
                for column in ("end_date", "id_card"):  # missing in older databases
                    if column not in columns:
                        con.execute(f"ALTER TABLE tenants ADD COLUMN {column} TEXT DEFAULT ''")
                # The original program recorded payments for rent only.
                if "item" not in {r["name"] for r in con.execute("PRAGMA table_info(payments)")}:
                    con.execute("ALTER TABLE payments ADD COLUMN item TEXT NOT NULL DEFAULT 'rent'")
                # It also had no direction for credits: they were money owed to the owner.
                columns = {r["name"] for r in con.execute("PRAGMA table_info(credits)")}
                if "direction" not in columns:
                    con.execute("ALTER TABLE credits ADD COLUMN direction TEXT NOT NULL DEFAULT 'given'")
                if "paid" not in columns:
                    con.execute("ALTER TABLE credits ADD COLUMN paid REAL NOT NULL DEFAULT 0")
            if con.execute("SELECT COUNT(*) FROM units").fetchone()[0] == 0:
                units = [(f"شقة {i}", "شقة") for i in range(1, 14)]
                units += [(f"محل {i}", "محل") for i in range(1, 5)]
                con.executemany("INSERT INTO units(unit_name, unit_type) VALUES (?, ?)", units)

    def units(self):
        with self.connect() as con:
            rows = con.execute("""
                SELECT u.id AS unit_id, u.unit_name, u.unit_type,
                       t.id AS tenant_id, t.name, t.phone, t.rent, t.id_card,
                       t.start_date, t.end_date, t.notes,
                       (SELECT COUNT(*) FROM payments p WHERE p.tenant_id = t.id) AS payment_count,
                       (SELECT COUNT(*) FROM monthly_bills b WHERE b.tenant_id = t.id) AS bill_count
                FROM units u LEFT JOIN tenants t ON t.unit_id = u.id
                ORDER BY u.id
            """).fetchall()
        return [dict(r) for r in rows]

    def save_tenant(self, data, tenant_id=None):
        t = validate_tenant(data)
        with self.connect() as con:
            old = con.execute("SELECT rent FROM tenants WHERE id=?", (tenant_id,)).fetchone()
            if tenant_id is not None and not old:
                raise ApiError(404, "هذا الساكن لم يعد موجوداً. حدّث الصفحة.")
            if not con.execute("SELECT 1 FROM units WHERE id=?", (t["unit_id"],)).fetchone():
                raise ApiError(400, "اختر وحدة من القائمة.", "unit_id")
            try:
                if tenant_id is None:
                    return con.execute("""
                        INSERT INTO tenants(unit_id, name, phone, rent, id_card, start_date, end_date, notes)
                        VALUES (:unit_id, :name, :phone, :rent, :id_card, :start_date, :end_date, :notes)
                    """, t).lastrowid
                con.execute("""
                    UPDATE tenants SET unit_id=:unit_id, name=:name, phone=:phone, rent=:rent,
                        id_card=:id_card, start_date=:start_date, end_date=:end_date, notes=:notes
                    WHERE id=:id
                """, {**t, "id": tenant_id})
                # A corrected rent also applies from this month on, unless that
                # month was given its own different amount.
                con.execute("""
                    UPDATE monthly_bills SET rent=? WHERE tenant_id=? AND period>=? AND rent=?
                """, (t["rent"], tenant_id, date.today().strftime("%Y-%m"), old["rent"]))
                return tenant_id
            except self.integrity_error:
                raise ApiError(409, "هذه الوحدة مشغولة بساكن آخر.", "unit_id")

    def delete_tenant(self, tenant_id):
        with self.connect() as con:
            if con.execute("DELETE FROM tenants WHERE id=?", (tenant_id,)).rowcount == 0:
                raise ApiError(404, "هذا الساكن لم يعد موجوداً. حدّث الصفحة.")

    def bills(self, period):
        """Everyone whose contract covers that month: amounts owed, payments made, older debts.

        Older debts count only months that were actually used on this site (a saved
        bill or payment), so the years before it do not appear as unpaid.
        """
        with self.connect() as con:
            rows = con.execute(f"""
                SELECT t.id AS tenant_id, t.name, u.unit_name, u.unit_type,
                       COALESCE(b.rent, t.rent) AS rent, b.water, b.electricity
                FROM tenants t JOIN units u ON u.id = t.unit_id
                LEFT JOIN monthly_bills b ON b.tenant_id = t.id AND b.period = :period
                WHERE {in_month_sql(":period")}
                ORDER BY u.id
            """, {"period": period}).fetchall()
            bills = {r["tenant_id"]: {**dict(r), "payments": [], "arrears": 0} for r in rows}
            for p in con.execute("""
                SELECT id, tenant_id, amount, payment_date, item FROM payments
                WHERE period=? ORDER BY payment_date, id
            """, (period,)):
                if p["tenant_id"] in bills:
                    bills[p["tenant_id"]]["payments"].append(
                        {"id": p["id"], "amount": p["amount"],
                         "date": p["payment_date"], "item": p["item"]})
            greatest = "GREATEST" if self.is_pg else "MAX"
            for old in con.execute(f"""
                SELECT b.tenant_id, {" + ".join(f"{greatest}(0, {left_sql(f, self.is_pg)})" for f in BILL_FIELDS)} AS remaining
                FROM monthly_bills b JOIN tenants t ON t.id = b.tenant_id
                WHERE b.period < ? AND {in_month_sql("b.period")}
            """, (period,)):
                if old["tenant_id"] in bills and old["remaining"] > 0:
                    bill = bills[old["tenant_id"]]
                    bill["arrears"] = round(bill["arrears"] + old["remaining"], 3)
        for bill in bills.values():
            left = {
                f: round((bill[f] or 0) - sum(p["amount"] for p in bill["payments"] if p["item"] == f), 3)
                for f in BILL_FIELDS
            }
            bill["left"] = left
            bill["due"] = round(sum(bill[f] or 0 for f in BILL_FIELDS), 3)
            bill["paid"] = round(sum(p["amount"] for p in bill["payments"]), 3)
            # Extra paid on one part does not cancel what is owed on another.
            bill["remaining"] = round(sum(max(v, 0) for v in left.values()), 3)
        return list(bills.values())

    def _open_bill(self, con, period, tenant_id):
        """Make sure the month has its own row, which fixes that month's rent."""
        if not con.execute("SELECT 1 FROM tenants WHERE id=?", (tenant_id,)).fetchone():
            raise ApiError(404, "هذا الساكن لم يعد موجوداً. حدّث الصفحة.")
        con.execute("""
            INSERT INTO monthly_bills(tenant_id, period, rent)
            SELECT id, ?, rent FROM tenants WHERE id=?
            ON CONFLICT(tenant_id, period) DO NOTHING
        """, (period, tenant_id))

    def add_payments(self, period, tenant_id, data):
        """Record what was paid today for rent, water and/or electricity: all or nothing."""
        amounts = data.get("amounts") if isinstance(data, dict) else None
        if not isinstance(amounts, dict) or not amounts or not set(amounts) <= set(BILL_FIELDS):
            raise ApiError(400, "اختر ما تم دفعه.")
        amounts = {field: parse_amount(raw, field) for field, raw in amounts.items()}
        for field, amount in amounts.items():
            if amount == 0:
                raise ApiError(400, "أدخل مبلغاً أكبر من صفر.", field)
        paid_on = parse_date(str(data.get("date") or "").strip(), "date")
        if not paid_on:
            raise ApiError(400, "اختر تاريخ الدفع.", "date")
        with self.connect() as con:
            self._open_bill(con, period, tenant_id)  # also takes the write lock before the check
            for field, amount in amounts.items():
                remaining = con.execute(f"""
                    SELECT {left_sql(field, self.is_pg)} FROM monthly_bills b WHERE b.tenant_id=? AND b.period=?
                """, (tenant_id, period)).fetchone()[0]
                if amount > remaining:
                    left = f"{max(remaining, 0):.3f}".rstrip("0").rstrip(".")
                    raise ApiError(400, f"المبلغ أكبر من الباقي ({left} د.ت).", field)
                con.execute("""
                    INSERT INTO payments(tenant_id, period, amount, payment_date, item) VALUES (?, ?, ?, ?, ?)
                """, (tenant_id, period, amount, paid_on, field))

    def delete_payment(self, payment_id):
        with self.connect() as con:
            if con.execute("DELETE FROM payments WHERE id=?", (payment_id,)).rowcount == 0:
                raise ApiError(404, "هذه الدفعة لم تعد موجودة. حدّث الصفحة.")

    def save_bill(self, period, tenant_id, data):
        """Save one amount, so two edits can never overwrite each other's field."""
        if not isinstance(data, dict) or len(data) != 1 or next(iter(data)) not in BILL_FIELDS:
            raise ApiError(400, "بيانات غير صالحة.")
        field, raw = next(iter(data.items()))
        if field != "rent" and str(raw if raw is not None else "").strip() == "":
            value = None
        else:
            value = parse_amount(raw, field)
        with self.connect() as con:
            self._open_bill(con, period, tenant_id)
            con.execute(f"UPDATE monthly_bills SET {field}=? WHERE tenant_id=? AND period=?",
                        (value, tenant_id, period))
        return value

    def report(self, period):
        with self.connect() as con:
            row = con.execute("SELECT body FROM monthly_reports WHERE period=?", (period,)).fetchone()
            credits = {r["direction"]: r["total"] for r in con.execute("""
                SELECT direction, SUM(amount) AS total FROM credits
                WHERE substr(credit_date, 1, 7) = ? GROUP BY direction
            """, (period,))}
            companies = con.execute("SELECT water, electricity FROM company_payments WHERE period=?",
                                    (period,)).fetchone()
            expenses = [dict(r) for r in con.execute("""
                SELECT name, amount, expense_date FROM expenses
                WHERE substr(expense_date, 1, 7) = ? ORDER BY expense_date, id
            """, (period,))]
        companies = dict(companies) if companies else {"water": None, "electricity": None}
        bills = self.bills(period)
        return {"sums": report.render_sums(bills), "table": report.render_table(period, self.units(), bills),
                "summary": report.render_summary(bills, credits.get("given", 0), credits.get("taken", 0),
                                                 **companies, expenses=expenses),
                "companies": companies,
                "text": row["body"] if row else ""}

    def report_months(self):
        """Every month from the first one used until now, newest first, with its totals."""
        now = date.today().strftime("%Y-%m")
        with self.connect() as con:
            texts = {r["period"] for r in con.execute("SELECT period FROM monthly_reports WHERE body <> ''")}
            used = {now} | texts | {r["period"] for r in con.execute(
                """SELECT period FROM monthly_bills UNION SELECT period FROM payments
                   UNION SELECT period FROM company_payments
                   WHERE water IS NOT NULL OR electricity IS NOT NULL
                   UNION SELECT substr(expense_date, 1, 7) FROM expenses""")}
        # Fill the gaps, for five years at most so that one mistyped year cannot add hundreds of months.
        index = int(now[:4]) * 12 + int(now[5:]) - 1
        for i in range(index - 59, index):
            month = f"{i // 12:04d}-{i % 12 + 1:02d}"
            if month > min(used):
                used.add(month)
        months = []
        for period in sorted(used, reverse=True):
            bills = self.bills(period)
            months.append({"period": period, "has_text": period in texts,
                           **{f: round(sum(b[f] for b in bills), 3) for f in ("due", "paid", "remaining")}})
        return months

    def save_companies(self, period, data):
        """What was paid to the water and electricity companies that month. Empty means not typed yet."""
        if not isinstance(data, dict):
            raise ApiError(400, "Données non valides.")
        values = []
        for field in ("water", "electricity"):
            raw = str(data.get(field) if data.get(field) is not None else "").strip()
            try:
                values.append(parse_amount(raw, field) if raw else None)
            except ApiError:
                raise ApiError(400, "Écrivez un montant correct, par exemple 120,5.", field)
        with self.connect() as con:
            con.execute("""
                INSERT INTO company_payments(period, water, electricity) VALUES (?, ?, ?)
                ON CONFLICT(period) DO UPDATE SET water=EXCLUDED.water, electricity=EXCLUDED.electricity
            """, (period, *values))

    def save_report(self, period, data):
        text = data.get("text") if isinstance(data, dict) else None
        if not isinstance(text, str) or len(text) > 20000:
            raise ApiError(400, "Le texte est trop long (20 000 caractères au maximum).", "text")
        with self.connect() as con:
            con.execute("""
                INSERT INTO monthly_reports(period, body) VALUES (?, ?)
                ON CONFLICT(period) DO UPDATE SET body=EXCLUDED.body
            """, (period, text.strip()))

    def records(self, kind):
        table, date_column, _ = RECORDS[kind]
        with self.connect() as con:
            return [dict(r) for r in con.execute(f"SELECT * FROM {table} ORDER BY {date_column} DESC, id DESC")]

    def save_record(self, kind, data, record_id=None):
        table, _, validate = RECORDS[kind]
        values = validate(data)
        with self.connect() as con:
            if record_id is None:
                return con.execute(
                    f"INSERT INTO {table}({', '.join(values)}) VALUES ({', '.join(':' + k for k in values)})", values
                ).lastrowid
            if con.execute(f"UPDATE {table} SET {', '.join(f'{k}=:{k}' for k in values)} WHERE id=:id",
                           {**values, "id": record_id}).rowcount == 0:
                raise ApiError(404, "هذا السجل لم يعد موجوداً. حدّث الصفحة.")
            return record_id

    def delete_record(self, kind, record_id):
        with self.connect() as con:
            if con.execute(f"DELETE FROM {RECORDS[kind][0]} WHERE id=?", (record_id,)).rowcount == 0:
                raise ApiError(404, "هذا السجل لم يعد موجوداً. حدّث الصفحة.")


def parse_amount(raw, field):
    """Dinars. A comma is the decimal separator; spaces may group thousands."""
    try:
        amount = float(re.sub(r"\s", "", str(raw)).replace(",", "."))
    except ValueError:
        amount = math.nan
    if not 0 <= amount < 1e9:  # also refuses nan and infinity
        raise ApiError(400, "أدخل مبلغاً صحيحاً.", field)
    return round(amount, 3)


def parse_date(text, field):
    if not text:
        return ""
    try:
        return datetime.strptime(text, "%Y-%m-%d").date().isoformat()
    except ValueError:
        raise ApiError(400, "التاريخ غير صحيح.", field)


def text_reader(data):
    if not isinstance(data, dict):
        raise ApiError(400, "بيانات غير صالحة.")

    def text(key, limit):
        value = str(data.get(key) or "").strip()
        if len(value) > limit:
            raise ApiError(400, f"النص أطول من {limit} حرفاً.", key)
        return value

    return text


def validate_credit(data):
    text = text_reader(data)
    out = {"direction": text("direction", 10), "person_name": text("person_name", 120), "notes": text("notes", 1000)}
    if out["direction"] not in ("given", "taken"):
        raise ApiError(400, "اختر: أعطيت أو أخذت.", "direction")
    if not out["person_name"]:
        raise ApiError(400, "اكتب اسم الشخص.", "person_name")
    out["amount"] = parse_amount(data.get("amount", ""), "amount")
    if out["amount"] == 0:
        raise ApiError(400, "أدخل مبلغاً أكبر من صفر.", "amount")
    out["paid"] = parse_amount(data.get("paid") or 0, "paid")
    if out["paid"] > out["amount"]:
        raise ApiError(400, "المبلغ المُسدَّد أكبر من مبلغ الكريدي.", "paid")
    out["credit_date"] = parse_date(text("credit_date", 10), "credit_date")
    return out


def validate_expense(data):
    text = text_reader(data)
    out = {"name": text("name", 120)}
    if not out["name"]:
        raise ApiError(400, "اكتب اسم المصروف.", "name")
    out["amount"] = parse_amount(data.get("amount", ""), "amount")
    if out["amount"] == 0:
        raise ApiError(400, "أدخل مبلغاً أكبر من صفر.", "amount")
    out["expense_date"] = parse_date(text("expense_date", 10), "expense_date")
    if not out["expense_date"]:
        raise ApiError(400, "اختر تاريخ المصروف.", "expense_date")
    return out


# Simple lists edited by hand: table, date column, validator.
RECORDS = {
    "credits": ("credits", "credit_date", validate_credit),
    "expenses": ("expenses", "expense_date", validate_expense),
}


def validate_tenant(data):
    text = text_reader(data)
    out = {
        "name": text("name", 120),
        "phone": text("phone", 40),
        "id_card": text("id_card", 40),
        "start_date": text("start_date", 10),
        "end_date": text("end_date", 10),
        "notes": text("notes", 1000),
    }
    if not out["name"]:
        raise ApiError(400, "اكتب اسم الساكن.", "name")

    unit_id = data.get("unit_id")
    if type(unit_id) is not int or not 0 < unit_id < 2**63:
        raise ApiError(400, "اختر وحدة من القائمة.", "unit_id")
    out["unit_id"] = unit_id

    out["rent"] = parse_amount(data.get("rent", ""), "rent")

    for key in ("start_date", "end_date"):
        out[key] = parse_date(out[key], key)
    if out["start_date"] and out["end_date"] and out["end_date"] < out["start_date"]:
        raise ApiError(400, "نهاية العقد يجب أن تكون بعد بدايته.", "end_date")
    return out


class Handler(BaseHTTPRequestHandler):
    db = None
    auth = None
    local_hosts = frozenset()
    public_host = None  # set when the site is reached over HTTPS through a proxy
    timeout = 60  # a silent connection must not hold a thread forever

    def do_GET(self):
        self.dispatch("GET")

    def do_POST(self):
        self.dispatch("POST")

    def do_PUT(self):
        self.dispatch("PUT")

    def do_DELETE(self):
        self.dispatch("DELETE")

    def dispatch(self, method):
        try:
            self.check_origin(method)
            path = self.path.split("?", 1)[0]
            if self.check_login(method, path):
                self.route(method, path)
        except ApiError as e:
            self.send_json(e.status, {"error": e.message, "field": e.field})
        except Exception as e:
            self.log_error("%s: %s", type(e).__name__, e)
            self.send_json(500, {"error": "حدث خطأ في الخادم. لم يتم الحفظ."})

    def check_origin(self, method):
        """Stop other websites open in the browser from reading or changing the data."""
        host = self.headers.get("Host", "").lower()
        # A proxy adds these headers, so an outside visitor cannot pass for this PC.
        forwarded = any(self.headers.get(h) for h in ("X-Forwarded-For", "X-Forwarded-Host", "Forwarded"))
        self.is_local = host in self.local_hosts and not forwarded
        if not self.is_local and (self.public_host is None or host != self.public_host):
            raise ApiError(403, "طلب مرفوض.")
        origin = self.headers.get("Origin")
        expected = f"http://{host}" if self.is_local else f"https://{host}"
        if method != "GET" and origin is not None and origin.lower() != expected:
            raise ApiError(403, "طلب مرفوض.")

    def token(self):
        try:
            cookie = SimpleCookie(self.headers.get("Cookie", "")).get(COOKIE)
        except CookieError:
            return None
        return cookie and cookie.value

    def check_login(self, method, path):
        """True if the request may go on. Otherwise the answer has been sent."""
        if not self.auth.has_password():
            if self.is_local or os.environ.get("VERCEL"):
                return True
            raise ApiError(403, "أنشئ الحساب أولاً من الحاسوب، في صفحة الإعدادات.")
        if method == "GET" and path in PUBLIC_PATHS or method == "POST" and path == "/api/login":
            return True
        if self.auth.valid_session(self.token()):
            return True
        if path.startswith("/api/"):
            raise ApiError(401, "سجّل الدخول من جديد.")
        self.send_response(303)
        self.send_header("Location", "/login")
        self.send_header("Content-Length", "0")
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        return False

    def check_password(self, username, password, message):
        try:
            # Not 401: the pages answer that one by opening the login page.
            if not isinstance(username, str) or not isinstance(password, str) or not self.auth.check(username, password):
                raise ApiError(403, message, "password")
        except TooManyAttempts:
            raise ApiError(429, "محاولات كثيرة. انتظر ربع ساعة ثم حاول من جديد.", "password")

    def session_cookie(self, token, seconds=SESSION_SECONDS):
        secure = "" if self.is_local else "; Secure"
        return f"{COOKIE}={token}; Path=/; Max-Age={seconds}; HttpOnly; SameSite=Lax{secure}"

    def account(self, method, path):
        if method == "GET" and path == "/api/account":
            return self.send_json(200, {"has_password": self.auth.has_password(), "username": self.auth.username()})
        if method == "POST" and path == "/api/logout":
            self.auth.close_session(self.token())
            return self.send_json(200, {"ok": True}, self.session_cookie("", 0))
        if method == "POST" and path in ("/api/login", "/api/password"):
            data = self.read_json()
            if not isinstance(data, dict):
                raise ApiError(400, "بيانات غير صالحة.")
            if path == "/api/login":
                self.check_password(data.get("username"), data.get("password"), "اسم المستخدم أو كلمة السر غير صحيحة.")
            elif self.auth.has_password():
                self.check_password(self.auth.username(), data.get("password"), "كلمة السر الحالية غير صحيحة.")
            if path == "/api/password":
                username = text_reader(data)("username", 60)
                if len(username) < 3:
                    raise ApiError(400, "اختر اسم مستخدم من 3 أحرف على الأقل.", "username")
                new = data.get("new_password")
                if not isinstance(new, str) or not 8 <= len(new) <= 200:
                    raise ApiError(400, "اختر كلمة سر من 8 أحرف على الأقل.", "new_password")
                self.auth.set_account(username, new)
            return self.send_json(200, {"ok": True}, self.session_cookie(self.auth.open_session()))
        raise ApiError(404, "الصفحة غير موجودة.")

    def route(self, method, path):
        if method == "GET" and path in STATIC_FILES:
            name, content_type = STATIC_FILES[path]
            cache = "no-store" if (content_type.startswith("text/html") or path == "/sw.js") else "public, max-age=3600"
            return self.send_body(200, content_type, (STATIC_DIR / name).read_bytes(), cache=cache)
        if method == "GET" and re.fullmatch(f"/reports/{PERIOD}", path):
            return self.send_body(200, "text/html; charset=utf-8", (STATIC_DIR / "report.html").read_bytes())
        match = re.fullmatch(f"/reports/({PERIOD})/print", path)
        if match and method == "GET":
            data = self.db.report(match[1])
            page = report.render_print_page(match[1], data["sums"], data["table"], data["summary"], data["text"])
            return self.send_body(200, "text/html; charset=utf-8", page.encode("utf-8"),
                                  csp="default-src 'self'; style-src 'unsafe-inline'; frame-ancestors 'self'")
        if path in ("/api/account", "/api/login", "/api/logout", "/api/password"):
            return self.account(method, path)
        if method == "GET" and path == "/api/reports":
            return self.send_json(200, self.db.report_months())
        if method == "GET" and path == "/api/units":
            return self.send_json(200, self.db.units())
        if method == "POST" and path == "/api/tenants":
            return self.send_json(201, {"id": self.db.save_tenant(self.read_json())})
        match = re.fullmatch(r"/api/tenants/([0-9]{1,18})", path)
        if match and method == "PUT":
            return self.send_json(200, {"id": self.db.save_tenant(self.read_json(), int(match[1]))})
        if match and method == "DELETE":
            self.db.delete_tenant(int(match[1]))
            return self.send_json(200, {"ok": True})
        match = re.fullmatch(f"/api/bills/({PERIOD})", path)
        if match and method == "GET":
            return self.send_json(200, self.db.bills(match[1]))
        match = re.fullmatch(f"/api/bills/({PERIOD})/([0-9]{{1,18}})", path)
        if match and method == "PUT":
            value = self.db.save_bill(match[1], int(match[2]), self.read_json())
            return self.send_json(200, {"value": value})
        match = re.fullmatch(f"/api/payments/({PERIOD})/([0-9]{{1,18}})", path)
        if match and method == "POST":
            self.db.add_payments(match[1], int(match[2]), self.read_json())
            return self.send_json(201, {"ok": True})
        match = re.fullmatch(r"/api/payments/([0-9]{1,18})", path)
        if match and method == "DELETE":
            self.db.delete_payment(int(match[1]))
            return self.send_json(200, {"ok": True})
        match = re.fullmatch(f"/api/report/({PERIOD})(/pdf)?", path)
        if match and method == "GET":
            data = self.db.report(match[1])
            if not match[2]:
                return self.send_json(200, data)
            if not report.find_browser():
                raise ApiError(501, "Impression depuis cet appareil.")  # the page opens /print instead
            try:
                pdf = report.make_pdf(report.render_document(match[1], data["sums"], data["table"], data["summary"], data["text"]))
            except report.PdfError as e:
                raise ApiError(500, str(e))
            return self.send_body(200, "application/pdf", pdf)
        if match and method == "PUT" and not match[2]:
            self.db.save_report(match[1], self.read_json())
            return self.send_json(200, {"ok": True})
        match = re.fullmatch(f"/api/report/({PERIOD})/companies", path)
        if match and method == "PUT":
            self.db.save_companies(match[1], self.read_json())
            return self.send_json(200, {"summary": self.db.report(match[1])["summary"]})
        match = re.fullmatch(r"/api/(credits|expenses)(?:/([0-9]{1,18}))?", path)
        if match:
            kind, record_id = match[1], match[2] and int(match[2])
            if method == "GET" and record_id is None:
                return self.send_json(200, self.db.records(kind))
            if method == "POST" and record_id is None:
                return self.send_json(201, {"id": self.db.save_record(kind, self.read_json())})
            if method == "PUT" and record_id is not None:
                return self.send_json(200, {"id": self.db.save_record(kind, self.read_json(), record_id)})
            if method == "DELETE" and record_id is not None:
                self.db.delete_record(kind, record_id)
                return self.send_json(200, {"ok": True})
        raise ApiError(404, "الصفحة غير موجودة.")

    def read_json(self):
        try:
            length = int(self.headers.get("Content-Length", 0))
        except ValueError:
            length = -1
        if not 0 < length <= MAX_BODY:
            self.close_connection = True
            raise ApiError(400, "بيانات غير صالحة.")
        try:
            return json.loads(self.rfile.read(length))
        except ValueError:
            raise ApiError(400, "بيانات غير صالحة.")

    def send_json(self, status, payload, cookie=None):
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_body(status, "application/json; charset=utf-8", body, cookie)

    def send_body(self, status, content_type, body, cookie=None,
                  csp="default-src 'self'; img-src 'self' data:; frame-ancestors 'self'",
                  cache="no-store"):
        self.send_response(status)
        if cookie:
            self.send_header("Set-Cookie", cookie)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", cache)
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Content-Security-Policy", csp)
        self.end_headers()
        self.wfile.write(body)


class Server(ThreadingHTTPServer):
    # On Windows, address reuse would let two copies share one port silently.
    allow_reuse_address = False


def make_server(db_path=DEFAULT_DB, port=8000, public_host=None):
    server = Server(("127.0.0.1", port), None)
    port = server.server_address[1]
    db = Database(db_path)
    server.RequestHandlerClass = type("BoundHandler", (Handler,), {
        "db": db,
        "auth": Auth(db),
        "local_hosts": frozenset({f"localhost:{port}", f"127.0.0.1:{port}"}),
        "public_host": public_host.lower() if public_host else None,
    })
    return server


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--db", default=DEFAULT_DB)
    parser.add_argument("--port", type=int, default=8000)
    parser.add_argument("--public-host", help="HTTPS address given by the proxy, for example home.example.ts.net")
    parser.add_argument("--remove-password", action="store_true", help="for a forgotten password")
    args = parser.parse_args()
    if args.remove_password:
        Auth(Database(args.db)).remove_password()
        print("Password removed.")
        return
    server = make_server(args.db, args.port, args.public_host)
    print(f"http://localhost:{args.port}", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
