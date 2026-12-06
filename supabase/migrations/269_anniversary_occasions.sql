-- 269: guest anniversary date + a list of birthdays / anniversaries coming up.
alter table public.customers add column if not exists anniversary_date date;

-- An erased guest loses the anniversary too (forget_customer sets deleted_at).
create or replace function app.customers_clear_anniversary() returns trigger language plpgsql as $$
begin
  if new.deleted_at is not null then new.anniversary_date := null; end if;
  return new;
end $$;
drop trigger if exists customers_clear_anniversary on public.customers;
create trigger customers_clear_anniversary before update on public.customers
  for each row when (new.deleted_at is not null and new.anniversary_date is not null) execute function app.customers_clear_anniversary();

create or replace function public.set_customer_anniversary(p_customer uuid, p_date date) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_rest uuid := app.current_restaurant_id(); c public.customers%rowtype;
begin
  perform app.require_permission('customer.manage');
  select * into c from public.customers where id = p_customer and restaurant_id = v_rest and deleted_at is null for update;
  if not found then raise exception 'Customer not found.'; end if;
  if p_date is not null and (p_date > app.local_today(v_rest) or p_date < date '1900-01-01') then raise exception 'That anniversary date does not look right.'; end if;
  update public.customers set anniversary_date = p_date where id = c.id;
  perform app.audit('customer.anniversary', 'customers', c.id, jsonb_build_object('anniversary_date', p_date), jsonb_build_object('anniversary_date', c.anniversary_date));
end $$;

create or replace function public.customer_anniversary(p_customer uuid) returns date
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_rest uuid := app.current_restaurant_id(); v date;
begin
  if not (app.has_permission('customer.view') or app.has_permission('customer.manage')) then raise exception 'Your role does not allow this action (customer.view).'; end if;
  select anniversary_date into v from public.customers where id = p_customer and restaurant_id = v_rest and deleted_at is null;
  return v;
end $$;

-- Birthdays and anniversaries falling in the next p_days days (today included), soonest first.
create or replace function public.customer_occasions(p_days int default 30) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_rest uuid := app.current_restaurant_id(); v_today date; v_days int := least(greatest(coalesce(p_days, 30), 1), 366); r jsonb;
begin
  if v_rest is null then raise exception 'You are not signed in to a restaurant.'; end if;
  if not (app.has_permission('customer.view') or app.has_permission('customer.manage')) then raise exception 'Your role does not allow this action (customer.view).'; end if;
  v_today := app.local_today(v_rest);
  with src as (
    select c.id, c.name, c.phone, 'birthday'::text kind, c.date_of_birth d from public.customers c
     where c.restaurant_id = v_rest and c.deleted_at is null and c.date_of_birth is not null
    union all
    select c.id, c.name, c.phone, 'anniversary', c.anniversary_date from public.customers c
     where c.restaurant_id = v_rest and c.deleted_at is null and c.anniversary_date is not null
  ), nxt as (
    select s.*, case when (s.d + make_interval(years => extract(year from v_today)::int - extract(year from s.d)::int)) >= v_today
                     then (s.d + make_interval(years => extract(year from v_today)::int - extract(year from s.d)::int))::date
                     else (s.d + make_interval(years => extract(year from v_today)::int - extract(year from s.d)::int + 1))::date end n
      from src s
  )
  select coalesce(jsonb_agg(jsonb_build_object('id', id, 'name', name, 'phone', phone, 'kind', kind, 'on', n, 'days_away', n - v_today,
           'years', extract(year from n)::int - extract(year from d)::int) order by n, name), '[]'::jsonb)
    into r from nxt where n - v_today <= v_days;
  return r;
end $$;

revoke all on function public.set_customer_anniversary(uuid, date), public.customer_anniversary(uuid), public.customer_occasions(int) from public, anon;
grant execute on function public.set_customer_anniversary(uuid, date), public.customer_anniversary(uuid), public.customer_occasions(int) to authenticated, service_role;
