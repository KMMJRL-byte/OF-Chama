\set ON_ERROR_STOP 1
create or replace function public.kenya_today() returns date language sql stable as $$ select coalesce(nullif(current_setting('test.today', true),''), '2027-01-01')::date $$;
update settings set start_month='2027-01-01';
insert into members (member_no, full_name, phone, email, role, joined_on) values
 (1,'Chair A','254700000001','chair@x.com','chair','2026-12-01'),
 (2,'Treasurer B','254700000002','treas@x.com','treasurer','2026-12-01'),
 (3,'Secretary C','254700000003','sec@x.com','secretary','2026-12-01'),
 (4,'Jane Wanjiru','254712345678','jane@x.com','member','2026-12-01'),
 (5,'Early Payer','254700000005','early@x.com','member','2026-12-01');

-- Day by day simulation Jan 1 -> Feb 20
do $$ declare d date; begin
  for d in select generate_series('2027-01-01'::date,'2027-02-19'::date,'1 day')::date loop
    perform set_config('test.today', d::text, false);
    perform daily_job();
  end loop; end $$;

-- Treasurer records: Jane pays 7500 on Feb 20; Early payer paid 7000 on Jan 10 (recorded late, on Feb 20)
set test.today = '2027-02-20';
set request.jwt.claims = '{"email":"treas@x.com"}';
set role authenticated;
select record_payment(4, 7500, '2027-02-20', 'mpesa', 'QAB1C2D3E4', 'raw', null, null) as jane_payment;
select record_payment(5, 7000, '2027-01-10', 'mpesa', 'QZZ9Y8X7W6', 'raw', null, null) as early_payment;
-- duplicate must fail
do $$ begin perform record_payment(5, 7000, '2027-01-10', 'mpesa', 'qzz9y8x7w6', 'raw', null, null); raise exception 'DUP NOT CAUGHT'; exception when others then raise notice 'duplicate rejected: %', sqlerrm; end $$;
reset role;

\echo '--- Jane (expect deposits 7000, arrears 0, fines_owed 1000) and Early payer (expect 7000 deposits, no fines)'
select full_name, deposits, arrears, due_soon, fines_owed, credit from member_balances order by id;
\echo '--- fines'
select member_id, fine_date, amount, cleared, waived from fine_status order by member_id, fine_date;
