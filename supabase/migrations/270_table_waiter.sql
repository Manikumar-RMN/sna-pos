-- 270: a waiter responsible for a table. Bills opened on the table are credited to that waiter.
alter table public.dining_tables add column if not exists waiter_id uuid references public.users(id) on delete set null;

-- Whenever a bill is linked to a table that has a waiter, the bill's waiter is that waiter
-- (the billing function also sets waiter_id to the person who took the order; the table's waiter wins).
create or replace function app.orders_table_waiter() returns trigger language plpgsql as $$
declare v_w uuid;
begin
  if new.dining_table_id is not null then
    select waiter_id into v_w from public.dining_tables where id = new.dining_table_id;
    if v_w is not null then new.waiter_id := v_w; end if;
  end if;
  return new;
end $$;
create or replace trigger orders_table_waiter before insert or update of waiter_id, dining_table_id on public.orders
  for each row execute function app.orders_table_waiter();

-- Choose (or clear, with null) the waiter of a table. Open bills on the table move to the new waiter too.
create or replace function public.set_table_waiter(p_table uuid, p_waiter uuid) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_rest uuid := app.current_restaurant_id(); t public.dining_tables%rowtype; v_name text; v_moved int := 0;
begin
  perform app.require_permission('settings.manage');
  select * into t from public.dining_tables where id = p_table and restaurant_id = v_rest and is_active for update;
  if not found then raise exception 'Table not found.'; end if;
  if p_waiter is not null then
    select full_name into v_name from public.users where id = p_waiter and restaurant_id = v_rest and is_active and deleted_at is null;
    if not found then raise exception 'That staff member was not found.'; end if;
  end if;
  update public.dining_tables set waiter_id = p_waiter where id = t.id;
  update public.orders set waiter_id = p_waiter
   where dining_table_id = t.id and restaurant_id = v_rest and payment_status in ('unpaid', 'partial') and status <> 'voided'
     and p_waiter is not null;
  get diagnostics v_moved = row_count;
  perform app.audit('table.waiter', 'dining_tables', t.id,
    jsonb_build_object('table', t.table_number, 'waiter_id', p_waiter, 'waiter', v_name, 'open_bills_moved', v_moved),
    jsonb_build_object('waiter_id', t.waiter_id));
  return jsonb_build_object('table', t.table_number, 'waiter', v_name, 'open_bills_moved', v_moved);
end $$;
revoke all on function public.set_table_waiter(uuid, uuid) from public, anon;
grant execute on function public.set_table_waiter(uuid, uuid) to authenticated, service_role;
