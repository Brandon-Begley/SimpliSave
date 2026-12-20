import sqlite3
import unittest
from pathlib import Path
from unittest.mock import patch
from uuid import uuid4

from pydantic import ValidationError

import banking
import finance
import household


class PlanningTests(unittest.TestCase):
    def setUp(self):
        self.db = sqlite3.connect(":memory:")
        self.addCleanup(self.db.close)
        self.db.row_factory = sqlite3.Row
        self.db.execute("PRAGMA foreign_keys=ON")
        for path in sorted(Path("migrations").glob("*.sql")):
            self.db.executescript(path.read_text())
        self.db.execute("INSERT INTO members VALUES('a','Alex','a','a')")
        self.db.execute("INSERT INTO members VALUES('b','Sam','a','a')")

    def test_independent_logins(self):
        for headers in ([], [""], ["a", "b"]):
            self.assertEqual(household.resolve_member(self.db, headers), (None, 401))
        self.assertEqual(household.resolve_member(self.db, ["A"]), ("a", 200))
        self.assertEqual(household.resolve_member(self.db, ["b"]), ("b", 200))
        self.assertEqual(household.resolve_member(self.db, ["unknown"]), (None, 403))
        self.assertNotIn("<script>", household.access_page(403, ["<script>"]))

    def test_earners_and_attribution(self):
        entry, schedule = str(uuid4()), str(uuid4())
        finance.assign(self.db, entry, "income", "b", 0)
        self.assertEqual(finance.load(self.db)["settings"]["assigned"][entry], "b")
        with self.assertRaises(ValueError):
            finance.assign(self.db, entry, "income", "a", 0)
        for invalid in ["shared", "outsider"]:
            with self.assertRaises(ValueError):
                finance.assign(self.db, entry, "income", invalid)
        finance.assign(self.db, entry, "expense", "shared")
        plan = finance.load(self.db)
        plan["settings"]["payday_owners"] = {schedule: "b"}
        plan["settings"]["split_modes"] = {"2026-01": "equal"}
        finance.save(self.db, finance.Change.model_validate(plan))
        check = str(uuid4())
        finance.record_payday_owner(self.db, {"id": schedule, "created_by": "a"}, check)
        settings = finance.load(self.db)["settings"]
        self.assertEqual(settings["assigned"], {entry: "shared", check: "b"})
        self.assertEqual(settings["split_modes"], {"2026-01": "equal"})

    def test_plan_round_trip_and_stale_update(self):
        body = finance.Change(revision=0, settings=dict(
            positions=[dict(id=str(uuid4()), name="Loan", cents=12000,
                            kind="Debt", apr=1249, minimum=1500)],
            snapshots=[dict(day="2026-01-02", assets=100000, debts=12000)],
            assigned={str(uuid4()): "shared"},
            rollover={"Food": "2025-12"}, ignored=["Gym"], extra=2500))
        self.assertTrue(finance.save(self.db, body))
        self.assertFalse(finance.save(self.db, finance.Change(revision=0, settings={})))
        self.assertEqual(finance.load(self.db),
                         dict(revision=1, settings=body.settings.model_dump(mode="json")))
        self.assertTrue(finance.save(self.db, finance.Change(revision=1, settings={})))

    def test_invalid_plan(self):
        for bad in [dict(extra=-1), dict(rollover={"Food": "2026-13"}),
                    dict(assigned={"invalid": "someone"}), dict(extra=1.234)]:
            with self.assertRaises(ValidationError):
                finance.PlanSettings(**bad)

    def test_history_uses_months_and_excludes_future_from_learning(self):
        self.db.execute("INSERT INTO limits VALUES('2026-01','Food',15000,'a','a')")
        for day, kind in [('2025-12-30','expense'),('2026-01-15','expense'),
                          ('2026-01-16','income'),('2026-02-02','expense')]:
            self.db.execute("INSERT INTO entries VALUES(?,?,?,?,?,?, 'a', 'a', 1)",
                            (str(uuid4()), day, kind, "Food", "Example", 500))
        plan = finance.context(self.db, "2026-01", "2026-01-17")
        self.assertEqual(len(plan["recent"]), 3)
        self.assertEqual(plan["history"], [
            dict(month="2025-12", category="Food", budget=0, spent=500),
            dict(month="2026-01", category="Food", budget=15000, spent=500)])
        self.assertEqual(plan["current_limits"][0]["cents"], 15000)

    def test_cached_balances_private_and_replaced(self):
        self.db.execute("INSERT INTO bank_items(id,owner,environment,label,token) VALUES('bank','a',?,'Bank',?)",
                        (banking.environment(), b"encrypted"))
        self.db.commit()
        accounts = [dict(account_id="checking", name="Checking", type="depository",
                         subtype="checking", mask="1234", balances=dict(iso_currency_code="USD", current=102.35)),
                    dict(account_id="card", name="Visa", type="credit",
                         balances=dict(iso_currency_code="USD", current=50)),
                    dict(account_id="foreign", name="EUR", type="depository",
                         balances=dict(iso_currency_code="EUR", current=99))]
        with patch("banking.token", return_value="private"), patch("banking.call") as call:
            call.return_value = dict(accounts=accounts)
            with self.db:
                banking.update_balances(self.db, "a", "bank")
            call.assert_called_once_with("accounts/get", access_token="private")
            self.assertEqual(banking.inbox(self.db, "b")["items"], [])
            rows = banking.inbox(self.db, "a")["items"][0]["balances"]
            self.assertEqual([(r["kind"],r["cents"]) for r in rows],
                             [("checking",10235),("credit",5000)])
            with self.assertRaises(banking.BankError):
                banking.update_balances(self.db, "b", "bank")
            call.return_value = dict(accounts=accounts[:1])
            with self.db:
                banking.update_balances(self.db, "a", "bank")
            self.assertEqual(self.db.execute("SELECT COUNT(*) FROM bank_balances").fetchone()[0], 1)
            banking.disconnect(self.db, "a", "bank")
            self.assertEqual(self.db.execute("SELECT COUNT(*) FROM bank_balances").fetchone()[0], 0)


if __name__ == "__main__":
    unittest.main()
