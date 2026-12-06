-- Menu pictures: one public bucket, one folder per restaurant.
-- Anyone can look at a picture by its link (the QR menu is public anyway); only a signed-in user who may manage the
-- menu can add, replace or remove pictures, and only inside their own restaurant's folder.

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('menu-images', 'menu-images', true, 1048576, array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do update
  set public = excluded.public,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists menu_images_insert on storage.objects;
create policy menu_images_insert on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'menu-images'
    and (storage.foldername(name))[1] = app.current_restaurant_id()::text
    and app.has_permission('menu.manage')
  );

drop policy if exists menu_images_update on storage.objects;
create policy menu_images_update on storage.objects
  for update to authenticated
  using (
    bucket_id = 'menu-images'
    and (storage.foldername(name))[1] = app.current_restaurant_id()::text
    and app.has_permission('menu.manage')
  )
  with check (
    bucket_id = 'menu-images'
    and (storage.foldername(name))[1] = app.current_restaurant_id()::text
    and app.has_permission('menu.manage')
  );

drop policy if exists menu_images_delete on storage.objects;
create policy menu_images_delete on storage.objects
  for delete to authenticated
  using (
    bucket_id = 'menu-images'
    and (storage.foldername(name))[1] = app.current_restaurant_id()::text
    and app.has_permission('menu.manage')
  );
