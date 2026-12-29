#!/usr/bin/env python3
"""Verify and unpack a specific tested SuperChat release without touching a running installation."""

import argparse
import hashlib
import re
import shutil
import tarfile
from pathlib import Path

MANIFEST = "d715432132f5ddf29c263a1637b2e9d8fe2261470c62b2ca2f99958e1ded554e"
FILE_COUNT = 536
REQUIRED = {
    "app/dist/main.js",
    "app/dist/libpg-query.js",
    "app/dist/libpg-query.wasm",
    "app/dist/libpg-query.LICENSE",
    "app/migrations/meta/_journal.json",
    "app/migrations/0558_superchat_document_access.sql",
    "web/index.html",
    "web/app.js",
    "web/app.css",
    "web/leaf.svg",
    "web/superchat.svg",
    "SuperChat-source.zip",
    "superchat-agent.mjs",
    "LICENSE",
    "SUPERCHAT.md",
}


def ensure(condition, reason):
    if not condition:
        raise ValueError(reason)


def verify(archive, target=None):
    if target is not None:
        ensure(target.parent.is_dir(), "Parent release directory does not exist")
        ensure(
            not target.exists() and not target.is_symlink(),
            "Choose an unused release path",
        )
    with tarfile.open(archive, "r:gz") as tar:
        members = tar.getmembers()
        entries = {m.name: m for m in members}
        ensure(
            len(entries) == len(members) == FILE_COUNT + 1 and "SHA256SUMS" in entries,
            "Unexpected release inventory",
        )
        ensure(
            all(m.isfile() and 0 <= m.size < 100_000_000 for m in members),
            "Unexpected member type or size",
        )
        ensure(sum(m.size for m in members) < 140_000_000, "Unexpected unpacked size")
        raw = tar.extractfile("SHA256SUMS").read()
        ensure(
            hashlib.sha256(raw).hexdigest() == MANIFEST, "Unexpected release manifest"
        )
        files = {}
        for line in raw.decode("utf-8").splitlines():
            digest, name = line.split("  ", 1)
            ensure(
                re.fullmatch(r"[a-f0-9]{64}", digest)
                and name not in files
                and name != "SHA256SUMS"
                and re.fullmatch(r"[A-Za-z0-9_.-]+(?:/[A-Za-z0-9_.-]+)*", name)
                and all(i not in (".", "..") for i in name.split("/")),
                "Invalid manifest entry",
            )
            files[name] = digest
        ensure(
            REQUIRED.issubset(files) and set(files) | {"SHA256SUMS"} == set(entries),
            "Missing or extra files",
        )
        for name, digest in files.items():
            h = hashlib.sha256()
            with tar.extractfile(name) as source:
                for piece in iter(lambda: source.read(1024 * 512), b""):
                    h.update(piece)
            ensure(digest == h.hexdigest(), "Checksum failed: " + name)
        if target is not None:
            target.mkdir(mode=0o755)
            for name in [*files, "SHA256SUMS"]:
                f = target / name
                f.parent.mkdir(parents=True, exist_ok=True)
                with tar.extractfile(name) as source, f.open("xb") as dest:
                    shutil.copyfileobj(source, dest)
                f.chmod(0o644)
    print(f"PASS {FILE_COUNT} files match the tested SuperChat release")


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("archive", type=Path)
    cli.add_argument(
        "--extract", type=Path, help="Only into a new directory in a trusted parent"
    )
    opts = cli.parse_args()
    verify(opts.archive, opts.extract)
