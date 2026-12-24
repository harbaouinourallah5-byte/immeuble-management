# -*- coding: utf-8 -*-
"""One account for the whole site. Only its scrypt hash and hashes of the sessions are stored."""

import hashlib
import hmac
import secrets
import threading
import time

SESSION_SECONDS = 60 * 24 * 3600
MAX_FAILURES = 10
FAILURE_WINDOW = 15 * 60


def hash_password(password, salt):
    return hashlib.scrypt(password.encode("utf-8"), salt=salt, n=2**15, r=8, p=1, maxmem=2**26)


def hash_token(token):
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


class TooManyAttempts(Exception):
    pass


class Auth:
    def __init__(self, db):
        self.db = db
        self._lock = threading.Lock()  # one password check at a time: they are slow on purpose
        self._failures = []

    def _stored(self, key="password"):
        with self.db.connect() as con:
            row = con.execute("SELECT value FROM settings WHERE key=?", (key,)).fetchone()
        return row["value"] if row else None

    def has_password(self):
        return self._stored() is not None

    def username(self):
        return self._stored("username") or ""

    def check(self, username, password):
        """The limit is for everyone together: a caller's address could be faked behind a proxy."""
        with self._lock:
            now = time.monotonic()
            self._failures = [t for t in self._failures if now - t < FAILURE_WINDOW]
            if len(self._failures) >= MAX_FAILURES:
                raise TooManyAttempts
            stored = self._stored()
            if stored is None:
                return False
            salt, expected = (bytes.fromhex(part) for part in stored.split(":"))
            same_name = hmac.compare_digest(username.strip().casefold().encode("utf-8"),
                                            self.username().casefold().encode("utf-8"))
            if hmac.compare_digest(hash_password(password, salt), expected) and same_name:
                self._failures.clear()
                return True
            self._failures.append(now)
            return False

    def set_account(self, username, password):
        """Also signs out every device."""
        salt = secrets.token_bytes(16)
        value = f"{salt.hex()}:{hash_password(password, salt).hex()}"
        with self.db.connect() as con:
            con.executemany(
                "INSERT INTO settings(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value",
                [("username", username), ("password", value)],
            )
            con.execute("DELETE FROM sessions")

    def remove_password(self):
        with self.db.connect() as con:
            con.execute("DELETE FROM settings WHERE key IN ('username', 'password')")
            con.execute("DELETE FROM sessions")

    def open_session(self):
        token = secrets.token_urlsafe(32)
        with self.db.connect() as con:
            con.execute("DELETE FROM sessions WHERE expires < ?", (time.time(),))
            con.execute("INSERT INTO sessions(token_hash, expires) VALUES (?, ?)",
                        (hash_token(token), time.time() + SESSION_SECONDS))
        return token

    def valid_session(self, token):
        if not token:
            return False
        with self.db.connect() as con:
            return con.execute("SELECT 1 FROM sessions WHERE token_hash=? AND expires >= ?",
                               (hash_token(token), time.time())).fetchone() is not None

    def close_session(self, token):
        with self.db.connect() as con:
            con.execute("DELETE FROM sessions WHERE token_hash=?", (hash_token(token or ""),))
