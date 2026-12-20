-- Fase 1. Montar el servicio sin modificar pos_state ni interrumpir la versión anterior.
begin;
set local lock_timeout='3s';
create schema if not exists pos_v20_runtime;
revoke all on schema pos_v20_runtime from public,anon,authenticated;
grant usage on schema pos_v20_runtime to service_role;
create table if not exists pos_v20_runtime.control (
  id int primary key check (id=1),
  datos jsonb not null default '{}'::jsonb
);
alter table pos_v20_runtime.control enable row level security;
revoke all on pos_v20_runtime.control from public,anon,authenticated;
grant select,update on pos_v20_runtime.control to service_role;
insert into pos_v20_runtime.control(id) values (1) on conflict do nothing;

-- La fila de revisión se crea únicamente al activar. Nunca contiene datos del negocio.
create table if not exists public.pos_v20_clock (
  id int primary key check (id=1),
  revision bigint not null default 0
);
alter table public.pos_v20_clock enable row level security;
revoke all on public.pos_v20_clock from public,anon,authenticated;
grant select on public.pos_v20_clock to authenticated;
grant select,update on public.pos_v20_clock to service_role;
do $$
begin
  if not exists(select from pg_policies where schemaname='public' and tablename='pos_v20_clock' and policyname='clock_read') then
    create policy clock_read on public.pos_v20_clock for select to authenticated using (id=1 and (select auth.uid()) is not null);
  end if;
  if exists(select from pg_publication where pubname='supabase_realtime')
    and not exists(select from pg_publication_tables where pubname='supabase_realtime' and schemaname='public' and tablename='pos_v20_clock')
  then alter publication supabase_realtime add table public.pos_v20_clock; end if;
end $$;
grant select,update on public.pos_state to service_role;
grant select,insert on public.pos_backups to service_role;
grant select,insert,update on public.pos_login_aliases to service_role;

create or replace function public.pos_v20_read()
returns jsonb language sql security invoker stable set search_path = '' as $$
  select jsonb_build_object('doc',s.state,'control',k.datos,'rev',c.revision)
  from public.pos_state s cross join public.pos_v20_clock c
  join pos_v20_runtime.control k on k.id=c.id
  where s.business_id='tienda-principal' and c.id=1;
$$;

create or replace function public.pos_v20_commit(expected bigint, doc jsonb, control jsonb, changes jsonb)
returns boolean language plpgsql security invoker set search_path = '' as $$
declare
  a jsonb := changes->'alias';
  b jsonb := changes->'backup';
begin
  update public.pos_v20_clock set revision=revision+1 where id=1 and revision=expected;
  if not found then return false; end if;
  if doc is null or jsonb_typeof(doc->'products') is distinct from 'array'
    or jsonb_typeof(doc->'sales') is distinct from 'array'
    or jsonb_typeof(doc->'users') is distinct from 'array'
    or jsonb_typeof(doc->'cashRegisters') is distinct from 'array'
  then raise exception 'Formato de la tienda no válido'; end if;
  if a is not null then
    update public.pos_login_aliases set username=a->>'username', auth_email=a->>'email',updated_at=now()
     where auth_email=coalesce(a->>'previous',a->>'email');
    if not found then
      insert into public.pos_login_aliases(username,auth_email) values (a->>'username',a->>'email');
    end if;
  end if;
  if b is not null then
    insert into public.pos_backups(id,business_id,backup_type,created_by,filename,state)
      values (b->>'id','tienda-principal',b->>'kind',b->>'userId',b->>'filename',b->'data');
  end if;
  update pos_v20_runtime.control set datos=pos_v20_commit.control where id=1;
  if not found then raise exception 'Faltan los datos de control'; end if;
  update public.pos_state set state=doc,updated_at=now(),updated_by='pos-v20'
    where business_id='tienda-principal';
  if not found then raise exception 'Tienda ausente'; end if;
  return true;
end $$;
revoke all on function public.pos_v20_read() from public,anon,authenticated;
revoke all on function public.pos_v20_commit(bigint,jsonb,jsonb,jsonb) from public,anon,authenticated;
grant execute on function public.pos_v20_read() to service_role;
grant execute on function public.pos_v20_commit(bigint,jsonb,jsonb,jsonb) to service_role;
notify pgrst,'reload schema';
commit;
