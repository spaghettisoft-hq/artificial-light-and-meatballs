-- Every media request asks whether its bytes are an old copy of one of these.
create index silent_assets on entities (id)
    where kind = 'asset' and data -> 'silentOnly' = 'true';
