-- READ ONLY — run before merging or executing attendance migrations.
-- Returns no member names or individual attendance records.
select jsonb_pretty(jsonb_build_object(
 'duplicate_regular_class_groups', (
   select count(*) from (
     select organization_id,user_id,checkin_date,assigned_class_id
     from public.checkins where user_id is not null and assigned_class_id is not null
     group by organization_id,user_id,checkin_date,assigned_class_id having count(*)>1
   ) d
 ),
 'prior_attended_bookings', (select count(*) from public.bookings where status='attended'),
 'booking_services', (select jsonb_agg(row_to_json(x)) from (
   select service,count(*) schedules from public.booking_schedules where enabled group by service
 ) x),
 'regular_class_types', (select jsonb_agg(row_to_json(x)) from (
   select class_type,count(*) schedules from public.class_schedule group by class_type
 ) x),
 'strength_slots_exactly_mapped',(
   select count(*) from public.booking_schedules b where b.enabled and b.service='strength'
    and exists(select 1 from public.class_schedule c where c.organization_id=b.organization_id
      and c.class_type=b.service and c.day_of_week=b.weekday and c.start_time=b.start_time)
 ),
 'attendance_functions', (
   select jsonb_object_agg(p.proname,md5(pg_get_functiondef(p.oid)))
   from pg_proc p join pg_namespace n on n.oid=p.pronamespace
   where n.nspname='public' and p.proname in ('booking_set_status','prevent_duplicate_daily_checkin',
     'process_membership_checkin','trigger_process_membership_checkin','delete_checkin_v23','set_checkin_organization',
     'audit_checkin_class_assignment')
 ),
 'expected_function_hashes_dec09',jsonb_build_object('audit_checkin_class_assignment','4f7b3e6bcc88a8f2fe84dd5a5fdec86f','booking_set_status','41b246e0b2d7e7107134a0ae8752f6da','delete_checkin_v23','3bc2a0f5ca41fd314f53c47aaba89b66','prevent_duplicate_daily_checkin','943f5dd9c573a0b1ba2d5d70707c4cec','process_membership_checkin','938df1e598f68e21a6c2a701ceaa1370','set_checkin_organization','f87de9a2063318d0b3fe58679a98bd7d','trigger_process_membership_checkin','b3d3c291bbc86403cdd07ca55b6efed2'),
 'checkin_triggers',(select jsonb_agg(pg_get_triggerdef(t.oid)) from pg_trigger t
   where t.tgrelid='public.checkins'::regclass and not t.tgisinternal),
 'checkin_policies',(select jsonb_agg(row_to_json(p)) from pg_policies p
   where p.schemaname='public' and p.tablename='checkins'),
 'checkin_indexes',(select jsonb_agg(indexdef) from pg_indexes where schemaname='public' and tablename='checkins'),
 'checkin_columns',(select jsonb_agg(column_name order by ordinal_position) from information_schema.columns
   where table_schema='public' and table_name='checkins')
));
