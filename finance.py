"""Shared household planning data. Plaid balances stay outside this document."""
import json
from datetime import date
from typing import Annotated, Literal
from uuid import UUID

from pydantic import BaseModel, Field, StringConstraints

Label = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=100)]
Month = Annotated[str, Field(pattern=r"^[0-9]{4}-(0[1-9]|1[0-2])$")]
Amount = Annotated[int, Field(strict=True, ge=0, le=99999999999)]


class Position(BaseModel):
    id: UUID
    name: Label
    kind: Literal["Asset", "Debt"]
    cents: Amount
    apr: Annotated[int, Field(ge=0, le=100000)] = 0
    minimum: Amount = 0


class Snapshot(BaseModel):
    day: date
    assets: int = Field(ge=0, le=99999999999000)
    debts: int = Field(ge=0, le=99999999999000)


class PlanSettings(BaseModel):
    positions: list[Position] = Field(default_factory=list, max_length=500)
    snapshots: list[Snapshot] = Field(default_factory=list, max_length=5000)
    rollover: dict[Label, Month] = Field(default_factory=dict)
    assigned: dict[UUID, Label] = Field(default_factory=dict)
    split_modes: dict[Month, Literal["income", "equal"]] = Field(default_factory=dict)
    payday_owners: dict[UUID, Label] = Field(default_factory=dict)
    ignored: list[Label] = Field(default_factory=list)
    extra: Amount = 0
    include_cash: bool = False


class Change(BaseModel):
    revision: int = Field(ge=0)
    settings: PlanSettings


def load(db):
    row = db.execute("SELECT revision, settings FROM finance_settings").fetchone()
    return dict(revision=row[0], settings=json.loads(row[1])) if row else dict(
        revision=0, settings=PlanSettings().model_dump(mode="json"))


def save(db, change):
    if load(db)["revision"] != change.revision:
        return False
    db.execute("INSERT OR REPLACE INTO finance_settings VALUES(1,?,?)",
               (change.revision + 1, change.settings.model_dump_json()))
    return True


def assign(db, entry_id, kind, owner, revision=None):
    """Change financial attribution without changing the authenticated author."""
    if owner is None:
        return
    if owner == "shared":
        if kind != "expense":
            raise ValueError("Choose a household member for income.")
    elif not db.execute("SELECT 1 FROM members WHERE login=?", (owner,)).fetchone():
        raise ValueError("Choose a current household member.")
    plan = load(db)
    current = plan["settings"]["assigned"].get(str(entry_id))
    if current == owner:
        return
    if revision is not None and plan["revision"] != revision:
        raise ValueError("Household assignments changed. Refresh before saving.")
    plan["settings"]["assigned"][str(entry_id)] = owner
    save(db, Change.model_validate(plan))


def record_payday_owner(db, schedule, entry_id):
    plan = load(db)["settings"]
    owner = plan.get("payday_owners", {}).get(schedule["id"], schedule["created_by"])
    if not db.execute("SELECT 1 FROM members WHERE login=?", (owner,)).fetchone():
        owner = schedule["created_by"]
    assign(db, entry_id, "income", owner)


def context(db, month, today):
    plan = load(db)
    recent = [dict(row) for row in db.execute("""
        SELECT id, day, kind, description, category, cents, created_by FROM entries
        WHERE day BETWEEN date(?, '-13 months') AND ? ORDER BY day DESC, rowid DESC
    """, (today, today))]
    # An older category can carry money through a month without a new limit.
    history = [dict(row) for row in db.execute("""
        SELECT month,category,SUM(budget) AS budget,SUM(spent) AS spent FROM (
          SELECT month,category,cents AS budget,0 AS spent FROM limits WHERE month<=?
          UNION ALL
          SELECT substr(day,1,7),category,0,cents FROM entries
          WHERE kind='expense' AND day<=?
        ) GROUP BY month,category ORDER BY month
    """, (max(month, today[:7]), max(month, today[:7])+"-31"))]
    return dict(**plan, recent=recent, history=history,
                current_limits=[dict(row) for row in db.execute(
                    "SELECT * FROM limits WHERE month=?", (today[:7],))])
