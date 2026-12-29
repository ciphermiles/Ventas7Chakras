// Interfaz local con operaciones ficticias. No requiere credenciales ni red.
const assert=require("node:assert/strict"),path=require("path"),{pathToFileURL}=require("url"),{chromium}=require("playwright");
(async()=>{
  const b=await chromium.launch({headless:true,executablePath:process.env.CHROME||"C:/Program Files/Google/Chrome/Application/chrome.exe"});
  try{
    const p=await b.newPage({offline:true,viewport:{width:375,height:720}});
    const errors=[];p.on("pageerror",e=>errors.push(e.message));
    await p.goto(pathToFileURL(path.resolve(__dirname,"../Prueba-7-Chakras.html")).href);
    await p.selectOption("[name=username]","admin");await p.click("#login-form .primary");
    await p.waitForSelector("#menu-toggle");
    await p.evaluate(()=>{
      disconnect();
      const date=today(),userId="vendedor",cashId="cash-vendedor",time="10:00";
      const sale={...state.sales.find(v=>v.userId===userId),date,userId,cashId};
      state.sales=[sale,{...sale,id:"other",paymentMethod:"transferencia"},{...sale,id:"card",paymentMethod:"tarjeta"}];
      state.expenses=[{id:"e",date,userId,cashId,time,amount:7.25,description:"Transporte"},
        {id:"earlier",date:"2001-01-01",userId:"vendedor2",time,amount:11,description:"Otro día"}];
      state.ledger=[{date,time,id:"b",type:"expense",userId:"admin",spent:325,cashSpent:0,delta:{bank:-325},reason:"Internet"},
        {date,time,id:"a",type:"allocation",userId:"admin",cashId,spent:450,cashSpent:450,delta:{cash:-450},parts:{rent:450},reason:"Alquiler"}];
      render();
    });
    async function check(cash,spent,lines){
      assert.equal(await p.locator(".net-cash .metric:last-child strong").innerText(),cash);
      assert.equal(await p.locator(".spending-report .expense-sum").innerText(),spent);
      assert.equal(await p.locator(".spending-report tbody tr").count(),lines);
      assert(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
    }
    await check("$28.25","$15.00",3);
    assert.equal(await p.locator(".period-net .money-cards:last-of-type .metric:last-child strong").innerText(),"$65.00");
    await p.click("#menu-toggle");await p.click("[data-view=reports]");
    await check("$28.25","$15.00",3);
    await p.selectOption("#by-cash","cash-vendedor");
    await check("$28.25","$11.75",2);
    await p.selectOption("#by-user","vendedor");
    await check("$32.75","$7.25",1);
    await p.selectOption("#by-user","");await p.selectOption("#by-cash","");
    await p.evaluate(()=>{state.ledger.unshift({id:"rev",type:"reverse",date:today(),userId:"admin",ref:"a",cashId:"cash-vendedor",delta:{cash:450},spent:-450,cashSpent:-450,reason:"Corrección"});drawReports()});
    await check("$32.75","$10.50",4);
    await p.selectOption("#preset","all");
    await check("$21.75","$21.50",5);
    await p.selectOption("#by-user","vendedor2");
    await check("-$11.00","$11.00",1);
    assert.deepEqual(errors,[]);
    console.log("OK · efectivo sin fondo ni tarjeta, gastos de caja y banco, renta, corrección, filtros, fechas sin ventas y vista móvil.");
  }finally{await b.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
