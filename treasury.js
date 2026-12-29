"use strict";
const fin=globalThis.CH7Finance;
const mx=n=>money.format(n/100);
const feeText=n=>(n/100).toFixed(2)+"%";
const accountOptions=()=>Object.entries(fin.accounts).map(([k,v])=>`<option value="${k}">${v}</option>`).join("");
// Los importes de caja vienen en pesos. Tesorería ya usa centavos y registra
// contrapartidas con signo. La misma selección alimenta el resumen y el detalle.
function expenseRows(filter={}) {
  const include=e=>(!filter.from||e.date>=filter.from)&&(!filter.to||e.date<=filter.to)&&
    (!filter.user||filter.user===e.userId)&&(!filter.cashId||filter.cashId===e.cashId);
  const personal=currentUser()?.role==="vendedor";
  const cash=personal?visibleExpenses():state.expenses;
  const list=cash.filter(include).map(e=>({...e,source:"Caja · efectivo",account:"cash",value:fin.cents(e.amount)}));
  if(!personal){
    const byId=new Map(state.ledger.map(e=>[e.id,e]));
    for(const e of state.ledger){
      if(!e.spent||!include(e))continue;
      const origin=e.type==="reverse"?byId.get(e.ref):e;
      const account=e.cashSpent?"cash":origin?.delta?.owner?"owner":"bank";
      const source=origin?.type==="allocation"?"Corte · efectivo":fin.accounts[account];
      const parts=origin?.parts;
      const split=parts?["rent","payroll","expense"].filter(k=>parts[k]).map(k=>splitNames[k]+" "+mx(parts[k])).join(" · "):"";
      const description=[e.type==="reverse"?"Reversión":"",e.reason,split,e.reference].filter(Boolean).join(" · ");
      list.push({...e,source,account,description,value:e.spent});
    }
  }
  return list.sort((a,b)=>String(b.date).localeCompare(String(a.date))||String(b.createdAt||b.time).localeCompare(String(a.createdAt||a.time)));
}
function financialView(filter) {
  const f=fin.summarize(state,filter);
  f.expenseRows=expenseRows(filter);
  return f;
}
function expenseReport(rows,title="Reporte de gastos",limit=0) {
  const totals={cash:0,bank:0,owner:0};
  for(const row of rows) totals[row.account]+=row.value;
  const total=totals.cash+totals.bank+totals.owner;
  const items=limit?rows.slice(0,limit):rows;
  const split=Object.entries({cash:"Efectivo",bank:"Banco",owner:"Resguardo"}).filter(([key])=>totals[key])
    .map(([key,label])=>label+" "+mx(totals[key])).join(" · ");
  return `<section class="panel spending-report">
    <div class="split"><h2>${title}</h2><strong class="expense-sum">${mx(total)}</strong></div>
    ${rows.length?`<p class="hint">${rows.length} ${rows.length===1?"movimiento":"movimientos"} · ${split||"Gastos compensados"}. Ya incluidos en el cálculo.</p>
      ${moneyTable(["Fecha y hora","Concepto","Origen","Responsable","Importe"],items.map(e=>[
        escapeHtml([e.date,e.time].filter(Boolean).join(" · ")),escapeHtml(e.description||"Gasto"),escapeHtml(e.source),
        escapeHtml(userName(e.userId)),mx(e.value)]))}
      ${rows.length>items.length?`<p class="hint">Últimos ${limit} movimientos. Consulta el detalle completo en Reportes.</p>`:""}`:'<p class="hint">Sin gastos en esta selección.</p>'}
  </section>`;
}
function periodCards(t,label){
  const available=t.efectivo+t.credited+t.transferencia-t.spent;
  return `<section class="panel period-net">
    <div class="split"><h2>${label}</h2><span class="badge">Sin fondo de apertura</span></div>
    <div class="money-cards net-cash">
      ${metric("Efectivo cobrado",mx(t.efectivo))}
      ${metric("Gastos en efectivo",mx(t.cashSpent))}
      ${metric("Efectivo libre",mx(t.efectivo-t.cashSpent))}
    </div>
    <div class="money-cards">
      ${metric("Cobros ya disponibles",mx(t.efectivo+t.credited+t.transferencia))}
      ${metric("Gastos totales",mx(t.spent))}
      ${metric("Efectivo y banco tras gastos",mx(available))}
    </div>
    <p class="hint">El efectivo libre excluye el fondo, las tarjetas y las transferencias. Los cobros disponibles incluyen efectivo, tarjeta depositada y transferencias. Tarjeta pendiente de depósito · ${mx(t.pending)}.</p>
  </section>`;
}
function balanceCards(data) {
  const {balances:b,sum,matched}=data;
  const counts=state.ledger?.filter(e=>e.type==="count"&&!data.reversed.has(e.id))||[];
  const funds=state.cashRegisters.filter(c=>c.status==="abierta").reduce((n,c)=>n+fin.cents(c.initialAmount),0);
  return `<div class="money-cards">
    ${metric("Efectivo en sucursal · acumulado",mx(b.cash))}
    ${metric("Saldo en cuenta",mx(b.bank))}
    ${metric("Total disponible",mx(b.cash+b.bank+b.owner))}
    ${metric("Pendiente de depósito",mx(sum.pending))}
    ${metric("Resguardo del dueño",mx(b.owner))}
    ${metric("Fondo en cajas abiertas",mx(funds))}
  </div><p class="hint">Efectivo histórico ${mx(sum.efectivo)} menos gastos en efectivo ${mx(sum.cashSpent)} = ${mx(sum.efectivo-sum.cashSpent)} antes de movimientos de Tesorería. Gastos acumulados de todos los orígenes · ${mx(sum.spent)}.</p><p class="hint">Acumulado desde el primer registro. Incluye resguardo, excluye fondo y depósitos pendientes.
  ${Object.keys(fin.accounts).some(a=>!counts.some(e=>e.account===a))?"Saldos estimados hasta completar los cuadres iniciales. Confirma primero los depósitos históricos.":""}</p>`;
}
function incomeCards(t,detail=false) {
  return `<div class="money-cards">
    ${detail?"":metric("Efectivo cobrado",mx(t.efectivo))+metric("Gastos en efectivo",mx(t.cashSpent))+metric("Efectivo libre generado",mx(t.efectivo-t.cashSpent))}
    ${metric("Tarjeta bruta",mx(t.tarjeta))}${metric("Comisiones",mx(t.fee))}${metric("Tarjeta neta",mx(t.tarjeta-t.fee))}
    ${metric("Transferencias",mx(t.transferencia))}${detail?metric("Tarjeta depositada",mx(t.credited)):metric("Gastos totales",mx(t.spent))}${metric("Generado con pendientes, tras gastos y comisiones",mx(t.gross-t.spent-t.fee))}
    ${t.other?metric("Sin desglose",mx(t.other)):""}
  </div>`;
}
function teamSummary() {
  if(!canAccess("treasury"))return "";
  return `<section class="panel"><div class="split"><h2>Saldo acumulado · todo el historial</h2><button class="ghost" onclick="currentView='treasury';render()">Tesorería</button></div>${balanceCards(fin.summarize(state))}</section>`;
}
function personalSummary(sales,expenses){
  if(!canAccess("sales"))return "";
  const sum=m=>sales.reduce((a,v)=>a+salePaymentAmount(v,m),0);
  return `<div class="money-cards">${metric("Mi efectivo",money.format(sum("efectivo")))}${metric("Mis cobros con tarjeta",money.format(sum("tarjeta")))}${metric("Mis transferencias",money.format(sum("transferencia")))}
    ${canAccess("expenses")?metric("Mi efectivo libre",money.format(sum("efectivo")-expenses.reduce((n,e)=>n+e.amount,0))):""}</div>`;
}
function moneyTable(headers,rows) {
  return rows.length?`<div class="table-wrap"><table><thead><tr>${headers.map(h=>"<th>"+h+"</th>").join("")}</tr></thead><tbody>${rows.map(row=>"<tr>"+row.map(cell=>"<td>"+cell+"</td>").join("")+"</tr>").join("")}</tbody></table></div>`:'<p class="hint">Sin movimientos para esta selección.</p>';
}
const finTabs={summary:"Resumen",branch:"Sucursal",bank:"Cuenta bancaria",history:"Movimientos",count:"Cuadres",rate:"Comisiones"};
let finTab="summary",ledgerPage=0;
const actionBtn=(type,label=fin.types[type])=>`<button class="ghost" data-money="${type}">${label}</button>`;
function renderTreasury(root){
  if(!canAccess("treasury"))return;
  const f=fin.summarize(state), ledger=state.ledger||[];
  const any=finTab==="summary";
  const buttons=`<div class="actions">${actionBtn("income","+ Ingreso")}${actionBtn("expense","Registrar gasto")}${actionBtn("purchase")}${actionBtn("withdraw")}${actionBtn("transfer")}</div>`;
  let body="";
  if(any)body=`${buttons}<section class="panel"><h2>Ingresos acumulados</h2>${incomeCards(f.sum)}<p class="hint">El ingreso generado incluye cobros pendientes. Compras de inventario y retiros reducen el saldo, sin volver a restarlos de la ganancia.</p></section>`;
  if(finTab==="branch"){
    const closed=state.cashRegisters.filter(c=>c.status==="cerrada");
    body=buttons+`<section class="panel"><h2>Destino del efectivo al cierre</h2><p>El efectivo libre permanece en sucursal hasta que registres su destino. No vuelvas a distribuir importes ya incluidos en un cuadre.</p>${moneyTable(["Cierre","Responsable","Fondo","Final","Libre al cierre","Destino"],closed.map(c=>{
      const free=fin.cents(c.finalAmount)-fin.cents(c.initialAmount);
      const done=ledger.some(e=>e.type==="allocation"&&e.cashId===c.id&&!f.reversed.has(e.id));
      return [escapeHtml(c.dateClose||c.dateOpen),escapeHtml(userName(c.userId)),money.format(c.initialAmount),money.format(c.finalAmount),mx(free),done?"Distribuido":free>0?`<button class="ghost tiny" data-split="${escapeHtml(c.id)}">Distribuir</button>`:"Sin excedente"];
    }))}</section>`;
  }
  if(finTab==="bank"){
    const cards=f.cards;
    body=buttons+`<section class="panel"><h2>Depósitos de tarjeta</h2><p>Las transferencias se abonan directamente. Selecciona los cobros efectivamente recibidos antes del primer cuadre del banco.</p>
    <div class="actions"><button class="ghost" data-all="pending">Seleccionar pendientes</button><button class="ghost" data-all="paid">Seleccionar depositados</button><button class="primary" data-money="settle">Confirmar depósito</button>${actionBtn("reconcile","Conciliar selección")}</div>
    <p id="selected-net" role="status"></p>
    ${moneyTable(["Elegir","Fecha","Folio","Bruto","Tasa","Comisión","Neto","Estado","Abono"],cards.map((c,i)=>[
      c.status==="Conciliado"?"✓":`<input aria-label="Seleccionar cobro ${i+1}" type="checkbox" data-pick="${i}" data-stage="${c.paid?"paid":"pending"}">`,escapeHtml(c.day),escapeHtml(c.folio),mx(c.amount),feeText(c.bp),mx(c.fee),mx(c.net),c.status,ledger.find(e=>e.id===c.paid?.event)?.bankDay||"—"]))}</section>`;
  }
  if(finTab==="rate"){
    body=`<section class="panel"><h2>Tasas con IVA incluido</h2><p>Se aplica la primera vigencia que coincida con la fecha de cobro. Una nueva vigencia tiene prioridad. Cada depósito confirmado conserva su comisión.</p>
      <div>${actionBtn("rate","Nueva vigencia")}</div>
      ${moneyTable(["Desde","Hasta","Tasa","Registro"],f.rates.map(r=>[r.start,r.end||"En adelante",feeText(r.bp),r.userId?escapeHtml(userName(r.userId)):"Inicial"]))}</section>`;
  }
  if(finTab==="history"||finTab==="count"||any){
    const list=finTab==="count"?ledger.filter(e=>e.type==="count"):ledger;
    const start=any?0:ledgerPage*20;
    if(finTab==="count")body=`<section class="panel"><h2>Conciliar dinero real</h2><p>Primero confirma depósitos y registra salidas. En sucursal cuenta solo el efectivo libre, sin fondos de apertura. Se conserva la diferencia como un ajuste.</p><div>${actionBtn("count","Realizar cuadre")}</div></section>`;
    body+=`<section class="panel"><h2>${finTab==="count"?"Cuadres":"Movimientos de Tesorería"}</h2><p class="hint">Cobros y gastos de caja se integran automáticamente y se detallan en Reportes.</p>
    ${moneyTable(["Fecha","Responsable","Movimiento","Motivo","Variación y saldo","Acción"],list.slice(start,start+(any?5:20)).map(e=>{
      const dif=Object.keys(fin.accounts).filter(k=>e.before[k]!==e.after[k]||e.account===k).map(k=>fin.accounts[k]+" · "+mx(e.before[k])+" → "+mx(e.after[k])+" ("+mx(e.after[k]-e.before[k])+")");
      const voided=f.reversed.has(e.id), reversible=!["rate","reconcile","reverse"].includes(e.type)&&!e.lines?.some(p=>f.matched.has(p.key));
      const parts=e.parts?Object.entries(e.parts).filter(([,n])=>n).map(([k,n])=>splitNames[k]+" "+mx(n)).join(" · "):"";
      return [e.date+" "+escapeHtml(e.time),escapeHtml(userName(e.userId)),fin.types[e.type]+(e.type==="rate"?" "+feeText(e.bp):""),escapeHtml([e.reason,e.reference,parts].filter(Boolean).join(" · ")),dif.join("<br>")||"Sin variación",voided?"Revertido":reversible?`<button class="ghost tiny" data-reverse="${e.id}">Revertir</button>`:"—"];
    }))}${any?"":`<div class="actions"><button class="ghost" id="prev-fin" ${start?"":"disabled"}>Anterior</button><button class="ghost" id="next-fin" ${start+20<list.length?"":"disabled"}>Siguiente</button></div>`}</section>`;
  }
  root.innerHTML=`<div class="actions">${Object.entries(finTabs).map(([k,v])=>`<button class="${k===finTab?"primary":"ghost"}" data-fin-tab="${k}">${v}</button>`).join("")}</div>${balanceCards(f)}${body}`;
  const selected=()=>[...root.querySelectorAll("[data-pick]:checked")].map(x=>f.cards[x.dataset.pick]);
  root.onchange=()=>{const node=root.querySelector("#selected-net");if(node)node.textContent=selected().length+" cobros · "+mx(selected().reduce((n,c)=>n+c.net,0));};
  root.onclick=event=>{
    const t=event.target.closest("button");if(!t)return;
    const d=t.dataset;
    if(d.all){root.querySelectorAll("[data-pick]").forEach(x=>x.checked=x.dataset.stage===d.all);root.onchange();return;}
    if(d.money)return financeForm(d.money,{cards:selected()});
    if(d.reverse)return financeForm("reverse",{ref:d.reverse});
    if(d.split)return financeForm("allocation",{cashId:d.split});
    if(d.finTab){finTab=d.finTab;ledgerPage=0;}
    else if(t.id==="prev-fin")ledgerPage--;
    else if(t.id==="next-fin")ledgerPage++;
    else return;
    renderTreasury(root);
  };
}
const splitNames={cash:"Permanece en sucursal",owner:"Resguardo del dueño",bank:"Depositado al banco",rent:"Renta",payroll:"Nómina",expense:"Otro gasto",withdraw:"Retiro definitivo"};
function financeForm(type,{cards=[],ref,cashId,source}={}){
  if(!canAccess("treasury"))return;
  const at=version;
  const amount=(label,key="amount",zero=false,value="")=>`<label>${label}<input type="number" step="0.01" min="${zero?0:.01}" name="${key}" value="${value}" required></label>`;
  const select=(label,key)=>`<label>${label}<select name="${key}">${accountOptions()}</select></label>`;
  let fields="",free=0;
  const todayStr=today();
  if(type==="settle"||type==="reconcile"){
    if(!cards.length||cards.some(c=>Boolean(c.paid)!==(type==="reconcile")))return toast("Selecciona cobros del mismo estado para esta acción.");
    const net=cards.reduce((n,c)=>n+c.net,0);
    fields=`<p>${cards.length} cobros · ${mx(net)} netos</p>`;
    if(type==="settle")fields+=`<label>Fecha del depósito<input type="date" name="bankDay" value="${todayStr}" max="${todayStr}" required></label>`+(cards.length===1?amount("Neto real recibido","actual",true,(net/100).toFixed(2)):"<p>Si existe una diferencia registra cada abono por separado.</p>");
  }else if(type==="rate"){
    fields=`<label>Desde<input type="date" name="start" required value="${todayStr}"></label><label>Hasta (opcional)<input type="date" name="end"></label><label>Comisión con IVA (%)<input type="number" name="bp" min="0" max="100" step="0.01" required></label>`;
  }else if(type==="allocation"){
    const c=state.cashRegisters.find(c=>c.id===cashId);
    free=fin.cents(c.finalAmount)-fin.cents(c.initialAmount);
    fields=`<p>Libre en este corte · ${mx(free)}</p><div class="grid cols-2">${Object.entries(splitNames).map(([k,n])=>amount(n,k,true,k==="cash"?(free/100).toFixed(2):0)).join("")}</div><strong id="remaining"></strong>`;
  }else if(type==="reverse"){
    const row=state.ledger.find(e=>e.id===ref);
    fields=`<p>${row.date} · ${escapeHtml(row.reason)}. La corrección quedará en el historial.</p>`;
  }else{
    fields=select(type==="income"?"Destino":"Cuenta de origen","from")+(type==="transfer"?select("Destino","to"):"")+amount(type==="count"?"Saldo real sin fondo reservado":"Importe","amount",type==="count");
  }
  showModal(`<div class="split"><h2>${fin.types[type]}</h2><button class="ghost" data-close-modal>Cancelar</button></div><form class="stack" id="finance-form">${fields}
    <label>Motivo o concepto<input name="reason" maxlength="400" required></label>
    <label>Referencia (opcional)<input name="reference" maxlength="120"></label>
    <p class="hint">Registro interno. No mueve dinero en el banco.</p>
    <button class="primary">Revisar y confirmar</button></form>`);
  const form=document.querySelector("#finance-form");
  if(form.elements.from)form.elements.from.value=source||(finTab==="bank"?"bank":"cash");
  if(form.elements.to)form.elements.to.value=form.elements.from.value==="cash"?"bank":"cash";
  if(type==="allocation"){
    form.oninput=()=>form.querySelector("#remaining").textContent="Por asignar · "+mx(free-Object.keys(splitNames).reduce((n,k)=>n+fin.cents(form.elements[k].value),0));
    form.oninput();
  }
  form.onsubmit=event=>{
    event.preventDefault();
    if(at!==version){closeModal();return toast("El saldo cambió. Revisa los importes y vuelve a abrir el formulario.");}
    const o=Object.fromEntries(new FormData(form));
    const cmd={...o,kind:"finance",type,version:at,cashId,ref,keys:cards.map(c=>c.key)};
    for(const k of ["amount","actual","bp"])if(k in o)cmd[k]=fin.cents(o[k]);
    if(type==="allocation")cmd.parts=Object.fromEntries(Object.keys(splitNames).map(k=>[k,fin.cents(o[k])]));
    let entry;
    try{entry=fin.validate(state,cmd,{date:todayStr,id:"preview",userId:session.userId});}catch(err){return toast(err.message);}
    const lines=Object.keys(fin.accounts).filter(k=>entry.before[k]!==entry.after[k]).map(k=>fin.accounts[k]+" · "+mx(entry.before[k])+" → "+mx(entry.after[k]));
    if(type==="rate"){
      const prev=fin.summarize(state).sum.fee;
      const next=fin.summarize({...state,ledger:[entry,...state.ledger]}).sum.fee;
      lines.push("Tasa "+feeText(entry.bp)+" · Comisiones históricas "+mx(prev)+" → "+mx(next)+" (se respetan depósitos confirmados)");
    }
    if(confirm([fin.types[type]+" · "+entry.reason,...lines,"¿Confirmar este registro?"].join("\n")))perform(cmd,"Movimiento confirmado");
  };
}
function distributionAfterClose(cashId){
  const c=state.cashRegisters.find(x=>x.id===cashId);
  if(canAccess("treasury")&&c&&c.finalAmount>c.initialAmount)financeForm("allocation",{cashId});
}
function reportTools(){
  return `<div class="toolbar">
    <label>Periodo<select id="preset"><option value="dates">Personalizado</option><option value="today" selected>Hoy</option><option value="yesterday">Ayer</option><option value="week">Esta semana</option><option value="month">Este mes</option><option value="prev">Mes anterior</option><option value="all">Todo el historial</option></select></label>
    <label>Usuario<select id="by-user"><option value="">Todos</option>${state.users.map(u=>`<option value="${escapeHtml(u.id)}">${escapeHtml(u.name)}</option>`).join("")}</select></label>
    <label>Caja<select id="by-cash"><option value="">Todas</option>${state.cashRegisters.map(c=>`<option value="${escapeHtml(c.id)}">${escapeHtml(c.dateOpen+" "+c.timeOpen+" · "+userName(c.userId))}</option>`).join("")}</select></label>
    <label>Desglose de cobros<select id="by-pay"><option value="">Todos los métodos</option>${Object.entries(fin.methods).map(([k,m])=>`<option value="${k}">${m}</option>`).join("")}</select></label>
  </div>`;
}
function reportDates(preset){
  const a=document.querySelector("#report-start"),b=document.querySelector("#report-end");
  const d=new Date(today()+"T12:00:00Z");
  const iso=()=>d.toISOString().slice(0,10);
  if(preset==="dates")return;
  b.value=iso();
  if(preset==="yesterday"){d.setUTCDate(d.getUTCDate()-1);b.value=iso();}
  if(preset==="week")d.setUTCDate(d.getUTCDate()-(d.getUTCDay()+6)%7);
  if(preset==="month")d.setUTCDate(1);
  if(preset==="prev"){d.setUTCDate(0);b.value=iso();d.setUTCDate(1);}
  a.value=preset==="all"?"":iso();
  if(preset==="all")b.value="";
  drawReports();
}
function dailyReport(f){
  const method=document.querySelector("#by-pay").value;
  const rows=[...f.daily.entries()].sort(([a],[b])=>b.localeCompare(a)).map(([d,t])=>[escapeHtml(d),mx(t.efectivo),mx(t.cashSpent),mx(t.efectivo-t.cashSpent),mx(t.tarjeta),mx(t.fee),mx(t.tarjeta-t.fee),mx(t.transferencia),mx(t.spent),mx(t.gross-t.fee-t.spent)]);
  const matches=method?f.sales.flatMap(v=>fin.payments(v).filter(p=>p.method===method).map(p=>[escapeHtml(v.date),escapeHtml(v.ticketFolio||v.id),escapeHtml(userName(v.userId)),money.format(p.amount)])):[];
  return `${incomeCards(f.sum,true)}
  ${method?`<section class="panel"><h2>${fin.methods[method]} · ${mx(f.sum[method])}</h2>${moneyTable(["Fecha","Folio","Usuario","Cobro"],matches)}</section>`:""}
  <details class="panel"><summary>Resumen por fecha</summary>${moneyTable(["Día","Efectivo","Gasto efectivo","Libre","Tarjeta","Comisión","Tarjeta neta","Transferencia","Gastos","Generado"],rows)}</details>
  <p class="hint">Los totales incluyen todos los métodos. El selector de cobros desglosa solo el método elegido. Ventas netas de devoluciones por fecha de la nota, sin incluir fondos ni retiros. Los gastos de Tesorería sin caja solo se incluyen al consultar todas las cajas.</p>`;
}
