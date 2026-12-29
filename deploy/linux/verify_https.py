#!/usr/bin/env python3
"""Read-only external checks for a SuperChat 0.4.2 HTTPS endpoint."""

import argparse
import hashlib
import http.client
import json
import ssl
import sys
from urllib.parse import urlsplit

WEB_SHA256 = {
    "/": "fe3bfbe4b03f340a1f2ae9c8c8ff9cf86a8f92ec8078987e3695edf94b7c667a",
    "/app.js": "4316441764e0f45784c276100a199eaa7f19d999551db01a558d965e3952108b",
    "/app.css": "f9ef2cf16c40c033fdba8a45cb6691cbb6722afb423079f3604670f4407714eb",
    "/leaf.svg": "8ecf4c76d6a4b43a868f0910c1f5acb38110299d913b8fb7d7cda2f66d90e436",
}


def verify(origin, cafile=None):
    url = urlsplit(origin)
    if (
        url.scheme != "https"
        or not url.hostname
        or url.username is not None
        or url.password is not None
        or url.path not in ("", "/")
        or url.query
        or url.fragment
        or url.port == 0
    ):
        raise ValueError("Expected https://hostname[:port] without a path or credentials")
    ctx = ssl.create_default_context(cafile=cafile)
    base = "https://" + url.netloc

    def get(path, expected=200, source=None):
        conn = http.client.HTTPSConnection(url.hostname, url.port, timeout=15, context=ctx)
        try:
            headers = {"Origin": source} if source else {}
            conn.request("GET", path, headers=headers)
            response = conn.getresponse()
            if response.status != expected:
                raise ValueError(f"{path} returned {response.status}, expected {expected}")
            if expected != 200:
                return None
            if path in WEB_SHA256:
                digest = hashlib.sha256()
                while chunk := response.read(65536):
                    digest.update(chunk)
                return digest.hexdigest()
            if path in ("/health", "/ready"):
                data = json.loads(response.read(4096))
                if not isinstance(data, dict) or data.get("ok") is not True:
                    raise ValueError(f"{path} is not ready")
                return data
            return None
        finally:
            conn.close()

    if get("/health").get("service") != "SuperChat":
        raise ValueError("Wrong application")
    get("/ready")
    for path, expected in WEB_SHA256.items():
        if get(path) != expected:
            raise ValueError(f"{path} does not match SuperChat 0.4.2")
    for path in ("/api/state", "/api/source"):
        get(path, 401)
    get("/live", 401, base)
    get("/ready", 403, "https://untrusted.invalid")
    print("PASS HTTPS, database readiness, 0.4.2 assets, anonymous access and origin checks")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("origin", help="https://chat.example.com")
    parser.add_argument("--ca", help="Optional trusted private CA in PEM format")
    args = parser.parse_args()
    try:
        verify(args.origin, args.ca)
    except (ValueError, OSError, http.client.HTTPException) as error:
        print(f"FAIL {error}", file=sys.stderr)
        sys.exit(1)
