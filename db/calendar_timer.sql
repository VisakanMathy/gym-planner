-- Once a minute, while anyone is connected: ask the google-calendar service to look for changes on either side.
-- Run once on the live database, after storing two secrets in Supabase's Vault: calendar_url and calendar_timer_key.
create extension if not exists pg_cron;
create extension if not exists pg_net;
select cron.schedule('google-calendar', '* * * * *', $$
  select net.http_post(url := (select decrypted_secret from vault.decrypted_secrets where name = 'calendar_url'),
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-timer-key', (select decrypted_secret from vault.decrypted_secrets where name = 'calendar_timer_key')), body := '{}'::jsonb)
  where exists (select 1 from public.integrations where status = 'connected')
$$);
