-- The newest thing in a film that the director has had in front of him. It is beside the film's fields and
-- not in them, because a release from before this one refuses a field it doesn't know.
alter table entities add column seen_at timestamptz;
-- Whether a change only says that the director saw something. It is no edit, so no list of edits has it.
alter table changes add column is_look boolean not null default false;
