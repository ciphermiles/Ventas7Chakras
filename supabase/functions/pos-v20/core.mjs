import "./finance.js";
const VIEW_ACCESS = [
  { id: "dashboard", label: "Dashboard" },
  { id: "pos", label: "Punto de venta" },
  { id: "inventory", label: "Productos" },
  { id: "expenses", label: "Gastos" },
  { id: "sales", label: "Ventas" },
  { id: "cash", label: "Caja" },
  { id: "treasury", label: "Tesorería" },
  { id: "reports", label: "Reportes" },
  { id: "authorizations", label: "Autorizaciones" },
  { id: "site", label: "Sitio" },
  { id: "users", label: "Usuarios" },
  { id: "backup", label: "Respaldos" }
];

const DEFAULT_ACCESS = {
  master: Object.fromEntries(VIEW_ACCESS.map(item => [item.id, true])),
  admin: {
    dashboard: true, pos: true, inventory: true, expenses: true, sales: true, cash: true,
    treasury: true, reports: true, authorizations: true, site: true, users: true, backup: true
  },
  supervisor: {
    dashboard: true, pos: true, inventory: true, expenses: true, sales: true, cash: true,
    treasury: true, reports: true, authorizations: true, site: false, users: false, backup: false
  },
  vendedor: {
    dashboard: true, pos: true, inventory: false, expenses: true, sales: true, cash: true,
    treasury: false, reports: false, authorizations: false, site: false, users: false, backup: false
  }
};

const ACTIONS = {
  close: ["Corte de caja", "cash"], refund: ["Devolución", "sales"],
  expense: ["Gasto", "expenses"], append: ["Agregar al folio", "pos"], cancel: ["Cancelación", "sales"]
};
const SELLER_VIEWS = ["dashboard", "pos", "sales", "cash", "expenses"];
function allowed(user, view) {
  if (!user || user.active === false) return false;
  if (["master", "owner"].includes(user.role) || user.isMaster) return true;
  if (!["admin", "supervisor", "vendedor"].includes(user.role)) return false;
  if (user.role === "vendedor") {
    if (view === "dashboard") return true;
    if (!SELLER_VIEWS.includes(view)) return false;
  }
  if (["site", "users", "backup"].includes(view) && user.role !== "admin") return false;
  return (user.access?.[view] ?? DEFAULT_ACCESS[user.role]?.[view]) === true;
}
function canReceive(user, operation) {
  return Object.hasOwn(ACTIONS, operation) && allowed(user, ACTIONS[operation][1]) &&
    (operation !== "cancel" || user.role !== "vendedor");
}

// Reglas compartidas por la función de Supabase y la prueba sin conexión.
// En producción solo la función accede al documento completo.
class PosError extends Error {}
function check(condition, msg = "Operación sin permiso.") {
  if (!condition) throw new PosError(msg);
}
const zone = "America/Mexico_City";
const dateAt = t => new Date(t).toLocaleDateString("sv-SE", {timeZone: zone});
const makeId = kind => kind + "-" + crypto.randomUUID();
const byId = (rows, id) => rows.find(item => item.id === id);
const amountText = amount => "$" + Number(amount).toFixed(2);
const master = u => ["master","owner"].includes(u.role) || u.isMaster === true;
const manager = u => master(u) || ["admin","supervisor"].includes(u.role);
const issuer = u => u && manager(u) && allowed(u, "authorizations");
const fields = (o, keys) => Object.fromEntries(keys.filter(k => o[k] !== undefined).map(k => [k,o[k]]));
const cashOf = (s,id) => s.cashRegisters.find(c => c.userId === id && c.status === "abierta");
const positive = n => Number.isFinite(n) && n > 0;
const validAmount = n => Number.isFinite(n) && n >= 0;
const plain = (s, max=400) => {
  check(typeof s === "string" && s.trim() && s.length <= max, "Revisa los datos ingresados.");
  return s.trim();
};
function cleanStore(s) {
  check(Array.isArray(s?.users) && s.users.length && Array.isArray(s.sales) && Array.isArray(s.products), "La tienda necesita una configuración válida.");
  for (const k of ["cashRegisters","expenses","categories","operationLog","returns","movements","cancellations","announcements","backups"]) {
    s[k] ??= [];
    check(Array.isArray(s[k]), "Formato de datos no compatible.");
  }
  s.ledger ??= [];
  s.settings ??= {};
  delete s.settings.authorizationPin;
  s.authTokens = [];
  for (const user of s.users) {
    delete user.password;
    user.authEmail ||= (user.username.includes("@") ? user.username : user.username + "@ventas7chakras.local").toLowerCase();
    if (master(user)) user.role = "master";
    user.active ??= true;
  }
  s.backups = s.backups.map(({data, ...meta}) => meta);
  return s;
}
function actorOf(s, identity) {
  check(identity?.id && identity.email, "Sesión no válida.");
  const users = s.users.filter(u => u.authUserId ? u.authUserId === identity.id :
    u.authEmail.toLowerCase() === identity.email.toLowerCase());
  check(users.length === 1 && users[0].active && (manager(users[0]) || users[0].role === "vendedor"), "Cuenta sin acceso.");
  return users[0];
}
function visibleLog(user, e) {
  const scope = {sales:"sales",expenses:"expenses",cashRegisters:"cash",products:"inventory"};
  return ["login","logout"].includes(e.type) || allowed(user, scope[e.tableName]);
}
function cashTotals(s, cashId) {
  let sold = 0, spent = 0, efectivo = 0, tarjeta = 0, transferencia = 0;
  for (const sale of s.sales) {
    if (sale.status==="cancelada") continue;
    for (const p of salePayments(sale)) {
      if ((p.drawerId||sale.cashId)!==cashId) continue;
      sold+=p.amount;
      if (p.method === "efectivo") efectivo += p.amount;
      if (p.method === "tarjeta") tarjeta += p.amount;
      if (p.method === "transferencia") transferencia += p.amount;
    }
  }
  for (const e of s.expenses) if (e.cashId === cashId) spent += e.amount;
  return {sold, spent, efectivo, tarjeta, transferencia};
}
function activeTokens(s, control, now) {
  return (control.tokens || []).filter(t => t.expiresAt > now && issuer(byId(s.users,t.createdBy)) &&
    canReceive(byId(s.users,t.target), t.action));
}
function project(s, control, u, now) {
  const tokens = activeTokens(s,control,now).filter(t => t.target === u.id || t.createdBy === u.id);
  if (manager(u)) {
    const result = {...s, authTokens:tokens};
    if (!allowed(u,"treasury")) delete result.ledger;
    if (!allowed(u,"backup")) result.backups = [];
    if (!allowed(u,"users")) result.users = s.users.map(x => x.id === u.id ? x : fields(x,["id","name","role","access","active"]));
    return result;
  }
  const day = dateAt(now);
  const own = r => r.userId === u.id && r.date === day;
  const canSell = allowed(u,"pos");
  const sales = allowed(u,"sales") ? s.sales.filter(own).map(sale => ({
    ...fields(sale, ["id","date","time","userId","cashId","ticketFolio","total","paid","change","paymentMethod","payments","status","historical","createdAt","updatedAt"]),
    items:sale.items.map(item => fields(item,["productId","name","code","qty","stockQty","optionId","optionName","price","subtotal","returnedQty","returnedStockQty"]))
  })) : [];
  const cashRegisters = allowed(u,"cash") ? s.cashRegisters.filter(c => c.userId === u.id && (c.dateOpen === day || c.dateClose === day || c.status === "abierta"))
    .map(c => c.status === "abierta" ? {...c,totals:cashTotals(s,c.id)} : c) : [];
  return {
    settings:fields(s.settings,["siteName","institutionName","tagline","primaryColor","accentColor"]),
    users:[u], authTokens:tokens, sales, cashRegisters,
    expenses:allowed(u,"expenses") ? s.expenses.filter(own) : [],
    operationLog:s.operationLog.filter(e=>own(e) && visibleLog(u,e)),
    products:canSell ? s.products.filter(p=>p.active).map(p => fields(p,["id","active","name","price","code","aliasCodes","stockUnit","units","categoryId","minStock","salePresentations","packageUnits","packagePrice","wholesalePrice","wholesaleMin"])) : [],
    categories:canSell ? s.categories : []
  };
}

// La clave fija es opcional. No se copia a la vista de usuario ni a los respaldos.
async function pinHash(value, salt = crypto.randomUUID()) {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", enc.encode(value), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({name:"PBKDF2",salt:enc.encode(salt),iterations:600000,hash:"SHA-256"}, key, 256);
  return {salt, hash:Array.from(new Uint8Array(bits))};
}
async function validPin(pin, code) {
  if (!pin || !/^\d{4,12}$/.test(code)) return false;
  const candidate = await pinHash(code,pin.salt);
  return candidate.hash.reduce((diff,b,i)=>diff | (b ^ pin.hash[i]),0) === 0;
}
function nextCode(tokens) {
  let code;
  do {
    code = String(100000 + crypto.getRandomValues(new Uint32Array(1))[0] % 900000);
  } while (tokens.some(t => t.code === code));
  return code;
}
const requiredAuth = (kind,user) => ["close","append","refund","cancel"].includes(kind) || (kind === "expense" && !manager(user));

function transactContext(state, user, now) {
  const session = {userId:user.id};
  const uid = makeId;
  const today = () => dateAt(now);
  const nowTime = () => new Date(now).toLocaleTimeString("es-MX",{timeZone:zone,hour:"2-digit",minute:"2-digit"});
  const nowIso = () => new Date(now).toISOString();
  const log = (type, tableName, recordId, description) => state.operationLog.unshift({
    id:uid("log"),userId:user.id,date:today(),time:nowTime(),createdAt:nowIso(),type,tableName,recordId,description
  });
  function normalizeProduct(product) {
    product.stockUnit = product.stockUnit || "pieza";
    product.aliasCodes = product.aliasCodes || [];
    product.supplier = product.supplier || "";
    product.location = product.location || "";
    product.notes = product.notes || "";
    product.priceHistory = Array.isArray(product.priceHistory) ? product.priceHistory : [];
    product.packageUnits = Number(product.packageUnits || 0);
    product.packagePrice = Number(product.packagePrice || 0);
    product.wholesaleMin = Number(product.wholesaleMin || 0);
    product.wholesalePrice = Number(product.wholesalePrice || 0);
    product.salePresentations = normalizeSalePresentations(product);
    product.lots = Array.isArray(product.lots) && product.lots.length
      ? product.lots
      : [{ id: uid("lot"), qty: Number(product.units || 0), cost: Number(product.cost || 0), date: today(), reference: "Inventario inicial" }];
    return product;
  }
  
  function normalizeSalePresentations(product) {
    const current = Array.isArray(product.salePresentations) ? product.salePresentations : [];
    const presentations = current
      .filter(item => item && item.name && Number(item.quantity || 0) > 0 && Number(item.price || 0) > 0)
      .map(item => ({
        id: item.id || uid("pres"),
        name: String(item.name).trim(),
        quantity: Number(item.quantity || 1),
        price: Number(item.price || 0),
        minQty: Number(item.minQty || 1),
        active: item.active !== false
      }));
    if (product.packageUnits > 1 && product.packagePrice > 0 && !presentations.some(item => item.id === "legacy-package")) {
      presentations.push({
        id: "legacy-package",
        name: `Paquete/caja de ${product.packageUnits}`,
        quantity: Number(product.packageUnits),
        price: Number(product.packagePrice),
        minQty: 1,
        active: true
      });
    }
    if (product.wholesaleMin > 1 && product.wholesalePrice > 0 && !presentations.some(item => item.id === "legacy-wholesale")) {
      presentations.push({
        id: "legacy-wholesale",
        name: `Mayoreo desde ${product.wholesaleMin}`,
        quantity: 1,
        price: Number(product.wholesalePrice),
        minQty: Number(product.wholesaleMin),
        active: true
      });
    }
    return presentations;
  }
  function saleOptions(product) {
    const options = [
      { id: "base", name: product.stockUnit === "pieza" ? "Por pieza" : `Por ${product.stockUnit}`, quantity: 1, price: Number(product.price || 0), minQty: 1 }
    ];
    (product.salePresentations || [])
      .filter(item => item.active !== false && Number(item.quantity || 0) > 0 && Number(item.price || 0) > 0)
      .forEach(item => options.push({
        id: item.id,
        name: item.name,
        quantity: Number(item.quantity || 1),
        price: Number(item.price || 0),
        minQty: Number(item.minQty || 1)
      }));
    return options;
  }
  
  function categoryWholesaleRule(categoryId) {
    const category = state.categories.find(item => item.id === categoryId);
    if (!category || Number(category.wholesaleMin || 0) <= 1 || Number(category.wholesalePrice || 0) <= 0) return null;
    return {
      minQty: Number(category.wholesaleMin),
      price: Number(category.wholesalePrice),
      name: category.name
    };
  }
  
  function categoryWholesaleEligible(account, line) {
    const product = state.products.find(item => item.id === line.productId);
    if (!product) return false;
    const option = getSaleOption(product, line.optionId);
    const rule = categoryWholesaleRule(product.categoryId);
    if (!rule) return false;
    if ((line.optionId || "base") !== "base") return false;
    return Number(option.quantity || 1) === 1;
  }
  
  function cartCategoryWholesaleQty(account, categoryId) {
    return account.items.reduce((sum, line) => {
      const product = state.products.find(item => item.id === line.productId);
      if (!product || product.categoryId !== categoryId) return sum;
      if (!categoryWholesaleEligible(account, line)) return sum;
      return sum + Number(line.qty || 0);
    }, 0);
  }
  
  function cartLinePricing(account, line) {
    const product = state.products.find(item => item.id === line.productId);
    const basePrice = Number(line.unitPrice || product?.price || 0);
    if (!product || !categoryWholesaleEligible(account, line)) {
      return { unitPrice: basePrice, wholesaleApplied: false };
    }
    const rule = categoryWholesaleRule(product.categoryId);
    const categoryQty = cartCategoryWholesaleQty(account, product.categoryId);
    if (rule && categoryQty >= rule.minQty) {
      return {
        unitPrice: rule.price,
        wholesaleApplied: true,
        wholesaleMin: rule.minQty,
        wholesaleType: rule.name
      };
    }
    return { unitPrice: basePrice, wholesaleApplied: false, wholesaleMin: rule?.minQty, wholesaleType: rule?.name };
  }
  function getSaleOption(product, optionId = "base") {
    return saleOptions(product).find(option => option.id === optionId) || saleOptions(product)[0];
  }
  function consumeLotsDetailed(product, qty) {
    let remaining = qty;
    let totalCost = 0;
    const costLayers = [];
    product.lots = product.lots || [];
    for (const lot of product.lots) {
      if (remaining <= 0) break;
      const take = Math.min(lot.qty, remaining);
      const unitCost = Number(lot.cost || product.cost || 0);
      lot.qty -= take;
      remaining -= take;
      totalCost += take * unitCost;
      costLayers.push({ qty: take, cost: unitCost });
    }
    product.lots = product.lots.filter(lot => lot.qty > 0.000001);
    if (remaining > 0) {
      const unitCost = Number(product.cost || 0);
      totalCost += remaining * unitCost;
      costLayers.push({ qty: remaining, cost: unitCost });
    }
    return { totalCost, costLayers };
  }
  function addLot(product, qty, cost, reference) {
    if (qty <= 0) return;
    product.lots = product.lots || [];
    product.lots.push({ id: uid("lot"), qty, cost: Number(cost), date: today(), reference });
  }
  
  function itemStockQty(item) {
    return Number(item.stockQty || item.qty || 0);
  }
  
  function itemTotalCost(item) {
    return Number(item.costTotal ?? Number(item.cost || 0) * itemStockQty(item));
  }
  function costLayersForRange(item, offset, qty) {
    const layers = Array.isArray(item.costLayers) && item.costLayers.length
      ? item.costLayers
      : [{ qty: itemStockQty(item), cost: itemStockQty(item) > 0 ? itemTotalCost(item) / itemStockQty(item) : 0 }];
    let skip = Math.max(0, Number(offset || 0));
    let remaining = Math.max(0, Number(qty || 0));
    const selected = [];
    for (const layer of layers) {
      if (remaining <= 0) break;
      const available = Math.max(0, Number(layer.qty || 0));
      if (skip >= available) {
        skip -= available;
        continue;
      }
      const take = Math.min(available - skip, remaining);
      selected.push({ qty: take, cost: Number(layer.cost || 0) });
      remaining -= take;
      skip = 0;
    }
    if (remaining > 0) {
      const fallbackCost = itemStockQty(item) > 0 ? itemTotalCost(item) / itemStockQty(item) : Number(item.cost || 0);
      selected.push({ qty: remaining, cost: fallbackCost });
    }
    return selected;
  }
  
  function restoreCostLayers(product, item, offset, qty, reference) {
    const layers = costLayersForRange(item, offset, qty);
    layers.forEach(layer => addLot(product, layer.qty, layer.cost, reference));
    return layers.reduce((sum, layer) => sum + layer.qty * layer.cost, 0);
  }
  function addMovement(product, type, before, change, after, reference, occurredAt = {}) {
    state.movements.unshift({
      id: uid("mov"),
      productId: product.id,
      type,
      before,
      change,
      after,
      reference,
      date: occurredAt.date || today(),
      time: occurredAt.time || nowTime(),
      userId: session.userId,
      createdAt: nowIso()
    });
  }
  return {log, today, nowTime, nowIso, addMovement, restoreCostLayers, saleOptions, cartLinePricing, consumeLotsDetailed, normalizeProduct};
}
function salePayments(sale) {
  if (Array.isArray(sale.payments) && sale.payments.length) return sale.payments;
  const method = sale.paymentMethod || "efectivo";
  return [{ method, amount: sale.total || 0, paid: sale.paid ?? sale.total ?? 0, change: sale.change || 0, time: sale.time }];
}

function charge(s, u, cmd, ctx, cash, auth) {
  const {today,nowTime,nowIso,log,addMovement,normalizeProduct,cartLinePricing,consumeLotsDetailed,saleOptions}=ctx;
  const {kind,lines,paid,method} = cmd;
  const historical = kind === "history";
  check(historical ? (master(u) || u.role === "admin") && allowed(u,"sales") : allowed(u,"pos") && cash && cash.id === cmd.cashId);
  check(Array.isArray(lines) && lines.length && validAmount(paid), "Verifica la cuenta.");
  check(["efectivo","transferencia","tarjeta"].includes(method) || historical && method === "mixto");
  if (historical) check(/^\d{4}-\d{2}-\d{2}$/.test(cmd.date) && cmd.date<=today() && /^\d\d:\d\d$/.test(cmd.time));
  const ticketFolio = historical && !cmd.folio ? "" : plain(cmd.folio,120);
  const existing = ticketFolio && s.sales.find(x => x.status !== "cancelada" && x.ticketFolio?.trim().toLowerCase() === ticketFolio.toLowerCase());
  if (kind === "append") {
    check(existing && existing.id === cmd.saleId && existing.cashId === cash.id && existing.userId === u.id &&
      (manager(u) || existing.date === today()),"El folio no pertenece a tu caja actual.");
  } else check(!existing,"Ese folio ya está registrado. Revisa la nota antes de continuar.");
  const saleId = existing?.id || makeId("sale");
  const account = {items:lines};
  const items = lines.map(line => {
    const p = byId(s.products,line.productId);
    check(p?.active && positive(line.qty),"Revisa los productos de la venta.");
    normalizeProduct(p);
    const opt = saleOptions(p).find(o=>o.id === (line.optionId || "base"));
    check(opt && (historical || line.qty >= opt.minQty) && positive(opt.quantity),"Cambió la presentación del producto.");
    const stockQty = line.qty * opt.quantity;
    check(stockQty <= p.units + 1e-8,"Ya no hay existencias suficientes de " + p.name);
    const priceRule = cartLinePricing(account,{...line,unitPrice:opt.price});
    const price = historical ? line.price : priceRule.unitPrice;
    check(validAmount(price) && (!historical || validAmount(line.cost)));
    const subtotal = price * line.qty;
    const consumption = consumeLotsDetailed(p, stockQty);
    const costTotal = historical ? line.cost * line.qty : consumption.totalCost;
    const before = p.units;
    p.units = Math.max(0,before-stockQty);
    addMovement(p,historical ? "Salida por venta histórica" : "Salida por venta",before,-stockQty,p.units,saleId,historical ? {date:cmd.date,time:cmd.time} : {});
    return {productId:p.id,name:p.name,code:p.code,qty:line.qty,stockQty,optionId:opt.id,
      optionName:historical?"Venta histórica":opt.name,cost:costTotal/stockQty,costTotal,costLayers:consumption.costLayers,
      price,subtotal,profit:subtotal-costTotal,returnedQty:0,categoryWholesale:!historical && priceRule.wholesaleApplied ?
      {type:priceRule.wholesaleType,minQty:priceRule.wholesaleMin}:null};
  });
  const total = items.reduce((a,i)=>a+i.subtotal,0);
  check(validAmount(cmd.total) && Math.abs(total-cmd.total)<0.00001 && paid+1e-8>=total,"Cambió el precio. Revisa el total antes de cobrar.");
  const time = historical ? cmd.time : nowTime();
  const payment = {method,chargeDate:historical?cmd.date:today(),amount:total,paid,change:paid-total,time};
  if (existing) {
    const sale = existing;
    sale.payments = [...salePayments(sale),payment];
    sale.paymentMethod = new Set(sale.payments.map(p=>p.method)).size>1 ? "mixto" : method;
    sale.items.push(...items);
    sale.total += total;
    sale.paid = (sale.paid || 0) + paid;
    sale.change = (sale.change || 0) + payment.change;
    sale.updatedAt = nowIso();
    (sale.appendAuthorizations ??= []).push({userId:u.id,authorizedBy:auth.id,date:today(),time,amount:total});
  } else {
    s.sales.unshift({id:saleId,date:historical ? cmd.date : today(),time,createdAt:nowIso(),userId:u.id,cashId:historical?null:cash.id,
      ticketFolio,total,paid,change:payment.change,paymentMethod:method,payments:[payment],status:"completada",items,
      ...(historical?{historical:true,note:String(cmd.note || ""),recordedAt:nowIso()}:{})});
  }
  const type = historical ? "venta_historica" : existing ? "venta_agregada_folio" : "venta";
  const label = historical ? "Venta histórica del " + cmd.date : existing ? "Adición autorizada por " + auth.name : "Venta";
  log(type,"sales",saleId,`${label} · Folio ${ticketFolio || "sin nota"} · ${amountText(total)} · ${method}`);
}
function reverseSale(s,u,cmd,ctx,auth) {
  const {today,nowTime,nowIso,restoreCostLayers,addMovement,log}=ctx;
  const sale=byId(s.sales,cmd.saleId);
  const cancel=cmd.kind==="cancel";
  check(allowed(u,"sales") && sale && (manager(u) || (!cancel && sale.userId===u.id && sale.date===today())));
  check(sale.status!=="cancelada" && cmd.expected === (sale.updatedAt || sale.createdAt || sale.total),"La venta cambió. Revisa el detalle.");
  if(cancel && s.ledger.some(e=>e.type==="settle"&&e.lines.some(p=>p.key.startsWith(sale.id+"#"))&&!s.ledger.some(r=>r.ref===e.id)))
    throw new PosError("Tarjeta depositada. Registra una devolución para conservar el depósito y la comisión.");
  const detail=[];
  const selected = cancel ? sale.items.map((line,i)=>[i,line.qty-(line.returnedQty||0)]).filter(pair=>pair[1]>0) : cmd.selected;
  check(Array.isArray(selected) && (cancel || selected.length));
  let totalReturned=0;
  for (const [i,qty] of selected) {
    const line=sale.items[i];
    check(Number.isInteger(i) && line && positive(qty) && qty<=line.qty-(line.returnedQty||0),"Cantidad no disponible.");
    const p=byId(s.products,line.productId);
    check(p,"El producto ya no está disponible.");
    const offset=line.returnedStockQty||0;
    const units=qty*(line.stockQty||line.qty)/line.qty;
    const before=p.units;
    const label=cancel?"Cancelación":"Devolución";
    p.units+=units;
    const cost=restoreCostLayers(p,line,offset,units,`${label} ${sale.id}`);
    addMovement(p,`Entrada por ${label.toLowerCase()}`,before,units,p.units,sale.id);
    if (!cancel) {
      line.returnedQty=(line.returnedQty||0)+qty;
      line.returnedStockQty=offset+units;
      line.returnedCostTotal=(line.returnedCostTotal||0)+cost;
      detail.push({productId:p.id,index:i,qty,price:line.price,subtotal:qty*line.price,cost});
      totalReturned+=qty*line.price;
    }
  }
  const record={id:makeId(cancel?"can":"ret"),saleId:sale.id,requestedBy:u.id,authorizedBy:auth.id,date:today(),time:nowTime()};
  sale.updatedAt=nowIso();
  if (cancel) {
    sale.status="cancelada";
    s.cancellations.unshift(record);
  } else {
    // Registrar la devolución contra la forma de pago seleccionada sin borrar los cobros originales.
    const payments=salePayments(sale);
    const available=payments.filter(p=>p.method===cmd.method).reduce((n,p)=>n+p.amount,0);
    check(available+1e-8>=totalReturned,"Elige una forma de pago con saldo suficiente o divide la devolución.");
    const previous=s.cashRegisters.find(c=>c.id===sale.cashId);
    const drawer=cmd.method==="efectivo"&&previous?.status!=="abierta"?cashOf(s,u.id):null;
    sale.payments=[...payments,{method:cmd.method,refundDate:today(),drawerId:drawer?.id,amount:-totalReturned,paid:-totalReturned,change:0,time:nowTime(),returnId:record.id}];
    sale.total=Math.max(0,sale.total-totalReturned);
    sale.status="parcialmente devuelta";
    s.returns.unshift({...record,totalReturned,detail,method:cmd.method});
  }
  log(cancel?"cancelacion":"devolucion","sales",sale.id,`${cancel?"Cancelación":"Devolución"} · Folio ${sale.ticketFolio || sale.id} · ${amountText(cancel?sale.total:totalReturned)} · ${auth.name}`);
}
const EDITS = {
  products:["inventory","editar_producto","alta_producto","restaurar_producto","eliminar_producto","stock"],
  categories:["inventory","editar_tipo","alta_tipo"],
  settings:["site","personalizacion"],
  announcements:["site","editar_novedad","alta_novedad","estado_novedad"],
  users:["users","editar_usuario","alta_usuario","estado_usuario"]
};
function edit(s,u,cmd,ctx,result) {
  const {tableName:table,type,recordId,description} = cmd.event;
  check(manager(u) && Object.hasOwn(EDITS,table) && EDITS[table].slice(1).includes(type) && allowed(u,EDITS[table][0]));
  const row=cmd.row;
  check(row && typeof row === "object" && !Array.isArray(row));
  if (table==="settings") {
    delete row.authorizationPin;
    s.settings=row;
  } else {
    const old=byId(s[table],recordId);
    check(row.id===recordId && typeof recordId==="string" && /^[\w.-]+$/.test(recordId));
    check(Boolean(old) !== type.startsWith("alta_"),"El registro ya cambió.");
    if (table==="users") {
      check(!row.isMaster || old && master(old));
      check(master(u) || (["vendedor","supervisor"].includes(row.role) && (!old || !master(old) && old.role!=="admin")));
      if (master(row) || old && master(old)) check(old && master(old) && master(row) && row.id===u.id && row.active);
      delete row.password;
      if (old?.authUserId && old.authEmail===row.authEmail) row.authUserId=old.authUserId;
      else delete row.authUserId;
      check(/^[a-z0-9._-]{3,40}$/i.test(row.username) && row.authEmail?.includes("@"),"Revisa el usuario y su correo.");
      check(!s.users.some(x=>x.id!==row.id && (x.username.toLowerCase()===row.username.toLowerCase() || x.authEmail.toLowerCase()===row.authEmail.toLowerCase())),"Usuario o correo duplicado.");
      if (!master(u)) {
        row.access??={};
        row.access.treasury=old?.role===row.role ? allowed(old,"treasury") : row.role==="supervisor";
      }
      if (old?.username!==row.username || old?.authEmail!==row.authEmail) result.alias = {username:row.username.toLowerCase(),email:row.authEmail.toLowerCase(),previous:old?.authEmail};
    }
    if (table==="products") {
      check(validAmount(row.units) && validAmount(row.price),"Verifica existencias y precio.");
      if (cmd.movement) {
        const before=old?.units??0;
        ctx.addMovement(row,String(cmd.movement.type),before,row.units-before,row.units,recordId);
      }
    }
    if (old) s[table][s[table].indexOf(old)]=row;
    else s[table].unshift(row);
  }
  ctx.log(type,table,recordId,plain(description,2000));
}

// read y commit se implementan por separado para poder probar la misma lógica en local.
// commit compara la revisión bajo bloqueo y confirma la operación y la autorización juntas.
async function execute(db, identity, cmd, clock = Date.now) {
  check(cmd && typeof cmd.kind === "string");
  const kind=cmd.kind;
  for (let attempt=0;attempt<5;attempt++) {
    const {doc,control,rev,slim} = await db.read();
    let s=cleanStore(doc);
    const u=actorOf(s,identity);
    const now=clock();
    const ctx=transactContext(s,u,now);
    const {today,nowTime,nowIso,log}=ctx;
    const reply=(version,extra={})=>({version,now,userId:u.id,day:today(),...(slim?{base:rev,delta:project(s,control,u,now)}:{state:project(s,control,u,now)}),...extra});
    if (kind==="read") return reply(rev);
    if (kind==="list" || kind==="download") {
      check(allowed(u,"backup"));
      const value=await db.backups(kind==="download"?plain(cmd.id):null);
      if (kind==="download") cleanStore(value.state);
      return {value};
    }
    check(typeof cmd.requestId==="string" && /^[a-zA-Z0-9-]{8,100}$/.test(cmd.requestId));
    const key=u.id+":"+cmd.requestId;
    if (control.processed?.includes(key)) return reply(rev,{duplicate:true});
    if(kind==="finance") check(cmd.version===rev,"Hay cambios recientes. Actualiza los saldos antes de confirmar.");
    if (["edit","restore"].includes(kind)) check(cmd.version===rev,"Hay cambios más recientes. Vuelve a abrir el registro para editarlos.");
    control.tokens=activeTokens(s,control,now);
    control.attempts ??= {};
    let auth;
    const extra={};
    const changes={};
    if (requiredAuth(kind,u)) {
      check(canReceive(u,kind));
      const code=String(cmd.code||"").trim();
      const failures=(control.attempts[u.id]||[]).filter(t=>now-t<60000);
      check(failures.length<5,"Demasiados intentos. Espera un minuto.");
      const t=control.tokens.find(t=>t.code===code && t.action===kind && t.target===u.id);
      if (t) {
        auth={id:t.createdBy,name:byId(s.users,t.createdBy).name};
        control.tokens=control.tokens.filter(x=>x.id!==t.id);
        log("uso_token","authTokens",t.id,`Usó un token de ${auth.name} para ${ACTIONS[kind][0].toLowerCase()}`);
      } else if (await validPin(control.pin,code)) {
        auth={id:"pin",name:"Clave fija"};
        log("uso_clave","authTokens","pin",`Usó clave fija para ${ACTIONS[kind][0].toLowerCase()}`);
      } else {
        control.attempts[u.id]=[...failures,now];
        if (!await db.commit(rev,s,control,{})) continue;
        throw new PosError("Clave incorrecta o token no vigente para este usuario y operación.");
      }
      delete control.attempts[u.id];
    }
    const cash=cashOf(s,u.id);
    switch(kind) {
      case "finance": {
        check(manager(u)&&allowed(u,"treasury"));
        let entry;
        try {
          entry=globalThis.CH7Finance.validate(s,cmd,{id:makeId("fin"),date:today(),time:nowTime(),createdAt:nowIso(),userId:u.id});
        } catch(error){throw new PosError(error.message);}
        changes.finance=entry;
        s.ledger.unshift(entry);
        log("tesoreria","ledger",entry.id,globalThis.CH7Finance.types[entry.type]+" · "+entry.reason);
        break;
      }
      case "login":
      case "logout":
        if (kind==="logout") check(!cash,"Debes cerrar caja antes de salir.");
        if (kind==="login") u.authUserId=identity.id;
        log(kind,"users",u.id,kind==="login"?"Inicio de sesión":"Cierre de sesión");
        break;
      case "issue": {
        const target=byId(s.users,cmd.target);
        check(issuer(u) && canReceive(target,cmd.action),"Elige un usuario con acceso a esta operación.");
        const token={id:makeId("tok"),code:nextCode(control.tokens),createdBy:u.id,target:target.id,action:cmd.action,createdAt:nowIso(),expiresAt:now+180000};
        control.tokens=control.tokens.filter(x=>x.target!==token.target || x.action!==token.action);
        control.tokens.unshift(token);
        log("token_autorizacion","authTokens",token.id,`Autorizó a ${target.name} para ${ACTIONS[cmd.action][0].toLowerCase()}`);
        break;
      }
      case "revoke": {
        const t=byId(control.tokens,cmd.id);
        check(issuer(u) && t && (t.createdBy===u.id || master(u)));
        control.tokens=control.tokens.filter(x=>x.id!==t.id);
        log("revocar_token","authTokens",t.id,`Revocó la autorización de ${byId(s.users,t.target).name}`);
        break;
      }
      case "pin":
        check(issuer(u) && (master(u) || u.role==="admin"));
        check(/^\d{4,12}$/.test(cmd.pin) && cmd.pin.length!==6 && cmd.pin!=="4321","Usa de 4 a 12 dígitos. Seis se reservan para tokens. Cambia la clave inicial.");
        control.pin=await pinHash(cmd.pin);
        log("clave_autorizacion","settings","pin","Cambió la clave fija de autorización");
        break;
      case "open": {
        check(allowed(u,"cash") && !cash && validAmount(cmd.amount),"Verifica el importe o tu caja abierta.");
        const id=makeId("cash");
        s.cashRegisters.unshift({id,userId:u.id,dateOpen:today(),timeOpen:nowTime(),initialAmount:cmd.amount,status:"abierta",closedAt:null,finalAmount:null});
        log("apertura_caja","cashRegisters",id,"Apertura con "+amountText(cmd.amount));
        break;
      }
      case "close": {
        check(cash && cash.id===cmd.cashId,"Esta caja ya no está abierta.");
        const totals=cashTotals(s,cash.id);
        check(Object.keys(totals).every(k=>Math.abs(totals[k]-cmd.totals?.[k])<0.00001),"El corte cambió. Revisa los importes actualizados.");
        const finalAmount=cash.initialAmount+totals.efectivo-totals.spent;
        const ticketAmount=totals.tarjeta+totals.transferencia;
        Object.assign(cash,{status:"cerrada",dateClose:today(),timeClose:nowTime(),closedAt:nowIso(),finalAmount,ticketAmount,expectedWithTickets:finalAmount+ticketAmount,closedByAuthorization:auth.id});
        log("cierre_caja","cashRegisters",cash.id,`Cierre por ${amountText(finalAmount)} · ${auth.name}`);
        break;
      }
      case "expense": {
        check(allowed(u,"expenses") && cash && cmd.cashId===cash.id && positive(cmd.amount));
        const id=makeId("exp");
        const description=plain(cmd.description,2000);
        s.expenses.unshift({id,description,amount:cmd.amount,date:today(),time:nowTime(),userId:u.id,authorizedBy:auth?.id||u.id,cashId:cash.id,createdAt:nowIso()});
        log("gasto","expenses",id,`Gasto por ${amountText(cmd.amount)} · ${description}${auth?" · "+auth.name:""}`);
        break;
      }
      case "sale":case "append":case "history":charge(s,u,cmd,ctx,cash,auth);break;
      case "refund":case "cancel":reverseSale(s,u,cmd,ctx,auth);break;
      case "edit":edit(s,u,cmd,ctx,changes);break;
      case "backup": {
        check(allowed(u,"backup"));
        const kind=cmd.auto?"automatico":"manual";
        if (cmd.auto && s.backups.some(b=>b.date===today() && b.kind===kind)) return reply(rev);
        const meta={id:makeId("bak"),kind,date:today(),time:nowTime(),userId:u.id,filename:`respaldo-tienda-${today()}-${kind}.json`};
        changes.backup={...meta,data:structuredClone(s)};
        s.backups=[meta,...s.backups].slice(0,30);
        if (!cmd.auto) extra.backup=changes.backup;
        log(cmd.auto?"respaldo_auto":"respaldo","backups",meta.id,"Generó un respaldo "+kind);
        break;
      }
      case "restore": {
        check(master(u));
        const restored=cleanStore(cmd.data);
        check(master(actorOf(restored,identity)));
        check(JSON.stringify(restored.ledger)===JSON.stringify(s.ledger),"El respaldo corresponde a otra revisión de Tesorería. Requiere conciliación previa.");
        s=restored;
        control.tokens=[];
        transactContext(s,u,now).log("restauracion","backups","manual","Restauró un respaldo");
        break;
      }
      default:throw new PosError("Acción no disponible.");
    }
    control.processed=[key,...(control.processed||[])].slice(0,500);
    if (await db.commit(rev,s,control,changes)) return reply(rev+1,extra);
  }
  throw new PosError("Hay varios cambios simultáneos. Actualiza e inténtalo de nuevo.");
}

export {execute, PosError};
