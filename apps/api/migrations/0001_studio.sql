-- Ids are UUIDs as 36 letters of text, so they sort by age. Times are microseconds since 1970. JSON is text
-- as `serde_json` writes it, with sorted keys, so equal values are equal text. `src/db.rs` has all three.

-- Everything the director can edit, and every job, is one row here at its latest revision.
create table entities (
    id text not null primary key,
    kind text not null,
    project_id text,
    rev integer not null,
    -- The change that wrote this revision.
    seq integer not null,
    data text not null check (json_valid(data)),
    deleted integer not null check (deleted in (0, 1)),
    updated_at integer not null,
    updated_by text not null check (json_valid(updated_by)),
    -- The newest thing in a film that the director has had in front of him. It is beside the film's fields
    -- and not in them, because it is no edit.
    seen_at integer
) strict;

create index entities_by_project on entities (project_id);
create index entities_by_kind on entities (kind);
create index assets_by_sha256 on entities (data ->> 'sha256') where kind = 'asset';
create index jobs_by_status on entities (data ->> 'status', id) where kind = 'job';
-- SQLite picks an index only for a column that a query compares. Three of these are on `kind`, which is the
-- same in every row they have, so that they are picked before the one on every kind.
create index paid_jobs on entities (kind) where kind = 'job' and data -> 'paid' is not null;
-- The paid jobs of an approval, and the approvals that can still run out.
create index jobs_by_approval on entities (data -> 'paid' ->> 'approvalId')
    where kind = 'job' and data -> 'paid' is not null;
create index open_approvals on entities (kind)
    where kind = 'approval' and data ->> 'status' in ('requested', 'approved');
-- A quote starts takes once.
create index jobs_by_quote on entities (data -> 'input' ->> 'quoteId')
    where kind = 'job' and data -> 'paid' is not null;
-- Every media request asks whether its bytes are an old copy of one of these.
create index silent_assets on entities (kind)
    where kind = 'asset' and data -> 'silentOnly' = 'true';

-- One atomic, undoable step. There is one writer at a time, so `seq` has no gaps and follows the
-- order of commits.
create table changes (
    seq integer not null primary key,
    id text not null unique,
    label text not null,
    author text not null check (json_valid(author)),
    -- A hash of what a client asked for, so an id can't be used for something else.
    request blob,
    at integer not null,
    -- Whether it only says that the director saw something. It is no edit, so no list of edits has it.
    is_look integer not null default 0 check (is_look in (0, 1)),
    -- The turn of Splicey's that it belongs to, so that one undo takes back all of it.
    turn text
) strict;

create index changes_by_turn on changes (turn) where turn is not null;

-- What each change left behind. The value before is the revision before.
create table revisions (
    entity_id text not null references entities (id),
    rev integer not null,
    seq integer not null references changes (seq),
    data text not null check (json_valid(data)),
    deleted integer not null check (deleted in (0, 1)),
    primary key (entity_id, rev)
) strict;

create index revisions_by_seq on revisions (seq);

-- Who holds a job. The job's own state is its entity.
create table job_leases (
    job_id text not null primary key references entities (id),
    lease text not null,
    worker text not null,
    expires_at integer not null
) strict;

-- Files that arrived whole, named by their SHA-256 in the media folder.
create table blobs (
    sha256 text not null primary key,
    bytes integer not null,
    mime text not null,
    stored_at integer not null,
    -- Whether these bytes are a photo of a real person. Every asset with them says the same.
    is_photo integer not null default 0 check (is_photo in (0, 1))
) strict;

-- Files still arriving. How much has arrived is the size of the file itself.
create table uploads (
    id text not null primary key,
    request text not null check (json_valid(request)),
    bytes integer not null,
    started_at integer not null
) strict;

-- What the director says into a microphone. `bytes` counts against the storage cap.
create table memos (
    id text not null primary key,
    bytes integer not null default 0,
    started_at integer not null
) strict;

-- One row for the whole studio. A release that can't read something in it uses the default.
create table settings (
    -- `int`, because SQLite counts an `integer` primary key up by itself.
    only_one int not null primary key default 1 check (only_one = 1),
    -- What the director chose. What he never set isn't here.
    chosen text not null default '{}' check (json_valid(chosen)),
    -- What the worker last said about its models.
    worker text check (json_valid(worker))
) strict;

-- What was on the director's screen when he said something to Splicey. It is beside the job and not in it,
-- because every step of a job is stored and sent whole.
create table job_maps (
    job_id text not null primary key references entities (id),
    map text not null check (json_valid(map))
) strict;

-- What Splicey asked the director's page to do, and what came of it. It says on which of his words it was done.
create table asks (
    id text not null primary key,
    job_id text not null references entities (id),
    -- The open page that he said it on. No other one may do it.
    page text not null,
    ask text not null check (json_valid(ask)),
    asked_at integer not null,
    -- The page took it, so from here on it may have been done.
    taken_at integer,
    answer text check (json_valid(answer)),
    words text,
    answered_at integer
) strict;

create index asks_by_job on asks (job_id);
