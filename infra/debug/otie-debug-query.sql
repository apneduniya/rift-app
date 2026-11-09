-- Otie debug lookup: metadata only (ADR-0013), read-only. :'who' is a user id, a WhatsApp number
-- Times are UTC.
-- or a sign-in email; :'check' picks the section (all, account, box, plans, apps, turns, outbox, browser).
set session characteristics as transaction read only;
\set ON_ERROR_STOP 1
\pset footer off
select coalesce(string_agg(distinct u.id::text, ','), '') as ids from app.users u
  where u.id::text = lower(:'who')
     or u.id in (select user_id from app.auth_identities where lower(email) = lower(:'who'))
     or (:'who' ~ '^\+?[0-9]{8,15}$' and u.id in (
          select user_id from app.channel_identities where channel = 'whatsapp'
            and regexp_replace(external_id, '@.*$', '') ~ '^\+?[0-9]+$'
            and regexp_replace(regexp_replace(external_id, '@.*$', ''), '\D', '', 'g') = regexp_replace(:'who', '\D', '', 'g'))) \gset
select coalesce(string_agg(distinct m.household_id::text, ','), '') as fams from app.household_members m
  where m.user_id = any(string_to_array(:'ids', ',')::uuid[]) \gset
\echo '== matched users'
select cardinality(string_to_array(:'ids', ',')) as matched;
select (:'check' in ('all','account')) as on \gset s_
\if :s_on
\echo '== account'
select u.id as user_id, encode(sha256(('otie:log:' || u.id)::bytea), 'hex')::char(16) as log_user,
  u.status, u.onboarding_step, u.time_zone, u.created_at::timestamp(0),
  h.id as household_id, m.role,
  (select count(*) from app.household_members x where x.household_id = h.id) as members,
  (select string_agg(provider::text, ',') from app.auth_identities a where a.user_id = u.id) as sign_in,
  (select bool_or(verified_at is not null) from app.channel_identities c where c.user_id = u.id and c.channel = 'whatsapp') as whatsapp_linked,
  (select right(min(external_id), 4) from app.channel_identities c where c.user_id = u.id and c.channel = 'whatsapp') as wa_last4
from app.users u
left join app.household_members m on m.user_id = u.id left join app.households h on h.id = m.household_id
where u.id = any(string_to_array(:'ids', ',')::uuid[]);
\endif
select (:'check' in ('all','box')) as on \gset s_
\if :s_on
\echo '== box'
select b.id as box_id, b.external_id, b.driver, b.status, b.size_class, b.last_used_at::timestamp(0),
  b.usage_oom_streak, b.destroy_requested_at is not null as destroy_requested, b.destroy_error
from app.boxes b where b.household_id = any(string_to_array(:'fams', ',')::uuid[]);
\endif
select (:'check' in ('all','plans')) as on \gset s_
\if :s_on
\echo '== plans (own and shared with the family)'
select p.provider, p.plan_type, p.status, p.shared_with_household as shared,
  p.owner_user_id = any(string_to_array(:'ids', ',')::uuid[]) as own, p.preferred, p.limited_until::timestamp(0), p.signed_in_at::timestamp(0)
from app.ai_plans p where p.owner_user_id = any(string_to_array(:'ids', ',')::uuid[])
   or (p.shared_with_household and p.household_id = any(string_to_array(:'fams', ',')::uuid[]));
\endif
select (:'check' in ('all','apps')) as on \gset s_
\if :s_on
\echo '== apps'
select a.toolkit, a.status, a.email is not null as has_address, a.sharing, a.external_account_id,
  a.created_at::timestamp(0), a.updated_at::timestamp(0)
from app.connected_accounts a where a.user_id = any(string_to_array(:'ids', ',')::uuid[]) order by a.created_at;
\endif
select (:'check' in ('all','turns')) as on \gset s_
\if :s_on
\echo '== last 25 turns'
select t.created_at::timestamp(0), t.status, t.provider, t.outcome->>'errorCode' as error_code,
  round(extract(epoch from t.updated_at - t.created_at)) as secs, t.tainted_at is not null as tainted, t.id
from app.turns t where t.user_id = any(string_to_array(:'ids', ',')::uuid[]) order by t.created_at desc limit 25;
\endif
select (:'check' in ('all','outbox')) as on \gset s_
\if :s_on
\echo '== last 20 outbox messages'
select o.created_at::timestamp(0), o.status, o.attempts, o.proactive, left(o.error, 80) as error
from app.outbox_messages o where o.user_id = any(string_to_array(:'ids', ',')::uuid[]) order by o.created_at desc limit 20;
\endif
select (:'check' in ('all','browser')) as on \gset s_
\if :s_on
\echo '== last 10 browser tasks (family)'
select bt.created_at::timestamp(0), bt.purpose, bt.state,
  bt.finished_at::timestamp(0)
from app.browser_tasks bt where bt.household_id = any(string_to_array(:'fams', ',')::uuid[]) order by bt.created_at desc limit 10;
\endif
