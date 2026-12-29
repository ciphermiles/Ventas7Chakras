// Prueba local de la entrada HTTP con Auth y PostgREST simulados. El SQL se ejecuta en PostgreSQL.
import {strict as assert} from "node:assert";
import {readFile} from "node:fs/promises";
const {PGlite}=await import(process.env.PGLITE || "@electric-sql/pglite");
const db=new PGlite();
try {
  await db.exec("create role anon; create role authenticated; create role service_role bypassrls; create schema auth; create function auth.uid() returns uuid language sql stable as 'select null::uuid'; create publication supabase_realtime;");
  for(const file of ["00-tienda-ficticia.sql","01-pruebas.sql","02-activar.sql","03-tesoreria.sql"]) {
    await db.exec(await readFile(new URL("../supabase/"+file,import.meta.url),"utf8"));
  }
  await db.exec("set role anon");
  const sql=async(text,...args)=>(await db.query(text,args)).rows[0].v;
  assert.equal(await sql("select resolve_pos_login('Vendedor') as v"),"vendedor@ventas7chakras.local");
  await db.exec("reset role; set role service_role");
  let handle,bytes=0;
  globalThis.Deno={env:{get:k=>k==="SUPABASE_URL"?"https://test.invalid":k==="SUPABASE_SERVICE_ROLE_KEY"?"local-mock":undefined},serve:f=>{handle=f;}};
  globalThis.fetch=async(url,opts)=>{
    const u=new URL(url);
    assert.equal(u.host,"test.invalid");
    if (u.pathname==="/auth/v1/user") {
      const login=opts.headers.Authorization.slice(7);
      return Response.json({email:login+"@ventas7chakras.local",id:"test-"+login,email_confirmed_at:new Date().toISOString()});
    }
    assert.equal(opts.headers.Authorization,"Bearer local-mock");
    if(u.pathname.endsWith("/pos_v21_read")){
      const {base,ids,venta}=JSON.parse(opts.body);
      return Response.json(await sql("select pos_v21_read($1,$2,$3) v",base,JSON.stringify(ids),venta));
    }
    if(u.pathname.endsWith("/pos_v21_commit")){
      bytes=Buffer.byteLength(opts.body);
      const {expected,patch,control,changes,complete}=JSON.parse(opts.body);
      return Response.json(await sql("select pos_v21_commit($1,$2,$3,$4,$5) v",expected,patch,control,changes,complete));
    }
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
  const compactNotice=await call("vendedor","read",{since:issued.version-1,baseDay:issued.day,protocol:23});
  assert.equal(compactNotice.compact,true);
  assert.equal(compactNotice.delta.sales.length,0);
  assert.equal(compactNotice.delta.authTokens[0].code,token.code);
  assert(!("ledger" in compactNotice.delta));
  const notice=await call("vendedor","read",{since:issued.version-1,baseDay:issued.day});
  assert.equal(notice.delta.authTokens[0].code,token.code);
  const privateView=await call("vendedor2","read",{since:issued.version-1,baseDay:issued.day});
  assert.equal(privateView.delta.authTokens.length,0);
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
  const fin=globalThis.CH7Finance;
  const info=await call("admin","read");
  let day=info.day;
  const fast=(user,kind,base,params)=>call(user,kind,{baseDay:day,base,...params});
  const financial=(user,type,version,params)=>fast(user,"finance",version,{version,type,reason:"Prueba financiera",...params});
  const forbidden=await financial("vendedor","count",info.version,{from:"bank",amount:1});
  assert(forbidden.error);
  assert.equal((await call("vendedor","read")).state.ledger,undefined);
  const expanded=await sql("select state v from pos_state");
  for(const [name,count,size] of [["products",1727,510],["operationLog",4671,231],["movements",3759,250]]){
    while(expanded[name].length<count){
      const id=name+"-"+expanded[name].length;
      expanded[name].push({id,active:true,name:id,description:"x".repeat(size)});
    }
  }
  await db.query("update pos_state set state=$1",[expanded]);
  const before=await sql("select state v from pos_state");
  const opened=await fast("admin","open",info.version,{amount:800});
  assert.equal(opened.delta.products.length,0);
  const box=opened.delta.cashRegisters[0].id;
  const ticket={lines:[{productId:"p1",qty:1}],folio:"T-01",paid:30,total:30,method:"tarjeta",cashId:box,requestId:"unique-01234"};
  const card=await fast("admin","sale",opened.version,ticket);
  console.log("Tienda simulada en bytes",Buffer.byteLength(JSON.stringify(before)),"· petición de guardado",bytes);
  assert(bytes<12000);
  const compressed=await call("master","read",{since:opened.version,baseDay:day,protocol:23});
  assert.equal(compressed.compact,true);
  assert.equal(compressed.delta.sales.length,1);
  assert.equal(compressed.delta.sales[0].ticketFolio,"T-01");
  const sellerCompact=await call("vendedor","read",{since:opened.version,baseDay:day,protocol:23});
  assert.equal(sellerCompact.delta.sales.length,0);
  assert(!JSON.stringify(sellerCompact).includes("T-01"));
  const synced=await call("master","read",{since:opened.version,baseDay:day});
  assert.equal(synced.base,opened.version);
  assert.equal(synced.version,card.version);
  assert.equal(synced.delta.products.length,1);
  assert.deepEqual(synced.delta.movements,card.delta.movements);
  assert.equal(synced.delta.operationLog[0].recordId,card.delta.sales[0].id);
  const viewer=await call("vendedor","read",{since:opened.version,baseDay:day});
  assert.equal(viewer.delta.products[0].units,0);
  assert(!viewer.delta.products[0].cost && !viewer.delta.movements && !viewer.delta.ledger);
  assert(!JSON.stringify(viewer).includes("T-01"));
  const changedDay=await call("vendedor","read",{since:opened.version,baseDay:"1999-01-01"});
  assert(changedDay.state&&!changedDay.delta);
  const missed=await call("master","read",{since:opened.version-1,baseDay:day});
  assert.equal(missed.state.products.length,before.products.length);
  console.log("Lectura de equipo completa y parcial (bytes)",Buffer.byteLength(JSON.stringify(missed)),Buffer.byteLength(JSON.stringify(synced)));
  assert.equal(card.delta.products.length,1);
  assert.equal(card.delta.movements.length,1);
  assert.equal(card.delta.operationLog.length,1);
  assert.equal((await fast("admin","sale",opened.version,ticket)).duplicate,true);
  const current=await call("admin","read");
  assert.equal(current.state.products.length,before.products.length);
  assert.equal(current.state.sales.length,before.sales.length+1);
  assert.deepEqual(current.state.operationLog.slice(2),before.operationLog);
  assert.deepEqual(current.state.movements.slice(1),before.movements);
  const key=fin.summarize(current.state).cards[0].key;
  const settled=await financial("master","settle",card.version,{keys:[key],bankDay:day});
  assert.equal(settled.delta.ledger[0].lines[0].net,2889);
  const remote=await call("admin","read",{since:card.version,baseDay:day,protocol:23});
  assert.deepEqual(remote.delta.ledger,settled.delta.ledger);
  const afterDeposit=fin.summarize(settled.delta);
  assert.equal(afterDeposit.balances.bank,2889);
  assert.equal(afterDeposit.balances.cash,3000);
  assert.equal(afterDeposit.sum.pending,0);
  assert((await financial("admin","settle",settled.version,{keys:[key],bankDay:day})).error);
  const concurrent=await Promise.all(["admin","master"].map(user=>financial(user,"expense",settled.version,{from:"bank",amount:400})));
  assert.equal(concurrent.filter(r=>r.delta).length,1);
  const view2=await call("admin","read");
  assert.equal(fin.summarize(view2.state).balances.bank,2489);
  assert.equal(view2.state.ledger.length,2);
  const reversed=await financial("admin","reverse",view2.version,{ref:view2.state.ledger[0].id});
  assert.equal(fin.summarize(reversed.delta).balances.bank,2889);
  const rate=await financial("admin","rate",reversed.version,{start:"2026-10-01",bp:600});
  assert.equal(fin.summarize(rate.delta).sum.fee,111);
  const counted=await financial("admin","count",rate.version,{from:"bank",amount:2000});
  assert.equal(fin.summarize(counted.delta).balances.bank,2000);
  const transfer=await financial("admin","transfer",counted.version,{from:"bank",to:"owner",amount:500,protocol:23});
  assert(transfer.compact&&transfer.delta.ledger.length>0);
  assert.equal(fin.summarize(transfer.delta).balances.owner,500);
  assert.equal(fin.summarize({...transfer.delta,sales:counted.delta.sales}).balances.bank,1500);
  const alloc=await financial("admin","allocation",transfer.version,{cashId:cash.id,parts:{cash:1500,owner:500,bank:0,rent:500,payroll:500,expense:0,withdraw:0}});
  assert.equal(fin.summarize(alloc.delta).balances.cash,1500);
  assert.equal(fin.summarize(alloc.delta).sum.spent,1000);
  const again=await call("vendedor","read");
  assert(!JSON.stringify(again).includes("Prueba financiera"));
  assert.equal(await sql("select has_function_privilege('authenticated','pos_v21_read(bigint,jsonb,text)','execute') v"),false);
  assert.equal(await sql("select has_table_privilege('authenticated','pos_v20_runtime.tesoreria','select') v"),false);
  const historical=fin.summarize({sales:[{date:"2026-11-30",payments:[{method:"tarjeta",amount:150}]},{date:"2026-12-01",payments:[{method:"tarjeta",amount:250},{method:"transferencia",amount:30}]}]});
  assert.equal(historical.sum.fee,432+928);
  assert.equal(historical.balances.bank,3000);
  console.log("OK · liquidación, comisiones, saldos, concurrencia, reversión, cuadre, distribución y aislamiento.");
  await db.exec("reset role; set role anon");
  assert.equal(await sql("select resolve_pos_login('ventasuno') v"),"vendedor@ventas7chakras.local");
  console.log("OK · proyecto aislado, creación desde cero, HTTP con Auth simulado, venta, autorización, corte y cambio de alias atómico.");
} finally {await db.close();}
