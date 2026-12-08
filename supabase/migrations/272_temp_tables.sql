-- 272: temporary tables for peak hours. One tap adds a table (X1, X2 ...) from the order screen; it can be removed when it is free.
alter table public.dining_tables add column if not exists is_temporary boolean not null default false;

create or replace function public.add_temp_table(p_seats int default 4)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $$
declare
  v_user uuid := app.require_permission('order.create');
  v_rest uuid := app.current_restaurant_id();
  v_branch uuid := app.current_branch_id();
  v_n int := 1;
  v_num text;
  v_id uuid;
  v_seats int := greatest(1, least(coalesce(p_seats, 4), 99));
begin
  -- Free temporary tables left over from an earlier rush (idle for 12 hours) are retired first.
  update public.dining_tables t set is_active = false
   where t.branch_id = v_branch and t.is_temporary and t.is_active and t.updated_at < now() - interval '12 hours'
     and not exists (select 1 from public.orders o where o.dining_table_id = t.id and o.payment_status in ('unpaid', 'partial') and o.status <> 'voided');
  loop
    v_num := 'X' || v_n;
    exit when not exists (select 1 from public.dining_tables where branch_id = v_branch and table_number = v_num and is_active);
    v_n := v_n + 1;
    if v_n > 50 then raise exception 'Too many temporary tables are open. Remove some first.'; end if;
  end loop;
  select id into v_id from public.dining_tables where branch_id = v_branch and table_number = v_num;
  if v_id is not null then
    update public.dining_tables set is_active = true, is_temporary = true, seats = v_seats, updated_at = now() where id = v_id;
  else
    insert into public.dining_tables (restaurant_id, branch_id, table_number, seats, is_temporary)
    values (v_rest, v_branch, v_num, v_seats, true) returning id into v_id;
  end if;
  perform app.audit('table.temp_add', 'dining_tables', v_id, jsonb_build_object('table', v_num, 'seats', v_seats), null);
  return jsonb_build_object('id', v_id, 'number', v_num);
end $$;
revoke all on function public.add_temp_table(int) from public, anon;
grant execute on function public.add_temp_table(int) to authenticated, service_role;

create or replace function public.remove_temp_table(p_table uuid)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $$
declare
  v_user uuid := app.require_permission('order.create');
  v_rest uuid := app.current_restaurant_id();
  t public.dining_tables%rowtype;
begin
  select * into t from public.dining_tables where id = p_table and restaurant_id = v_rest and is_active for update;
  if not found then raise exception 'Table not found.'; end if;
  if not t.is_temporary then raise exception 'Only temporary tables can be removed here.'; end if;
  if exists (select 1 from public.orders o where o.dining_table_id = t.id and o.payment_status in ('unpaid', 'partial') and o.status <> 'voided') then
    raise exception 'Table % has an unpaid bill. Settle it first.', t.table_number;
  end if;
  update public.dining_tables set is_active = false, updated_at = now() where id = t.id;
  perform app.audit('table.temp_remove', 'dining_tables', t.id, jsonb_build_object('table', t.table_number), null);
  return jsonb_build_object('table', t.table_number);
end $$;
revoke all on function public.remove_temp_table(uuid) from public, anon;
grant execute on function public.remove_temp_table(uuid) to authenticated, service_role;
