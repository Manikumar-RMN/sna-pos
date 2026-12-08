-- 273: temporary tables, second step.
-- 1) add_temp_table(p_seats, p_name): seats from the guest count and an optional name (e.g. "Garden 1"); without a name it is X1, X2 ...
-- 2) A temporary table is retired by itself the moment its last open bill is paid, voided or moved away.

create or replace function public.add_temp_table(p_seats int, p_name text)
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
  v_num text := nullif(btrim(coalesce(p_name, '')), '');
  v_id uuid;
  v_seats int := greatest(1, least(coalesce(p_seats, 4), 99));
begin
  update public.dining_tables t set is_active = false
   where t.branch_id = v_branch and t.is_temporary and t.is_active and t.updated_at < now() - interval '12 hours'
     and not exists (select 1 from public.orders o where o.dining_table_id = t.id and o.payment_status in ('unpaid', 'partial') and o.status <> 'voided');
  if v_num is not null then
    if length(v_num) > 12 then raise exception 'Keep the table name to 12 letters or fewer.'; end if;
    if exists (select 1 from public.dining_tables where branch_id = v_branch and lower(table_number) = lower(v_num) and is_active) then
      raise exception 'A table called % already exists. Choose another name.', v_num;
    end if;
    select id into v_id from public.dining_tables where branch_id = v_branch and lower(table_number) = lower(v_num) and not is_active limit 1;
    if v_id is not null and not exists (select 1 from public.dining_tables where id = v_id and is_temporary) then
      raise exception 'The name % belongs to a regular table that is switched off. Choose another name.', v_num;
    end if;
  else
    loop
      v_num := 'X' || v_n;
      exit when not exists (select 1 from public.dining_tables where branch_id = v_branch and table_number = v_num and is_active);
      v_n := v_n + 1;
      if v_n > 50 then raise exception 'Too many temporary tables are open. Remove some first.'; end if;
    end loop;
    select id into v_id from public.dining_tables where branch_id = v_branch and table_number = v_num;
  end if;
  if v_id is not null then
    update public.dining_tables set is_active = true, is_temporary = true, seats = v_seats, updated_at = now() where id = v_id;
  else
    insert into public.dining_tables (restaurant_id, branch_id, table_number, seats, is_temporary)
    values (v_rest, v_branch, v_num, v_seats, true) returning id into v_id;
  end if;
  perform app.audit('table.temp_add', 'dining_tables', v_id, jsonb_build_object('table', v_num, 'seats', v_seats), null);
  return jsonb_build_object('id', v_id, 'number', v_num);
end $$;
revoke all on function public.add_temp_table(int, text) from public, anon;
grant execute on function public.add_temp_table(int, text) to authenticated, service_role;

-- Retire a temporary table that has no open bill left.
create or replace function app.retire_free_temp_table(p_table uuid)
returns void
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $$
declare
  v_num text;
begin
  if p_table is null then return; end if;
  update public.dining_tables t set is_active = false, updated_at = now()
   where t.id = p_table and t.is_temporary and t.is_active
     and not exists (select 1 from public.orders o where o.dining_table_id = t.id and o.payment_status in ('unpaid', 'partial') and o.status <> 'voided')
  returning t.table_number into v_num;
  if v_num is not null then
    begin
      perform app.audit('table.temp_auto_remove', 'dining_tables', p_table, jsonb_build_object('table', v_num), null);
    exception when others then null; -- the payment must never fail because of the audit line
    end;
  end if;
end $$;

create or replace function app.orders_retire_temp_table()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $$
begin
  if old.dining_table_id is not null
     and (new.payment_status is distinct from old.payment_status
          or new.status is distinct from old.status
          or new.dining_table_id is distinct from old.dining_table_id) then
    perform app.retire_free_temp_table(old.dining_table_id);
  end if;
  return null;
end $$;

create or replace trigger trg_retire_temp_table
  after update of payment_status, status, dining_table_id on public.orders
  for each row execute function app.orders_retire_temp_table();
