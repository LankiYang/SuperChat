#!/usr/bin/env python3
"""Read-only external checks for a SuperChat 0.4.1-r2 HTTPS endpoint."""

import argparse
import hashlib
import http.client
import json
import ssl
import sys
from urllib.parse import urlsplit

WEB_SHA256 = "9aeb664274566ac51ad03edf5113b25c8582b810a6bfb184cfbfd32c6ac98cfc"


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
            if path == "/app.js":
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
    get("/")
    if get("/app.js") != WEB_SHA256:
        raise ValueError("The served application is not the expected r2 web build")
    for path in ("/api/state", "/api/source"):
        get(path, 401)
    get("/live", 401, base)
    get("/ready", 403, "https://untrusted.invalid")
    print("PASS HTTPS, database readiness, r2 assets, anonymous access and origin checks")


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
