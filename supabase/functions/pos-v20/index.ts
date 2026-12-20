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
  async read() {
    const result=await database("rpc/pos_v20_read",{});
    if (!result?.doc) throw new PosError("La tienda está en mantenimiento. Vuelve a intentarlo en unos minutos.");
    return result;
  },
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
    const auth=await fetch(base+"/auth/v1/user",{headers:{apikey:clientKey,Authorization:token}});
    if (!auth.ok) return send({error:"Sesión no válida."},401);
    const identity=await auth.json();
    if(!identity.id || !identity.email_confirmed_at) return send({error:"Cuenta sin acceso."},403);
    const cmd=await request.json();
    // Auth ya verificó la firma y la identidad. También se rechazan sesiones
    // anteriores a un cierre administrativo aunque su token aún no haya vencido.
    const checkedDb={...db,async read(){
      const row=await db.read();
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
    return send(result);
  } catch(e) {
    if(e instanceof PosError) return send({error:e.message},e.message==="Cuenta sin acceso."?403:200);
    return send({error:"No se pudo confirmar la operación."},503);
  }
});
