-- 274: add a guest straight from the Customers screen (name + phone), without a bill.
-- A phone that already belongs to a guest returns that guest instead of a second one.
create or replace function public.add_customer(p_phone text, p_name text)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $$
declare
  v_rest uuid := app.current_restaurant_id();
  v_phone text := app.clean_phone(p_phone);
  v_name text := nullif(left(btrim(coalesce(p_name, '')), 80), '');
  v_id uuid;
begin
  perform app.require_permission('order.create');
  if v_name is null then raise exception 'Enter the guest''s name.'; end if;
  if v_phone is null or length(regexp_replace(v_phone, '[^0-9]', '', 'g')) < 7 then raise exception 'Enter the guest''s phone number.'; end if;
  select id into v_id from public.customers where restaurant_id = v_rest and phone = v_phone and deleted_at is null;
  if v_id is not null then
    return jsonb_build_object('id', v_id, 'existing', true);
  end if;
  insert into public.customers (restaurant_id, name, phone) values (v_rest, v_name, v_phone) returning id into v_id;
  perform app.audit('customer.add', 'customers', v_id, jsonb_build_object('name', v_name), null);
  return jsonb_build_object('id', v_id, 'existing', false);
end $$;
revoke all on function public.add_customer(text, text) from public, anon;
grant execute on function public.add_customer(text, text) to authenticated, service_role;
