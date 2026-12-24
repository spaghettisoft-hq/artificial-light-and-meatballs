-- One row for the whole studio. A release that can't read something in it uses the default.
create table settings (
    only_one boolean primary key default true check (only_one),
    -- What the director chose. What he never set isn't here.
    chosen jsonb not null default '{}',
    -- What the worker last said about its models.
    worker jsonb
);
