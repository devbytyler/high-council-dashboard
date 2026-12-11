CREATE TABLE calling_new (
  id INTEGER PRIMARY KEY,
  title TEXT NOT NULL UNIQUE CHECK (length(title) > 0 AND title = trim(title)),
  can_manage INTEGER NOT NULL DEFAULT 0 CHECK (can_manage IN (0, 1))
);

INSERT INTO calling_new (id, title, can_manage)
SELECT min(id), title, can_manage
FROM calling
GROUP BY title, can_manage;

CREATE TABLE assignment_new (
  id INTEGER PRIMARY KEY,
  calling_id INTEGER NOT NULL REFERENCES calling_new(id) ON DELETE RESTRICT,
  unit_id INTEGER NOT NULL REFERENCES unit(id) ON DELETE RESTRICT,
  email TEXT NOT NULL CHECK (
    length(email) BETWEEN 3 AND 254
    AND email = lower(trim(email))
    AND email NOT GLOB '*[^!-~]*'
  ),
  UNIQUE (calling_id, unit_id, email)
);

INSERT INTO assignment_new (id, calling_id, unit_id, email)
SELECT a.id, n.id, c.unit_id, a.email
FROM assignment a
LEFT JOIN calling c ON c.id = a.calling_id
LEFT JOIN calling_new n ON n.title = c.title;

DROP TABLE assignment;
DROP TABLE calling;
ALTER TABLE calling_new RENAME TO calling;
ALTER TABLE assignment_new RENAME TO assignment;
CREATE INDEX assignment_email_idx ON assignment(email);
