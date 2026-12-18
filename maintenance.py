import asyncio
import logging
import os
import sqlite3
import subprocess
from contextlib import contextmanager
from datetime import datetime, timedelta
from pathlib import Path

from yoyo import get_backend, read_migrations

DATABASE = Path("data/budget.sqlite3").resolve()
ARCHIVE = Path("backups")


@contextmanager
def database():
    db = sqlite3.connect(DATABASE, timeout=15)
    db.row_factory = sqlite3.Row
    db.execute("PRAGMA foreign_keys=ON")
    try:
        with db:
            yield db
    finally:
        db.close()


def initialize():
    os.umask(0o077)
    owner = os.environ["INITIAL_LOGIN"].strip().lower()
    if not owner or owner == "replace-with-your-tailnet-login":
        raise RuntimeError("Set INITIAL_LOGIN before starting")
    backend = get_backend("sqlite:///" + DATABASE.as_posix())
    with backend.lock():
        backend.apply_migrations(backend.to_apply(read_migrations("migrations")))
    with database() as db:
        if not db.execute("SELECT 1 FROM members LIMIT 1").fetchone():
            db.execute("INSERT INTO members VALUES(?,?,?,?)", (owner, owner, owner, owner))


def nightly_backup():
    now = datetime.now()
    if now.hour < 2:
        return
    target = ARCHIVE / f"budget-{now:%Y-%m-%d}.sqlite3"
    if not target.exists():
        partial = target.with_suffix(".partial")
        subprocess.run(["sqlite3", str(DATABASE), ".timeout 15000", f".backup {partial}"], check=True)
        with sqlite3.connect(partial) as snapshot:
            if snapshot.execute("PRAGMA integrity_check").fetchone()[0] != "ok":
                raise RuntimeError("Backup integrity check failed")
        partial.replace(target)
    for path in ARCHIVE.glob("budget-????-??-??.sqlite3"):
        if path.name[7:17] <= (now - timedelta(days=30)).date().isoformat():
            path.unlink()


async def backup_loop():
    while True:
        try:
            await asyncio.to_thread(nightly_backup)
        except Exception:
            logging.exception("Nightly backup failed. Retrying in one minute.")
        await asyncio.sleep(60)
