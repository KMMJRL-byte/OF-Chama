-- =====================================================================
-- Family Chama App - Phase 1 (Core) database schema for Supabase
-- Run this whole file once in Supabase: SQL Editor -> New query -> Run.
-- It is safe to re-run on an empty project only.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. Settings (one row). Change values in Table Editor -> settings.
-- ---------------------------------------------------------------------
create table public.settings (
  id            int primary key default 1 check (id = 1),
  chama_name    text          not null default 'Family Chama',
  contribution  numeric(12,2) not null default 3500,   -- KES per member per month
  due_day       int           not null default 15 check (due_day between 1 and 27),
  fine_amount   numeric(12,2) not null default 500,    -- KES per late month
  fine_repeats  boolean       not null default true,   -- fine again each month still unpaid
  start_month   date          not null default date_trunc('month', now() at time zone 'Africa/Nairobi')::date,
  bank_name     text          not null default 'Co-op Bank'
);
insert into public.settings default values;

-- ---------------------------------------------------------------------
-- 2. Members and the names/numbers they appear under in SMS
-- ---------------------------------------------------------------------
create table public.members (
  id               bigint generated always as identity primary key,
  member_no        int unique,
  full_name        text not null,
  phone            text,                       -- 2547XXXXXXXX or 2541XXXXXXXX
  email            text unique,                -- used to sign in
  role             text not null default 'member'
                   check (role in ('member','treasurer','secretary','chair')),
  status           text not null default 'active' check (status in ('active','inactive')),
  joined_on        date not null default (now() at time zone 'Africa/Nairobi')::date,
  opening_deposits numeric(12,2) not null default 0,  -- deposits before go-live
  created_at       timestamptz not null default now()
);
create unique index members_email_lower on public.members (lower(email));

create table public.member_aliases (
  id        bigint generated always as identity primary key,
  member_id bigint not null references public.members(id) on delete cascade,
  alias     text not null,            -- e.g. 'JANE W' or '254712345678'
  created_at timestamptz not null default now()
);
create unique index member_aliases_alias on public.member_aliases (upper(alias));

-- ---------------------------------------------------------------------
-- 3. Money owed: monthly dues and fines
-- ---------------------------------------------------------------------
create table public.dues (
  id         bigint generated always as identity primary key,
  member_id  bigint not null references public.members(id),
  period     date   not null,                        -- first day of the month
  kind       text   not null default 'contribution'
             check (kind in ('contribution','opening_arrears')),
  amount     numeric(12,2) not null check (amount > 0),
  due_date   date   not null,
  note       text,
  created_at timestamptz not null default now(),
  unique (member_id, period, kind)
);

create table public.fines (
  id            bigint generated always as identity primary key,
  member_id     bigint not null references public.members(id),
  due_id        bigint references public.dues(id),   -- null for manual fines
  fine_date     date not null,
  amount        numeric(12,2) not null check (amount > 0),
  reason        text not null,
  cleared       boolean not null default false,       -- set by the app: due was in fact paid on time
  waived        boolean not null default false,       -- set by chair/secretary
  waived_reason text,
  waived_by     text,
  waived_at     timestamptz,
  created_at    timestamptz not null default now(),
  unique (due_id, fine_date)
);

-- ---------------------------------------------------------------------
-- 4. Money in: payments, and how each one is applied (allocations)
-- ---------------------------------------------------------------------
create table public.payments (
  id              bigint generated always as identity primary key,
  member_id       bigint not null references public.members(id),
  amount          numeric(12,2) not null check (amount > 0),
  paid_on         date not null,
  channel         text not null check (channel in ('mpesa','bank','cash','other')),
  reference       text,
  raw_sms         text,
  note            text,
  recorded_by     text,
  recorded_at     timestamptz not null default now(),
  reversed        boolean not null default false,
  reversed_reason text,
  reversed_by     text,
  reversed_at     timestamptz
);
-- A reference can only be on file once (unless that payment was reversed).
create unique index payments_reference_once
  on public.payments (upper(reference)) where reference is not null and not reversed;

-- Allocations are recalculated by the app; never edited by hand.
create table public.allocations (
  id         bigint generated always as identity primary key,
  payment_id bigint not null references public.payments(id) on delete cascade,
  due_id     bigint references public.dues(id),
  fine_id    bigint references public.fines(id),
  amount     numeric(12,2) not null check (amount > 0),
  check ((due_id is null) <> (fine_id is null))
);
create index allocations_payment on public.allocations (payment_id);
create index allocations_due on public.allocations (due_id);
create index allocations_fine on public.allocations (fine_id);

-- Pasted SMS waiting for the treasurer (the Unmatched queue)
create table public.sms_inbox (
  id          bigint generated always as identity primary key,
  raw         text not null,
  parsed      jsonb,
  status      text not null default 'pending' check (status in ('pending','saved','ignored')),
  payment_id  bigint references public.payments(id),
  created_by  text,
  created_at  timestamptz not null default now()
);

-- ---------------------------------------------------------------------
-- 5. Audit log
-- ---------------------------------------------------------------------
create table public.audit_log (
  id         bigint generated always as identity primary key,
  at         timestamptz not null default now(),
  actor      text,
  table_name text not null,
  action     text not null,
  row_id     bigint,
  old_row    jsonb,
  new_row    jsonb
);

-- ---------------------------------------------------------------------
-- 6. Helper functions: who is signed in, and what is "today" in Kenya
-- ---------------------------------------------------------------------
create or replace function public.kenya_today() returns date
language sql stable as $$ select (now() at time zone 'Africa/Nairobi')::date $$;

create or replace function public.current_email() returns text
language sql stable as $$ select lower(coalesce(auth.jwt() ->> 'email', '')) $$;

create or replace function public.current_member_id() returns bigint
language sql stable security definer set search_path = public as $$
  select id from public.members
  where lower(email) = public.current_email() and status = 'active'
$$;

create or replace function public.my_role() returns text
language sql stable security definer set search_path = public as $$
  select role from public.members
  where lower(email) = public.current_email() and status = 'active'
$$;

create or replace function public.is_official() returns boolean
language sql stable as $$ select coalesce(public.my_role() in ('treasurer','secretary','chair'), false) $$;

create or replace function public.is_treasurer() returns boolean
language sql stable as $$ select coalesce(public.my_role() = 'treasurer', false) $$;

-- ---------------------------------------------------------------------
-- 7. Views (respect row-level security of the person asking)
-- ---------------------------------------------------------------------
create view public.due_status with (security_invoker = true) as
select d.*,
       coalesce(a.paid, 0)                         as paid,
       d.amount - coalesce(a.paid, 0)              as balance,
       case when coalesce(a.paid, 0) >= d.amount then a.last_paid_on end as paid_on
from public.dues d
left join (
  select al.due_id, sum(al.amount) as paid, max(p.paid_on) as last_paid_on
  from public.allocations al
  join public.payments p on p.id = al.payment_id
  where al.due_id is not null
  group by al.due_id
) a on a.due_id = d.id;

create view public.fine_status with (security_invoker = true) as
select f.*,
       coalesce(a.paid, 0)              as paid,
       case when f.waived or f.cleared then 0
            else f.amount - coalesce(a.paid, 0) end as balance
from public.fines f
left join (
  select fine_id, sum(amount) as paid
  from public.allocations where fine_id is not null group by fine_id
) a on a.fine_id = f.id;

create view public.member_balances with (security_invoker = true) as
select m.id, m.member_no, m.full_name, m.phone, m.email, m.role, m.status,
  m.opening_deposits
    + coalesce((select sum(paid) from public.due_status ds where ds.member_id = m.id), 0)
    as deposits,
  coalesce((select sum(balance) from public.due_status ds
            where ds.member_id = m.id and ds.due_date < public.kenya_today()), 0) as arrears,
  coalesce((select sum(balance) from public.due_status ds
            where ds.member_id = m.id and ds.due_date >= public.kenya_today()), 0) as due_soon,
  coalesce((select sum(balance) from public.fine_status fs where fs.member_id = m.id), 0) as fines_owed,
  coalesce((select sum(amount) from public.payments p where p.member_id = m.id and not p.reversed), 0)
    - coalesce((select sum(al.amount) from public.allocations al
                join public.payments p on p.id = al.payment_id
                where p.member_id = m.id and not p.reversed), 0) as credit
from public.members m;

-- ---------------------------------------------------------------------
-- 8. The rules engine (internal; not callable from the app)
-- ---------------------------------------------------------------------

-- Re-apply all of a member's payments, oldest first:
--   1) unpaid contributions, oldest first; 2) fines, oldest first;
--   anything left stays as credit and pays the next month's due.
-- Fines are cleared automatically when the due turns out to have been paid on time.
create or replace function public.reallocate(p_member bigint) returns void
language plpgsql security definer set search_path = public as $$
declare
  pay record; d record; f record;
  rem numeric; take numeric;
begin
  delete from allocations al using payments p
   where al.payment_id = p.id and p.member_id = p_member;

  -- Pass 1: dues
  for pay in select id, amount from payments
             where member_id = p_member and not reversed
             order by paid_on, id loop
    rem := pay.amount;
    for d in select du.id,
                    du.amount - coalesce((select sum(amount) from allocations where due_id = du.id), 0) as owed
             from dues du where du.member_id = p_member
             order by du.due_date, du.id loop
      exit when rem <= 0;
      continue when d.owed <= 0;
      take := least(rem, d.owed);
      insert into allocations (payment_id, due_id, amount) values (pay.id, d.id, take);
      rem := rem - take;
    end loop;
  end loop;

  -- Fines whose due was fully paid before the fine date are cleared (and un-cleared if not).
  update fines fi
     set cleared = (ds.paid_on is not null and ds.paid_on < fi.fine_date)
    from due_status ds
   where ds.id = fi.due_id and fi.member_id = p_member;

  -- Pass 2: fines, from what is left of each payment
  for pay in select p.id,
                    p.amount - coalesce((select sum(amount) from allocations where payment_id = p.id), 0) as left_over
             from payments p
             where p.member_id = p_member and not p.reversed
             order by p.paid_on, p.id loop
    rem := pay.left_over;
    continue when rem <= 0;
    for f in select fi.id,
                    fi.amount - coalesce((select sum(amount) from allocations where fine_id = fi.id), 0) as owed
             from fines fi
             where fi.member_id = p_member and not fi.waived and not fi.cleared
             order by fi.fine_date, fi.id loop
      exit when rem <= 0;
      continue when f.owed <= 0;
      take := least(rem, f.owed);
      insert into allocations (payment_id, fine_id, amount) values (pay.id, f.id, take);
      rem := rem - take;
    end loop;
  end loop;
end $$;

create or replace function public.reallocate_all() returns void
language plpgsql security definer set search_path = public as $$
declare m record;
begin
  for m in select id from members loop perform reallocate(m.id); end loop;
end $$;

-- Raise the monthly contribution for every active member, for every month
-- from settings.start_month up to the month of p_through. Safe to run repeatedly.
create or replace function public.raise_dues(p_through date default public.kenya_today()) returns int
language plpgsql security definer set search_path = public as $$
declare s settings; mon date; n int := 0; k int;
begin
  select * into s from settings where id = 1;
  for mon in select generate_series(s.start_month, date_trunc('month', p_through)::date, interval '1 month')::date loop
    insert into dues (member_id, period, kind, amount, due_date)
    select m.id, mon, 'contribution', s.contribution, make_date(extract(year from mon)::int, extract(month from mon)::int, s.due_day)
      from members m
     where m.status = 'active'
       and date_trunc('month', m.joined_on)::date <= mon
    on conflict (member_id, period, kind) do nothing;
    get diagnostics k = row_count;
    n := n + k;
  end loop;
  return n;
end $$;

-- Charge the late fine for every contribution not fully paid by its due date.
-- With fine_repeats on, a further fine is charged each month it stays unpaid.
create or replace function public.apply_fines(p_as_of date default public.kenya_today()) returns int
language plpgsql security definer set search_path = public as $$
declare s settings; d record; fd date; n int := 0; k int;
begin
  select * into s from settings where id = 1;
  for d in select * from due_status where kind = 'contribution' and due_date < p_as_of loop
    for fd in select (generate_series(d.period, date_trunc('month', p_as_of)::date, interval '1 month')::date
                      + (s.due_day) )::date loop
      -- fd = the day after the due day in each month (e.g. the 16th)
      exit when fd > p_as_of;
      if fd <= d.due_date then continue; end if;
      if d.paid_on is not null and d.paid_on < fd then exit; end if;   -- paid before this fine date
      insert into fines (member_id, due_id, fine_date, amount, reason)
      values (d.member_id, d.id, fd, s.fine_amount,
              'Late contribution for ' || to_char(d.period, 'Mon YYYY'))
      on conflict (due_id, fine_date) do nothing;
      get diagnostics k = row_count;
      n := n + k;
      exit when not s.fine_repeats;
    end loop;
  end loop;
  return n;
end $$;

-- Runs every day (see cron.sql): raise dues, apply credit, charge fines, apply credit again.
create or replace function public.daily_job() returns text
language plpgsql security definer set search_path = public as $$
declare a int; b int;
begin
  a := raise_dues(kenya_today());
  perform reallocate_all();
  b := apply_fines(kenya_today());
  perform reallocate_all();
  return format('dues raised: %s, fines charged: %s', a, b);
end $$;

-- ---------------------------------------------------------------------
-- 9. Actions the app can call (each checks the caller's role)
-- ---------------------------------------------------------------------
create or replace function public.record_payment(
  p_member_id bigint, p_amount numeric, p_paid_on date, p_channel text,
  p_reference text default null, p_raw_sms text default null,
  p_note text default null, p_inbox_id bigint default null
) returns bigint
language plpgsql security definer set search_path = public as $$
declare new_id bigint;
begin
  if not is_treasurer() then raise exception 'Only the treasurer can record payments'; end if;
  if p_amount is null or p_amount <= 0 then raise exception 'Amount must be more than zero'; end if;
  if p_paid_on is null or p_paid_on > kenya_today() then raise exception 'Payment date is missing or in the future'; end if;
  if nullif(trim(p_reference), '') is not null and exists (
       select 1 from payments where upper(reference) = upper(trim(p_reference)) and not reversed) then
    raise exception 'Duplicate: reference % is already recorded', upper(trim(p_reference));
  end if;

  insert into payments (member_id, amount, paid_on, channel, reference, raw_sms, note, recorded_by)
  values (p_member_id, p_amount, p_paid_on, p_channel,
          nullif(upper(trim(p_reference)), ''), p_raw_sms, p_note, current_email())
  returning id into new_id;

  if p_inbox_id is not null then
    update sms_inbox set status = 'saved', payment_id = new_id where id = p_inbox_id;
  end if;

  perform reallocate(p_member_id);
  perform apply_fines(kenya_today());
  perform reallocate(p_member_id);
  return new_id;
end $$;

create or replace function public.reverse_payment(p_payment_id bigint, p_reason text) returns void
language plpgsql security definer set search_path = public as $$
declare m bigint;
begin
  if not is_treasurer() then raise exception 'Only the treasurer can reverse payments'; end if;
  if coalesce(trim(p_reason), '') = '' then raise exception 'A reason is required'; end if;
  update payments set reversed = true, reversed_reason = p_reason,
                      reversed_by = current_email(), reversed_at = now()
   where id = p_payment_id and not reversed
  returning member_id into m;
  if m is null then raise exception 'Payment not found or already reversed'; end if;
  perform reallocate(m);
  perform apply_fines(kenya_today());
  perform reallocate(m);
end $$;

-- Chair or secretary waive a fine (the treasurer, who records money, cannot).
create or replace function public.waive_fine(p_fine_id bigint, p_reason text) returns void
language plpgsql security definer set search_path = public as $$
declare m bigint;
begin
  if coalesce(my_role() in ('chair','secretary'), false) = false then
    raise exception 'Only the chair or secretary can waive a fine';
  end if;
  if coalesce(trim(p_reason), '') = '' then raise exception 'A reason is required'; end if;
  update fines set waived = true, waived_reason = p_reason, waived_by = current_email(), waived_at = now()
   where id = p_fine_id and not waived
  returning member_id into m;
  if m is null then raise exception 'Fine not found or already waived'; end if;
  perform reallocate(m);
end $$;

-- Opening arrears at go-live, or a manual fine (e.g. a fine from before the app).
create or replace function public.add_charge(
  p_member_id bigint, p_kind text, p_amount numeric, p_date date, p_note text
) returns bigint
language plpgsql security definer set search_path = public as $$
declare new_id bigint;
begin
  if not is_treasurer() then raise exception 'Only the treasurer can add charges'; end if;
  if p_amount is null or p_amount <= 0 then raise exception 'Amount must be more than zero'; end if;
  if p_kind = 'opening_arrears' then
    insert into dues (member_id, period, kind, amount, due_date, note)
    values (p_member_id, date_trunc('month', p_date)::date, 'opening_arrears', p_amount, p_date, p_note)
    returning id into new_id;
  elsif p_kind = 'fine' then
    insert into fines (member_id, fine_date, amount, reason)
    values (p_member_id, p_date, p_amount, coalesce(nullif(trim(p_note), ''), 'Manual fine'))
    returning id into new_id;
  else
    raise exception 'Unknown charge type %', p_kind;
  end if;
  perform reallocate(p_member_id);
  return new_id;
end $$;

-- Chama totals every signed-in member may see.
create or replace function public.chama_summary() returns json
language sql stable security definer set search_path = public as $$
  select case when current_member_id() is null then null else json_build_object(
    'members',        (select count(*) from members where status = 'active'),
    'total_deposits', (select coalesce(sum(deposits), 0) from member_balances),
    'fines_collected',(select coalesce(sum(al.amount), 0) from allocations al
                         join payments p on p.id = al.payment_id
                        where al.fine_id is not null and not p.reversed),
    'total_received', (select coalesce(sum(amount), 0) from payments where not reversed),
    'arrears',        (select coalesce(sum(arrears), 0) from member_balances),
    'members_in_arrears', (select count(*) from member_balances where arrears > 0)
  ) end
$$;

-- ---------------------------------------------------------------------
-- 10. Audit triggers
-- ---------------------------------------------------------------------
create or replace function public.audit() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into audit_log (actor, table_name, action, row_id, old_row, new_row)
  values (coalesce(nullif(current_email(), ''), 'system'), tg_table_name, tg_op,
          coalesce((to_jsonb(new) ->> 'id')::bigint, (to_jsonb(old) ->> 'id')::bigint),
          case when tg_op <> 'INSERT' then to_jsonb(old) end,
          case when tg_op <> 'DELETE' then to_jsonb(new) end);
  return coalesce(new, old);
end $$;

create trigger audit_members  after insert or update or delete on public.members        for each row execute function public.audit();
create trigger audit_aliases  after insert or update or delete on public.member_aliases for each row execute function public.audit();
create trigger audit_dues     after insert or update or delete on public.dues           for each row execute function public.audit();
create trigger audit_payments after insert or update or delete on public.payments       for each row execute function public.audit();
create trigger audit_settings after update on public.settings                           for each row execute function public.audit();
create trigger audit_fines    after insert or delete on public.fines                    for each row execute function public.audit();
create trigger audit_fines_w  after update of waived on public.fines                    for each row execute function public.audit();

-- ---------------------------------------------------------------------
-- 11. Row-level security: who can see and change what
-- ---------------------------------------------------------------------
alter table public.settings       enable row level security;
alter table public.members        enable row level security;
alter table public.member_aliases enable row level security;
alter table public.dues           enable row level security;
alter table public.fines          enable row level security;
alter table public.payments       enable row level security;
alter table public.allocations    enable row level security;
alter table public.sms_inbox      enable row level security;
alter table public.audit_log      enable row level security;

create policy settings_read on public.settings for select to authenticated
  using (public.current_member_id() is not null);

create policy members_read on public.members for select to authenticated
  using (id = public.current_member_id() or public.is_official());
create policy members_add on public.members for insert to authenticated
  with check (public.is_official());
create policy members_edit on public.members for update to authenticated
  using (public.is_official()) with check (public.is_official());

create policy aliases_read on public.member_aliases for select to authenticated using (public.is_official());
create policy aliases_add  on public.member_aliases for insert to authenticated with check (public.is_official());
create policy aliases_del  on public.member_aliases for delete to authenticated using (public.is_official());

create policy dues_read on public.dues for select to authenticated
  using (member_id = public.current_member_id() or public.is_official());
create policy fines_read on public.fines for select to authenticated
  using (member_id = public.current_member_id() or public.is_official());
create policy payments_read on public.payments for select to authenticated
  using (member_id = public.current_member_id() or public.is_official());
create policy allocations_read on public.allocations for select to authenticated
  using (exists (select 1 from public.payments p where p.id = payment_id
                 and (p.member_id = public.current_member_id() or public.is_official())));

create policy inbox_read on public.sms_inbox for select to authenticated using (public.is_treasurer());
create policy inbox_add  on public.sms_inbox for insert to authenticated with check (public.is_treasurer());
create policy inbox_edit on public.sms_inbox for update to authenticated
  using (public.is_treasurer()) with check (public.is_treasurer());

create policy audit_read on public.audit_log for select to authenticated using (public.is_official());

-- Members cannot be given a new role or deactivated except by officials (policy above);
-- money tables have no insert/update policies: changes only go through the functions above.

-- Internal functions are not callable from the app.
revoke execute on function public.reallocate(bigint)  from public, anon, authenticated;
revoke execute on function public.reallocate_all()    from public, anon, authenticated;
revoke execute on function public.raise_dues(date)     from public, anon, authenticated;
revoke execute on function public.apply_fines(date)    from public, anon, authenticated;
revoke execute on function public.daily_job()          from public, anon, authenticated;
revoke execute on function public.audit()              from public, anon, authenticated;
revoke execute on function public.record_payment(bigint, numeric, date, text, text, text, text, bigint) from public, anon;
revoke execute on function public.reverse_payment(bigint, text) from public, anon;
revoke execute on function public.waive_fine(bigint, text)      from public, anon;
revoke execute on function public.add_charge(bigint, text, numeric, date, text) from public, anon;
revoke execute on function public.chama_summary()              from public, anon;
grant execute on function public.record_payment(bigint, numeric, date, text, text, text, text, bigint) to authenticated;
grant execute on function public.reverse_payment(bigint, text) to authenticated;
grant execute on function public.waive_fine(bigint, text)      to authenticated;
grant execute on function public.add_charge(bigint, text, numeric, date, text) to authenticated;
grant execute on function public.chama_summary()              to authenticated;
