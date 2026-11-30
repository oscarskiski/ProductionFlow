-- 04 — Secure push notifications (run together with the new push keys).
-- First store the shared secret in the Vault (one-off script kept OUTSIDE the
-- project, next to the new keys):
--   select vault.create_secret('<secret>', 'push_webhook_secret');
--
-- Then this script:
--   * makes the message trigger send that secret to the send-push function
--     (which now refuses calls without it), instead of the public key;
--   * deletes the old device subscriptions — they were made with the leaked
--     key and can't receive pushes signed with the new one. Each device turns
--     notifications on again once.

begin;

do $$
begin
  if not exists (select 1 from vault.secrets where name = 'push_webhook_secret') then
    raise exception 'Run the Vault step first: push_webhook_secret is missing';
  end if;
end $$;

create or replace function public.notify_new_message()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_secret text;
begin
  select decrypted_secret into v_secret
    from vault.decrypted_secrets
   where name = 'push_webhook_secret';

  perform net.http_post(
    url := 'https://oevjemzjuorbcklkxity.supabase.co/functions/v1/send-push',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-push-secret', v_secret
    ),
    body := jsonb_build_object('record', row_to_json(NEW))
  );
  return NEW;
end;
$$;

revoke all on function public.notify_new_message() from public, anon, authenticated;

delete from public.push_subscriptions;

commit;

select (select count(*) from vault.secrets where name = 'push_webhook_secret') as secret_stored,
       (select count(*) from public.push_subscriptions) as subscriptions_left;
