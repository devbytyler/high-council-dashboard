CREATE TABLE unit (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL CHECK (length(name) > 0 AND name = trim(name)),
  parent_id INTEGER REFERENCES unit(id) ON DELETE RESTRICT,
  CHECK (parent_id IS NULL OR parent_id <> id)
);

CREATE INDEX unit_parent_idx ON unit(parent_id);

CREATE TABLE calling (
  id INTEGER PRIMARY KEY,
  unit_id INTEGER NOT NULL REFERENCES unit(id) ON DELETE RESTRICT,
  title TEXT NOT NULL CHECK (length(title) > 0 AND title = trim(title)),
  can_manage INTEGER NOT NULL DEFAULT 0 CHECK (can_manage IN (0, 1)),
  UNIQUE (unit_id, title)
);

CREATE TABLE assignment (
  id INTEGER PRIMARY KEY,
  calling_id INTEGER NOT NULL REFERENCES calling(id) ON DELETE RESTRICT,
  email TEXT NOT NULL CHECK (
    length(email) BETWEEN 3 AND 254
    AND email = lower(trim(email))
    AND email NOT GLOB '*[^!-~]*'
  ),
  UNIQUE (calling_id, email)
);

CREATE INDEX assignment_email_idx ON assignment(email);
