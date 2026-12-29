// Importes internos en centavos. Tasas en puntos base, con vigencias inclusivas.
globalThis.CH7Finance=(()=>{
  const cents=n=>Math.round((Number(n)||0)*100);
  const accounts={cash:"Sucursal · efectivo libre",bank:"Cuenta bancaria",owner:"Resguardo del dueño"};
  const types={income:"Ingreso externo",expense:"Gasto",purchase:"Compra de inventario",withdraw:"Retiro definitivo",transfer:"Transferencia interna",count:"Cuadre y ajuste",reverse:"Reversión",rate:"Comisión",settle:"Depósito de tarjeta",reconcile:"Conciliación de depósito",allocation:"Distribución del corte"};
  const baseRates=[{start:"2026-10-01",end:"2026-11-30",bp:288},{start:"2026-12-01",end:"",bp:371}];
  const methods={efectivo:"Efectivo",tarjeta:"Tarjeta",transferencia:"Transferencia"};
  const payments=v=>v.payments?.length?v.payments:[{method:v.paymentMethod||"efectivo",amount:v.total}];
  function summarize(s, filter={}) {
    const events=s.ledger||[], rates=[...events.filter(e=>e.type==="rate"),...baseRates];
    const applies=(date,user,cash)=>(!filter.from||date>=filter.from)&&(!filter.to||date<=filter.to)&&
      (!filter.user||user===filter.user)&&(!filter.cashId||cash===filter.cashId);
    const deposits=new Map(),matched=new Set(), reversed=new Set(events.filter(e=>e.type==="reverse").map(e=>e.ref));
    for(const e of events) {
      if(reversed.has(e.id)) continue;
      if(e.type==="settle") for(const p of e.lines) deposits.set(p.key,{...p,event:e.id});
      if(e.type==="reconcile") for(const k of e.keys) matched.add(k);
    }
    const balances={cash:0,bank:0,owner:0};
    const cards=[],sales=[],daily=new Map();
    const empty=()=>({gross:0,efectivo:0,tarjeta:0,transferencia:0,fee:0,spent:0,cashSpent:0,other:0,pending:0,credited:0});
    const sum=empty();
    function add(date,key,n){
      if(!daily.has(date)) daily.set(date,empty());
      daily.get(date)[key]+=n;sum[key]+=n;
    }
    for(const v of s.sales) {
      if(v.status==="cancelada"||!applies(v.date,v.userId,v.cashId)) continue;
      sales.push(v);
      payments(v).forEach((p,i)=>{
        const date=v.date, amount=cents(p.amount), m=p.method;
        add(date,"gross",amount);
        add(date,Object.hasOwn(methods,m)?m:"other",amount);
        if(m==="efectivo") balances.cash+=amount;
        if(m==="transferencia") balances.bank+=amount;
        if(m!=="tarjeta") return;
        if(amount<=0){balances.bank+=amount;add(date,"credited",amount);return;}
        const key=v.id+"#"+i, paid=deposits.get(key), day=p.chargeDate||date;
        const bp=paid?.bp??rates.find(r=>r.start<=day&&(!r.end||day<=r.end))?.bp??0;
        const fee=paid?.fee??Math.round(amount*bp/10000);
        const net=amount-fee;
        add(date,"fee",fee);
        if(paid){balances.bank+=net;add(date,"credited",net);}
        else add(date,"pending",net);
        cards.push({key,day,folio:v.ticketFolio||v.id,amount,bp,fee,net,paid,
          status:!paid?"Pendiente":matched.has(key)?"Conciliado":fee!==Math.round(amount*bp/10000)?"Con diferencia":"Depositado"});
      });
    }
    for(const e of s.expenses||[]) if(applies(e.date,e.userId,e.cashId)){
      const n=cents(e.amount);
      balances.cash-=n;add(e.date,"spent",n);add(e.date,"cashSpent",n);
    }
    for(const e of events) if(applies(e.date,e.userId,e.cashId)){
      for(const a of Object.keys(accounts)) balances[a]+=e.delta?.[a]||0;
      if(e.spent){add(e.date,"spent",e.spent);add(e.date,"cashSpent",e.cashSpent||0);}
    }
    return {sum,balances,cards,sales,daily,rates,reversed,matched};
  }
  function validate(s,cmd,meta){
    const require=(x,msg="Revisa los datos del movimiento.")=>{if(!x)throw Error(msg)};
    const amount=(n,zero=false)=>{require(Number.isSafeInteger(n)&&n>=(zero?0:1)&&n<=1e11);return n};
    const date=d=>{require(typeof d==="string"&&/^\d{4}-\d\d-\d\d$/.test(d)&&Number.isFinite(Date.parse(d))&&new Date(d).toISOString().slice(0,10)===d);return d};
    const account=a=>{require(Object.hasOwn(accounts,a));return a};
    const {balances,cards,reversed,matched}=summarize(s);
    const {type,reason,from,to}=cmd;
    require(Object.hasOwn(types,type)&&typeof reason==="string"&&reason.trim()&&reason.length<=400,"Indica el motivo.");
    const e={...meta,type,reason:reason.trim(),delta:{},before:balances};
    if(cmd.reference) e.reference=String(cmd.reference).trim().slice(0,120);
    switch(type){
      case "rate":
        e.start=date(cmd.start); e.end=cmd.end?date(cmd.end):"";
        require(!e.end||e.end>=e.start);
        require(Number.isInteger(cmd.bp)&&cmd.bp>=0&&cmd.bp<=10000);
        e.bp=cmd.bp;
        break;
      case "settle":
      case "reconcile":{
        require(Array.isArray(cmd.keys)&&cmd.keys.length&&new Set(cmd.keys).size===cmd.keys.length);
        const selected=cmd.keys.map(key=>cards.find(c=>c.key===key));
        if(type==="reconcile"){
          require(selected.every(c=>c?.paid&&!matched.has(c.key)));
          e.keys=cmd.keys;
          break;
        }
        e.bankDay=date(cmd.bankDay);
        require(e.bankDay<=meta.date&&selected.every(c=>c&&!c.paid&&c.day<=e.bankDay),"Revisa la fecha y los depósitos pendientes.");
        e.lines=selected.map(c=>{
          const fee=cmd.actual!=null&&selected.length===1?c.amount-amount(cmd.actual,true):c.fee;
          require(fee>=0&&fee<=c.amount,"El abono excede el cobro.");
          return {key:c.key,bp:c.bp,fee,amount:c.amount,net:c.amount-fee};
        });
        e.amount=e.lines.reduce((n,p)=>n+p.net,0);
        break;
      }
      case "reverse":{
        const old=s.ledger.find(x=>x.id===cmd.ref);
        require(old&&!reversed.has(old.id)&&!["reverse","rate","reconcile"].includes(old.type),"Este registro no se puede revertir.");
        if(old.type==="settle")require(old.lines.every(l=>!matched.has(l.key)),"Depósito conciliado. Registra un ajuste.");
        e.ref=old.id;e.cashId=old.cashId;
        for(const [k,n] of Object.entries(old.delta))e.delta[k]=-n;
        e.spent=-(old.spent||0);e.cashSpent=-(old.cashSpent||0);
        break;
      }
      case "allocation":{
        const cash=s.cashRegisters.find(c=>c.id===cmd.cashId&&c.status==="cerrada");
        require(cash&&!s.ledger.some(x=>x.type==="allocation"&&x.cashId===cash.id&&!reversed.has(x.id)),"Corte ya distribuido o no disponible.");
        e.cashId=cash.id;
        e.parts=Object.fromEntries(["cash","bank","owner","rent","payroll","expense","withdraw"].map(k=>[k,amount(cmd.parts?.[k],true)]));
        const a=e.parts;
        const total=Object.values(a).reduce((x,y)=>x+y,0);
        require(total>0&&total===cents(cash.finalAmount)-cents(cash.initialAmount),"La distribución debe coincidir con el efectivo libre del corte.");
        e.delta={cash:a.cash-total,bank:a.bank,owner:a.owner};
        e.spent=e.cashSpent=a.rent+a.payroll+a.expense;
        break;
      }
      case "count":
        e.account=account(from);
        e.actual=amount(cmd.amount,true);
        e.delta[from]=e.actual-balances[from];
        break;
      default:{
        const n=amount(cmd.amount);
        e.amount=n;
        if(type==="income")e.delta[account(from)]=n;
        else {
          e.delta[account(from)]=-n;
          if(type==="transfer"){require(from!==to);e.delta[account(to)]=n;}
          if(type==="expense"){e.spent=n;e.cashSpent=from==="cash"?n:0;}
        }
      }
    }
    for(const [a,n] of Object.entries(e.delta)) if(n<0&&!["count","reverse"].includes(type))
      require(balances[a]+n>=0,"Saldo insuficiente. Verifica el cuadre y los depósitos.");
    e.after=summarize({...s,ledger:[e,...s.ledger]}).balances;
    return e;
  }
  return {summarize,validate,cents,accounts,types,methods,payments};
})();
