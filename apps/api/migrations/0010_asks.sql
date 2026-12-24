-- What Splicey asked the director's page to do, and what came of it. It says on which of his words it was done.
create table asks (
    id uuid primary key,
    job_id uuid not null references entities (id),
    -- The open page that he said it on. No other one may do it.
    page text not null,
    ask jsonb not null,
    asked_at timestamptz not null default clock_timestamp(),
    -- The page took it, so from here on it may have been done.
    taken_at timestamptz,
    answer jsonb,
    words text,
    answered_at timestamptz
);

create index asks_by_job on asks (job_id);
