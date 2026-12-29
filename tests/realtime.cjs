// Dos perfiles aislados. Transporte de prueba con retraso controlado y eventos en ráfaga.
const {chromium}=require("playwright"),assert=require("node:assert/strict"),fs=require("fs"),path=require("path");
(async()=>{
 const {fixture}=await import("./fixture.mjs");
 const {execute}=await import("../supabase/functions/pos-v20/core.mjs");
 let store=fixture(),watchers=[],errors=[],reads=[],delay=0,firstRead;
 const db={read:async()=>structuredClone(store),commit:async(rev,doc,control)=>{
   if(rev!==store.rev)return false;
   store={rev:rev+1,doc,control};
   for(const p of watchers)await p.evaluate(revision=>window.notify({new:{revision}}),store.rev);
   return true;
 }};
 const browser=await chromium.launch({executablePath:process.env.CHROME||"C:/Program Files/Google/Chrome/Application/chrome.exe",headless:true});
 try{
 async function device(id,width){
   const p=await browser.newPage({viewport:{width,height:810},serviceWorkers:"block"});
   p.on("pageerror",e=>errors.push(e.message));
   p.setDefaultTimeout(4000);
   await p.exposeFunction("revision",()=>store.rev);
   await p.exposeFunction("invokeLocal",async cmd=>{
     const result=await execute(db,{id,email:id+"@example.invalid"},cmd);
     if(cmd.kind==="read"&&id==="vendedor"){
       reads.push(cmd.since);
       if(result.version===cmd.since+1){
         const {state:delta}=result;
         delete result.state;result.delta=delta;result.base=cmd.since;
         delta.products=[];delta.operationLog=[];
       }
       if(delay){
         const ms=delay;delay=0;firstRead();
         await new Promise(ok=>setTimeout(ok,ms));
       }
     }
     return {data:result};
   });
   await p.route("**/*",async route=>{
     const url=new URL(route.request().url());
     if(url.host==="cdn.jsdelivr.net")return route.fulfill({contentType:"application/javascript",body:""});
     if(url.host!=="demo.invalid")return route.abort();
     if(url.pathname==="/cloud-config.js")return route.fulfill({contentType:"application/javascript",body:
       "window.PUNTONEXO_CLOUD={enabled:true,supabaseUrl:'local',supabaseAnonKey:'demo'};"+
       "window.supabase={createClient:()=>({auth:{signInWithPassword:async()=>({})},functions:{invoke:(name,opts)=>invokeLocal(opts.body)},"+
       "from:()=>({select(){return this},eq(){return this},abortSignal(){return this},async single(){return {data:{revision:await revision()}}}}),"+
       "removeChannel(){},channel:()=>({on(name,cfg,cb){window.notify=cb;return this},subscribe(cb){window.channelStatus=cb;cb('SUBSCRIBED');return this}})})};"});
     const file=path.join(__dirname,"..",url.pathname==="/"?"/index.html":url.pathname);
     if(!fs.existsSync(file))return route.abort();
     return route.fulfill({path:file});
   });
   await p.goto("https://demo.invalid/");
   await p.fill("[name=username]",id+"@example.invalid");await p.fill("[name=password]","local");
   await p.click("#login-form button");await p.waitForSelector("#menu-toggle");
   await p.waitForFunction(()=>!reading&&!!window.notify);
   return p;
 }
 const admin=await device("supervisor",1280),seller=await device("vendedor",375);
 watchers=[seller,admin];
 await admin.click("#menu-toggle");await admin.click("[data-view=authorizations]");
 async function issue(action){
   await admin.selectOption("[name=target]","vendedor");
   await admin.selectOption("[name=action]",action);
   const start=Date.now();
   await admin.click("#generate-token");
   await admin.waitForFunction(()=>!busy);
   return start;
 }
 const time=await issue("close");
 await seller.waitForSelector('[data-tokens=mine] strong');
 console.log("Token visible en segunda pantalla, transporte local (ms)",Date.now()-time);
 const ready=new Promise(resolve=>firstRead=resolve);
 delay=500;
 await issue("expense");await ready;
 const next=await issue("refund");
 await seller.waitForFunction(()=>document.querySelectorAll("[data-tokens=mine] strong").length===3,null,{timeout:2600});
 console.log("Dos avisos superpuestos, primera consulta retenida 500 ms. Último token visible en (ms)",Date.now()-next);
 assert.equal(new Set(reads).size,3);
 assert.deepEqual(errors,[]);
 assert.equal(await seller.evaluate(()=>version),store.rev);
 watchers=[admin];await seller.evaluate(()=>window.channelStatus("CHANNEL_ERROR"));
 const start=await issue("append");
 await seller.waitForFunction(()=>document.querySelectorAll("[data-tokens=mine] strong").length===4,null,{timeout:3500});
 console.log("Sin canal, respaldo automático (ms)",Date.now()-start);
 assert.deepEqual(errors,[]);
 }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
