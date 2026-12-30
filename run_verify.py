#!/usr/bin/env python3
"""Run the shared chassis verify (_chassis-verify.py) unchanged, with
only the HTTP transport swapped: this VM's urllib truncates response
bodies from workers.dev hosts (http.client.IncompleteRead, observed
repeatedly on 2026-12-28 even on 7 KB bodies, while curl and python
requests read the same responses fully). The shim implements
urllib.request.urlopen on top of requests; every check, assertion
and exit code is the chassis script's own.

Usage: python3 run_verify.py <base_url> <calls.json>
"""
import io
import sys
import urllib.error
import urllib.request

import requests


class _Resp:
    def __init__(self, status, body):
        self.status = status
        self._body = body

    def read(self):
        return self._body

    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False


def _urlopen(req, data=None, timeout=60, **kw):
    url = req.full_url if hasattr(req, "full_url") else str(req)
    method = req.get_method() if hasattr(req, "get_method") else "GET"
    headers = dict(req.header_items()) if hasattr(req, "header_items") else {}
    body = data if data is not None else (req.data if hasattr(req, "data") else None)
    r = requests.request(method, url, data=body, headers=headers, timeout=timeout)
    if r.status_code >= 400:
        raise urllib.error.HTTPError(url, r.status_code, r.reason, None, io.BytesIO(r.content))
    return _Resp(r.status_code, r.content)


urllib.request.urlopen = _urlopen

sys.argv = ["_chassis-verify.py"] + sys.argv[1:]
import os
verify_path = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "_chassis-verify.py")
with open(verify_path) as f:
    code = f.read()
try:
    exec(compile(code, verify_path, "exec"), {"__name__": "__main__", "__file__": verify_path})
except SystemExit as e:
    sys.exit(e.code)
