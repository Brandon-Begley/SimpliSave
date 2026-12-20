import asyncio
import logging
from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, Request
from pydantic import BaseModel, Field, StringConstraints

import banking
from maintenance import database

router = APIRouter(prefix="/api/banks")
Label = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=100)]


class Exchange(BaseModel):
    public_token: Annotated[str, Field(min_length=1, max_length=512)]
    label: Label


class Decision(BaseModel):
    id: UUID
    revision: int
    action: Literal["add", "skip"]
    category: Label | None = None


@router.post("/link")
def link(request: Request, item: UUID | None = None):
    with database() as db:
        return banking.link(db, request.state.actor, str(item) if item else None)


@router.post("/exchange")
def exchange(body: Exchange, request: Request):
    with database() as db:
        return banking.connect(db, request.state.actor, body.public_token, body.label)


@router.post("/review")
def review(body: Annotated[list[Decision], Field(min_length=1, max_length=500)], request: Request):
    with database() as db:
        banking.review(db, request.state.actor, body)
    return {"ok": True}


def sync_item(actor, key):
    with database() as db:
        result = banking.sync(db, actor, key)
    if result["status"] in ("ready", "waiting"):
        try:
            with database() as db:
                banking.update_balances(db, actor, key)
        except banking.BankError:
            logging.warning("Could not refresh cached account balances.")
    return result


@router.post("/{key}/sync")
def sync(key: UUID, request: Request):
    return sync_item(request.state.actor, str(key))


@router.delete("/{key}")
def disconnect(key: UUID, request: Request):
    with database() as db:
        return banking.disconnect(db, request.state.actor, str(key))


def poll():
    if not banking.configured():
        return
    with database() as db:
        items = db.execute("""SELECT id,owner FROM bank_items WHERE environment=?
                            AND status!='reconnect' AND (status='waiting' OR synced IS NULL
                            OR synced <= datetime('now','-6 hours'))""", (banking.environment(),)).fetchall()
    for item in items:
        try:
            sync_item(item["owner"], item["id"])
        except Exception:
            logging.warning("Bank sync failed. Will retry on the next poll.")


async def bank_loop():
    while True:
        try:
            await asyncio.to_thread(poll)
        except Exception:
            logging.warning("Unable to check bank connections.")
        await asyncio.sleep(300)
