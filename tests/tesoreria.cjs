const {chromium}=require("playwright"),{pathToFileURL}=require("url"),path=require("path"),assert=require("node:assert/strict");
(async()=>{
 const b=await chromium.launch({executablePath:process.env.CHROME||"C:/Program Files/Google/Chrome/Application/chrome.exe",headless:true});
 try{
  const c=await b.newContext({offline:true,viewport:{width:375,height:745}});
  const p=await c.newPage(),errors=[];
  p.on("pageerror",e=>errors.push(e.message));
  p.on("dialog",d=>d.accept());
  p.setDefaultTimeout(4600);
  await p.goto(pathToFileURL(path.resolve(__dirname,"../Prueba-7-Chakras.html")).href);
  const click=s=>p.locator(s).first().click(), fill=(s,v)=>p.locator(s).fill(v);
  async function nav(view){await click("#menu-toggle");await click("[data-view="+view+"]");}
  async function login(name){await p.selectOption("select[name=username]",name);await click("#login-form .primary");await p.waitForSelector("#menu-toggle");}
  await login("supervisor");await nav("treasury");
  const tab=t=>click("[data-fin-tab="+t+"]");
  const start=t=>click("[data-money="+t+"]");
  async function send(){
    await fill("#finance-form [name=reason]","Comprobación");
    await click("#finance-form .primary");
    await p.waitForSelector("#finance-form",{state:"hidden"});
  }
  await start("transfer");await fill("#finance-form [name=amount]","15");await send();
  await tab("history");await click("[data-reverse]");await send();
  await tab("count");await start("count");await fill("#finance-form [name=amount]","50");await send();
  await tab("rate");await start("rate");await fill("[name=bp]","3.71");await send();
  await nav("reports");await p.selectOption("#preset","all");await p.selectOption("#by-pay","efectivo");
  await p.getByText("Efectivo · $100.00",{exact:true}).waitFor();
  await click("#menu-toggle");await click("#logout");await login("vendedor");
  assert.equal(await p.locator("[data-view=treasury]").count(),0);
  await nav("pos");await click("[data-add-product=p0]");await click("#charge");
  await fill("[name=ticketFolio]","DEMO-CARD");await p.selectOption("#payment-method","tarjeta");
  await p.evaluate(()=>{
    const run=CH7_DEMO.run;
    CH7_DEMO.run=async(id,cmd)=>{
      const result=await run(id,cmd);
      if(cmd.kind!=="sale")return result;
      const {state:delta,...rest}=result;
      delta.products=delta.products.filter(p=>p.id==="p0");
      delta.operationLog=delta.operationLog.slice(0,1);
      delta.sales=delta.sales.slice(0,1);
      return {...rest,delta,base:cmd.base,compact:true};
    };
  });
  await click("#charge-form .primary");await p.waitForSelector("#charge-form",{state:"hidden"});
  assert.equal(await p.locator("[data-add-product]").count(),6);
  assert.equal(await p.evaluate(()=>state.sales.length),2);
  const a=await c.newPage();
  a.setDefaultTimeout(5000);
  a.on("pageerror",e=>errors.push(e.message));a.on("dialog",d=>d.accept());
  await a.goto(p.url());await a.selectOption("select[name=username]","admin");await a.click("#login-form .primary");
  await a.click("#menu-toggle");await a.click("[data-view=treasury]");await a.click("[data-fin-tab=bank]");
  for(const [stage,act] of [["pending","settle"],["paid","reconcile"]]){
    await a.click("[data-all="+stage+"]");await a.click("[data-money="+act+"]");
    await a.fill("#finance-form [name=reason]","Depósito de prueba");await a.click("#finance-form .primary");
    await a.waitForSelector("#finance-form",{state:"hidden"});
  }
  await a.getByText("Conciliado",{exact:true}).waitFor();
  assert.equal(await a.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false);
  assert.deepEqual(errors,[]);
  console.log("OK · Supervisor sin token, cuadre, filtros, permisos, cobro parcial, depósito y conciliación en móvil.");
 }finally{await b.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
