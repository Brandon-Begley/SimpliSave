import asyncio
import re
import sqlite3
from contextlib import asynccontextmanager, suppress
from datetime import date, timedelta
from calendar import monthrange
from typing import Annotated, Literal
from uuid import UUID, uuid4

from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import HTMLResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field, StringConstraints

import finance
import household
from bank_routes import router, bank_loop
from banking import inbox, BankError, configured, environment
from maintenance import backup_loop, database, initialize


@asynccontextmanager
async def lifespan(app):
    initialize()
    task = asyncio.create_task(backup_loop())
    banks = asyncio.create_task(bank_loop())
    try:
        yield
    finally:
        banks.cancel()
        with suppress(asyncio.CancelledError):
            await banks
        task.cancel()
        with suppress(asyncio.CancelledError):
            await task


app = FastAPI(lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None)
app.include_router(router)


@app.exception_handler(BankError)
async def bank_error(request, error):
    return JSONResponse({"detail": str(error)}, status_code=409, headers={"Cache-Control": "no-store"})


Label = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=100)]
Month = Annotated[str, Field(pattern=r"^[0-9]{4}-(0[1-9]|1[0-2])$")]
Money = Annotated[int, Field(strict=True, ge=0, le=99999999999)]


class Member(BaseModel):
    login: Label
    name: Label


class Entry(BaseModel):
    day: date
    kind: Literal["income", "expense"]
    category: Label
    description: Label
    cents: Annotated[Money, Field(gt=0)]


class EntryChange(Entry):
    allocation: Label | None = None
    planning_revision: int | None = Field(default=None, ge=0)


class Limit(BaseModel):
    month: Month
    category: Label
    cents: Money


class SavedEntry(Entry):
    id: UUID


class Plan(BaseModel):
    purchase: Label
    provider: Label
    category: Label
    cents: Annotated[Money, Field(gt=0)]
    first_due: date
    installments: Annotated[int, Field(ge=2, le=60)]
    interval_days: Annotated[int, Field(ge=1, le=365)]


class SavedPlan(Plan):
    id: UUID


class Payment(BaseModel):
    plan_id: UUID
    number: Annotated[int, Field(ge=1, le=60)]
    entry_id: UUID


class Schedule(BaseModel):
    category: Label = "Bills"
    title: Label
    kind: Literal["bill", "payday"]
    cents: Annotated[Money, Field(gt=0)]
    start_day: date
    cadence: Literal["Once", "Weekly", "Every two weeks", "Monthly"]


class SavedSchedule(Schedule):
    id: UUID


class Settlement(BaseModel):
    schedule_id: UUID
    day: date
    entry_id: UUID


class Goal(BaseModel):
    title: Label
    target: Annotated[Money, Field(gt=0)]
    reserved: Money
    baby: bool = False


class SavedGoal(Goal):
    id: UUID


class Cash(BaseModel):
    balance: Annotated[int, Field(strict=True, ge=-99999999999, le=99999999999)]
    buffer: Money


class SavedCash(BaseModel):
    offset_cents: int
    buffer: Money


class Transfer(BaseModel):
    version: Literal[1, 2, 3, 4, 5]
    planning: finance.PlanSettings | None = None
    goals: list[SavedGoal] = Field(default_factory=list)
    cash: SavedCash | None = None
    entries: list[SavedEntry]
    limits: list[Limit]
    plans: list[SavedPlan] = Field(default_factory=list)
    payments: list[Payment] = Field(default_factory=list)
    schedules: list[SavedSchedule] = Field(default_factory=list)
    settlements: list[Settlement] = Field(default_factory=list)


@app.middleware("http")
async def identity(request: Request, call_next):
    headers = request.headers.getlist("tailscale-user-login")
    with database() as db:
        actor, status = household.resolve_member(db, headers)
    if not actor:
        if request.url.path == "/" and "text/html" in request.headers.get("accept", ""):
            return HTMLResponse(household.access_page(status, headers), status_code=status, headers={
                "Cache-Control": "no-store",
                "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'"
            })
        detail = "Open this app through Tailscale Serve." if status == 401 else "This login is outside the household."
        return JSONResponse({"detail": detail}, status, headers={"Cache-Control": "no-store"})
    if request.method not in ("GET", "HEAD") and request.headers.get("x-budget-request") != "1":
        return JSONResponse({"detail": "Missing request header."}, 403)
    request.state.actor = actor
    response = await call_next(request)
    response.headers["Cache-Control"] = "no-store"
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["Content-Security-Policy"] = "default-src 'self'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'"
    if configured():
        response.headers["Content-Security-Policy"] += (
            "; script-src 'self' https://cdn.plaid.com/link/v2/stable/link-initialize.js"
            "; frame-src https://cdn.plaid.com"
            f"; connect-src 'self' https://{environment()}.plaid.com"
        )
    response.headers["Referrer-Policy"] = "no-referrer"
    return response


def audit(db, actor, action, item):
    db.execute("INSERT INTO history(actor,action,item) VALUES(?,?,?)", (actor, action, item))


def rows(db, sql, args=()):
    return [dict(row) for row in db.execute(sql, args)]


def ledger_total(db):
    return db.execute("SELECT COALESCE(SUM(CASE WHEN kind='income' THEN cents ELSE -cents END),0) FROM entries WHERE day<=?",(date.today().isoformat(),)).fetchone()[0]


@app.put("/api/cash")
def set_cash(body: Cash, request: Request):
    with database() as db:
        db.execute("BEGIN IMMEDIATE")
        db.execute("INSERT OR REPLACE INTO cash_settings VALUES(1,?,?,?)",(body.balance-ledger_total(db),body.buffer,request.state.actor))
        audit(db, request.state.actor, "Updated cash balance and essentials buffer", "Household")
    return {"ok": True}


@app.post("/api/goals")
def new_goal(body: Goal, request: Request):
    actor = request.state.actor
    with database() as db:
        db.execute("INSERT INTO goals VALUES(?,?,?,?,?,?,?,1)",(str(uuid4()),body.title,body.target,body.reserved,body.baby,actor,actor))
        audit(db,actor,"Created savings goal",body.title)
    return {"ok":True}


@app.put("/api/goals/{key}")
def edit_goal(key: UUID, revision: int, body: Goal, request: Request):
    with database() as db:
        changed=db.execute("UPDATE goals SET title=?,target=?,reserved=?,baby=?,updated_by=?,revision=revision+1 WHERE id=? AND revision=?",(body.title,body.target,body.reserved,body.baby,request.state.actor,str(key),revision))
        if not changed.rowcount:
            raise HTTPException(409,"Goal changed. Refresh and try again.")
        audit(db,request.state.actor,"Updated savings goal",body.title)
    return {"ok": True}


@app.delete("/api/goals/{key}")
def remove_goal(key: UUID, revision: int, request: Request):
    with database() as db:
        goal = db.execute("DELETE FROM goals WHERE id=? AND revision=? RETURNING title",(str(key),revision)).fetchone()
        if not goal:
            raise HTTPException(409,"Goal changed. Refresh and try again.")
        audit(db,request.state.actor,"Removed savings goal",goal["title"])
    return {"ok": True}


@app.get("/healthz")
def health():
    return {"status": "ok"}


@app.put("/api/planning")
def planning(body: finance.Change, request: Request):
    with database() as db:
        db.execute("BEGIN IMMEDIATE")
        if not finance.save(db, body):
            raise HTTPException(409, "Household plans changed. Refresh before saving again.")
        audit(db, request.state.actor, "Updated household plans", "Planning")
    return {"ok": True}


@app.get("/api/state")
def state(request: Request, month: Month, include_feed: bool = False):
    with database() as db:
        db.execute("BEGIN")
        cash = db.execute("SELECT * FROM cash_settings").fetchone()
        return dict(banks=inbox(db, request.state.actor, full=include_feed), actor=request.state.actor, members=rows(db, "SELECT * FROM members ORDER BY name"),
                    planning=finance.context(db, month, date.today().isoformat()),
                    trends=dict(month=month, today=date.today().isoformat(), rows=rows(db, """
                        SELECT substr(day,1,7) AS month, kind, category, SUM(cents) AS cents,
                               SUM(CASE WHEN substr(day,9,2)<=? THEN cents ELSE 0 END) AS through_day
                        FROM entries
                        WHERE day >= date(?, '-12 months') AND day <= ? AND day <= ?
                        GROUP BY substr(day,1,7),kind,category
                    """, (date.today().strftime("%d"), month+"-01", month+"-31", date.today().isoformat()))),
                    cash={"balance":cash["offset_cents"]+ledger_total(db),"buffer":cash["buffer"]} if cash else None,
                    goals=rows(db,"SELECT * FROM goals ORDER BY title"),
                    future_expenses=rows(db,"SELECT day,cents FROM entries WHERE kind='expense' AND day>?",(date.today().isoformat(),)),
                    entries=rows(db, "SELECT entries.*, EXISTS(SELECT 1 FROM bank_feed f WHERE f.entry=entries.id) AS bank FROM entries WHERE day LIKE ? ORDER BY day DESC,rowid DESC", (month+"-%",)),
                    limits=rows(db, "SELECT * FROM limits WHERE month=? ORDER BY category", (month,)),
                    plans=rows(db, "SELECT * FROM plans ORDER BY first_due"),
                    payments=rows(db, "SELECT * FROM payments"),
                    schedules=rows(db, "SELECT * FROM schedules"),
                    settlements=rows(db, "SELECT * FROM settlements"),
                    history=rows(db, "SELECT * FROM history ORDER BY id DESC LIMIT 50"))


@app.post("/api/members")
def member(body: Member, request: Request):
    actor = request.state.actor
    login = body.login.lower()
    if re.search(r"\s", login) or login == "shared":
        raise HTTPException(422, "Use the exact Tailscale login.")
    with database() as db:
        db.execute("INSERT INTO members VALUES(?,?,?,?) ON CONFLICT(login) DO UPDATE SET name=excluded.name,updated_by=excluded.updated_by",
                   (login, body.name, actor, actor))
        audit(db, actor, "Saved member", login)
    return {"ok": True}


def entry_values(body):
    return (body.day.isoformat(), body.kind, body.category, body.description, body.cents)


@app.post("/api/entries")
def create_entry(body: EntryChange, request: Request):
    actor, key = request.state.actor, str(uuid4())
    with database() as db:
        db.execute("INSERT INTO entries VALUES(?,?,?,?,?,?,?,?,1)", (key,*entry_values(body),actor,actor))
        try:
            finance.assign(db, key, body.kind, body.allocation, body.planning_revision)
        except ValueError as exc:
            raise HTTPException(409, str(exc)) from None
        audit(db, actor, "Added entry", body.description)
    return {"id": key}


@app.put("/api/entries/{key}")
def edit_entry(key: UUID, revision: int, body: EntryChange, request: Request):
    with database() as db:
        if db.execute("SELECT 1 FROM settlements WHERE entry_id=?", (str(key),)).fetchone():
            raise HTTPException(409, "Delete this scheduled transaction and record it again to correct it.")
        if db.execute("SELECT 1 FROM payments WHERE entry_id=?", (str(key),)).fetchone():
            raise HTTPException(409, "Delete this installment payment and record it again to correct it.")
        changed = db.execute("UPDATE entries SET day=?,kind=?,category=?,description=?,cents=?,updated_by=?,revision=revision+1 WHERE id=? AND revision=?",
                             (*entry_values(body),request.state.actor,str(key),revision))
        if not changed.rowcount:
            raise HTTPException(409, "This entry changed. Reload before editing again.")
        try:
            finance.assign(db, key, body.kind, body.allocation, body.planning_revision)
        except ValueError as exc:
            raise HTTPException(409, str(exc)) from None
        audit(db, request.state.actor, "Edited entry", body.description)
    return {"ok": True}


@app.delete("/api/entries/{key}")
def remove_entry(key: UUID, revision: int, request: Request):
    with database() as db:
        row = db.execute("DELETE FROM entries WHERE id=? AND revision=? RETURNING description",(str(key),revision)).fetchone()
        if not row:
            raise HTTPException(409, "This entry changed. Reload before deleting.")
        audit(db, request.state.actor, "Deleted entry", row[0])
    return {"ok": True}


@app.post("/api/limits")
def save_limit(body: Limit, request: Request):
    actor = request.state.actor
    with database() as db:
        db.execute("INSERT INTO limits VALUES(?,?,?,?,?) ON CONFLICT(month,category) DO UPDATE SET cents=excluded.cents,updated_by=excluded.updated_by",
                   (body.month,body.category,body.cents,actor,actor))
        audit(db, actor, "Set budget", body.month+" "+body.category)
    return {"ok": True}


def insert_plan(db, body, key, actor):
    if body.cents < body.installments or (date.max-body.first_due).days < (body.installments-1)*body.interval_days:
        raise HTTPException(422, "Check the purchase total and installment dates.")
    return db.execute("INSERT INTO plans VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO NOTHING",
                      (key,body.purchase,body.provider,body.category,body.cents,body.first_due.isoformat(),
                       body.installments,body.interval_days,actor)).rowcount


@app.post("/api/plans")
def create_plan(body: Plan, request: Request):
    with database() as db:
        insert_plan(db, body, str(uuid4()), request.state.actor)
        audit(db, request.state.actor, "Added installment plan", body.purchase)
    return {"ok": True}


def installment_amount(plan, number):
    base, remainder = divmod(plan["cents"], plan["installments"])
    return base + int(number <= remainder)


@app.post("/api/plans/{key}/pay/{number}")
def pay(key: UUID, number: int, day: date, request: Request):
    actor = request.state.actor
    with database() as db:
        db.execute("BEGIN IMMEDIATE")
        plan = db.execute("SELECT * FROM plans WHERE id=?", (str(key),)).fetchone()
        if not plan or not 1 <= number <= plan["installments"]:
            raise HTTPException(404, "Installment not found.")
        if not db.execute("SELECT 1 FROM payments WHERE plan_id=? AND number=?", (str(key),number)).fetchone():
            entry = str(uuid4())
            label = f"{plan['purchase'][:80]} · {number}/{plan['installments']}"
            db.execute("INSERT INTO entries VALUES(?,?,?,?,?,?,?,?,1)", (entry,day.isoformat(),"expense",plan["category"],label,installment_amount(plan,number),actor,actor))
            db.execute("INSERT INTO payments VALUES(?,?,?)", (str(key),number,entry))
            audit(db, actor, "Paid installment", label)
    return {"ok": True}


def add_schedule(db, key, body, actor):
    return db.execute("INSERT INTO schedules VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(id) DO NOTHING",
                      (str(key),body.title,body.kind,body.cents,body.start_day.isoformat(),body.cadence,actor,body.category)).rowcount


@app.post("/api/schedules")
def create_schedule(body: Schedule, request: Request):
    with database() as db:
        add_schedule(db, uuid4(), body, request.state.actor)
        audit(db, request.state.actor, "Scheduled "+body.kind, body.title)
    return {"ok": True}


def occurs(row, day):
    start = date.fromisoformat(row["start_day"])
    days = (day-start).days
    if days < 0:
        return False
    if row["cadence"] == "Monthly":
        return day.day == min(start.day, monthrange(day.year, day.month)[1])
    period = {"Weekly":7,"Every two weeks":14}.get(row["cadence"])
    return days % period == 0 if period else days == 0


@app.post("/api/schedules/{key}/record/{due}")
def record_schedule(key: UUID, due: date, day: date, request: Request):
    actor = request.state.actor
    with database() as db:
        db.execute("BEGIN IMMEDIATE")
        row = db.execute("SELECT * FROM schedules WHERE id=?",(str(key),)).fetchone()
        if not row or not occurs(row,due):
            raise HTTPException(404, "Scheduled occurrence not found.")
        if not db.execute("SELECT 1 FROM settlements WHERE schedule_id=? AND day=?",(str(key),due.isoformat())).fetchone():
            entry = str(uuid4())
            income = row["kind"] == "payday"
            db.execute("INSERT INTO entries VALUES(?,?,?,?,?,?,?,?,1)",(entry,day.isoformat(),"income" if income else "expense","Paycheck" if income else row["category"],row["title"],row["cents"],actor,actor))
            db.execute("INSERT INTO settlements VALUES(?,?,?)",(str(key),due.isoformat(),entry))
            if income:
                finance.record_payday_owner(db, row, entry)
            audit(db, actor, "Recorded "+row["kind"], row["title"])
    return {"ok": True}


@app.delete("/api/schedules/{key}")
def remove_schedule(key: UUID, request: Request):
    with database() as db:
        row = db.execute("DELETE FROM schedules WHERE id=? RETURNING title",(str(key),)).fetchone()
        if row:
            audit(db, request.state.actor, "Removed schedule", row["title"])
    return {"ok": True}


@app.get("/api/export")
def export():
    with database() as db:
        db.execute("BEGIN")
        cash = rows(db,"SELECT offset_cents,buffer FROM cash_settings")
        return JSONResponse(dict(version=5,planning=finance.load(db)["settings"],cash=cash[0] if cash else None,goals=rows(db,"SELECT * FROM goals"), entries=rows(db,"SELECT * FROM entries"), limits=rows(db,"SELECT * FROM limits"),
                                 schedules=rows(db,"SELECT * FROM schedules"),settlements=rows(db,"SELECT * FROM settlements"),
                                 plans=rows(db,"SELECT * FROM plans"), payments=rows(db,"SELECT * FROM payments")),
                            headers={"Content-Disposition": 'attachment; filename="household-budget.json"'})


@app.post("/api/import")
def restore(body: Transfer, request: Request):
    actor = request.state.actor
    count = 0
    with database() as db:
        db.execute("BEGIN IMMEDIATE")
        if body.planning and not finance.load(db)["revision"]:
            count += int(finance.save(db, finance.Change(revision=0, settings=body.planning)))
        if body.cash and not db.execute("SELECT 1 FROM entries LIMIT 1").fetchone():
            count += db.execute("INSERT OR IGNORE INTO cash_settings VALUES(1,?,?,?)",(body.cash.offset_cents,body.cash.buffer,actor)).rowcount
        for goal in body.goals:
            count += db.execute("INSERT OR IGNORE INTO goals VALUES(?,?,?,?,?,?,?,1)",(str(goal.id),goal.title,goal.target,goal.reserved,goal.baby,actor,actor)).rowcount
        for entry in body.entries:
            count += db.execute("INSERT INTO entries VALUES(?,?,?,?,?,?,?,?,1) ON CONFLICT(id) DO NOTHING",
                                (str(entry.id),*entry_values(entry),actor,actor)).rowcount
        for limit in body.limits:
            count += db.execute("INSERT INTO limits VALUES(?,?,?,?,?) ON CONFLICT(month,category) DO NOTHING",
                                (limit.month,limit.category,limit.cents,actor,actor)).rowcount
        for plan in body.plans:
            count += insert_plan(db, plan, str(plan.id), actor)
        for payment in body.payments:
            plan = db.execute("SELECT * FROM plans WHERE id=?", (str(payment.plan_id),)).fetchone()
            entry = db.execute("SELECT * FROM entries WHERE id=?", (str(payment.entry_id),)).fetchone()
            if not plan or not entry or payment.number > plan["installments"] or entry["kind"] != "expense" or entry["cents"] != installment_amount(plan,payment.number):
                raise HTTPException(422, "Invalid installment payment in import.")
            count += db.execute("INSERT INTO payments VALUES(?,?,?) ON CONFLICT DO NOTHING",
                                (str(payment.plan_id),payment.number,str(payment.entry_id))).rowcount
        for schedule in body.schedules:
            count += add_schedule(db,schedule.id,schedule,actor)
        for link in body.settlements:
            schedule = db.execute("SELECT * FROM schedules WHERE id=?",(str(link.schedule_id),)).fetchone()
            entry = db.execute("SELECT * FROM entries WHERE id=?",(str(link.entry_id),)).fetchone()
            if not schedule or not entry or not occurs(schedule,link.day) or entry["cents"] != schedule["cents"] or entry["kind"] != ("income" if schedule["kind"] == "payday" else "expense"):
                raise HTTPException(422,"Invalid scheduled transaction in import.")
            count += db.execute("INSERT INTO settlements VALUES(?,?,?) ON CONFLICT DO NOTHING",
                                (str(link.schedule_id),link.day.isoformat(),str(link.entry_id))).rowcount
        audit(db, actor, "Imported budget", f"{count} new records")
    return {"added": count}


app.mount("/", StaticFiles(directory="static", html=True), name="ui")
