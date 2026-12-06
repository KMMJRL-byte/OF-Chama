set test.today = '2027-02-20';
set request.jwt.claims = '{"email":"jane@x.com"}';
set role authenticated;
\echo '--- Jane sees members rows (expect 1):'
select count(*) from members;
\echo '--- Jane sees payments (expect only member 4):'
select distinct member_id from payments;
\echo '--- Jane balances rows (expect 1):'
select full_name, deposits from member_balances;
\echo '--- Jane summary:'
select chama_summary();
do $$ begin perform record_payment(4, 100, '2027-02-20', 'cash', null, null, null, null); raise exception 'NOT BLOCKED'; exception when others then raise notice 'member blocked: %', sqlerrm; end $$;
do $$ begin insert into payments(member_id,amount,paid_on,channel) values (4,1,'2027-02-01','cash'); raise exception 'NOT BLOCKED'; exception when others then raise notice 'direct insert blocked: %', sqlerrm; end $$;
do $$ begin update members set role='chair' where id=4; if found then raise exception 'ROLE CHANGE NOT BLOCKED'; end if; raise notice 'self-promotion had no effect'; end $$;
reset role;

\echo '--- Treasurer cannot waive; secretary can'
set request.jwt.claims = '{"email":"treas@x.com"}'; set role authenticated;
do $$ begin perform waive_fine((select id from fines where member_id=4 order by id limit 1), 'test'); raise exception 'NOT BLOCKED'; exception when others then raise notice 'treasurer waive blocked: %', sqlerrm; end $$;
reset role;
set request.jwt.claims = '{"email":"sec@x.com"}'; set role authenticated;
select waive_fine((select id from fines where member_id=4 and fine_date='2027-02-16' order by id desc limit 1), 'Family emergency');
reset role;
select full_name, fines_owed from member_balances where id=4;

\echo '--- Reverse the early payment: fines come back'
set request.jwt.claims = '{"email":"treas@x.com"}'; set role authenticated;
select reverse_payment(2, 'Wrong member');
reset role;
select full_name, deposits, arrears, fines_owed from member_balances where id=5;
\echo '--- Re-record same reference after reversal is allowed'
set role authenticated;
select record_payment(5, 7000, '2027-01-10', 'mpesa', 'QZZ9Y8X7W6', 'raw', null, null);
reset role;
select full_name, deposits, arrears, fines_owed from member_balances where id=5;
\echo '--- anon sees nothing'
reset request.jwt.claims; set role anon;
select count(*) from members;
reset role;
\echo '--- audit rows'
select table_name, action, count(*) from audit_log group by 1,2 order by 1,2;
\echo '--- March: advance credit test. Jane pays 10500 on Mar 5 covering Mar + Apr + fines owed?'
