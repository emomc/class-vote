CREATE TABLE IF NOT EXISTS ballots (
    voter_id INTEGER PRIMARY KEY,
    scores TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(scores)),
    revision INTEGER NOT NULL DEFAULT 0 CHECK (revision >= 0),
    submitted INTEGER NOT NULL DEFAULT 0 CHECK (submitted IN (0, 1))
);
