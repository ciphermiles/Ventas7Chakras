const {chromium,devices}=require("playwright"),{pathToFileURL}=require("url"),path=require("path"),assert=require("node:assert/strict");
(async()=>{
 const browser=await chromium.launch({executablePath:process.env.CHROME || "C:/Program Files/Google/Chrome/Application/chrome.exe",headless:true});
 const errors=[];
 try {
 const ctx=await browser.newContext({viewport:{width:1366,height:800}});
 const url=pathToFileURL(path.resolve(process.argv[2] || path.join(__dirname,"..","Prueba-7-Chakras.html"))).href;
 const login=async(name)=>{
  const p=await ctx.newPage();
  p.on("pageerror",e=>{console.log("ERROR",e.stack?.slice(0,360));errors.push(e.message)});
  p.setDefaultTimeout(7600);
  await p.goto(url);
  await p.locator("select[name=username]").selectOption(name);
  await p.locator("#login-form .primary").click();
  await p.locator("#menu-toggle").waitFor();
  return p;
 };
 const nav=async(p,id)=>{
   await p.bringToFront();
   await p.locator("#menu-toggle").click();
   await p.locator("[data-view="+id+"]").click();
   await p.locator("#sidebar").waitFor({state:"hidden"});
 };
 const overlap=async(p,key)=>{
  const result=await p.evaluate(()=>{
    const w=document.documentElement.clientWidth;
    const elements=[...document.querySelectorAll("button,input,textarea,select,h1,h2,h3,.panel,.cart-line,.metric,.actions,.table-wrap")];
    return [w,document.documentElement.scrollWidth,elements.filter(e=>{
      let r=e.getBoundingClientRect();
      return r.width && (r.x < -1 || r.right>w+1) && !e.closest(".table-wrap");
    }).map(e=>e.tagName+" "+e.className+" "+e.id).slice(0,4)];
  });
  if(result[1]>result[0]+1 || result[2].length) errors.push([key,result]);
 };
 const admin=await login("admin");
 assert.equal(await admin.locator(".panel").filter({hasText:"Productos por agotarse"}).getByText("Minerales",{exact:true}).count(),1);
 if (!process.env.ONLY_LAYOUT) {
 const seller=await login("vendedor");
 const other=await login("vendedor2");
 const sup=await login("supervisor");
 await seller.bringToFront();
 await seller.setViewportSize({width:375,height:700});
 if (process.env.CAPTURES) await seller.screenshot({path:"work/vendedora.png"});
 assert.equal(await seller.locator("[data-view=authorizations]").count(),0);
 assert.equal(await seller.locator("body").getByText(/A-002/).count(),0);
 await seller.reload();
 await seller.locator("#my-list").waitFor();
 await nav(admin,"authorizations");
 const issue=async(action)=>{
  await admin.bringToFront();
  await admin.locator("select[name=target]").selectOption("vendedor");
  await admin.locator("select[name=action]").selectOption(action);
  await admin.locator("#generate-token").click();
  await admin.locator("[data-tokens=issued] strong").first().waitFor();
  const code=await admin.locator("[data-tokens=issued] strong").first().textContent();
  await seller.bringToFront();
  await seller.locator("[data-tokens=mine]").first().getByText(code).waitFor();
  assert.equal(await other.getByText(code).count(),0);
 };
 await seller.locator("[data-return-sale]").first().click();
 await seller.locator("#return-form input").first().fill("1");
 await seller.locator("#return-form .primary").click();
 await issue("refund");
 await seller.locator("[data-use]").click();
 await seller.locator("#auth-form .primary").click();
 await seller.locator("#auth-form").waitFor({state:"hidden"});
 await sup.locator("#log-list").getByText(/Devolución · Folio/).first().waitFor();
 await seller.locator("#my-list").getByText(/20\.00/).first().waitFor();
 console.log("OK · pestañas independientes, recarga, devolución desde el panel, aviso al supervisor");
 await nav(seller,"pos");
 await seller.locator("[data-add-product=p0]").click();
 await seller.locator("#charge").click();
 await seller.locator("input[name=ticketFolio]").fill("DEMO-123");
 await seller.locator("input[name=paid]").fill("50");
 await issue("expense");
 assert.equal(await seller.locator("input[name=ticketFolio]").inputValue(),"DEMO-123");
 await seller.locator("#charge-form .primary").click();
 await seller.locator("#charge-form").waitFor({state:"hidden"});
 await sup.locator("#log-list").getByText(/DEMO-123/).first().waitFor();
 await nav(seller,"expenses");
 await seller.locator("[name=description]").fill("Salida local de prueba");
 await seller.locator("[name=amount]").fill("5");
 await seller.locator("#expense-form .primary").click();
 await seller.locator("[data-use]").click();
 await seller.locator("#auth-form .primary").click();
 await seller.locator("#expense-list").getByText("Salida local de prueba").waitFor();
 await issue("close");
 await nav(seller,"cash");
 await seller.locator("#close-cash").click();
 await seller.locator("[data-use]").click();
 await seller.locator("#auth-form .primary").click();
 await seller.locator("#open-cash-form").waitFor();
 await admin.locator("summary").click();
 await admin.locator("input[name=pin]").fill("52638");
 await admin.locator("#pin-form .primary").click();
 await admin.getByText("Clave actualizada").waitFor();
 await nav(other,"cash");
 await other.locator("#close-cash").click();
 await other.locator("#auth-code").fill("52638");
 await other.locator("#auth-form .primary").click();
 await other.locator("#open-cash-form").waitFor();
 console.log("OK · cobro mientras llega un token, gastos, dos cierres con token y clave fija");
 await nav(admin,"inventory");
 await admin.locator("#new-category").click();
 await admin.locator("#category-form [name=name]").fill("Tipo de muestra bastante largo para probar el ancho de la pantalla");
 await admin.locator("#category-form .primary").click();
 await admin.locator(".toast").waitFor({state:"hidden",timeout:7500});
 await admin.locator("#category-form").waitFor({state:"hidden"});
 await admin.locator("#new-product").click();
 await admin.locator("#product-form").waitFor();
 await admin.locator(".modal [data-close-modal]").last().click();
 await nav(admin,"dashboard");
 await admin.locator("#who").selectOption("vendedor");
 await admin.locator("#q").fill("DEMO-123");
 assert.equal(await admin.locator("#log-list tr").count(),2);
 await admin.locator("#clear-log").click();
 }
 if (process.env.ONLY_FLOW) {assert.equal(errors.length,0);console.log("OK · alta de tipo y filtros");return;}
 await admin.bringToFront();
 const views=await admin.locator("[data-view]").evaluateAll(buttons=>buttons.map(b=>b.dataset.view));
 for(const [width,height,scale] of [[320,568,1],[375,667,1],[844,390,1],[768,1024,1],[1280,720,1],[1440,900,1],[1024,576,1],[853,480,1],[640,360,1],[375,667,1.4],[320,250,1.25]]){
   await admin.setViewportSize({width,height});
   await admin.evaluate(scale=>document.documentElement.style.fontSize=100*scale+"%",scale);
   const initial=await admin.evaluate(()=>{window.scrollTo(0,1000);return document.querySelector("#view-root").getBoundingClientRect().width;});
   await admin.locator("#menu-toggle").click();
   const menu=await admin.evaluate(()=>{
    const rect=id=>document.getElementById(id).getBoundingClientRect();
    return {fits:rect("menu-close").top>=0 && rect("logout").bottom<=innerHeight+1,unchanged:rect("view-root").width};
   });
   if(!menu.fits || Math.abs(menu.unchanged-initial)>1) errors.push(["menu",width,height]);
   await admin.keyboard.press("Escape");
   await admin.locator("#sidebar").waitFor({state:"hidden"});
   await admin.locator("#menu-toggle").click();
   await admin.locator("#menu-close").click();
   for (const id of views){
    await admin.evaluate(id=>{document.getElementById("menu-toggle").click();document.querySelector("[data-view="+id+"]").click();},id);
    await overlap(admin,[width,height,scale,id]);
    if(id==="inventory"){
      await admin.evaluate(()=>document.getElementById("new-product").click());
      await overlap(admin,[width,height,scale,"product form"]);
      await admin.evaluate(()=>document.querySelector(".modal [data-close-modal]").click());
    }
   }
   console.log("Formato",width,height,scale,"·",views.length,"pantallas");
 }
 console.log(JSON.stringify(errors).slice(0,1900));
 assert.equal(errors.length,0);
   for (const name of ["iPhone 13","Pixel 7"]) {
    const profile=devices[name];
    const ctx=await browser.newContext({...profile,locale:"es-MX",timezoneId:"America/Mexico_City"});
    const p=await ctx.newPage();
    p.setDefaultTimeout(5000);
    await p.goto(url);
    await p.locator("#login-form .primary").tap();
    await p.locator("#menu-toggle").tap();
    await p.locator("#menu-close").tap();
    await p.evaluate(()=>window.scrollTo(0,document.body.scrollHeight));
    await p.locator("#menu-toggle").tap();
    await p.setViewportSize({width:profile.viewport.height,height:profile.viewport.width});
    await p.locator("[data-view=backup]").scrollIntoViewIfNeeded();
    assert(await p.locator("#logout").evaluate(el=>el.getBoundingClientRect().bottom<=innerHeight+1));
    await p.touchscreen.tap(profile.viewport.height-12,100);
    await p.locator("#sidebar").waitFor({state:"hidden"});
    await p.locator("#menu-toggle").tap();
    await p.locator("[data-view=authorizations]").tap();
    const inputSizes=await p.locator("select,input").evaluateAll(els=>els.map(e=>parseFloat(getComputedStyle(e).fontSize)));
    assert(Math.min(...inputSizes)>=16);
    await p.locator("#menu-toggle").tap();
    await p.locator("#logout").tap();
    await p.locator("#login-form").waitFor();
    await ctx.close();
    console.log("OK · Chromium táctil simulado",name,"rotación, desplazamiento, toque exterior y cierre de sesión");
   }

 }finally{await browser.close()}
})().catch(e=>{console.error(e.stack?.slice(0,950));process.exitCode=1});
