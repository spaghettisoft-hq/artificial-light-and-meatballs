-- The turn of Splicey's that a change belongs to, so that one undo takes back all of it.
alter table changes add column turn uuid;
create index changes_by_turn on changes (turn) where turn is not null;
