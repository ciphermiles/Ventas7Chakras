const dateAt=t=>new Date(t).toLocaleDateString("sv-SE",{timeZone:"America/Mexico_City"});
export function fixture(now=Date.now()) {
  const day=dateAt(now);
  const roleNames={master:"Master de prueba",admin:"Administración",supervisor:"Supervisión",vendedor:"Andrea",vendedor2:"Bruno"};
  const users=Object.entries(roleNames).map(([id,name])=>({id,name,role:id==="vendedor2"?"vendedor":id,username:id,active:true,authEmail:id+"@example.invalid",authUserId:id}));
  const categories=[{id:"cat1",name:"Inciensos"},{id:"cat2",name:"Minerales"},{id:"cat3",name:"Velas aromáticas"}];
  const products=["Sándalo","Amatista","Vela de lavanda","Copal","Cuarzo rosa","Vela de vainilla"].map((name,i)=>({
    id:"p"+i,categoryId:categories[i%3].id,name,stockUnit:"pieza",units:i===1?2:30,code:"700"+i,active:true,cost:6+2*i,price:20+10*i,minStock:4,lots:[{id:"l"+i,cost:6+2*i,qty:i===1?2:30}]
  }));
  const cashRegisters=users.slice(-2).map(u=>({id:"cash-"+u.id,userId:u.id,dateOpen:day,timeOpen:"09:00",initialAmount:200,status:"abierta"}));
  const sales=users.slice(-2).map((u,i)=>({
    id:"sale-"+u.id,userId:u.id,cashId:"cash-"+u.id,ticketFolio:"A-00"+(i+1),date:day,time:"09:1"+i,createdAt:new Date(now-500000+i*1000).toISOString(),
    total:products[i].price*2,paid:products[i].price*2,change:0,status:"completada",paymentMethod:"efectivo",
    items:[{productId:products[i].id,qty:2,stockQty:2,price:products[i].price,subtotal:products[i].price*2,name:products[i].name,cost:products[i].cost,optionName:"Pieza",returnedQty:0}]
  })).reverse();
  const operationLog=sales.map((s,i)=>({id:"log"+i,userId:s.userId,date:s.date,time:s.time,recordId:s.id,type:"venta",tableName:"sales",description:`Venta · Folio ${s.ticketFolio} · $${s.total} · efectivo`}));
  const doc={users,categories,products,cashRegisters,sales,operationLog,settings:{siteName:"7 Chakras",tagline:"Datos de prueba",institutionName:"7 Chakras · Prueba local",welcomeTitle:"Prueba de ventas",welcomeText:"Usa dos pestañas para probar las autorizaciones. Los datos son ficticios.",infoTitle:"Entorno de prueba",infoText:"Las operaciones se conservan en este navegador. Esta copia no se conecta con tu tienda."}};
  return {doc,control:{},rev:0};
}
