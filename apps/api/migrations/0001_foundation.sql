-- Everything the director can edit, and every job, is one row here at its latest revision.
create table entities (
    id uuid primary key,
    kind text not null,
    project_id uuid,
    rev bigint not null,
    -- The change that wrote this revision.
    seq bigint not null,
    data jsonb not null,
    deleted boolean not null,
    updated_at timestamptz not null,
    updated_by jsonb not null
);

create index entities_by_project on entities (project_id);
create index entities_by_seq on entities (seq);
create index assets_by_sha256 on entities ((data ->> 'sha256')) where kind = 'asset';
create index jobs_by_status on entities ((data ->> 'status'), id) where kind = 'job';

-- One atomic, undoable step. Every writer holds one lock, so `seq` has no gaps and follows the
-- order of commits.
create table changes (
    seq bigint primary key,
    id uuid not null unique,
    label text not null,
    author jsonb not null,
    -- A hash of what a client asked for, so an id can't be used for something else.
    request bytea,
    at timestamptz not null default clock_timestamp()
);

-- What each change left behind. The value before is the revision before.
create table revisions (
    entity_id uuid not null references entities (id),
    rev bigint not null,
    seq bigint not null references changes (seq),
    data jsonb not null,
    deleted boolean not null,
    primary key (entity_id, rev)
);

create index revisions_by_seq on revisions (seq);

-- Who holds a job. The job's own state is its entity.
create table job_leases (
    job_id uuid primary key references entities (id),
    lease uuid not null,
    worker text not null,
    expires_at timestamptz not null
);

-- Files that arrived whole, named by their SHA-256 in the media folder.
create table blobs (
    sha256 text primary key,
    bytes bigint not null,
    mime text not null,
    stored_at timestamptz not null default now()
);

-- Files still arriving. How much has arrived is the size of the file itself.
create table uploads (
    id uuid primary key,
    request jsonb not null,
    bytes bigint not null,
    started_at timestamptz not null default now()
);
