-- What the director lets each metered provider spend in a month. A cap holds for every month until they change it.
-- Amounts here and below are hundredths of what the provider counts in, by `providers/registry.json`.
create table provider_caps (
    provider text not null primary key,
    cap integer not null check (cap >= 0),
    set_at integer not null
) strict;

-- Every call to a metered provider. What a month has spent and set aside is always added up from these, so it can't
-- drift, and the id is the worker's own, so no call counts twice.
create table metered_charges (
    id text not null primary key,
    provider text not null,
    -- The one in which it was allowed, in UTC, such as `2026-12`.
    month text not null,
    -- The most it could cost.
    estimate integer not null check (estimate > 0),
    -- `reserved` and `unknown` keep the estimate set aside.
    state text not null check (state in ('reserved', 'charged', 'released', 'unknown')),
    charged integer check (charged >= 0),
    reserved_at integer not null,
    settled_at integer,
    check ((state = 'charged') = (charged is not null))
) strict;

create index metered_charges_by_month on metered_charges (provider, month);

-- Counts every change to the two above. They are in no change of the history, so its number alone doesn't say whether
-- a file is older than its own backup.
create table metered_progress (
    only_one integer not null primary key default 1 check (only_one = 1),
    seq integer not null
) strict;

insert into metered_progress (seq) values (0);
