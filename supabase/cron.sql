-- Run AFTER schema.sql, once pg_cron is enabled
-- (Supabase: Database -> Extensions -> search "pg_cron" -> enable).
-- Runs every day at 00:05 Kenya time (21:05 UTC the day before).
select cron.schedule('chama-daily-job', '5 21 * * *', $$ select public.daily_job(); $$);

-- To check it ran:    select * from cron.job_run_details order by start_time desc limit 5;
-- To run it now:      select public.daily_job();
