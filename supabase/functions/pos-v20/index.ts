import {execute, PosError} from "./core.mjs";

// El cliente interno solo se construye aquí, nunca en el navegador.
const base = Deno.env.get("SUPABASE_URL")!;
const modern = JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS") || "{}").default;
const service = modern || Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const clientKey = JSON.parse(Deno.env.get("SUPABASE_PUBLISHABLE_KEYS") || "{}").default || Deno.env.get("SUPABASE_ANON_KEY") || service;
const headers = {
  "Access-Control-Allow-Origin":"*",
  "Access-Control-Allow-Headers":"authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods":"POST, OPTIONS",
  "Access-Control-Max-Age":"600",
  "Cache-Control":"no-store"
};
async function database(path:string, args?:unknown) {
  const res = await fetch(base + "/rest/v1/" + path, {
    method:args ? "POST" : "GET",
    headers:{apikey:service,...(modern?{}:{Authorization:"Bearer "+service}),"Content-Type":"application/json"},
    body:args ? JSON.stringify(args) : undefined
  });
  if (!res.ok) throw new Error("Error interno al acceder a la tienda");
  return await res.json();
}
const db = {
  async backups(id:string|null) {
    const fields="id,backup_type,created_by,filename,created_at"+(id?",state":"");
    const filter=id?"&id=eq."+encodeURIComponent(id):"&order=created_at.desc&limit=30";
    const rows=await database("pos_backups?business_id=eq.tienda-principal&select="+fields+filter);
    if (id && !rows.length) throw new PosError("No se encontró ese respaldo.");
    return id?rows[0]:rows;
  }
};

// No se aceptan parches del navegador. Se construyen desde dos versiones del
// documento leídas y validadas en el servidor. El historial solo admite altas.
type Row=Record<string,any>;
function diff(previous:Row,next:Row) {
  const patch:Row={};
  for(const key of ["products","sales","movements","operationLog","settings","users","expenses","cashRegisters","returns","cancellations","categories","backups","announcements","authTokens"]){
    const value=next[key];
    if(key==="movements"||key==="operationLog"){
      const count=value.length-(previous[key]?.length||0);
      if(count>0) patch[key]=value.slice(0,count);
    }else if(key==="products"||key==="sales"){
      const old=new Map(previous[key].map((p:Row)=>[p.id,JSON.stringify(p)] as const));
      const rows=value.filter((p:Row)=>JSON.stringify(p)!==old.get(p.id));
      if(rows.length)patch[key]=rows;
    }else if(JSON.stringify(value)!==JSON.stringify(previous[key])) patch[key]=value;
  }
  return patch;
}
Deno.serve(async request=>{
  if(request.method==="OPTIONS") return new Response(null,{headers});
  const send=(data:unknown,status=200)=>Response.json(data,{status,headers});
  if(request.method!=="POST") return send({error:"Método no permitido"},405);
  const token=request.headers.get("Authorization");
  if(!token?.startsWith("Bearer ")) return send({error:"Sesión no válida."},401);
  try {
    // Auth verifica la sesión. No se acepta un rol o un id elegido en el navegador.
    const auth=await fetch(base+"/auth/v1/user",{headers:{apikey:clientKey,Authorization:token}});
    if (!auth.ok) return send({error:"Sesión no válida."},401);
    const identity=await auth.json();
    if(!identity.id || !identity.email_confirmed_at) return send({error:"Cuenta sin acceso."},403);
    const cmd=await request.json();
    // Auth ya verificó la firma y la identidad. También se rechazan sesiones
    // anteriores a un cierre administrativo aunque su token aún no haya vencido.
    let previous:Row={}, summary:Row|undefined;
    const checkedDb={...db,
    commit:(expected:number,doc:Row,control:Row,changes:Row)=>{
      const complete=cmd.kind==="restore";
      const patch=complete?doc:diff(previous,doc);
      // Una sola revisión privada, acotada. Nunca se publica el documento en Realtime.
      // Se persiste en la misma transacción que el folio y la revisión.
      delete control.lastUpdate;
      if(!complete&&!patch.users&&!patch.products?.some((p:Row)=>!p.active)) {
        const update={revision:expected+1,products:patch.products||[],movements:patch.movements||[],operationLog:patch.operationLog||[],
          saleIds:(patch.sales||[]).map((sale:Row)=>sale.id),ledgerChanged:!!changes.finance};
        summary=update;
        if(JSON.stringify(update).length<=32768)control.lastUpdate=update;
      }
      return database("rpc/pos_v21_commit",{expected,patch,control,changes,complete});
    },
    async read(){
      summary=undefined;
      const slim=["sale","history","append","refund","cancel","close","open","issue","revoke","expense","finance","logout","pin","edit"].includes(cmd.kind)
        && cmd.event?.tableName!=="users" && Number.isSafeInteger(cmd.base) && cmd.base>=0;
      let ids:string[]=[];
      if(["sale","history","append"].includes(cmd.kind)&&Array.isArray(cmd.lines))ids=cmd.lines.map((p:Row)=>p.productId);
      if(cmd.kind==="edit"&&cmd.event?.tableName==="products")ids=[cmd.event.recordId];
      const venta=["refund","cancel"].includes(cmd.kind)?cmd.saleId:null;
      const read=(base:number|null)=>database("rpc/pos_v21_read",{base,ids,venta:venta??null});
      const syncing=cmd.kind==="read"&&Number.isSafeInteger(cmd.since)&&cmd.since>=0;
      // La RPC devuelve el documento completo si hubo más de una revisión.
      if(syncing)ids=[];
      let row=await read(syncing?cmd.since+1:slim?cmd.base:null);
      if(!row?.doc)throw new PosError("Tienda no disponible.");
      const day=new Date().toLocaleDateString("sv-SE",{timeZone:"America/Mexico_City"});
      if(row.slim&&syncing) {
        const last=row.control?.lastUpdate;
        if(cmd.baseDay!==day||last?.revision!==row.rev)row=await read(null);
        else {
          summary=last;
          row.doc.products=last.products;
          row.doc.operationLog=last.operationLog;
          row.doc.movements=last.movements;
        }
      } else if(row.slim&&(cmd.baseDay!==day||row.control?.processed?.some((k:string)=>k.endsWith(":"+cmd.requestId))))row=await read(null);
      if(cmd.kind!=="read")previous=structuredClone(row.doc);
      const cutoff=row.control?.reauthAfter?.[identity.id];
      if(cutoff) {
        let issued=0;
        try {
          const payload=token!.split(".")[1].replace(/-/g,"+").replace(/_/g,"/");
          issued=JSON.parse(atob(payload)).iat;
        } catch { throw new PosError("Cuenta sin acceso."); }
        if(!Number.isFinite(issued) || issued<=cutoff) throw new PosError("Cuenta sin acceso.");
      }
      return row;
    }};
    const result=await execute(checkedDb,identity,cmd);
    // execute aplica la proyección por rol y día también a lecturas parciales.
    if(cmd.kind==="read"&&result.delta) result.base=cmd.since;
    // Reducir únicamente la vista ya filtrada del actor. Los clientes antiguos
    // siguen recibiendo todos los campos que esperan. Nunca enviar ids privados.
    const reply:Row=result;
    if(cmd.protocol===23&&reply.delta&&summary?.revision===reply.version&&
       Array.isArray(summary.saleIds)&&typeof summary.ledgerChanged==="boolean"){
      const changed=new Set(summary.saleIds);
      reply.delta.sales=reply.delta.sales.filter((sale:Row)=>changed.has(sale.id));
      if(!summary.ledgerChanged)delete reply.delta.ledger;
      reply.compact=true;
    }
    return send(reply);
  } catch(e) {
    if(e instanceof PosError) return send({error:e.message},e.message==="Cuenta sin acceso."?403:200);
    return send({error:"No se pudo confirmar la operación."},503);
  }
});
