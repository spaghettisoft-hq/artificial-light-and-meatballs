-- What was on the director's screen when he said something to Splicey. It is beside the job and not in it,
-- because every step of a job is stored and sent whole.
create table job_maps (
    job_id uuid primary key references entities (id),
    map jsonb not null
);
