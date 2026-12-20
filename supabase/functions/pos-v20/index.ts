import {execute, PosError} from "./core.mjs";

// El cliente interno solo se construye aquí, nunca en el navegador.
const base = Deno.env.get("SUPABASE_URL")!;
const service = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const headers = {
  "Access-Control-Allow-Origin":"*",
  "Access-Control-Allow-Headers":"authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods":"POST, OPTIONS",
  "Cache-Control":"no-store"
};
async function database(path:string, args?:unknown) {
  const res = await fetch(base + "/rest/v1/" + path, {
    method:args ? "POST" : "GET",
    headers:{apikey:service,Authorization:"Bearer "+service,"Content-Type":"application/json"},
    body:args ? JSON.stringify(args) : undefined
  });
  if (!res.ok) throw new Error("Error interno al acceder a la tienda");
  return await res.json();
}
const db = {
  read:()=>database("rpc/pos_v20_read",{}),
  commit:(expected:number,doc:unknown,control:unknown,changes:unknown)=>
    database("rpc/pos_v20_commit",{expected,doc,control,changes}),
  async backups(id:string|null) {
    const fields="id,backup_type,created_by,filename,created_at"+(id?",state":"");
    const filter=id?"&id=eq."+encodeURIComponent(id):"&order=created_at.desc&limit=30";
    const rows=await database("pos_backups?business_id=eq.tienda-principal&select="+fields+filter);
    if (id && !rows.length) throw new PosError("No se encontró ese respaldo.");
    return id?rows[0]:rows;
  }
};

Deno.serve(async request=>{
  if(request.method==="OPTIONS") return new Response(null,{headers});
  const send=(data:unknown,status=200)=>Response.json(data,{status,headers});
  if(request.method!=="POST") return send({error:"Método no permitido"},405);
  const token=request.headers.get("Authorization");
  if(!token?.startsWith("Bearer ")) return send({error:"Sesión no válida."},401);
  try {
    // Auth verifica la sesión. No se acepta un rol o un id elegido en el navegador.
    const auth=await fetch(base+"/auth/v1/user",{headers:{apikey:service,Authorization:token}});
    if (!auth.ok) return send({error:"Sesión no válida."},401);
    const identity=await auth.json();
    if(!identity.id || !identity.email_confirmed_at) return send({error:"Cuenta sin acceso."},403);
    const cmd=await request.json();
    const result=await execute(db,identity,cmd);
    return send(result);
  } catch(e) {
    if(e instanceof PosError) return send({error:e.message},e.message==="Cuenta sin acceso."?403:200);
    return send({error:"No se pudo confirmar la operación."},503);
  }
});
