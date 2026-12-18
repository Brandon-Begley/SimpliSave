-- depends: 0003_planner
ALTER TABLE schedules ADD COLUMN category TEXT NOT NULL DEFAULT 'Bills';
CREATE TABLE cash_settings(id INTEGER PRIMARY KEY CHECK(id=1), offset_cents INTEGER NOT NULL, buffer INTEGER NOT NULL CHECK(buffer>=0), updated_by TEXT NOT NULL REFERENCES members(login));
CREATE TABLE goals(id TEXT PRIMARY KEY, title TEXT NOT NULL, target INTEGER NOT NULL CHECK(target>0), reserved INTEGER NOT NULL CHECK(reserved>=0), baby INTEGER NOT NULL CHECK(baby IN (0,1)), created_by TEXT NOT NULL REFERENCES members(login), updated_by TEXT NOT NULL REFERENCES members(login), revision INTEGER NOT NULL DEFAULT 1);
