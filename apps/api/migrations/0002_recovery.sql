-- Each time ALM came back from a backup. One that nobody has acknowledged yet keeps money frozen, and the
-- page shows it until the director has.
create table recoveries (
    -- How often history was cut off and went on from an older place. A device compares it with its own, to
    -- know that what it has may be newer than what is here. It never repeats, whatever was lost.
    epoch integer not null primary key check (epoch > 0),
    at integer not null,
    -- The last change that both histories share, with what the recovery itself wrote on top.
    seq integer not null,
    backup text not null,
    backup_at integer not null,
    -- Changes after the backup that could still be read in the damaged file.
    salvaged integer not null,
    -- Where the damaged file is, in the data folder.
    quarantine text not null,
    acknowledged_at integer
) strict;

-- How many revisions a change wrote. One that wrote none has a 0. When a damaged file is read, this is what
-- proves that all of a change is there. An older release leaves it out, and then nothing proves it.
alter table changes add column wrote integer;
update changes set wrote = (select count(*) from revisions where revisions.seq = changes.seq);
