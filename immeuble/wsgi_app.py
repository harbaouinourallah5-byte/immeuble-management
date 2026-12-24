# -*- coding: utf-8 -*-
"""Runs the same site on PythonAnywhere, which calls `application` for every request."""

import io
import os
import sys
import time
from http import HTTPStatus
from http.client import HTTPMessage
from pathlib import Path

from auth import Auth
from server import DEFAULT_DB, Database, Handler

os.environ["TZ"] = "Africa/Tunis"  # "today" and the current month follow Tunisia, not the server
if hasattr(time, "tzset"):
    time.tzset()


class WsgiHandler(Handler):
    """Handler without a socket: reads the WSGI environ and keeps its answer in memory."""

    def __init__(self, environ):
        self.headers = HTTPMessage()
        for key, value in environ.items():
            if key.startswith("HTTP_"):
                self.headers[key[5:].replace("_", "-")] = value
        self.headers["Content-Length"] = environ.get("CONTENT_LENGTH") or "0"
        self.path = environ.get("PATH_INFO") or "/"
        self.rfile = environ["wsgi.input"]
        self.wfile = io.BytesIO()
        self.status = 500
        self.answer = []

    def send_response(self, code, message=None):
        self.status = code

    def send_header(self, keyword, value):
        self.answer.append((keyword, value))

    def end_headers(self):
        pass

    def log_error(self, format, *args):
        print(format % args, file=sys.stderr)


def make_application(db_path, hosts):
    db = Database(db_path)
    auth = Auth(db)  # one object, so that it can count wrong passwords
    hosts = {h.lower() for h in hosts}

    def application(environ, start_response):
        host = environ.get("HTTP_HOST", "").lower()
        handler = WsgiHandler(environ)
        handler.db, handler.auth = db, auth
        handler.public_host = host if host in hosts else None
        method = environ["REQUEST_METHOD"]
        if method in ("GET", "POST", "PUT", "DELETE"):
            handler.dispatch(method)
        else:
            handler.send_json(405, {"error": "Method not allowed"})
        start_response(f"{handler.status} {HTTPStatus(handler.status).phrase}", handler.answer)
        return [handler.wfile.getvalue()]

    return application


# The folder is /home/<username>/immeuble, and the address is made from the same username.
_parts = Path(__file__).resolve().parts
if len(_parts) > 3 and _parts[1] == "home":
    application = make_application(
        DEFAULT_DB, {f"{_parts[2]}.pythonanywhere.com", f"{_parts[2]}.eu.pythonanywhere.com"})
