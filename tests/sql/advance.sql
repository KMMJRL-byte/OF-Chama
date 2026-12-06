do $$ declare d date; begin
  for d in select generate_series('2027-02-20'::date,'2027-03-05'::date,'1 day')::date loop
    perform set_config('test.today', d::text, false); perform daily_job(); end loop; end $$;
set test.today='2027-03-05';
set request.jwt.claims = '{"email":"treas@x.com"}'; set role authenticated;
select record_payment(4, 10500, '2027-03-05', 'bank', 'FT2706412345', null, null, null);
reset role;
select full_name, deposits, arrears, due_soon, fines_owed, credit from member_balances where id=4;
do $$ declare d date; begin
  for d in select generate_series('2027-03-06'::date,'2027-04-20'::date,'1 day')::date loop
    perform set_config('test.today', d::text, false); perform daily_job(); end loop; end $$;
\echo '--- after April 20 (expect deposits 14000, arrears 0, fines 0, credit 3000):'
select full_name, deposits, arrears, due_soon, fines_owed, credit from member_balances where id=4;
