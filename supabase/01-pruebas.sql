-- v20. Aplicar solamente en una copia aislada que ya tenga las tablas v19 y los alias.
-- Una instalación v19 abierta dejaría de poder guardar después de esta migración.
begin;
do $$
begin
  if not exists (select from public.pos_state where business_id='tienda-principal'
      and jsonb_typeof(state::jsonb->'users')='array' and jsonb_array_length(state::jsonb->'users')>0)
  then raise exception 'Falta la tienda de prueba con usuarios. No se inicializará una tienda vacía.'; end if;
end $$;

alter table public.pos_state add column if not exists pos_control jsonb not null default '{}'::jsonb;
-- Un cambio pequeño por transacción. Realtime nunca necesita transportar el inventario.
create table if not exists public.pos_v20_clock (
  id int primary key check (id=1),
  revision bigint not null default 0
);
insert into public.pos_v20_clock(id) values (1) on conflict do nothing;
alter table public.pos_v20_clock enable row level security;
revoke all on public.pos_v20_clock from public, anon, authenticated;
grant select on public.pos_v20_clock to authenticated;
drop policy if exists clock_read on public.pos_v20_clock;
create policy clock_read on public.pos_v20_clock for select to authenticated using (id=1);
do $$
begin
  -- v19 publicaba el JSON completo. v20 solo notifica el número de revisión.
  if exists(select from pg_publication_rel r join pg_publication p on p.oid=r.prpubid
            where p.pubname='supabase_realtime' and r.prrelid='public.pos_state'::regclass)
  then alter publication supabase_realtime drop table public.pos_state; end if;
  if exists(select from pg_publication where pubname='supabase_realtime')
    and not exists(select from pg_publication_tables where pubname='supabase_realtime' and schemaname='public' and tablename='pos_v20_clock')
  then alter publication supabase_realtime add table public.pos_v20_clock; end if;
end $$;

-- Mantener resolve_pos_login para acceder con alias. Los cambios de alias forman parte de la misma transacción.
revoke all on public.pos_state,public.pos_backups,public.pos_login_aliases from public,anon,authenticated;
do $$
begin
  if to_regprocedure('public.set_pos_login_alias(text,text,text)') is not null then
    revoke execute on function public.set_pos_login_alias(text,text,text) from public,anon,authenticated;
  end if;
end $$;
grant select on public.pos_backups to service_role;

create or replace function public.pos_v20_read()
returns jsonb language sql security definer stable set search_path = '' as $$
  select jsonb_build_object('doc',s.state,'control',s.pos_control,'rev',c.revision)
  from public.pos_state s cross join public.pos_v20_clock c
  where s.business_id='tienda-principal' and c.id=1;
$$;

create or replace function public.pos_v20_commit(expected bigint, doc jsonb, control jsonb, changes jsonb)
returns boolean language plpgsql security definer set search_path = '' as $$
declare
  a jsonb := changes->'alias';
  b jsonb := changes->'backup';
begin
  update public.pos_v20_clock set revision=revision+1 where id=1 and revision=expected;
  if not found then return false; end if;
  if a is not null then
    delete from public.pos_login_aliases where auth_email in (a->>'previous',a->>'email');
    insert into public.pos_login_aliases(username,auth_email) values (a->>'username',a->>'email');
  end if;
  if b is not null then
    insert into public.pos_backups(id,business_id,backup_type,created_by,filename,state)
      values (b->>'id','tienda-principal',b->>'kind',b->>'userId',b->>'filename',b->'data');
  end if;
  update public.pos_state set state=doc,pos_control=control,updated_at=now(),updated_by='pos-v20'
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
