-- 268: one small "allergy / special instruction" note per bill, shown on the KOT and kitchen screen.
alter table public.orders add column if not exists order_note text;
alter table public.orders drop constraint if exists orders_order_note_len;
alter table public.orders add constraint orders_order_note_len check (order_note is null or char_length(order_note) <= 200);

create or replace function public.set_order_note(p_order_id uuid, p_note text, p_append boolean default false)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $$
declare
  v_user uuid := app.require_permission('order.create');
  v_rest uuid := app.current_restaurant_id();
  o public.orders%rowtype;
  v_in text := nullif(left(trim(coalesce(p_note, '')), 200), '');
  v_new text;
begin
  select * into o from public.orders where id = p_order_id and restaurant_id = v_rest for update;
  if not found then raise exception 'Bill not found.'; end if;
  if o.status = 'voided' then raise exception 'Bill % is voided.', o.bill_number; end if;
  if p_append and v_in is not null and o.order_note is not null and position(lower(v_in) in lower(o.order_note)) = 0 then
    v_new := left(o.order_note || '; ' || v_in, 200);
  elsif p_append and v_in is null then
    v_new := o.order_note;
  else
    v_new := v_in;
  end if;
  update public.orders set order_note = v_new where id = o.id;
  perform app.audit('order.note', 'orders', o.id,
    jsonb_build_object('bill_number', o.bill_number, 'note', v_new),
    jsonb_build_object('note', o.order_note));
  return jsonb_build_object('bill_number', o.bill_number, 'order_note', v_new);
end $$;
revoke all on function public.set_order_note(uuid, text, boolean) from public, anon;
grant execute on function public.set_order_note(uuid, text, boolean) to authenticated, service_role;
