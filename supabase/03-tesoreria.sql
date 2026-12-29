-- Ampliación compatible con v20. Solo la función autenticada accede a estas rutas.
begin;
set local lock_timeout='3s';
create table if not exists pos_v20_runtime.tesoreria(
  revision bigint primary key,
  evento jsonb not null check (jsonb_typeof(evento)='object'),
  creado timestamptz not null default now()
);
alter table pos_v20_runtime.tesoreria enable row level security;
revoke all on pos_v20_runtime.tesoreria from public,anon,authenticated,service_role;
grant select,insert on pos_v20_runtime.tesoreria to service_role;

create or replace function public.pos_v21_read(base bigint, ids jsonb, venta text)
returns jsonb language plpgsql stable security invoker set search_path='' as $$
declare
  d jsonb;
  k jsonb;
  n bigint;
  slim boolean;
  items jsonb;
begin
  select state,datos,revision into d,k,n from public.pos_state s cross join public.pos_v20_clock c
    join pos_v20_runtime.control t on t.id=c.id where s.business_id='tienda-principal' and c.id=1;
  if not found then return null; end if;
  slim:=coalesce(n=base,false);
  if slim then
    if venta is not null then
      select coalesce(jsonb_agg(i->>'productId'),'[]') into ids
      from jsonb_array_elements(d->'sales') v, jsonb_array_elements(v->'items') i where v->>'id'=venta;
    end if;
    items:='[]';
    if jsonb_array_length(ids)>0 then
      select coalesce(jsonb_agg(p order by ord),'[]') into items
      from jsonb_array_elements(d->'products') with ordinality a(p,ord)
      where p->>'id' in (select jsonb_array_elements_text(ids));
    end if;
    d:=(d-array['operationLog','movements','products'])||jsonb_build_object('products',items);
  end if;
  d:=d||jsonb_build_object('ledger',coalesce((select jsonb_agg(evento order by revision desc) from pos_v20_runtime.tesoreria),'[]'));
  return jsonb_build_object('doc',d,'control',k,'rev',n,'slim',slim);
end $$;

-- Actualiza por id conservando el orden, con altas al principio. Las bajas son lógicas.
create or replace function pos_v20_runtime.merge_rows(original jsonb, cambios jsonb)
returns jsonb language plpgsql immutable security invoker set search_path='' as $$
declare
  mapa jsonb;
  nuevos jsonb;
  salida jsonb;
begin
  if jsonb_array_length(cambios)=0 then return original; end if;
  select jsonb_object_agg(p->>'id',p) into mapa from jsonb_array_elements(cambios) p;
  if (select count(*) from jsonb_object_keys(mapa))<>jsonb_array_length(cambios) then raise exception 'IDs repetidos'; end if;
  select jsonb_agg(p order by ord) into nuevos from jsonb_array_elements(cambios) with ordinality a(p,ord)
   where not exists(select 1 from jsonb_array_elements(original) o where o->>'id'=p->>'id');
  select jsonb_agg(coalesce(mapa->(p->>'id'),p) order by ord) into salida
   from jsonb_array_elements(original) with ordinality a(p,ord);
  return coalesce(nuevos,'[]')||coalesce(salida,'[]');
end $$;

create or replace function public.pos_v21_commit(expected bigint, patch jsonb, control jsonb, changes jsonb, complete boolean)
returns boolean language plpgsql security invoker set search_path='' as $$
declare
  d jsonb;
  k text;
  updates jsonb:='{}';
begin
  perform 1 from public.pos_v20_clock where id=1 and revision=expected for update;
  if not found then return false; end if;
  if complete then
    d:=patch-'ledger';
  else
    select state into strict d from public.pos_state where business_id='tienda-principal';
    for k in select jsonb_object_keys(patch) loop
      if k in ('products','sales') then
        updates:=updates||jsonb_build_object(k,pos_v20_runtime.merge_rows(d->k,patch->k));
      elsif k in ('operationLog','movements') then
        updates:=updates||jsonb_build_object(k,patch->k||coalesce(d->k,'[]'));
      elsif k in ('settings','users','backups','categories','cashRegisters','expenses','cancellations','returns','announcements','authTokens') then
        updates:=updates||jsonb_build_object(k,patch->k);
      else raise exception 'Campo no permitido'; end if;
    end loop;
    d:=d||updates;
  end if;
  if not public.pos_v20_commit(expected,d,control,changes) then return false; end if;
  if changes ? 'finance' then
    insert into pos_v20_runtime.tesoreria(revision,evento) values(expected+1,changes->'finance');
  end if;
  return true;
end $$;
revoke all on function public.pos_v21_read(bigint,jsonb,text),public.pos_v21_commit(bigint,jsonb,jsonb,jsonb,boolean),pos_v20_runtime.merge_rows(jsonb,jsonb) from public,anon,authenticated;
grant execute on function public.pos_v21_read(bigint,jsonb,text),public.pos_v21_commit(bigint,jsonb,jsonb,jsonb,boolean),pos_v20_runtime.merge_rows(jsonb,jsonb) to service_role;
notify pgrst,'reload schema';
commit;
