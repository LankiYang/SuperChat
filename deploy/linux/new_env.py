#!/usr/bin/env python3
"""Create a new systemd environment file for a fresh SuperChat installation. Never rotate an existing installation."""

import argparse
import getpass
import os
import re
import secrets
import sys
from pathlib import Path
from urllib.parse import quote


def configure(domain, port, pg_port, password):
    domain = domain.lower().encode("idna").decode("ascii")
    label = r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?"
    if len(domain) > 253 or not re.fullmatch(rf"(?:{label}\.)+[a-z][a-z0-9-]+", domain):
        raise ValueError("Use only the DNS hostname for the new HTTPS site")
    if not (1024 <= port <= 65535 and 1 <= pg_port <= 65535 and port != pg_port):
        raise ValueError("Invalid port selection")
    if len(password) < 16 or any(x in password for x in "\r\n\0"):
        raise ValueError(
            "Use a dedicated database password with at least 16 characters"
        )
    values = {
        "NODE_ENV": "production",
        "HOST": "127.0.0.1",
        "PORT": str(port),
        "PUBLIC_URL": "https://" + domain,
        "ALLOW_SIGNUP": "false",
        "TELEMETRY": "off",
        "DATABASE_POOL_MAX": "10",
        "DATABASE_URL": f"postgres://superchat:{quote(password, safe='')}@127.0.0.1:{pg_port}/superchat",
        "AGENTES_SECRET": secrets.token_urlsafe(48),
        "LOG_LEVEL": "warn",
    }
    return "".join(name + "=" + value + "\n" for name, value in values.items())


def write_new(path, values):
    with os.fdopen(
        os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "wb"
    ) as stream:
        stream.write(values.encode("utf-8"))
        stream.flush()
        os.fsync(stream.fileno())


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument(
        "--domain", required=True, help="Hostname without scheme, path or port"
    )
    cli.add_argument("--port", type=int, default=3206)
    cli.add_argument("--pg-port", type=int, default=5432)
    cli.add_argument("--out", type=Path, default=Path("/etc/superchat/runtime.env"))
    args = cli.parse_args()
    if not sys.stdin.isatty():
        cli.error("This command requires an interactive terminal")
    if args.out.exists() or args.out.is_symlink():
        cli.error(
            "Environment already exists. Keep the current database and master secret"
        )
    db_password = getpass.getpass(
        "Existing local database role password for superchat: "
    )
    if db_password != getpass.getpass("Repeat the database password: "):
        cli.error("Passwords do not match")
    write_new(args.out, configure(args.domain, args.port, args.pg_port, db_password))
    print(
        "New configuration written. Keep this file private and back it up separately."
    )
