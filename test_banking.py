import os
import sqlite3
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from cryptography.fernet import Fernet

import banking


def purchase(key="grocery", **overrides):
    return dict(dict(transaction_id=key, account_id="checking", pending=False, name="Market",
                     amount=12.34, date="2026-09-15", iso_currency_code="USD",
                     personal_finance_category={"primary": "FOOD_AND_DRINK",
                                                "detailed": "FOOD_AND_DRINK_GROCERIES"}), **overrides)


def page(cursor, added=(), modified=(), removed=(), more=False):
    return dict(next_cursor=cursor, has_more=more, added=list(added), modified=list(modified),
                removed=[{"transaction_id": key} for key in removed],
                accounts=[dict(account_id="checking", name="Checking", mask="1234")])


class BankTests(unittest.TestCase):
    def setUp(self):
        env = patch.dict(os.environ, PLAID_ENV="sandbox", PLAID_TOKEN_KEY=Fernet.generate_key().decode(),
                         PLAID_CLIENT_ID="testing", PLAID_SECRET="fake", PLAID_REDIRECT_URI="https://example.test/")
        env.start()
        self.addCleanup(env.stop)
        db = self.db = sqlite3.connect(":memory:")
        self.addCleanup(db.close)
        db.row_factory = sqlite3.Row
        db.execute("PRAGMA foreign_keys=ON")
        for f in sorted(Path("migrations").glob("*.sql")):
            db.executescript(f.read_text())
        for user in ["owner", "partner"]:
            db.execute("INSERT INTO members VALUES(?,?,?,?)", (user, user, user, user))
        with db, patch("banking.call", return_value={"access_token": "private-token"}):
            self.key = banking.connect(db, "owner", "public-token", "Example")["id"]

    def sync(self, *responses):
        with self.db, patch("banking.call", side_effect=responses) as call:
            banking.sync(self.db, "owner", self.key)
        return [args.kwargs["cursor"] for args in call.call_args_list]

    def feed(self):
        return banking.inbox(self.db, "owner")["feed"]

    def decision(self, action="add"):
        row = self.feed()[0]
        return SimpleNamespace(id=row["id"], revision=row["revision"], category="Food", action=action)

    def test_link_create_update_and_privacy(self):
        with patch("banking.call", return_value={"link_token": "short-lived"}) as request:
            banking.link(self.db, "owner", None)
            create = request.call_args.kwargs
            self.assertEqual(create["products"], ["transactions"])
            self.assertEqual(create["redirect_uri"], "https://example.test/")
            self.assertNotEqual(create["user"]["client_user_id"], "owner")
            banking.link(self.db, "owner", self.key)
            self.assertNotIn("products", request.call_args.kwargs)
            self.assertEqual(request.call_args.kwargs["access_token"], "private-token")
        self.assertNotIn(b"private-token", banking.owned(self.db, "owner", self.key)["token"])
        self.assertNotIn("token", repr(banking.inbox(self.db, "owner")))
        self.sync(page("1", [purchase()]))
        self.assertFalse(banking.inbox(self.db, "partner")["feed"])
        with self.assertRaises(banking.BankError):
            banking.disconnect(self.db, "partner", self.key)
        with self.assertRaises(banking.BankError), self.db:
            banking.review(self.db, "partner", [self.decision()])
        with patch.dict(os.environ, PLAID_ENV="production"):
            self.assertFalse(banking.inbox(self.db, "owner")["items"])

    def test_pagination_restart_and_amounts(self):
        cursors = self.sync(page("bad", [purchase("discard")], more=True),
                            banking.BankError("retry", "TRANSACTIONS_SYNC_MUTATION_DURING_PAGINATION"),
                            page("a", [purchase(), purchase("pending", pending=True)], more=True),
                            page("b", [purchase("pay", amount=-3.01), purchase("eur", iso_currency_code="EUR")]))
        self.assertEqual(cursors, ["", "bad", "", "a"])
        self.assertEqual([(r["kind"], r["cents"]) for r in self.feed()], [("income", 301), ("expense", 1234)])
        self.assertEqual(self.feed()[1]["category"], "Groceries")
        self.assertEqual(self.sync(page("c", [purchase()])), ["b"])
        self.assertEqual(len(self.feed()), 2)

    def test_interrupted_pagination(self):
        self.sync(page("partial", [purchase()], more=True), banking.BankError("offline"))
        self.assertEqual(self.feed(), [])
        self.assertEqual(self.sync(page("new")), [""])
        self.sync(banking.BankError("expired", "ITEM_LOGIN_REQUIRED"))
        self.assertEqual(banking.owned(self.db, "owner", self.key)["status"], "reconnect")

    def test_review_is_atomic_and_idempotent(self):
        self.sync(page("a", [purchase()]))
        d = self.decision()
        with self.assertRaises(banking.BankError), self.db:
            banking.review(self.db, "owner", [d, d])
        self.assertFalse(self.db.execute("SELECT * FROM entries").fetchall())
        with self.db:
            banking.review(self.db, "owner", [d])
        self.sync(page("b", [purchase()]))
        self.assertFalse(self.feed())
        self.assertEqual(self.db.execute("SELECT category FROM entries").fetchone()[0], "Food")
        self.sync(page("c", [purchase("similar")]))
        self.assertTrue(self.feed()[0]["possible_match"])
        with self.db:
            banking.review(self.db, "owner", [self.decision("skip")])
        self.sync(page("d", modified=[purchase("similar", amount=5)]))
        self.assertFalse(self.feed())

    def test_corrections_and_disconnect_keep_ledger(self):
        self.sync(page("a", [purchase()]))
        with self.db:
            banking.review(self.db, "owner", [self.decision()])
        self.sync(page("b", modified=[purchase(amount=8.50)]))
        self.assertEqual(self.feed()[0]["state"], "changed")
        stale = self.decision("skip")
        self.sync(page("c", removed=["grocery"]))
        self.assertEqual(self.feed()[0]["state"], "removed")
        with self.assertRaises(banking.BankError), self.db:
            banking.review(self.db, "owner", [stale])
        with self.db, patch("banking.call") as request:
            banking.disconnect(self.db, "owner", self.key)
            request.assert_called_once_with("item/remove", access_token="private-token")
        self.assertFalse(self.feed())
        self.assertEqual(self.db.execute("SELECT cents FROM entries").fetchone()[0], 1234)

    def test_config_fail_closed(self):
        for config in [dict(PLAID_SECRET=""), dict(PLAID_ENV="unknown"), dict(PLAID_TOKEN_KEY="bad")]:
            with patch.dict(os.environ, **config):
                self.assertFalse(banking.configured())
                with self.assertRaises(banking.BankError):
                    banking.link(self.db, "owner", None)


if __name__ == "__main__":
    unittest.main()
