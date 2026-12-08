-- 271: the waiter is chosen on the order screen when the KOT is made, not fixed per table.
-- The 270 trigger is switched off (the function now leaves the bill's waiter alone) and any table waiters set while testing are cleared.
create or replace function app.orders_table_waiter() returns trigger language plpgsql as $$
begin
  return new;
end $$;
update public.dining_tables set waiter_id = null where waiter_id is not null;

-- Set the waiter of a bill (the person who served the table). Null puts it back to whoever took the order.
create or replace function public.set_order_waiter(p_order_id uuid, p_waiter uuid)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $$
declare
  v_user uuid := app.require_permission('order.create');
  v_rest uuid := app.current_restaurant_id();
  o public.orders%rowtype;
  v_name text;
begin
  select * into o from public.orders where id = p_order_id and restaurant_id = v_rest for update;
  if not found then raise exception 'Bill not found.'; end if;
  if o.status = 'voided' then raise exception 'Bill % is voided.', o.bill_number; end if;
  if p_waiter is not null then
    select full_name into v_name from public.users where id = p_waiter and restaurant_id = v_rest and is_active and deleted_at is null;
    if not found then raise exception 'That staff member was not found.'; end if;
  end if;
  update public.orders set waiter_id = coalesce(p_waiter, o.cashier_id) where id = o.id;
  perform app.audit('order.waiter', 'orders', o.id,
    jsonb_build_object('bill_number', o.bill_number, 'waiter_id', p_waiter, 'waiter', v_name),
    jsonb_build_object('waiter_id', o.waiter_id));
  return jsonb_build_object('bill_number', o.bill_number, 'waiter', v_name);
end $$;
revoke all on function public.set_order_waiter(uuid, uuid) from public, anon;
grant execute on function public.set_order_waiter(uuid, uuid) to authenticated, service_role;
