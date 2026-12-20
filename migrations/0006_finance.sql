-- depends: 0005_bank_feed
CREATE TABLE finance_settings (
  id INTEGER PRIMARY KEY CHECK(id=1),
  revision INTEGER NOT NULL,
  settings TEXT NOT NULL
);
CREATE TABLE bank_balances (
  item TEXT NOT NULL REFERENCES bank_items(id) ON DELETE CASCADE,
  account TEXT NOT NULL,
  label TEXT NOT NULL,
  kind TEXT NOT NULL,
  cents INTEGER,
  checked TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY(item, account)
);
CREATE INDEX ledger_dates ON entries(day);
