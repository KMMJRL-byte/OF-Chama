-- Example: add the three officials and members. Edit names, phones and emails, then run.
-- Phones in international form without '+': 2547XXXXXXXX.
-- start_month = the first month the app should raise contributions for (go-live month).

update public.settings set chama_name = 'Our Family Chama', start_month = '2027-01-01';

insert into public.members (member_no, full_name, phone, email, role, opening_deposits) values
  (1, 'Chair Name',     '254700000001', 'chair@example.com',     'chair',     0),
  (2, 'Treasurer Name', '254700000002', 'treasurer@example.com', 'treasurer', 0),
  (3, 'Secretary Name', '254700000003', 'secretary@example.com', 'secretary', 0),
  (4, 'Member Four',    '254700000004', 'member4@example.com',   'member',    0);
-- ...add the rest of the members the same way, or later from the app's Members screen.

-- Raise this month's contributions straight away (the daily job also does this):
select public.daily_job();
