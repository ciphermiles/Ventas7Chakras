-- Solo para un proyecto de Supabase NUEVO y vacío. No mezclar con una tienda v19.
-- Crea tablas de prueba sin cuentas de Auth ni contraseñas.
begin;
create table public.pos_state(business_id text primary key, state jsonb not null, updated_at timestamptz default now(), updated_by text);
create table public.pos_backups(id text primary key,business_id text not null,backup_type text,created_by text,filename text,state jsonb,created_at timestamptz default now());
create table public.pos_login_aliases(username text primary key,auth_email text unique not null,updated_at timestamptz default now());
alter table public.pos_state enable row level security;
alter table public.pos_backups enable row level security;
alter table public.pos_login_aliases enable row level security;
revoke all on public.pos_state, public.pos_backups, public.pos_login_aliases from public, anon, authenticated;
insert into public.pos_login_aliases(username,auth_email)
  select x, x || '@ventas7chakras.local' from unnest(array['master','admin','supervisor1','vendedor','vendedor2']) x;
create function public.resolve_pos_login(login_name text)
returns text language sql stable security definer set search_path='' as $$
  select auth_email from public.pos_login_aliases where username=lower(trim(login_name))
$$;
revoke all on function public.resolve_pos_login(text) from public;
grant execute on function public.resolve_pos_login(text) to anon,authenticated;
insert into public.pos_state(business_id,state) values ('tienda-principal',
'{
  "settings":{"siteName":"7 Chakras · PRUEBAS","institutionName":"Datos ficticios"},
  "users":[
    {"id":"master","name":"Master de prueba","username":"master","role":"master","active":true},
    {"id":"admin","name":"Administración","username":"admin","role":"admin","active":true},
    {"id":"supervisor","name":"Supervisión","username":"supervisor1","role":"supervisor","active":true},
    {"id":"vendedor","name":"Andrea","username":"vendedor","role":"vendedor","active":true},
    {"id":"vendedor2","name":"Bruno","username":"vendedor2","role":"vendedor","active":true}
  ],
  "categories":[{"id":"cat1","name":"Inciensos"},{"id":"cat2","name":"Minerales"}],
  "products":[
    {"id":"p0","name":"Sándalo","code":"7000","categoryId":"cat1","stockUnit":"pieza","price":20,"cost":6,"minStock":4,"units":30,"active":true},
    {"id":"p1","name":"Amatista","code":"7001","categoryId":"cat2","stockUnit":"pieza","price":30,"cost":8,"minStock":4,"units":2,"active":true}
  ],
  "sales":[]
}'::jsonb);
commit;
