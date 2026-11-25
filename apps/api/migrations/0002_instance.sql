-- Which container instance handled the job (0 = primary, 1..n = overflow). See docs/stats.sql.
ALTER TABLE jobs ADD COLUMN instance INTEGER;
