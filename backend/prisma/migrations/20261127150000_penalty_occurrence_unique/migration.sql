-- Penalties are unique per occurrence and calendar penalty day.
-- A schedule can have several overdue due-dates at the same time, so the
-- duplicate-day guarantee must be scoped to the occurrence, not the schedule.

ALTER TABLE penalties ALTER COLUMN occurrence_id SET NOT NULL;

DROP INDEX IF EXISTS penalties_schedule_id_penalty_date_key;

CREATE UNIQUE INDEX penalties_occurrence_id_penalty_date_key
  ON penalties (occurrence_id, penalty_date);

CREATE INDEX IF NOT EXISTS penalties_schedule_id_penalty_date_idx
  ON penalties (schedule_id, penalty_date);

ALTER TABLE penalties
  ADD CONSTRAINT penalties_occurrence_date_check CHECK (penalty_date IS NOT NULL);

-- The FK must cascade: occurrence_id is mandatory from now on, so SET NULL
-- would violate the NOT NULL constraint.
ALTER TABLE penalties DROP CONSTRAINT penalties_occurrence_id_fkey;
ALTER TABLE penalties
  ADD CONSTRAINT penalties_occurrence_id_fkey
  FOREIGN KEY (occurrence_id) REFERENCES schedule_occurrences(id)
  ON UPDATE CASCADE ON DELETE CASCADE;
