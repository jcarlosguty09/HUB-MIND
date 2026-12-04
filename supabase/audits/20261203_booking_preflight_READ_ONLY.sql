-- Run before either booking migration. No writes.
select table_name,column_name,data_type,udt_name,is_nullable
from information_schema.columns
where table_schema='public' and table_name in ('organizations','organization_members','member_memberships','profiles')
and column_name in ('id','organization_id','user_id','role','is_active','status','starts_at','expires_at','full_name')
order by table_name,column_name;
select role::text,count(*) from public.organization_members
where organization_id='e775f0f4-30e7-48e1-805c-1cd06d85248e' group by role;
select status::text,count(*) from public.member_memberships
where organization_id='e775f0f4-30e7-48e1-805c-1cd06d85248e' group by status;
select exists(select 1 from public.organizations where id='e775f0f4-30e7-48e1-805c-1cd06d85248e') as organization_exists;
