-- Rollback of 20270114090000_finance_v3_settings_contacts.sql. Refuses to run when it would destroy data (checked table by table); otherwise drops this migration's objects.
-- Apply rollbacks in reverse order (newest first). NOT EXECUTED in the authoring sandbox (no PostgreSQL available).
begin;

do $$
begin
  if to_regclass('finance_v3.contacts_v3') is not null and exists (select 1 from finance_v3.contacts_v3) then
    raise exception 'Rollback refused: finance_v3.contacts_v3 contains rows. Export and clear it deliberately first.' using errcode = 'V3002';
  end if;
  if to_regclass('finance_v3.documents') is not null and exists (select 1 from finance_v3.documents) then
    raise exception 'Rollback refused: finance_v3.documents contains rows. Export and clear it deliberately first.' using errcode = 'V3002';
  end if;
end $$;

do $$
declare r record;
begin
  for r in select p.oid::regprocedure as sig from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where (n.nspname || '.' || p.proname) = any (array['finance_v3.contact_json', 'finance_v3.key_hash', 'finance_v3.minor_unit', 'finance_v3.money_text', 'finance_v3.next_doc_number', 'finance_v3.parse_decimal', 'finance_v3.parse_money', 'finance_v3.profile_json', 'finance_v3.system_account', 'finance_v3.valid_uuid', 'public.fin3_get_org_profile', 'public.fin3_list_contacts', 'public.fin3_update_org_profile', 'public.fin3_upsert_contact', 'public.fin3svc_get_document', 'public.fin3svc_store_document']) loop
    execute format('drop function if exists %s cascade', r.sig);
  end loop;
end $$;

drop table if exists finance_v3.documents cascade;
drop table if exists finance_v3.contacts_v3 cascade;
drop table if exists finance_v3.doc_counters cascade;
alter table finance_v3.org_settings drop column if exists studio_name;
alter table finance_v3.org_settings drop column if exists studio_address;
alter table finance_v3.org_settings drop column if exists studio_email;
alter table finance_v3.org_settings drop column if exists studio_phone;
alter table finance_v3.org_settings drop column if exists studio_tax_id;
alter table finance_v3.org_settings drop column if exists brand_color;
alter table finance_v3.org_settings drop column if exists invoice_prefix;
alter table finance_v3.org_settings drop column if exists receipt_prefix;
alter table finance_v3.org_settings drop column if exists default_payment_terms_days;
alter table finance_v3.org_settings drop column if exists invoice_approval_required;
alter table finance_v3.org_settings drop column if exists four_eyes_payments;
alter table finance_v3.org_settings drop column if exists is_sandbox;
alter table finance_v3.org_settings drop column if exists payment_instructions;
alter table finance_v3.org_settings drop column if exists email_from_name;
alter table finance_v3.org_settings drop column if exists email_from_address;
alter table finance_v3.org_settings drop column if exists email_reply_to;
alter table finance_v3.org_settings drop column if exists collect_currencies;
delete from finance_v3.schema_version where version = '20270114090000';

commit;
