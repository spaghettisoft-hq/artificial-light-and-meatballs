-- What the director says into a microphone. `bytes` counts against the storage cap.
create table memos (
    id uuid primary key,
    bytes bigint not null default 0,
    started_at timestamptz not null default now()
);
