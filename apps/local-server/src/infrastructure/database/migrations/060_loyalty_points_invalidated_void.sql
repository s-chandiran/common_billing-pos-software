-- 060_loyalty_points_invalidated_void.sql
-- Same column, same reasoning, on sale_voids — see 059_loyalty_points_invalidated.sql. Split into
-- its own file per the one-DDL-statement-per-migration rule (CLAUDE.md migration gotcha).

ALTER TABLE sale_voids
  ADD COLUMN loyalty_points_invalidated INT NOT NULL DEFAULT 0 CHECK (loyalty_points_invalidated >= 0);
