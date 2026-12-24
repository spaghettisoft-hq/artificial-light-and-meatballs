-- Whether these bytes are a photo of a real person. Every asset with them says the same.
alter table blobs add column is_photo boolean not null default false;
