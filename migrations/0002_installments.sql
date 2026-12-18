-- depends: 0001_budget
CREATE TABLE plans(id TEXT PRIMARY KEY, purchase TEXT NOT NULL, provider TEXT NOT NULL, category TEXT NOT NULL, cents INTEGER NOT NULL, first_due TEXT NOT NULL, installments INTEGER NOT NULL, interval_days INTEGER NOT NULL, created_by TEXT NOT NULL REFERENCES members(login));
CREATE TABLE payments(plan_id TEXT NOT NULL REFERENCES plans(id), number INTEGER NOT NULL, entry_id TEXT UNIQUE NOT NULL REFERENCES entries(id) ON DELETE CASCADE, PRIMARY KEY(plan_id,number));
