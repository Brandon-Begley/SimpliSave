"""Private Plaid inbox. Only explicitly accepted rows reach the shared ledger."""
import json
import os
from datetime import date
from decimal import Decimal, ROUND_HALF_UP
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen
from uuid import uuid4, uuid5, NAMESPACE_URL

from cryptography.fernet import Fernet, InvalidToken


class BankError(Exception):
    def __init__(self, message, code=None):
        super().__init__(message)
        self.code = code


def environment():
    return os.getenv("PLAID_ENV", "sandbox")


def cipher():
    try:
        return Fernet(os.getenv("PLAID_TOKEN_KEY", ""))
    except (ValueError, TypeError):
        raise BankError("Check the server's Plaid encryption key.") from None


def configured():
    if environment() not in ("sandbox", "production"):
        return False
    if not os.getenv("PLAID_CLIENT_ID") or not os.getenv("PLAID_SECRET"):
        return False
    try:
        cipher()
    except BankError:
        return False
    return True


def call(path, **params):
    if not configured():
        raise BankError("Configure Plaid on the server first.")
    payload = dict(params, client_id=os.environ["PLAID_CLIENT_ID"], secret=os.environ["PLAID_SECRET"])
    request = Request(f"https://{environment()}.plaid.com/{path}", json.dumps(payload).encode(),
                      {"Content-Type": "application/json", "Plaid-Version": "2020-09-14"})
    try:
        with urlopen(request, timeout=25) as result:
            return json.load(result, parse_float=Decimal)
    except HTTPError as error:
        try:
            code = json.load(error).get("error_code")
        except (ValueError, AttributeError, OSError):
            code = None
        if code == "ITEM_LOGIN_REQUIRED":
            raise BankError("Reconnect this bank to resume syncing.", code) from None
        raise BankError("Plaid declined the request. Check server settings or retry later.", code) from None
    except (URLError, OSError, ValueError):
        raise BankError("Unable to reach Plaid. Try again later.") from None


def owned(db, actor, key):
    item = db.execute("SELECT * FROM bank_items WHERE id=? AND owner=? AND environment=?",
                      (key, actor, environment())).fetchone()
    if not item:
        raise BankError("Bank connection unavailable.")
    return item


def token(item):
    try:
        return cipher().decrypt(item["token"]).decode()
    except InvalidToken:
        raise BankError("Restore the original Plaid encryption key.") from None


def link(db, actor, key):
    # Keep the original client_user_id namespace stable across display-name changes.
    params = dict(client_name="SimpliSave", country_codes=["US"], language="en",
                  user={"client_user_id": str(uuid5(NAMESPACE_URL, "common-ledger/" + actor))})
    if key:
        params["access_token"] = token(owned(db, actor, key))
    else:
        params.update(products=["transactions"], transactions={"days_requested": 90})
    if os.getenv("PLAID_REDIRECT_URI"):
        params["redirect_uri"] = os.environ["PLAID_REDIRECT_URI"]
    return {"link_token": call("link/token/create", **params)["link_token"]}


def connect(db, actor, public_token, label):
    vault = cipher()
    result = call("item/public_token/exchange", public_token=public_token)
    key = str(uuid4())
    db.execute("INSERT INTO bank_items(id, owner, environment, label, token) VALUES(?,?,?,?,?)",
               (key, actor, environment(), label, vault.encrypt(result["access_token"].encode())))
    return {"id": key}


def disconnect(db, actor, key):
    item = owned(db, actor, key)
    try:
        call("item/remove", access_token=token(item))
    except BankError as error:
        if error.code != "ITEM_NOT_FOUND":
            raise
    db.execute("DELETE FROM bank_items WHERE id=?", (key,))
    return {"ok": True}


def inbox(db, actor, full=True):
    items = [dict(row) for row in db.execute(
        "SELECT id,label,status,synced FROM bank_items WHERE owner=? AND environment=? ORDER BY rowid",
        (actor, environment()))]
    for item in items:
        item["balances"] = [dict(row) for row in db.execute(
            "SELECT label,kind,cents,checked FROM bank_balances WHERE item=? ORDER BY label", (item["id"],))]
    count = db.execute("""SELECT COUNT(*) FROM bank_feed f JOIN bank_items b ON b.id=f.item
        WHERE b.owner=? AND b.environment=? AND f.state IN ('new','changed','removed')""",
        (actor, environment())).fetchone()[0]
    feed = [dict(row) for row in db.execute("""
        SELECT f.id, f.item, f.account, f.day, f.kind, f.description, f.category, f.cents,
               f.state, f.revision, e.day AS entry_day, e.description AS previous, e.cents AS previous_cents,
               EXISTS(SELECT 1 FROM entries d WHERE d.kind=f.kind AND d.cents=f.cents
                      AND abs(julianday(d.day)-julianday(f.day))<=3 AND d.id IS NOT f.entry) AS possible_match
        FROM bank_feed f JOIN bank_items b ON f.item=b.id LEFT JOIN entries e ON f.entry=e.id
        WHERE b.owner=? AND b.environment=? AND f.state IN ('new','changed','removed')
        ORDER BY f.day DESC, f.rowid DESC LIMIT 100""", (actor, environment()))] if full else []
    return dict(configured=configured(), environment=environment(), items=items, feed=feed, count=count)


def pages(access, cursor):
    # Restart from the saved cursor if the underlying data changes between pages.
    for attempt in range(3):
        batch, current = [], cursor
        try:
            while True:
                page = call("transactions/sync", access_token=access, cursor=current, count=500)
                batch.append(page)
                current = page["next_cursor"]
                if not page["has_more"]:
                    return batch
        except BankError as error:
            if error.code != "TRANSACTIONS_SYNC_MUTATION_DURING_PAGINATION" or attempt == 2:
                raise


def remove_row(db, key, source):
    db.execute("""UPDATE bank_feed SET state=CASE WHEN entry IS NULL THEN 'ignored' ELSE 'removed' END,
                  revision=revision+1 WHERE item=? AND source=?""", (key, source))


def stage(db, key, tx, accounts):
    source = tx["transaction_id"]
    if tx["pending"] or tx.get("iso_currency_code") != "USD":
        remove_row(db, key, source)
        return
    amount = int((Decimal(str(tx["amount"])) * 100).quantize(Decimal("1"), ROUND_HALF_UP))
    if not 0 < abs(amount) <= 99999999999:
        remove_row(db, key, source)
        return
    primary = (tx.get("personal_finance_category") or {}).get("primary") or "OTHER"
    category = {"FOOD_AND_DRINK": "Dining out", "GENERAL_MERCHANDISE": "Shopping",
                "RENT_AND_UTILITIES": "Utilities"}.get(primary, primary.replace("_", " ").title())
    if (tx.get("personal_finance_category") or {}).get("detailed") == "FOOD_AND_DRINK_GROCERIES":
        category = "Groceries"
    label = (tx.get("merchant_name") or tx["name"]).strip()[:100] or "Bank transaction"
    account = accounts.get(tx["account_id"], "Account")
    db.execute("""
        INSERT INTO bank_feed(id,item,source,account,day,kind,description,category,cents)
        VALUES(?,?,?,?,?,?,?,?,?)
        ON CONFLICT(item,source) DO UPDATE SET
            account=excluded.account, day=excluded.day, kind=excluded.kind,
            description=excluded.description, category=excluded.category, cents=excluded.cents,
            revision=revision+1,
            state=CASE WHEN entry IS NOT NULL THEN 'changed' ELSE state END
        WHERE (day,kind,description,category,cents) IS NOT
              (excluded.day,excluded.kind,excluded.description,excluded.category,excluded.cents)
        """, (str(uuid4()), key, source, account, date.fromisoformat(tx["date"]).isoformat(),
              "expense" if amount > 0 else "income", label, category[:100], abs(amount)))


def sync(db, actor, key):
    item = owned(db, actor, key)
    try:
        batch = pages(token(item), item["cursor"])
    except BankError as error:
        status = {"ITEM_LOGIN_REQUIRED": "reconnect", "PRODUCT_NOT_READY": "waiting"}.get(error.code, "error")
        db.execute("UPDATE bank_items SET status=? WHERE id=? AND cursor=?", (status, key, item["cursor"]))
        return {"status": status}
    last = batch[-1]
    waiting = last.get("transactions_update_status") in ("NOT_READY", "INITIAL_UPDATE_COMPLETE")
    status = "waiting" if waiting or not last["next_cursor"] else "ready"
    db.execute("BEGIN IMMEDIATE")
    if not db.execute("""UPDATE bank_items SET cursor=?,synced=CURRENT_TIMESTAMP,status=?
                         WHERE id=? AND cursor=?""", (last["next_cursor"], status, key, item["cursor"])).rowcount:
        return {"status": "stale"}
    accounts = {a["account_id"]: (a["name"] + (" ••" + a["mask"] if a.get("mask") else ""))[:100]
                for page in batch for a in page.get("accounts", [])}
    for page in batch:
        for row in page["removed"]:
            remove_row(db, key, row["transaction_id"])
        for tx in page["added"] + page["modified"]:
            stage(db, key, tx, accounts)
    return {"status": status}


def review(db, actor, decisions):
    db.execute("BEGIN IMMEDIATE")
    for decision in decisions:
        row = db.execute("""SELECT f.* FROM bank_feed f JOIN bank_items b ON b.id=f.item
            WHERE f.id=? AND f.revision=? AND b.owner=? AND b.environment=?
            AND f.state IN ('new','changed','removed')""",
            (str(decision.id), decision.revision, actor, environment())).fetchone()
        if not row:
            raise BankError("The feed changed. Refresh and review again.")
        entry = row["entry"]
        if decision.action == "add" and row["state"] == "new":
            entry = str(uuid4())
            db.execute("INSERT INTO entries VALUES(?,?,?,?,?,?,?,?,1)",
                       (entry, row["day"], row["kind"], decision.category or row["category"],
                        row["description"], row["cents"], actor, actor))
            db.execute("INSERT INTO history(actor,action,item) VALUES(?,?,?)",
                       (actor, "Imported bank entry", row["description"]))
        elif decision.action != "skip":
            raise BankError("Review the existing ledger entry first.")
        # A bank correction must never silently overwrite a member's edits.
        db.execute("UPDATE bank_feed SET state=?,entry=?,revision=revision+1 WHERE id=?",
                   ("accepted" if entry else "ignored", entry, row["id"]))


def update_balances(db, actor, key):
    item = owned(db, actor, key)
    accounts = call("accounts/get", access_token=token(item))["accounts"]
    db.execute("BEGIN IMMEDIATE")
    owned(db, actor, key)
    db.execute("DELETE FROM bank_balances WHERE item=?", (key,))
    for account in accounts:
        balances = account["balances"]
        if balances.get("iso_currency_code") != "USD":
            continue
        current = balances.get("current")
        cents = None if current is None else int((Decimal(str(current))*100).quantize(Decimal(1), ROUND_HALF_UP))
        kind = account.get("subtype") or account["type"]
        if account["type"] in ("credit", "loan"):
            kind = account["type"]
        label = account["name"] + (" **" + account["mask"] if account.get("mask") else "")
        db.execute("INSERT INTO bank_balances(item,account,label,kind,cents) VALUES(?,?,?,?,?)",
                   (key, account["account_id"], label, kind, cents))
