// Prueba local de la entrada HTTP con Auth y PostgREST simulados. El SQL se ejecuta en PostgreSQL.
import {strict as assert} from "node:assert";
import {readFile} from "node:fs/promises";
const {PGlite}=await import(process.env.PGLITE || "@electric-sql/pglite");
const db=new PGlite();
try {
  await db.exec("create role anon; create role authenticated; create role service_role bypassrls; create schema auth; create function auth.uid() returns uuid language sql stable as 'select null::uuid'; create publication supabase_realtime;");
  for(const file of ["00-tienda-ficticia.sql","01-pruebas.sql","02-activar.sql"]) {
    await db.exec(await readFile(new URL("../supabase/"+file,import.meta.url),"utf8"));
  }
  await db.exec("set role anon");
  const sql=async(text,...args)=>(await db.query(text,args)).rows[0].v;
  assert.equal(await sql("select resolve_pos_login('Vendedor') as v"),"vendedor@ventas7chakras.local");
  await db.exec("reset role; set role service_role");
  let handle;
  globalThis.Deno={env:{get:k=>k==="SUPABASE_URL"?"https://test.invalid":k==="SUPABASE_SERVICE_ROLE_KEY"?"local-mock":undefined},serve:f=>{handle=f;}};
  globalThis.fetch=async(url,opts)=>{
    const u=new URL(url);
    assert.equal(u.host,"test.invalid");
    if (u.pathname==="/auth/v1/user") {
      const login=opts.headers.Authorization.slice(7);
      return Response.json({email:login+"@ventas7chakras.local",id:"test-"+login,email_confirmed_at:new Date().toISOString()});
    }
    assert.equal(opts.headers.Authorization,"Bearer local-mock");
    if (u.pathname.endsWith("/pos_v20_read")) return Response.json(await sql("select pos_v20_read() v"));
    if (u.pathname.endsWith("/pos_v20_commit")) {
      const {expected,doc,control,changes}=JSON.parse(opts.body);
      return Response.json(await sql("select pos_v20_commit($1,$2,$3,$4) v",expected,doc,control,changes));
    }
    throw Error("Ruta de prueba desconocida");
  };
  await import("../supabase/functions/pos-v20/index.ts");
  const call=async(user,kind,parameters={})=>{
    const r=await handle(new Request("https://test.invalid/functions/v1/pos-v20",{
      method:"POST",headers:user?{authorization:"Bearer "+user}:{},
      body:JSON.stringify({kind,requestId:crypto.randomUUID(),...parameters})
    }));
    return {status:r.status,...await r.json()};
  };
  assert.equal((await call("","read")).status,401);
  assert.equal((await call("desconocido","read")).status,403);
  assert.equal((await call("vendedor","login")).state.users.length,1);
  const cash=(await call("vendedor","open",{amount:100})).state.cashRegisters[0];
  const sale=await call("vendedor","sale",{lines:[{productId:"p1",qty:1}],folio:"001",total:30,paid:50,cashId:cash.id,method:"efectivo"});
  assert.equal(sale.state.sales[0].total,30);
  const admin=await call("admin","login");
  assert.equal(admin.state.products[1].units,1);
  const issued=await call("supervisor1","issue",{target:"vendedor",action:"close"});
  const token=issued.state.authTokens[0];
  const view=await call("vendedor","read");
  assert.equal(view.state.authTokens[0].code,token.code);
  assert.equal((await call("vendedor2","read")).state.authTokens.length,0);
  const closed=await call("vendedor","close",{cashId:cash.id,code:token.code,totals:view.state.cashRegisters[0].totals});
  assert.equal(closed.state.cashRegisters[0].finalAmount,130);
  const after=await call("admin","read");
  assert.equal(after.state.operationLog[0].type,"cierre_caja");
  assert.equal(after.state.authTokens.length,0);
  await db.exec("update pos_v20_runtime.control set datos = datos || '{\"reauthAfter\":{\"test-supervisor1\":1}}'::jsonb");
  assert.equal((await call("supervisor1","read")).status,403);
  assert.equal((await call("admin","read")).status,200);
  const row={...after.state.users.find(u=>u.id==="vendedor"),username:"ventasuno"};
  const updated=await call("admin","edit",{version:after.version,event:{type:"editar_usuario",recordId:row.id,tableName:"users",description:"Cambio de alias"},row});
  assert.equal(updated.status,200);
  await db.exec("reset role; set role anon");
  assert.equal(await sql("select resolve_pos_login('ventasuno') v"),"vendedor@ventas7chakras.local");
  console.log("OK · proyecto aislado, creación desde cero, HTTP con Auth simulado, venta, autorización, corte y cambio de alias atómico.");
} finally {await db.close();}
