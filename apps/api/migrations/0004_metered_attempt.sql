-- Which try of its job was allowed to make the call. Another one with the same id never is, because the first may have
-- sent it before it went away.
alter table metered_charges add column attempt integer not null default 1 check (attempt > 0);
