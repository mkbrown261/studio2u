-- One-tap scheduling: the owner's own agent (Claude / Codex) offers to schedule the hourly
-- Studio2U shift inside the agent and records the answer here, so it asks once (and again
-- only a week after a "not now"). CONSENTED = the owner ticked "keep my team running" on the
-- connect screen, so the agent creates the schedule without asking again. Studio2U never runs the agent itself.
CREATE TABLE IF NOT EXISTS lw_agent_schedules (
 label_id TEXT NOT NULL REFERENCES lw_labels(id),
 user_id INTEGER NOT NULL REFERENCES users(id),
 status TEXT NOT NULL CHECK(status IN ('CONSENTED','SCHEDULED','DECLINED','UNSUPPORTED','REMOVED')),
 client TEXT, cadence TEXT,
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 PRIMARY KEY(label_id,user_id)
);
