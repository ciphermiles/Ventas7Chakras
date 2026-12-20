-- Fase 2. Solo durante la pausa de ventas, con respaldo y función desplegada.
-- Cambia los accesos, sin regenerar la tienda ni sus registros.
begin;
set local lock_timeout='4s';
lock table public.pos_state in share row exclusive mode;
do $$
begin
  if not exists (select from public.pos_state where business_id='tienda-principal'
      and jsonb_typeof(state->'users')='array' and jsonb_array_length(state->'users')>0
      and jsonb_typeof(state->'products')='array' and jsonb_typeof(state->'sales')='array')
  then raise exception 'Falta una tienda válida'; end if;
  if exists(select from pg_publication_rel r join pg_publication p on p.oid=r.prpubid
            where p.pubname='supabase_realtime' and r.prrelid='public.pos_state'::regclass)
  then alter publication supabase_realtime drop table public.pos_state; end if;
  if to_regprocedure('public.set_pos_login_alias(text,text,text)') is not null then
    revoke execute on function public.set_pos_login_alias(text,text,text) from public,anon,authenticated;
  end if;
end $$;
revoke all on public.pos_state,public.pos_backups,public.pos_login_aliases from public,anon,authenticated;
insert into public.pos_v20_clock(id) values (1) on conflict do nothing;
notify pgrst,'reload schema';
commit;
