#!/usr/bin/env python3
"""Read-only external checks for a SuperChat 0.5.0 HTTPS endpoint."""

import argparse
import hashlib
import http.client
import json
import ssl
import sys
from urllib.parse import urlsplit

WEB_SHA256 = {
    "/": "fe3bfbe4b03f340a1f2ae9c8c8ff9cf86a8f92ec8078987e3695edf94b7c667a",
    "/app.js": "69dd8fd3d842bb9e13690726d236b88b4f0d47c1d9fc1f1398bdf438d11dcd70",
    "/app.css": "14573ba64707ae769eb7e9153ae266a5199dcf8848c6ab60308487118e0515fe",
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
            if path.endswith("/agent.md"):
                if response.getheader("Content-Type", "").split(";")[0] != "text/markdown":
                    raise ValueError("Missing Markdown API guide")
                return response.read(32768).decode("utf-8")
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
            raise ValueError(f"{path} does not match SuperChat 0.5.0")
    document_id = "00000000-0000-4000-8000-000000000000"
    endpoint = "/api/v1/documents/" + document_id
    guide = get("/d/" + document_id + "/agent.md")
    if base + endpoint not in guide or "SUPERCHAT_API_KEY" not in guide:
        raise ValueError("Invalid document API address or guide")
    get("/s/invalid", 404)
    for path in ("/api/state", "/api/source", "/api/account/document-keys", endpoint):
        get(path, 401)
    get("/live", 401, base)
    get("/ready", 403, "https://untrusted.invalid")
    print("PASS HTTPS, database readiness, 0.5.0 assets, document guide, anonymous access and origin checks")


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
