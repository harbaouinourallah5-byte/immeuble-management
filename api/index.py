# -*- coding: utf-8 -*-
"""Vercel Python WSGI entrypoint."""

import sys
from pathlib import Path
from urllib.parse import parse_qs, urlencode

APP_DIR = Path(__file__).resolve().parent.parent / "immeuble"
if str(APP_DIR) not in sys.path:
    sys.path.insert(0, str(APP_DIR))

from wsgi_app import make_application  # noqa: E402

_base_app = make_application()


def app(environ, start_response):
    qs = environ.get("QUERY_STRING", "")
    if qs:
        params = parse_qs(qs, keep_blank_values=True)
        if "__path" in params:
            raw_path = params.pop("__path")[0]
            environ["PATH_INFO"] = raw_path if raw_path.startswith("/") else "/" + raw_path
            environ["QUERY_STRING"] = urlencode(params, doseq=True)
    return _base_app(environ, start_response)


application = app
