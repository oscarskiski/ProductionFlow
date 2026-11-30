-- Migration 022: fire the send-push Edge Function whenever a message is posted.
-- SUPERSEDED by scripts/sql/04_secure_push.sql (the trigger now sends a Vault
-- secret instead of the anon key). Kept for history only - do not run.
-- A database trigger (via pg_net) is more reliable than the dashboard Webhook
-- UI. Run once in the Supabase SQL editor.

create extension if not exists pg_net;

create or replace function public.notify_new_message()
returns trigger
language plpgsql
security definer
as $$
begin
  perform net.http_post(
    url := 'https://oevjemzjuorbcklkxity.supabase.co/functions/v1/send-push',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'apikey', '<anon key removed>',
      'Authorization', 'Bearer <anon key removed>'
    ),
    body := jsonb_build_object('record', row_to_json(NEW))
  );
  return NEW;
end;
$$;

drop trigger if exists on_message_created on public.messages;
create trigger on_message_created
  after insert on public.messages
  for each row execute function public.notify_new_message();
