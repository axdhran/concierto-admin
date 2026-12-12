-- Concert Admin - Supabase migration
-- Run this in Supabase SQL Editor (project: wzuuomevvxoqisztailh)

create extension if not exists pgcrypto;

-- PROFILES (role/assignment for auth users)
create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  username text unique,
  name text,
  role text not null check (role in ('admin','puntoventa','puerta')),
  point_name text,
  active boolean not null default true,
  created_at timestamptz not null default now()
);

alter table public.profiles enable row level security;

create or replace function public.is_admin()
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.profiles p
    where p.id = auth.uid() and p.role = 'admin' and p.active = true
  );
$$;

create or replace function public.my_role()
returns text language sql stable security definer set search_path = public as $$
  select p.role from public.profiles p where p.id = auth.uid() and p.active = true limit 1;
$$;

create or replace function public.my_point_name()
returns text language sql stable security definer set search_path = public as $$
  select p.point_name from public.profiles p where p.id = auth.uid() and p.active = true limit 1;
$$;

drop policy if exists "profiles_select_own_or_admin" on public.profiles;
create policy "profiles_select_own_or_admin" on public.profiles
for select using (auth.uid() = id or public.is_admin());

drop policy if exists "profiles_admin_insert" on public.profiles;
create policy "profiles_admin_insert" on public.profiles
for insert with check (public.is_admin());

drop policy if exists "profiles_admin_update" on public.profiles;
create policy "profiles_admin_update" on public.profiles
for update using (public.is_admin()) with check (public.is_admin());

drop policy if exists "profiles_admin_delete" on public.profiles;
create policy "profiles_admin_delete" on public.profiles
for delete using (public.is_admin());

-- Auto-create profile on new auth user (default inactive puntoventa; admin adjusts)
create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into public.profiles (id, username, name, role, active)
  values (
    new.id,
    coalesce(new.raw_user_meta_data->>'username', split_part(new.email,'@',1)),
    coalesce(new.raw_user_meta_data->>'name', split_part(new.email,'@',1)),
    coalesce(new.raw_user_meta_data->>'role', 'puntoventa'),
    false
  )
  on conflict (id) do nothing;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
after insert on auth.users
for each row execute procedure public.handle_new_user();

-- CONFIG (single row)
create table if not exists public.config (
  id int primary key default 1 check (id = 1),
  titulo text not null default 'SISTEMA MAESTRO DE CONTROL DE ENTRADAS',
  subtitulo text not null default 'Almuerzo con causa - 24 de abril de 2026',
  localidad text not null default 'General',
  precio numeric not null default 25
);
insert into public.config (id) values (1) on conflict (id) do nothing;
alter table public.config enable row level security;
drop policy if exists "config_select_auth" on public.config;
create policy "config_select_auth" on public.config for select using (auth.uid() is not null);
drop policy if exists "config_admin_write" on public.config;
create policy "config_admin_write" on public.config for all using (public.is_admin()) with check (public.is_admin());

-- POINTS
create table if not exists public.points (
  id bigint primary key,
  nombre text not null,
  cantidad_asignada int not null default 0,
  es_bodega boolean not null default false,
  orden int not null default 0
);
alter table public.points enable row level security;
drop policy if exists "points_select_auth" on public.points;
create policy "points_select_auth" on public.points for select using (auth.uid() is not null);
drop policy if exists "points_admin_write" on public.points;
create policy "points_admin_write" on public.points for all using (public.is_admin()) with check (public.is_admin());

-- TICKETS
create table if not exists public.tickets (
  folio text primary key,
  folio_num int not null,
  localidad text not null,
  precio_unitario numeric not null default 0,
  token_qr text not null unique,
  lote_punto_venta text,
  estado_venta text not null default 'En_Bodega' check (estado_venta in ('En_Bodega','Asignado','Vendido','Anulado')),
  estado_acceso text not null default 'Pendiente' check (estado_acceso in ('Pendiente','Ingresado')),
  hora_escaneo text,
  dispositivo_puerta text
);
create index if not exists idx_tickets_lote on public.tickets(lote_punto_venta);
create index if not exists idx_tickets_estado_venta on public.tickets(estado_venta);
create index if not exists idx_tickets_estado_acceso on public.tickets(estado_acceso);
alter table public.tickets enable row level security;

drop policy if exists "tickets_select_auth" on public.tickets;
create policy "tickets_select_auth" on public.tickets for select using (auth.uid() is not null);

drop policy if exists "tickets_admin_insert" on public.tickets;
create policy "tickets_admin_insert" on public.tickets for insert with check (public.is_admin());

drop policy if exists "tickets_admin_delete" on public.tickets;
create policy "tickets_admin_delete" on public.tickets for delete using (public.is_admin());

-- Admin can update any ticket
drop policy if exists "tickets_admin_update" on public.tickets;
create policy "tickets_admin_update" on public.tickets for update using (public.is_admin()) with check (public.is_admin());

-- Punto de venta can update only their own tickets (row-level). Column restriction enforced by trigger below.
drop policy if exists "tickets_pv_update" on public.tickets;
create policy "tickets_pv_update" on public.tickets for update
using (
  public.my_role() = 'puntoventa'
  and lote_punto_venta = public.my_point_name()
)
with check (
  public.my_role() = 'puntoventa'
  and lote_punto_venta = public.my_point_name()
);

-- Puerta can update tickets for access control (row-level). Column restriction enforced by trigger below.
drop policy if exists "tickets_puerta_update" on public.tickets;
create policy "tickets_puerta_update" on public.tickets for update
using (public.my_role() = 'puerta')
with check (public.my_role() = 'puerta');

-- Trigger to enforce column-level permissions for non-admin roles
create or replace function public.enforce_ticket_update()
returns trigger language plpgsql security definer set search_path = public as $$
declare r text;
begin
  r := public.my_role();
  if r = 'admin' then
    return new;
  elsif r = 'puntoventa' then
    -- can only change estado_venta, and only to Vendido (from Asignado/En_Bodega)
    if new.folio is distinct from old.folio
      or new.folio_num is distinct from old.folio_num
      or new.localidad is distinct from old.localidad
      or new.precio_unitario is distinct from old.precio_unitario
      or new.token_qr is distinct from old.token_qr
      or new.lote_punto_venta is distinct from old.lote_punto_venta
      or new.estado_acceso is distinct from old.estado_acceso
      or new.hora_escaneo is distinct from old.hora_escaneo
      or new.dispositivo_puerta is distinct from old.dispositivo_puerta
    then
      raise exception 'Punto de venta solo puede actualizar estado_venta de sus boletos';
    end if;
    if not (old.estado_venta in ('Asignado','En_Bodega') and new.estado_venta = 'Vendido') then
      raise exception 'Punto de venta solo puede marcar boletos como Vendido';
    end if;
    return new;
  elsif r = 'puerta' then
    -- can only change estado_acceso, hora_escaneo, dispositivo_puerta
    if new.folio is distinct from old.folio
      or new.folio_num is distinct from old.folio_num
      or new.localidad is distinct from old.localidad
      or new.precio_unitario is distinct from old.precio_unitario
      or new.token_qr is distinct from old.token_qr
      or new.lote_punto_venta is distinct from old.lote_punto_venta
      or new.estado_venta is distinct from old.estado_venta
    then
      raise exception 'Puerta solo puede actualizar acceso/escaneo';
    end if;
    if new.estado_acceso not in ('Pendiente','Ingresado') then
      raise exception 'Estado de acceso inválido';
    end if;
    return new;
  else
    raise exception 'No autorizado';
  end if;
end;
$$;

drop trigger if exists trg_enforce_ticket_update on public.tickets;
create trigger trg_enforce_ticket_update
before update on public.tickets
for each row execute procedure public.enforce_ticket_update();

-- INGRESOS
create table if not exists public.ingresos (
  id text primary key,
  fecha date,
  concepto text,
  categoria text,
  metodo text,
  referencia text,
  monto numeric not null default 0,
  nota text,
  created_at timestamptz not null default now()
);
alter table public.ingresos enable row level security;
drop policy if exists "ingresos_admin_all" on public.ingresos;
create policy "ingresos_admin_all" on public.ingresos for all using (public.is_admin()) with check (public.is_admin());

-- EGRESOS
create table if not exists public.egresos (
  id text primary key,
  fecha date,
  concepto text,
  categoria text,
  metodo text,
  referencia text,
  monto numeric not null default 0,
  nota text,
  created_at timestamptz not null default now()
);
alter table public.egresos enable row level security;
drop policy if exists "egresos_admin_all" on public.egresos;
create policy "egresos_admin_all" on public.egresos for all using (public.is_admin()) with check (public.is_admin());

-- GRANTS (required for Supabase API access)
grant usage on schema public to anon, authenticated;
grant all on public.profiles to authenticated;
grant all on public.config to authenticated;
grant all on public.points to authenticated;
grant all on public.tickets to authenticated;
grant all on public.ingresos to authenticated;
grant all on public.egresos to authenticated;
grant usage, select on all sequences in schema public to authenticated;

-- Helpful: allow read of ingresos/egresos only admin (already). 
-- NOTE: after running this SQL, create Auth users in Supabase Dashboard (Authentication > Users)
-- then insert/update their profile row, e.g.:
-- update public.profiles set username='admin', name='Administrador', role='admin', point_name=null, active=true where id='AUTH_USER_UUID';
-- update public.profiles set username='pv1', name='Punto de venta 1', role='puntoventa', point_name='Punto de venta 1', active=true where id='AUTH_USER_UUID';
-- update public.profiles set username='puerta', name='Control Puerta', role='puerta', point_name=null, active=true where id='AUTH_USER_UUID';
