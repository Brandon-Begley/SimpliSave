-- depends: 0002_installments
CREATE TABLE schedules(id TEXT PRIMARY KEY, title TEXT NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('bill','payday')), cents INTEGER NOT NULL CHECK(cents>0), start_day TEXT NOT NULL, cadence TEXT NOT NULL, created_by TEXT NOT NULL REFERENCES members(login));
CREATE TABLE settlements(schedule_id TEXT NOT NULL REFERENCES schedules(id) ON DELETE CASCADE, day TEXT NOT NULL, entry_id TEXT NOT NULL UNIQUE REFERENCES entries(id) ON DELETE CASCADE, PRIMARY KEY(schedule_id,day));
