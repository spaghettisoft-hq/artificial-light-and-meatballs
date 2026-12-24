-- The paid jobs of an approval, and the approvals that can still run out.
create index jobs_by_approval on entities ((data -> 'paid' ->> 'approvalId'))
    where kind = 'job' and data -> 'paid' is not null;
create index open_approvals on entities (id)
    where kind = 'approval' and data ->> 'status' in ('requested', 'approved');
-- A quote starts takes once.
create index jobs_by_quote on entities ((data -> 'input' ->> 'quoteId'))
    where kind = 'job' and data -> 'paid' is not null;
create index entities_by_kind on entities (kind);
