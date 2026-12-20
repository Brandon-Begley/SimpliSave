-- depends: 0004_family_budget
CREATE TABLE bank_items (
    id TEXT PRIMARY KEY,
    owner TEXT NOT NULL REFERENCES members(login),
    environment TEXT NOT NULL,
    label TEXT NOT NULL,
    token BLOB NOT NULL,
    cursor TEXT NOT NULL DEFAULT '',
    synced TEXT,
    status TEXT NOT NULL DEFAULT 'waiting'
);
CREATE TABLE bank_feed (
    id TEXT PRIMARY KEY,
    item TEXT NOT NULL REFERENCES bank_items(id) ON DELETE CASCADE,
    source TEXT NOT NULL,
    account TEXT NOT NULL,
    day TEXT NOT NULL,
    kind TEXT NOT NULL,
    description TEXT NOT NULL,
    category TEXT NOT NULL,
    cents INTEGER NOT NULL,
    state TEXT NOT NULL DEFAULT 'new',
    revision INTEGER NOT NULL DEFAULT 1,
    entry TEXT UNIQUE REFERENCES entries(id) ON DELETE SET NULL,
    UNIQUE(item, source)
);
CREATE INDEX bank_queue ON bank_feed(item, state, day);
CREATE INDEX entry_match ON entries(kind, cents, day);
