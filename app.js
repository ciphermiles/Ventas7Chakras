"use strict";

const app = document.querySelector("#app");
const logoURL=document.querySelector("#login-template").content.querySelector(".login-logo").src;
const money = new Intl.NumberFormat("es-MX", { style: "currency", currency: "MXN" });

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
const demo=window.CH7_DEMO;
const cloudConfig=window.PUNTONEXO_CLOUD || {};
const cloudMode=!demo && Boolean(cloudConfig.enabled && cloudConfig.supabaseUrl && cloudConfig.supabaseAnonKey && window.supabase);

const authEmailDomain="ventas7chakras.local";
const cloudBusinessId="tienda-principal";
const sessionKey=demo?"ch7-demo-session-v20":"ch7-session-v20";
const client=cloudMode ? window.supabase.createClient(cloudConfig.supabaseUrl,cloudConfig.supabaseAnonKey,{
  auth:{storage:sessionStorage,storageKey:"ch7-cloud-v20",detectSessionInUrl:false}
}) : null;
const getCloudClient=()=>client;
let session=null, state=seedState(), currentView="dashboard", activeAccountId="cuenta-1";
let lowStockNotified=new Set();
let version=-1, businessDay="", offset=0, busy=false, reading=false, deferred=false, generation=0;
let announced=-1,live=false,lastSave="";
let channel=null, poll=null, countdown=null, lastGood=null, savedSnapshot=null;
let logFilter={who:"",date:"",q:"",page:0};
let statusText="", stale=false, editVersion=null;
const serverNow=()=>Date.now()+offset;
const ownDay=r=>r.userId===session?.userId && r.date===today();
function status(label, warning=false) {
  statusText=label;
  const el=document.querySelector("#sync");
  if (el) {
    el.textContent=label;
    el.title=lastSave?"Último guardado confirmado. Pulsa para actualizar":"Pulsa para actualizar";
    el.classList.toggle("warn",warning);
  }
}
function connected() {
  lastGood=new Date().toLocaleTimeString("es-MX",{hour:"2-digit",minute:"2-digit",second:"2-digit"});
  status((demo?"Prueba local":"v23 · Al día")+" · "+(lastSave||lastGood));
}
async function request(cmd) {
  if (demo) return demo.run(session?.userId,cmd);
  if (!client) throw new Error("Falta configurar la nube de pruebas.");
  const start=performance.now();
  const {data,error}=await client.functions.invoke("pos-v20",{body:{...cmd,protocol:23},signal:timeoutSignal(25000)});
  if (error) {
    if ([401,403].includes(error.context?.status)) throw Object.assign(new Error("La sesión ya no está autorizada."),{expired:true});
    throw new Error("Sin confirmación del servidor. Actualiza y revisa la actividad antes de repetir.");
  }
  if (data.error) throw new Error(data.error);
  if(cmd.requestId&&!["login","logout","backup"].includes(cmd.kind))lastSave="Guardado "+((performance.now()-start)/1000).toFixed(2)+" s";
  return data;
}
function mergeUpdates(before,updates) {
  if(!updates.length)return before;
  const rows=new Map(updates.map(p=>[p.id,p]));
  const list=before.map(p=>{const value=rows.get(p.id);rows.delete(p.id);return value||p;});
  return [...rows.values(),...list];
}
function accept(result) {
  const oldSnapshot=savedSnapshot;
  if(result?.delta){
    if(!savedSnapshot||result.base!==version||result.version!==version+1||result.day!==businessDay)throw new Error("Se necesita actualizar la vista. Verifica el folio antes de repetir.");
    const d=result.delta;
    const sales=result.compact?mergeUpdates(savedSnapshot.sales,d.sales):d.sales;
    const ledger=result.compact&&!Object.hasOwn(d,"ledger")?savedSnapshot.ledger:d.ledger;
    result.state={...d,sales,ledger,products:mergeUpdates(savedSnapshot.products,d.products),
      operationLog:[...(d.operationLog||[]),...(savedSnapshot.operationLog||[])],
      movements:[...(d.movements||[]),...(savedSnapshot.movements||[])]};
  }
  if (!result?.state || result.version<version) return false;
  if (session && session.userId!==result.userId) throw Object.assign(new Error("Sesión modificada."),{expired:true});
  const changed=result.version!==version || businessDay!==result.day;
  const priorUser=currentUser();
  const newUser=result.state.users.find(u=>u.id===result.userId);
  const permissionsChanged=priorUser && (priorUser.role!==newUser?.role || VIEW_ACCESS.some(v=>allowed(priorUser,v.id)!==allowed(newUser,v.id)));
  offset=result.now-Date.now();
  version=result.version;
  businessDay=result.day;
  if (!changed && savedSnapshot) {connected();return false;}
  savedSnapshot=result.state;
  if(result.delta&&!permissionsChanged&&state.operationLog.length===oldSnapshot.operationLog.length&&state.movements.length===(oldSnapshot.movements?.length||0)) {
    // Solo normalizar las filas nuevas. Las listas originales permanecen
    // separadas de la copia editable para revertir formularios rechazados.
    const changes=normalizeState(structuredClone(result.delta));
    const products=mergeUpdates(state.products,changes.products);
    state={...changes,products,
      sales:result.compact?mergeUpdates(state.sales,changes.sales):changes.sales,
      ledger:result.compact&&!Object.hasOwn(result.delta,"ledger")?state.ledger:changes.ledger,
      operationLog:[...changes.operationLog,...state.operationLog],
      movements:[...changes.movements,...state.movements]};
  } else state=normalizeState(structuredClone(savedSnapshot));
  if (permissionsChanged) {closeModal(); render();}
  connected();
  return changed;
}
function disconnect() {
  live=false;
  clearInterval(poll);
  clearInterval(countdown);
  if (channel) client.removeChannel(channel);
  channel=null;
  demo?.off();
  generation++;
}
function clearSession() {
  disconnect();
  sessionStorage.removeItem(sessionKey);
  session=null;
  version=-1;announced=-1;deferred=false;lastSave="";
  state=seedState();
  logFilter={who:"",date:"",q:"",page:0};
  savedSnapshot=null;
  lowStockNotified.clear();
  activeAccountId="cuenta-1";
  closeModal();
  document.body.classList.remove("menu-open");
  render();
}
function refreshScreen() {
  if (!session) return;
  if (!canAccess(currentView)) {
    closeModal();
    render();
    return;
  }
  paintTokens();
  if (document.querySelector(".modal, .sidebar[open]")) {
    stale=true;
    return;
  }
  const id=document.activeElement?.id;
  const range=document.activeElement?.selectionStart;
  const y=scrollY;
  if (currentView==="reports") return drawReports();
  if (currentView==="sales") return drawSales();
  if (currentView==="inventory") {
    drawInventoryTable();
    const list=document.getElementById("movement-list");
    if (list) list.innerHTML=movementTable(state.movements.slice(0,30));
    return;
  }
  if (currentView==="pos" && openCash() && document.querySelector("#product-list")) {
    renderProductButtons();
    const account=currentAccount();
    if (!document.activeElement?.matches("[data-cart-qty]")) {
      document.querySelector("#cart-list").innerHTML=cartHtml(account);
      document.querySelector(".total-box span:last-child").textContent=money.format(cartTotal(account));
      bindCartEvents();
    }
    return;
  }
  if (currentView==="authorizations") {
    const form=document.querySelector("#issue-form");
    if (form) {
      const target=form.elements.target;
      const previous=target.value, action=form.elements.action.value;
      target.replaceChildren(new Option("Elige a quién autorizar",""));
      for (const user of state.users.filter(x=>x.active)) target.add(new Option(user.name+" · "+roleLabel(user.role),user.id));
      target.value=previous;
      target.onchange();
      if ([...form.elements.action.options].some(o=>o.value===action)) form.elements.action.value=action;
    }
    return;
  }
  if (currentView==="expenses" && document.querySelector("#expense-list")) {
    document.querySelector("#expense-list").innerHTML=expenseTable(visibleExpenses().slice(0,15));
    return;
  }
  if (currentView==="site" || currentView==="backup" || (currentView==="cash" && !openCash() && document.querySelector("#open-cash-form"))) {
    stale=true;
    return;
  }
  render();
  const el=id && document.getElementById(id);
  if (el) {
    el.focus({preventScroll:true});
    if (range!=null && ["search","text"].includes(el.type)) el.setSelectionRange(range,range);
  }
  window.scrollTo(0,y);
}
function timeoutSignal(ms) {
  if (typeof AbortSignal.timeout==="function") return AbortSignal.timeout(ms);
  const controller=new AbortController();
  setTimeout(()=>controller.abort(),ms);
  return controller.signal;
}
async function refresh(force=false) {
  if (!session || document.hidden && !force) return;
  if (busy || reading) {if(force)deferred=true;return;}
  const epoch=generation, startedAt=version, observed=announced;
  reading=true;
  try {
    if (client && announced<=version && !force && today()===businessDay) {
      const {data,error}=await client.from("pos_v20_clock").select("revision").eq("id",1).abortSignal(timeoutSignal(9000)).single();
      if (epoch!==generation) return;
      if (!error && data?.revision===version && announced<=version) {if(!busy) connected();return;}
      if (!error && data?.revision>version) announced=Math.max(announced,data.revision);
    }
    if (busy || epoch!==generation || version!==startedAt) return;
    const partial=announced===version+1&&savedSnapshot&&today()===businessDay;
    const result=await request(partial?{kind:"read",since:version,baseDay:businessDay}:{kind:"read"});
    if (epoch!==generation) return;
    if (busy || version!==startedAt) {if(result.version>version)announced=Math.max(announced,result.version);return;}
    if (accept(result) || force) refreshScreen();
  } catch (e) {
    if (epoch!==generation) return;
    if (e.expired) {clearSession();toast(e.message);return;}
    status("Sin conexión · Reintentar",true);
  } finally {
    reading=false;
    // Si llega otra revisión durante la consulta, no esperar al sondeo de respaldo.
    // Solo encadenar si hubo progreso o una señal nueva, para evitar ciclos sin red.
    if(epoch===generation&&announced>version&&(version>startedAt||announced>observed))deferred=true;
    if (deferred && !busy) {deferred=false;queueMicrotask(()=>refresh(true));}
  }
}
function subscribe() {
  disconnect();
  if (demo) demo.on(()=>refresh(true));
  else {
    const epoch=generation;
    channel=client.channel("ch7-v20-"+crypto.randomUUID())
    .on("postgres_changes",{event:"UPDATE",schema:"public",table:"pos_v20_clock"},event=>{
      if(epoch!==generation||!Number.isSafeInteger(event.new?.revision))return;
      announced=Math.max(announced,event.new.revision);
      if (announced>version&&!busy&&!reading) refresh(true);
    }).subscribe(s=>{
      if(epoch!==generation)return;
      live=s==="SUBSCRIBED";
      if (live) refresh();
      if (["CHANNEL_ERROR","TIMED_OUT","CLOSED"].includes(s)) status("Reconectando · Actualizar",true);
    });
  }
  let nextCheck=0;
  poll=setInterval(()=>{
    if(document.hidden||busy||reading)return;
    const now=Date.now();
    if(now<nextCheck&&live&&announced<=version)return;
    nextCheck=now+5500;
    refresh();
  },demo?3000:1200);
  countdown=setInterval(()=>{
    if (today()!==businessDay && !reading && !busy) {
      if (currentUser()?.role==="vendedor") {
        closeModal();
        state.sales=[];state.expenses=[];state.operationLog=[];
        state.cashRegisters=state.cashRegisters.filter(c=>c.status==="abierta");
        render();
      }
      refresh(true);
    }
    paintTokens();
  },1000);
}
window.addEventListener("online",()=>refresh(true));
window.addEventListener("offline",()=>status("Sin conexión · Reintentar",true));
window.addEventListener("pageshow",()=>refresh());
window.addEventListener("focus",()=>refresh());
document.addEventListener("visibilitychange",()=>{if (!document.hidden) refresh();});

async function perform(cmd, message="", after=null) {
  if (busy || !session) return false;
  busy=true;
  const epoch=generation;
  const id=crypto.randomUUID();
  status("Guardando…");
  const form=document.querySelector(".modal-card") || document.querySelector("#view-root");
  if (form) form.inert=true;
  document.querySelector(".toast")?.remove();
  const saving=document.createElement("div");
  saving.className="toast pending";
  saving.setAttribute("role","status");
  saving.textContent=["sale","append"].includes(cmd.kind)?"Confirmando cobro…":"Guardando…";
  document.body.append(saving);
  try {
    const result=await request({...cmd,base:version,baseDay:businessDay,requestId:id});
    if (generation!==epoch) return false;
    accept(result);
    if (after) after(result);
    if (cmd.kind!=="logout") {
      closeModal();
      render();
      if (message) toast(message);
      if(cmd.kind==="close")distributionAfterClose(cmd.cashId);
    }
    return true;
  } catch (e) {
    if (generation!==epoch) return false;
    if (e.expired) clearSession();
    else {
      if (savedSnapshot) state=normalizeState(structuredClone(savedSnapshot));
      status("Actualizar",true);
      deferred=true;
      if (cmd.kind==="edit" || cmd.kind==="restore") {closeModal();render();}
    }
    toast(e.message);
    return false;
  } finally {
    saving.remove();busy=false;
    if(announced>version)deferred=true;
    if (form) form.inert=false;
    if (deferred && !reading) {deferred=false;queueMicrotask(()=>refresh(true));}
  }
}
async function saveState(message="") {
  const event=state.operationLog[0];
  const table=event.tableName;
  const row=table==="settings"?state.settings:state[table].find(x=>x.id===event.recordId);
  if (!row) {toast("El registro cambió. Vuelve a abrirlo.");refresh(true);return;}
  const movement=state.movements[0];
  return perform({kind:"edit",version:editVersion??version,event,row,
    movement:table==="products" && movement && movement.productId===row.id && savedSnapshot.movements?.[0]?.id!==movement.id?movement:null},message);
}
async function signIn(userId,restore=null) {
  session=restore || {userId,startedAt:nowIso(),accounts:[{id:"cuenta-1",name:"Cuenta 1",items:[]}]};
  if (!userId) session=null;
  const response=await request({kind:restore?"read":"login",requestId:crypto.randomUUID()});
  accept(response);
  session=restore || {userId:response.userId,startedAt:nowIso(),accounts:[{id:"cuenta-1",name:"Cuenta 1",items:[]}]};
  saveSession();
  currentView="dashboard";
  render();
  subscribe();
  if (!demo && canAccess("backup") && !state.backups.some(x=>x.date===today() && x.kind==="automatico")) {
    await perform({kind:"backup",auto:true});
  }
}
async function handleLogin(event) {
  event.preventDefault();
  if (busy) return;
  const form=event.target;
  form.inert=true;
  const data=Object.fromEntries(new FormData(form));
  try {
    if (!demo) {
      if (!client) throw new Error("Configura primero la nube de pruebas. La venta sin sincronización está desactivada.");
      const email=await resolveLoginEmail(data.username);
      const {error}=await client.auth.signInWithPassword({email,password:data.password});
      if (error) throw new Error("Usuario o contraseña incorrectos.");
    }
    await signIn(demo?data.username:null);
  } catch(e) {
    clearSession();
    toast(e.message);
    if (client) await client.auth.signOut({scope:"local"});
  } finally {form.inert=false;}
}
async function logout() {
  if (openCash()) {currentView="cash";render();return toast("Cierra tu caja para poder salir.");}
  if (await perform({kind:"logout"})) {
    clearSession();
    if (client) await client.auth.signOut({scope:"local"});
  }
}
async function boot() {
  try {
    const restore=JSON.parse(sessionStorage.getItem(sessionKey)||"null");
    if (restore && (demo || client)) await signIn(restore.userId,restore);
    else renderLogin();
  } catch(e) {
    if (e.expired) clearSession();
    else {session=null;renderLogin();}
    toast(e.message);
  }
}
function uid(prefix) {
  return `${prefix}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function today() {
  return new Date(serverNow()).toLocaleDateString("sv-SE", { timeZone: "America/Mexico_City" });
}

function nowTime() {
  return new Date().toLocaleTimeString("es-MX", { hour: "2-digit", minute: "2-digit" });
}

function nowIso() {
  return new Date().toISOString();
}

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

function cloneData(value) {
  return JSON.parse(JSON.stringify(value));
}

function authEmailForUsername(username = "") {
  const clean = String(username || "").trim().toLowerCase();
  if (!clean) return "";
  return clean.includes("@") ? clean : `${clean}@${authEmailDomain}`;
}

async function resolveLoginEmail(username = "") {
  const clean = String(username || "").trim().toLowerCase();
  if (!clean || clean.includes("@") || !cloudMode) return authEmailForUsername(clean);
  const client = getCloudClient();
  const { data, error } = await client.rpc("resolve_pos_login", { login_name: clean });
  if (!error && data) return data;
  return authEmailForUsername(clean);
}
function siteSettings() {
  return state.settings || seedState().settings;
}

function applyBranding() {
  const settings = siteSettings();
  document.documentElement.style.setProperty("--brand", settings.primaryColor || "#126a59");
  document.documentElement.style.setProperty("--brand-dark", settings.primaryColor || "#0a4c40");
  document.documentElement.style.setProperty("--accent", settings.accentColor || "#b84d2f");
  document.title = settings.siteName || "Sistema POS";
}

function normalizeState(data) {
  const fresh = seedState();
  data.settings = { ...fresh.settings, ...(data.settings || {}) };
  data.announcements = data.announcements || fresh.announcements;
  data.users = data.users || fresh.users;
  data.categories = (data.categories || fresh.categories).map(normalizeCategory);
  data.products = data.products || fresh.products;
  data.cashRegisters = data.cashRegisters || [];
  data.sales = data.sales || [];
  data.expenses = data.expenses || [];
  data.movements = data.movements || [];
  data.returns = data.returns || [];
  data.cancellations = data.cancellations || [];
  data.operationLog = data.operationLog || [];
  data.backups = data.backups || [];
  data.authTokens = data.authTokens || [];
  data.ledger = data.ledger || [];
  data.users = data.users.map(normalizeUser);
  data.products = data.products.map(normalizeProduct);
  return data;
}

function normalizeUser(user) {
  user.role = user.role || "vendedor";
  if (user.role === "owner") user.role = "master";
  user.active = user.active !== false;
  user.username = user.username || user.email || user.authEmail || "";
  user.authEmail = user.authEmail || authEmailForUsername(user.username);
  user.access = { ...defaultAccessForRole(user.role), ...(user.access || {}) };
  if (user.role === "master") user.access = { ...DEFAULT_ACCESS.master };
  delete user.password;
  return user;
}

function normalizeCategory(category) {
  if (typeof category === "string") category = { id: uid("cat"), name: category };
  category.id = category.id || uid("cat");
  category.name = category.name || "Sin tipo";
  category.wholesaleMin = Number(category.wholesaleMin || 0);
  category.wholesalePrice = Number(category.wholesalePrice || 0);
  return category;
}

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

function seedState() {
  const categories = [];
  const products = [];
  return {
    settings: {
      siteName: "7 Chakras",
      logoText: "7C",
      tagline: "Ventas, inventario y caja",
      institutionName: "7 Chakras",
      welcomeTitle: "Bienvenida a 7 Chakras",
      welcomeText: "Accede al sistema de ventas, inventario y caja.",
      infoTitle: "Informacion general",
      infoText: "PuntoNexo POS es una aplicacion web desarrollada para optimizar el control interno de tiendas de productos varios mediante administracion de inventario, punto de venta, caja, usuarios, reportes y contenido informativo.",
      primaryColor: "#6f3aa8",
      accentColor: "#d36aa1"
    },
    announcements: [],
    users: [],
    categories,
    products,
    cashRegisters: [],
    sales: [],
    expenses: [],
    movements: [],
    returns: [],
    cancellations: [],
    operationLog: [],
    backups: [],
    authTokens: []
  };
}
function logOperation(type, tableName, recordId, description, userId = session?.userId) {
  state.operationLog.unshift({
    id: uid("log"),
    userId,
    type,
    tableName,
    recordId,
    description,
    date: today(),
    time: nowTime(),
    createdAt: nowIso()
  });
}

function currentUser() {
  return state.users.find(user => user.id === session?.userId);
}

function defaultAccessForRole(role) {
  return { ...(DEFAULT_ACCESS[role] || DEFAULT_ACCESS.vendedor) };
}

function isMaster(user = currentUser()) {
  return user?.role === "master" || user?.isMaster;
}

function roleLabel(role) {
  return ({ master: "Dueno/Master", admin: "Administrador", supervisor: "Supervisor", vendedor: "Vendedor" })[role] || role;
}

function canAccess(viewId, user=currentUser()) { return allowed(user, viewId); }
function canEditUser(targetUser) {
  const actor = currentUser();
  if (!actor || !targetUser) return false;
  if (isMaster(targetUser) && targetUser.id !== actor.id) return false;
  if (isMaster(actor)) return true;
  if (actor.role !== "admin" || !canAccess("users", actor)) return false;
  if (isMaster(targetUser) || targetUser.role === "admin" || targetUser.role === "master") return false;
  return true;
}

function userName(id) {
  return state.users.find(user => user.id === id)?.name || "Sistema";
}

function categoryName(id) {
  return state.categories.find(category => category.id === id)?.name || "Sin tipo";
}

function unitLabel(product, qty = product.units) {
  const unit = product.stockUnit || "pieza";
  if (unit === "kilogramo") return `${qty} kg`;
  if (unit === "gramo") return `${qty} g`;
  if (unit === "miligramo") return `${qty} mg`;
  if (unit === "paquete") return `${qty} paquete(s)`;
  return `${qty} pieza(s)`;
}

function recordProductPriceChange(product, beforeCost, beforePrice, reason = "Actualizacion") {
  const afterCost = Number(product.cost || 0);
  const afterPrice = Number(product.price || 0);
  if (Number(beforeCost || 0) === afterCost && Number(beforePrice || 0) === afterPrice) return;
  product.priceHistory = product.priceHistory || [];
  product.priceHistory.unshift({
    id: uid("price"),
    beforeCost: Number(beforeCost || 0),
    afterCost,
    beforePrice: Number(beforePrice || 0),
    afterPrice,
    reason,
    userId: session?.userId || "sistema",
    date: today(),
    time: nowTime()
  });
  product.priceHistory = product.priceHistory.slice(0, 25);
}

function isWeightProduct(product) {
  return ["kilogramo", "gramo", "miligramo"].includes(product.stockUnit);
}

function weightSaleStep(product) {
  if (product.stockUnit === "kilogramo") return 0.001;
  if (product.stockUnit === "gramo") return 0.001;
  return 1;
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

function presentationsToText(presentations = []) {
  return presentations
    .filter(item => item.active !== false)
    .map(item => `${escapeHtml(item.name)} | ${item.quantity} | ${item.price}${Number(item.minQty || 1) > 1 ? ` | ${item.minQty}` : ""}`)
    .join("\n");
}

function parseSalePresentations(text) {
  return String(text || "")
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(Boolean)
    .map(line => {
      const parts = line.split("|").map(part => part.trim());
      const [name, quantity, price, minQty] = parts;
      return {
        id: uid("pres"),
        name,
        quantity: Number(quantity || 0),
        price: Number(String(price || "0").replace("$", "")),
        minQty: Number(minQty || 1),
        active: true
      };
    })
    .filter(item => item.name && item.quantity > 0 && item.price > 0);
}

function defaultContainerUnits(product) {
  if (Number(product.packageUnits || 0) > 0) return Number(product.packageUnits);
  const presentation = (product.salePresentations || []).find(item => item.active !== false && Number(item.quantity || 0) > 1);
  return Number(presentation?.quantity || 1);
}

function getSaleOption(product, optionId = "base") {
  return saleOptions(product).find(option => option.id === optionId) || saleOptions(product)[0];
}

function cartStockNeeded(line) {
  const product = state.products.find(p => p.id === line.productId);
  const option = getSaleOption(product, line.optionId);
  return option.quantity * line.qty;
}

function findProductByCode(code) {
  const normalized = code.toLowerCase();
  return state.products.find(item => item.active && [item.code, ...(item.aliasCodes || [])].some(value => String(value).toLowerCase() === normalized));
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

function itemReturnedCost(item) {
  if (item.returnedCostTotal != null) return Number(item.returnedCostTotal);
  const stockQty = itemStockQty(item);
  const returnedStockQty = Number(item.returnedStockQty || 0);
  return stockQty > 0 ? itemTotalCost(item) * (returnedStockQty / stockQty) : 0;
}

function itemNetCost(item) {
  return Math.max(0, itemTotalCost(item) - itemReturnedCost(item));
}

function itemNetSold(item) {
  return Math.max(0, Number(item.subtotal || 0) - Number(item.returnedQty || 0) * Number(item.price || 0));
}

function itemNetProfit(item) {
  return itemNetSold(item) - itemNetCost(item);
}

function convertStockInput(product, receiptType, qty, unitsPerContainer) {
  if (receiptType === "box" || receiptType === "largePackage") return qty * unitsPerContainer;
  if (["kg", "g", "mg"].includes(receiptType) && isWeightProduct(product)) {
    const milligrams = { kg: 1000000, g: 1000, mg: 1 };
    const stockUnit = { kilogramo: 1000000, gramo: 1000, miligramo: 1 };
    return qty * milligrams[receiptType] / stockUnit[product.stockUnit];
  }
  return qty;
}

function receivedUnitName(receiptType) {
  return ({
    base: "unidad registrada",
    box: "caja",
    largePackage: "paquete",
    kg: "kilo",
    g: "gramo",
    mg: "miligramo"
  })[receiptType] || "cantidad recibida";
}

function calculateUnitCost(product, receiptType, enteredCost, unitsPerContainer, costMode) {
  if (costMode !== "received") return enteredCost;
  const unitsInOneReceived = convertStockInput(product, receiptType, 1, unitsPerContainer);
  return unitsInOneReceived > 0 ? enteredCost / unitsInOneReceived : 0;
}

function can(...roles) {
  const user = currentUser();
  if (isMaster(user)) return true;
  return roles.includes(user?.role);
}

function openCash() {
  return state.cashRegisters.find(cash => cash.userId === session?.userId && cash.status === "abierta");
}

function navItems() { return VIEW_ACCESS.filter(item=>canAccess(item.id)); }
function render() {
  if (!session) return renderLogin();
  applyBranding();
  const items=navItems();
  if (!items.length || !currentUser()?.active) return clearSession();
  if (!items.some(item=>item.id===currentView)) currentView=items[0].id;
  document.body.classList.remove("menu-open");
  stale=false;
  if (!document.querySelector(".modal")) editVersion=null;
  app.innerHTML=`<div class="app-shell">
    <dialog id="sidebar" class="sidebar" aria-label="Navegación">
      <div class="brand-row"><img class="brand-logo" alt=""><strong>${escapeHtml(siteSettings().siteName)}</strong><button class="ghost" id="menu-close" autofocus>Cerrar ×</button></div>
      <nav class="nav" id="main-nav">${items.map(item=>`<button class="${item.id===currentView?"active":""}" ${item.id===currentView?'aria-current="page"':""} data-view="${item.id}">${item.id==="dashboard" && currentUser().role==="vendedor"?"Mi día":item.label}</button>`).join("")}</nav>
      <div class="user-box"><div class="identity">${escapeHtml(currentUser().name)} · ${roleLabel(currentUser().role)}</div><button class="ghost" id="logout">Cerrar sesión</button></div>
    </dialog>
    <header class="app-bar"><button class="menu-toggle" id="menu-toggle" aria-controls="sidebar" aria-expanded="false">☰ Menú</button>
      <strong>${escapeHtml(siteSettings().siteName)}</strong><button id="sync" class="badge" title="Actualizar ahora">${escapeHtml(statusText||"Actualizar")}</button>
    </header>
    <main class="content">
      ${viewHeader()}<div data-tokens="mine" hidden></div><section id="view-root"></section>
    </main></div>`;
  document.querySelector(".brand-logo").src=logoURL;
  const drawer=document.querySelector("#sidebar");
  const toggle=document.querySelector("#menu-toggle");
  toggle.onclick=()=>{
    drawer.showModal();
    toggle.setAttribute("aria-expanded","true");
    document.body.classList.add("menu-open");
    drawer.querySelector(".active")?.scrollIntoView({block:"nearest"});
  };
  document.querySelector("#menu-close").onclick=()=>drawer.close();
  drawer.onclick=e=>{
    const r=drawer.getBoundingClientRect();
    if (e.target===drawer && (e.clientX<r.left || e.clientX>r.right || e.clientY>r.bottom || e.clientY<r.top)) drawer.close();
  };
  drawer.onclose=()=>{
    if (!drawer.isConnected) return;
    document.body.classList.remove("menu-open");
    toggle.setAttribute("aria-expanded","false");
    if (stale) refreshScreen();
  };
  drawer.querySelectorAll("[data-view]").forEach(b=>b.onclick=()=>{
    currentView=b.dataset.view;
    drawer.close();
    render();
    window.scrollTo(0,0);
  });
  document.querySelector("#sync").onclick=()=>refresh(true);
  document.querySelector("#logout").onclick=()=>{drawer.close();logout();};
  paintTokens();
  const root=document.querySelector("#view-root");
  ({dashboard:renderDashboard,pos:renderPos,inventory:renderInventory,expenses:renderExpenses,sales:renderSales,cash:renderCash,treasury:renderTreasury,reports:renderReports,
    authorizations:renderAuthorizations,site:renderSite,users:renderUsers,backup:renderBackup}[currentView])(root);
}
function viewHeader() {
  const labels = {
    dashboard: currentUser().role==="vendedor"?"Mi día":"Dashboard",
    pos: "Punto de venta",
    inventory: "Productos",
    expenses: "Gastos",
    sales: "Ventas",
    cash: "Caja",
    treasury: "Tesorería",
    reports: "Reportes",
    authorizations: "Autorizaciones",
    site: "Sitio web",
    users: "Usuarios",
    backup: "Respaldos"
  };
  return `<div class="topbar"><div><p class="eyebrow">${escapeHtml(siteSettings().institutionName)}</p><h1>${labels[currentView]}</h1></div>${canAccess("cash")?cashBadge():""}</div>`;
}

function cashBadge() {
  const cash = openCash();
  return cash
    ? `<span class="badge ok">Caja abierta: ${money.format(cash.initialAmount)}</span>`
    : `<span class="badge warn">Sin caja abierta</span>`;
}

function renderLogin() {
  applyBranding();
  app.innerHTML = document.querySelector("#login-template").innerHTML;
  document.querySelector(".login-card h1").textContent = siteSettings().welcomeTitle;
  document.querySelector(".login-card .eyebrow").textContent = siteSettings().institutionName+" · v23";
  document.querySelector(".login-card .muted").textContent = siteSettings().welcomeText;
  document.title = siteSettings().siteName;
  if (demo) {
    document.querySelector(".login-card .eyebrow").textContent="7 Chakras · Datos ficticios";
    document.querySelector(".login-card h1").textContent="Prueba de ventas";
    document.querySelector(".login-card .muted").textContent="Abre el archivo en dos pestañas. Entra como Administración en una y como Andrea en la otra.";
    demo.login(document.querySelector("#login-form"));
  }
  document.querySelector("#login-form").addEventListener("submit", handleLogin);
}
function bindSales() {
  document.querySelectorAll("[data-view-sale]").forEach(b=>b.onclick=()=>saleDetailModal(b.dataset.viewSale));
  document.querySelectorAll("[data-return-sale]").forEach(b=>b.onclick=()=>returnModal(b.dataset.returnSale));
  document.querySelectorAll("[data-cancel-sale]").forEach(b=>b.onclick=()=>{
    const sale=visibleSales().find(x=>x.id===b.dataset.cancelSale);
    if (!sale || !can("admin","supervisor")) return;
    authorize("cancel",code=>perform({kind:"cancel",code,saleId:sale.id,expected:sale.updatedAt||sale.createdAt||sale.total},"Venta cancelada"));
  });
}
function visibleSales() {
  return !canAccess("sales")?[]:can("admin","supervisor")?state.sales:state.sales.filter(ownDay);
}
function visibleExpenses() {
  return !canAccess("expenses")?[]:can("admin","supervisor")?state.expenses:state.expenses.filter(ownDay);
}
function activityPanel(personal=false) {
  return `<section class="panel activity">
    <div class="split"><h2>${personal?"Mi actividad de hoy":"Actividad de todo el equipo"}</h2><span class="badge" id="log-total"></span></div>
    <div class="toolbar">
      ${personal?"":`<label>Usuario<select id="who"><option value="">Todo el equipo</option>${state.users.map(u=>`<option value="${escapeHtml(u.id)}" ${logFilter.who===u.id?"selected":""}>${escapeHtml(u.name)}</option>`).join("")}</select></label>
      <label>Fecha<input type="date" id="date" value="${escapeHtml(logFilter.date)}"></label>`}
      <label>Buscar en la actividad<input type="text" id="q" value="${escapeHtml(logFilter.q)}" placeholder="Folio, operación o importe"></label>
      <button id="clear-log" class="ghost">Limpiar</button>
    </div><div id="log-list"></div>
    <div class="split" id="log-pages"><button class="ghost" id="prev">Anterior</button><span id="position"></span><button class="ghost" id="next">Siguiente</button></div>
  </section>`;
}
function bindActivity(personal=false) {
  const el=id=>document.getElementById(id);
  function draw() {
    const rows=state.operationLog.filter(e=>
      (!personal || ownDay(e)) && (!logFilter.who || e.userId===logFilter.who) &&
      (!logFilter.date || logFilter.date===e.date) &&
      `${e.type} ${e.description} ${escapeHtml(userName(e.userId))} ${e.recordId}`.toLowerCase().includes(logFilter.q.trim().toLowerCase()));
    const pages=Math.max(1,Math.ceil(rows.length/12));
    const p=logFilter.page=Math.max(0,Math.min(logFilter.page,pages-1));
    el("log-total").textContent=rows.length+" registros";
    el("log-list").innerHTML=rows.length?simpleLogTable(rows.slice(p*12,p*12+12)):`<p class="empty">Sin movimientos para estos filtros.</p>`;
    el("prev").disabled=p===0;
    el("next").disabled=p+1===pages;
    el("position").textContent=`Página ${p+1} de ${pages}`;
    el("log-pages").hidden=pages===1;
  }
  for (const key of ["who","date","q"]) if (el(key)) el(key).oninput=e=>{logFilter[key]=e.target.value;logFilter.page=0;draw();};
  el("prev").onclick=()=>{logFilter.page--;draw();};
  el("next").onclick=()=>{logFilter.page++;draw();};
  el("clear-log").onclick=()=>{logFilter={who:"",date:"",q:"",page:0};render();};
  draw();
}
function sellerDashboard(root) {
  const sales=visibleSales();
  const current=sales.filter(s=>s.status!=="cancelada");
  const expenses=visibleExpenses();
  root.innerHTML=`<div class="grid cols-4">
    ${canAccess("sales")?metric("Mis ventas de hoy",money.format(current.reduce((n,s)=>n+s.total,0)))+metric("Notas vigentes",current.length):""}
    ${canAccess("expenses")?metric("Mis gastos de hoy",money.format(expenses.reduce((n,e)=>n+e.amount,0))):""}
    ${canAccess("cash")?metric("Mi caja",openCash()?"Abierta":"Cerrada"):""}
    </div>
    <div class="actions">${["pos","cash","expenses"].filter(x=>canAccess(x)).map(x=>`<button class="${x==="pos"?"primary":"ghost"}" data-go="${x}">${{pos:"Ir a vender",cash:"Mi caja",expenses:"Mis gastos"}[x]}</button>`).join("")}</div>
    ${personalSummary(current,expenses)}
    ${canAccess("sales")?`<section class="panel"><div class="split"><h2>Mis ventas de hoy</h2><span class="badge">${today()}</span></div>
      <label>Buscar por folio o producto<input type="search" id="my-search" placeholder="Escribe para buscar"></label>
      <div id="my-list"></div></section>`:""}
    ${activityPanel(true)}`;
  root.querySelectorAll("[data-go]").forEach(b=>b.onclick=()=>{currentView=b.dataset.go;render();window.scrollTo(0,0);});
  const search=document.querySelector("#my-search");
  if (search) {
    search.value=session.saleQuery||"";
    search.oninput=()=>{
      session.saleQuery=search.value;
      const q=search.value.trim().toLowerCase();
      document.querySelector("#my-list").innerHTML=salesTable(sales.filter(s=>`${s.ticketFolio||""} ${s.items.map(x=>x.name).join(" ")}`.toLowerCase().includes(q)),true);
      bindSales();
    };
    search.oninput();
  }
  bindActivity(true);
}
function productStockTable(products) {
  return `<div class="table-wrap"><table><thead><tr><th>Producto</th><th>Tipo</th><th>Quedan</th><th>Avisar en</th></tr></thead><tbody>${products.map(p=>`<tr><td>${escapeHtml(p.name)}</td><td>${escapeHtml(categoryName(p.categoryId))}</td><td>${unitLabel(p)}</td><td>${unitLabel(p,p.minStock)}</td></tr>`).join("")}</tbody></table></div>`;
}
function paintTokens() {
  const now=serverNow();
  for (const box of document.querySelectorAll("[data-tokens]")) {
    const issued=box.dataset.tokens==="issued";
    const tokens=(state.authTokens||[]).filter(t=>t.expiresAt>now && (issued?t.createdBy:t.target)===session?.userId && (!box.dataset.action || t.action===box.dataset.action));
    box.hidden=!issued && !tokens.length;
    const html=tokens.map(t=>`<div class="token-line">
      <div><b>${escapeHtml(ACTIONS[t.action][0])}</b>${issued?" · "+escapeHtml(userName(t.target)):""}</div>
      <strong>${escapeHtml(t.code)}</strong><span>${Math.ceil((t.expiresAt-now)/1000)} s</span>
      ${issued?`<button class="ghost" data-revoke="${t.id}">Revocar</button>`:box.dataset.action?`<button class="ghost" data-use="${t.code}">Usar</button>`:""}</div>`).join("") || (issued?'<p class="muted">Sin tokens vigentes.</p>':"");
    if (box.innerHTML!==html) box.innerHTML=html;
    box.onclick=e=>{
      const {revoke,use}=e.target.dataset;
      if (revoke) perform({kind:"revoke",id:revoke},"Token revocado");
      if (use) document.querySelector("#auth-code").value=use;
    };
  }
}
function authorize(action,submit) {
  if (!canReceive(currentUser(),action)) return toast("Sin permiso para esta operación.");
  showModal(`<h2>${ACTIONS[action][0]}</h2><div data-tokens="mine" data-action="${action}"></div>
    <form class="stack" id="auth-form">
      <label>Token asignado o clave fija<input id="auth-code" type="password" inputmode="numeric" autocomplete="off" required maxlength="12" placeholder="Introduce el código"></label>
      <p class="hint">El token sirve una vez para esta operación. La clave fija debe introducirla la persona que autoriza.</p>
      <div class="actions"><button class="primary">Autorizar</button><button type="button" class="ghost" data-close-modal>Cancelar</button></div>
    </form>`);
  paintTokens();
  document.querySelector("#auth-form").onsubmit=e=>{
    e.preventDefault();
    const code=e.target.querySelector("input").value.trim();
    e.target.reset();
    submit(code);
  };
}
function renderAuthorizations(root) {
  if (!canAccess("authorizations") || !can("admin","supervisor")) return;
  const users=state.users.filter(u=>u.active);
  root.innerHTML=`<div class="grid cols-2"><section class="panel">
    <h2>Autorizar una operación</h2>
    <p class="muted">La persona elegida verá el token en su panel durante tres minutos. Otro token para la misma operación sustituye al anterior.</p>
    <form class="stack" id="issue-form">
      <label>Usuario<select name="target" required><option value="">Elige a quién autorizar</option>${users.map(u=>`<option value="${escapeHtml(u.id)}">${escapeHtml(u.name)} · ${roleLabel(u.role)}</option>`).join("")}</select></label>
      <label>Operación<select name="action" required></select></label>
      <button class="primary" id="generate-token">Generar token</button>
    </form></section>
    <section class="panel"><h2>Mis autorizaciones vigentes</h2><div data-tokens="issued"></div></section></div>
    ${can("admin")?`<details class="panel disclosure"><summary>Configurar clave fija</summary>
      <form class="stack" id="pin-form"><label>Nueva clave privada<input name="pin" type="password" inputmode="numeric" autocomplete="new-password" minlength="4" maxlength="12" required></label>
      <p class="hint">Elige de 4 a 12 dígitos. Seis se reservan para los tokens.</p><button class="primary">Guardar clave</button></form></details>`:""}`;
  const form=root.querySelector("#issue-form");
  const target=form.elements.target;
  target.onchange=()=>{
    const user=users.find(u=>u.id===target.value);
    form.elements.action.innerHTML=Object.entries(ACTIONS).filter(([k])=>canReceive(user,k)).map(([k,[label]])=>`<option value="${k}">${label}</option>`).join("");
    form.querySelector("button").disabled=!form.elements.action.value;
  };
  target.onchange();
  form.onsubmit=e=>{e.preventDefault();perform({kind:"issue",...Object.fromEntries(new FormData(form))},"Token enviado al panel del usuario");};
  root.querySelector("#pin-form")?.addEventListener("submit",e=>{
    e.preventDefault();
    const pin=e.target.elements.pin.value;
    e.target.reset();
    perform({kind:"pin",pin},"Clave actualizada");
  });
  paintTokens();
}
function completeSale(paid,paymentMethod,folio,options={}) {
  const cash=openCash();
  if (!cash || !canAccess("pos")) return toast("Necesitas una caja abierta.");
  const account=currentAccount();
  const total=cartTotal(account);
  const cmd={kind:options.saleId?"append":"sale",lines:account.items.map(({qty,optionId,productId})=>({qty,optionId,productId})),
    paid,method:paymentMethod,folio,total,cashId:cash.id,...options};
  perform(cmd,`Venta registrada · Cambio ${money.format(paid-total)}`,()=>{
    for (const item of account.items) {
      const p=state.products.find(p=>p.id===item.productId);
      if (p) notifyLowStockOnce(p);
    }
    account.items=[];
    saveSession();
  });
}
function returnModal(id) {
  const sale=visibleSales().find(s=>s.id===id);
  if (!sale || sale.status==="cancelada") return toast("No se puede devolver esta venta.");
  const rows=sale.items.map((item,index)=>({item,index,available:item.qty-(item.returnedQty||0)})).filter(r=>r.available>0);
  if (!rows.length) return toast("No quedan productos por devolver.");
  const methods=[...new Set(salePayments(sale).map(p=>p.method))].filter(m=>salePaymentAmount(sale,m)>0);
  showModal(`<h2>Devolución · ${escapeHtml(sale.ticketFolio||sale.id)}</h2>
    ${sale.cashId && !state.cashRegisters.some(x=>x.id===sale.cashId && x.status==="abierta")?'<p class="badge warn">Este corte ya se cerró. La devolución se registrará en la venta sin modificar el efectivo de otras cajas.</p>':""}
    <form class="stack" id="return-form">
      ${rows.map(({item,index,available})=>`<label>${escapeHtml(item.name)} · ${escapeHtml(item.optionName||"Unidad")} · ${available} disponibles
        <input type="number" name="${index}" min="0" max="${available}" step="0.001" value="0"></label>`).join("")}
      <label>Forma de reembolso<select name="method">${methods.map(m=>`<option value="${escapeHtml(m)}">${escapeHtml(m)} · ${money.format(salePaymentAmount(sale,m))}</option>`).join("")}</select></label>
      <div class="actions"><button class="primary">Solicitar autorización</button><button class="ghost" type="button" data-close-modal>Cancelar</button></div>
    </form>`);
  document.querySelector("#return-form").onsubmit=e=>{
    e.preventDefault();
    const data=new FormData(e.target);
    const selected=rows.map(({index})=>[index,Number(data.get(String(index)))]).filter(([,qty])=>qty>0);
    if (!selected.length) return toast("Indica cuánto deseas devolver.");
    const expected=sale.updatedAt||sale.createdAt||sale.total;
    authorize("refund",code=>perform({kind:"refund",saleId:id,expected,selected,method:data.get("method"),code},"Devolución registrada"));
  };
}
function handleOpenCash(event) {
  event.preventDefault();
  const amount=Number(new FormData(event.target).get("amount"));
  perform({kind:"open",amount},"Caja abierta");
}
function registerTotals(cash) {
  if (cash.totals) return cash.totals;
  const payments=state.sales.filter(v=>v.status!=="cancelada").flatMap(v=>salePayments(v).filter(p=>(p.drawerId||v.cashId)===cash.id));
  const sum=method=>payments.reduce((n,p)=>n+(p.method===method?p.amount:0),0);
  return {efectivo:sum("efectivo"),tarjeta:sum("tarjeta"),transferencia:sum("transferencia"),
    sold:payments.reduce((n,p)=>n+p.amount,0),spent:state.expenses.filter(e=>e.cashId===cash.id).reduce((n,e)=>n+e.amount,0)};
}
function closeCash() {
  const cash=openCash();
  if (!cash) return toast("No hay caja abierta.");
  const totals=registerTotals(cash);
  authorize("close",code=>perform({kind:"close",cashId:cash.id,totals,code},"Caja cerrada"));
}
function makeBackup() {
  perform({kind:"backup"},"Respaldo guardado",result=>{if (result.backup) downloadBackup(result.backup);});
}
async function loadCloudBackups() {
  try {
    const {value}=await request({kind:"list"});
    state.backups=value.map(b=>({id:b.id,kind:b.backup_type,date:b.created_at.slice(0,10),
      time:new Date(b.created_at).toLocaleTimeString("es-MX"),userId:b.created_by,filename:b.filename}));
    render();
  } catch(e) {toast(e.message);}
}
async function downloadBackupById(id) {
  try {
    const {value}=await request({kind:"download",id});
    downloadBackup({id:value.id,kind:value.backup_type,userId:value.created_by,filename:value.filename,data:value.state});
  } catch(e) {toast(e.message);}
}
async function restoreBackup() {
  if (!isMaster()) return toast("Solo Master puede restaurar.");
  const file=document.querySelector("#restore-file").files[0];
  if (!file || !confirm("Se reemplazará la tienda de prueba con el respaldo. ¿Continuar?")) return;
  try {
    const backup=JSON.parse(await file.text());
    await perform({kind:"restore",data:backup.data||backup,version},"Respaldo restaurado");
  } catch {toast("Archivo no válido.");}
}
function renderDashboard(root) {
  if (currentUser().role==="vendedor") return sellerDashboard(root);
  const date = today();
  const sales = state.sales.filter(sale => sale.date === date && sale.status !== "cancelada");
  const expenses = state.expenses.filter(expense => expense.date === date);
  const totalSales = sales.reduce((sum, sale) => sum + sale.total, 0);
  const totalCost = sales.flatMap(sale => sale.items).reduce((sum, item) => sum + itemNetCost(item), 0);
  const numbers=fin.summarize(state,{from:date,to:date}).sum;
  const totalExpenses=numbers.spent/100;
  const lowProducts = state.products.filter(product => product.active && product.units <= product.minStock);
  const topProducts = topSoldProducts(sales, 6);
  const noMovementProducts = productsWithoutMovement(30).slice(0, 6);
  root.innerHTML = `
    ${teamSummary()}
    <div class="grid cols-4">
      ${metric("Ventas del día", money.format(totalSales))}
      ${metric("Ganancia antes de gastos", money.format(totalSales - totalCost))}
      ${metric("Gastos del día", money.format(totalExpenses))}
      ${metric("Ganancia neta", money.format(totalSales - totalCost - totalExpenses - numbers.fee/100))}
    </div>
    ${activityPanel()}
    <div class="grid cols-2">
      <div class="panel">
        <h2>Cobros de hoy</h2>${incomeCards(numbers)}
      </div>
      <div class="panel">
        <h2>Más vendido hoy</h2>
        ${topProducts.length ? topProductsTable(topProducts) : `<p class="empty">Aun no hay ventas hoy.</p>`}
      </div>
    </div>
    <div class="grid cols-2">
      <div class="panel">
        <h2>${escapeHtml(siteSettings().infoTitle)}</h2>
        <p class="muted">${escapeHtml(siteSettings().infoText)}</p>
      </div>
      <div class="panel">
        <div class="split"><h2>Novedades y promociones</h2>${canAccess("site") ? `<button class="tiny" id="edit-site-shortcut">Editar</button>` : ""}</div>
        ${announcementsHtml()}
      </div>
    </div>
    <div class="grid cols-2">
      <div class="panel">
        <div class="split"><h2>Productos por agotarse</h2><span class="badge warn">${lowProducts.length}</span></div>
        ${lowProducts.length ? productStockTable(lowProducts) : `<p class="empty">No hay productos con pocas unidades.</p>`}
      </div>
      <div class="panel"><h2>Cajas abiertas</h2>${cashTable(state.cashRegisters.filter(cash => cash.status === "abierta"))}</div>
    </div>
    ${canAccess("sales")?`<section class="panel"><h2>Últimas ventas</h2>${salesTable(state.sales.slice(0,7),true)}</section>`:""}
    <div class="panel">
      <h2>Productos sin venta reciente</h2>
      ${noMovementProducts.length ? productStockTable(noMovementProducts) : `<p class="empty">No hay productos activos sin movimiento reciente.</p>`}
    </div>
  `;
  bindActivity();
  bindSales();
  document.querySelector("#edit-site-shortcut")?.addEventListener("click", () => {
    currentView = "site";
    render();
  });
}

function metric(label, value) {
  return `<div class="metric"><span>${label}</span><strong>${value}</strong></div>`;
}

function topSoldProducts(sales, limit = 5) {
  const totals = new Map();
  sales.forEach(sale => sale.items.forEach(item => {
    const current = totals.get(item.productId) || { name: item.name, qty: 0, sold: 0 };
    current.qty += Number(item.qty || 0) - Number(item.returnedQty || 0);
    current.sold += itemNetSold(item);
    totals.set(item.productId, current);
  }));
  return [...totals.values()].filter(item => item.qty > 0).sort((a, b) => b.sold - a.sold).slice(0, limit);
}

function productsWithoutMovement(days = 30) {
  const since = new Date();
  since.setDate(since.getDate() - days);
  const soldIds = new Set(state.sales
    .filter(sale => sale.status !== "cancelada" && new Date(sale.createdAt || sale.date) >= since)
    .flatMap(sale => sale.items.map(item => item.productId)));
  return state.products.filter(product => product.active && !soldIds.has(product.id));
}

function topProductsTable(products) {
  return `<div class="table-wrap"><table><thead><tr><th>Producto</th><th>Cantidad</th><th>Venta</th></tr></thead><tbody>${products.map(product => `<tr><td>${escapeHtml(product.name)}</td><td>${product.qty}</td><td>${money.format(product.sold)}</td></tr>`).join("")}</tbody></table></div>`;
}

function renderPos(root) {
  const cash = openCash();
  if (!cash) {
    root.innerHTML = `
      <div class="panel">
        <h2>Caja requerida</h2>
        <p class="muted">Para realizar ventas primero debes abrir caja desde el modulo Caja.</p>
        <button class="primary compact" id="go-cash">Ir a Caja</button>
      </div>`;
    document.querySelector("#go-cash").addEventListener("click", () => {
      currentView = "cash";
      render();
    });
    return;
  }
  ensureAccounts();
  const account = currentAccount();
  root.innerHTML = `
    <div class="tabs">
      ${session.accounts.map(acc => `<button class="${acc.id === activeAccountId ? "active" : ""}" data-account="${acc.id}">${acc.name}</button>`).join("")}
      <button id="add-account">+ Cuenta</button>
    </div>
    <div class="pos-layout">
      <section class="panel">
        <div class="toolbar">
          <label>Escaner o codigo <input id="barcode-input" placeholder="Escanea o escribe el codigo y Enter" autocomplete="off"></label>
          <label>Buscar producto <input id="product-search" placeholder="Nombre o codigo"></label>
          <label>Tipo <select id="category-filter"><option value="">Todos</option>${state.categories.map(c => `<option value="${c.id}">${escapeHtml(c.name)}</option>`).join("")}</select></label>
        </div>
        <div class="product-list" id="product-list"></div>
      </section>
      <section class="panel">
        <div class="split"><h2>${account.name}</h2><button class="ghost tiny" id="clear-cart">Vaciar</button></div>
        <div id="cart-list">${cartHtml(account)}</div>
        <div class="total-box"><span>Total</span><span>${money.format(cartTotal(account))}</span></div>
        <button class="primary" id="charge" ${account.items.length ? "" : "disabled"}>Cobrar</button>
      </section>
    </div>
  `;
  document.querySelectorAll("[data-account]").forEach(button => button.addEventListener("click", () => {
    activeAccountId = button.dataset.account;
    saveSession();
    render();
  }));
  document.querySelector("#add-account").addEventListener("click", addAccount);
  document.querySelector("#clear-cart").addEventListener("click", () => {
    currentAccount().items = [];
    saveSession();
    render();
  });
  document.querySelector("#charge").addEventListener("click", showChargeModal);
  document.querySelector("#barcode-input").addEventListener("keydown", handleBarcodeScan);
  document.querySelector("#product-search").addEventListener("input", renderProductButtons);
  document.querySelector("#category-filter").addEventListener("change", renderProductButtons);
  bindCartEvents();
  renderProductButtons();
  if (matchMedia("(pointer:fine)").matches) document.querySelector("#barcode-input").focus({preventScroll:true});
}

function ensureAccounts() {
  if (!session.accounts?.length) session.accounts = [{ id: "cuenta-1", name: "Cuenta 1", items: [] }];
  if (!session.accounts.some(account => account.id === activeAccountId)) activeAccountId = session.accounts[0].id;
}

function currentAccount() {
  return session.accounts.find(account => account.id === activeAccountId);
}

function saveSession() {
  sessionStorage.setItem(sessionKey,JSON.stringify(session));
}

function addAccount() {
  const number = session.accounts.length + 1;
  const account = { id: uid("cuenta"), name: `Cuenta ${number}`, items: [] };
  session.accounts.push(account);
  activeAccountId = account.id;
  saveSession();
  render();
}

let productLimit=40;
function renderProductButtons(event) {
  if(event?.target||!document.querySelector("#more-products"))productLimit=40;
  const search = document.querySelector("#product-search")?.value.toLowerCase() || "";
  const categoryId = document.querySelector("#category-filter")?.value || "";
  const products = state.products
    .filter(product => product.active)
    .filter(product => !categoryId || product.categoryId === categoryId)
    .filter(product => !search || `${escapeHtml(product.name)} ${escapeHtml(product.code)}`.toLowerCase().includes(search));
  document.querySelector("#product-list").innerHTML = products.length
    ? products.slice(0,productLimit).map(product => `
      <button class="product-button" data-add-product="${product.id}">
        <strong>${escapeHtml(product.name)}</strong>
        <small>${escapeHtml(product.code)}</small>
        <small>${money.format(product.price)} | quedan ${unitLabel(product)}</small>
      </button>`).join("")
    : `<p class="empty">No se encontraron productos.</p>`;
  if(products.length>productLimit){
    const more=document.createElement("button");
    more.id="more-products";more.className="ghost";
    more.textContent="Ver más · "+productLimit+" de "+products.length;
    more.onclick=()=>{productLimit+=40;renderProductButtons();};
    document.querySelector("#product-list").append(more);
  }
  document.querySelectorAll("[data-add-product]").forEach(button => {
    button.addEventListener("click", () => {
      const product = state.products.find(item => item.id === button.dataset.addProduct);
      addToCart(button.dataset.addProduct, saleOptions(product).length > 1 ? null : "base");
    });
  });
}

function handleBarcodeScan(event) {
  if (event.key !== "Enter") return;
  event.preventDefault();
  const input = event.currentTarget;
  const code = input.value.trim();
  if (!code) return;
  const product = findProductByCode(code);
  if (!product) {
    toast(`No existe producto con codigo ${code}`);
    input.select();
    return;
  }
  addToCart(product.id, "base");
}

function addToCart(productId, optionId = "base") {
  const product = state.products.find(item => item.id === productId);
  if (!product || product.units <= 0) return toast("Producto agotado");
  const options = saleOptions(product);
  if (!optionId && options.length > 1) return saleOptionModal(product);
  const option = getSaleOption(product, optionId);
  const account = currentAccount();
  const line = account.items.find(item => item.productId === productId && item.optionId === option.id);
  const currentQty = line?.qty || 0;
  const minimum = Math.max(1, Number(option.minQty || 1));
  const availableSaleQty = product.units / option.quantity;
  const increment = line ? 1 : minimum;
  if ((currentQty + increment) * option.quantity > product.units) return toast("No alcanza la cantidad disponible");
  if (line) line.qty += increment;
  else account.items.push({ productId, optionId: option.id, optionName: option.name, unitQuantity: option.quantity, unitPrice: option.price, minQty: minimum, qty: increment });
  saveSession();
  render();
}

function saleOptionModal(product) {
  showModal(`
    <h2>Elegir forma de venta</h2>
    <p>${escapeHtml(product.name)} | Disponible: ${unitLabel(product)}</p>
    <div class="grid">
      ${saleOptions(product).map(option => `<button class="product-button" data-sale-option="${option.id}">
        <strong>${escapeHtml(option.name)}</strong>
        <small>Sale del inventario: ${unitLabel(product, option.quantity)}</small>
        <small>${money.format(option.price)}${option.minQty > 1 ? ` desde ${option.minQty}` : ""}</small>
      </button>`).join("")}
    </div>
    <button class="ghost" data-close-modal>Cerrar</button>
  `);
  document.querySelectorAll("[data-sale-option]").forEach(button => button.addEventListener("click", () => {
    closeModal();
    addToCart(product.id, button.dataset.saleOption);
  }));
}

function cartHtml(account) {
  if (!account.items.length) return `<p class="empty">Agrega productos a la cuenta.</p>`;
  return account.items.map(item => {
    const product = state.products.find(p => p.id === item.productId);
    if (!product?.active) return `<div class="split"><b>Producto no disponible</b><button class="tiny danger" data-remove-cart="${item.productId}|${item.optionId||"base"}">Quitar</button></div>`;
    const option = getSaleOption(product, item.optionId);
    const pricing = cartLinePricing(account, item);
    const step = isWeightProduct(product) ? weightSaleStep(product) : 1;
    const minimum = Math.max(step, Number(item.minQty || option.minQty || 1));
    const max = isWeightProduct(product)
      ? product.units / (item.unitQuantity || 1)
      : Math.floor(product.units / (item.unitQuantity || 1));
    return `<div class="cart-line">
      <div><strong>${escapeHtml(product.name)}</strong><br><small class="muted">${item.optionName || "Por pieza"} | sale del inventario: ${unitLabel(product, cartStockNeeded(item))}${pricing.wholesaleApplied ? ` | mayoreo ${escapeHtml(pricing.wholesaleType)} desde ${pricing.wholesaleMin}` : ""}</small></div>
      <input data-cart-qty="${product.id}|${item.optionId || "base"}" type="number" min="${minimum}" step="${step}" max="${max}" value="${item.qty}">
      <strong>${money.format(pricing.unitPrice * item.qty)}</strong>
      <button class="tiny danger" data-remove-cart="${product.id}|${item.optionId || "base"}">X</button>
    </div>`;
  }).join("");
}

function bindCartEvents() {
  document.querySelectorAll("[data-cart-qty]").forEach(input => {
    input.addEventListener("change", () => {
      const [productId, optionId] = input.dataset.cartQty.split("|");
      const product = state.products.find(p => p.id === productId);
      const line = currentAccount().items.find(item => item.productId === product.id && (item.optionId || "base") === optionId);
      const option = getSaleOption(product, line.optionId);
      const step = isWeightProduct(product) ? weightSaleStep(product) : 1;
      const minimum = Math.max(step, Number(line.minQty || option.minQty || 1));
      const maximum = isWeightProduct(product)
        ? product.units / (line.unitQuantity || 1)
        : Math.floor(product.units / (line.unitQuantity || 1));
      const value = Math.max(minimum, Math.min(Number(input.value), maximum));
      line.qty = value;
      saveSession();
      render();
    });
  });
  document.querySelectorAll("[data-remove-cart]").forEach(button => {
    button.addEventListener("click", () => {
      const [productId, optionId] = button.dataset.removeCart.split("|");
      currentAccount().items = currentAccount().items.filter(item => !(item.productId === productId && (item.optionId || "base") === optionId));
      saveSession();
      render();
    });
  });
}

function cartTotal(account) {
  return account.items.reduce((sum, item) => {
    const pricing = cartLinePricing(account, item);
    return sum + pricing.unitPrice * item.qty;
  }, 0);
}

function showChargeModal() {
  const account = currentAccount();
  for (const item of account.items) {
    const product=state.products.find(p=>p.id===item.productId);
    const option=product?.active && saleOptions(product).find(o=>o.id===(item.optionId||"base"));
    if (!option || option.price!==item.unitPrice || option.quantity!==item.unitQuantity) {
      return toast("El producto cambió. Quítalo de la cuenta y revisa su presentación y precio.");
    }
  }
  const total = cartTotal(account);
  showModal(`
    <h2>Cobrar venta</h2>
    <p>Total a cobrar: <strong>${money.format(total)}</strong></p>
    <form id="charge-form" class="stack">
      <label>Folio de nota / ticket <input name="ticketFolio" required placeholder="Ej. 000123"></label>
      <label>Forma de pago
        <select name="paymentMethod" id="payment-method">
          <option value="efectivo">Efectivo</option>
          <option value="tarjeta">Tarjeta</option>
          <option value="transferencia">Transferencia</option>
        </select>
      </label>
      <label id="paid-label">Cantidad recibida <input name="paid" type="number" min="${total}" step="0.01" required></label>
      <p id="change-preview" class="badge">Cambio: ${money.format(0)}</p>
      <div class="actions"><button class="primary">Confirmar venta</button><button type="button" class="ghost" data-close-modal>Cancelar</button></div>
    </form>
  `);
  document.querySelector("#payment-method").addEventListener("change", event => {
    const isCash = event.target.value === "efectivo";
    document.querySelector("#paid-label").style.display = isCash ? "grid" : "none";
    document.querySelector("[name='paid']").required = isCash;
    document.querySelector("[name='paid']").value = isCash ? "" : total;
    document.querySelector("#change-preview").textContent = isCash ? `Cambio: ${money.format(0)}` : "Pago exacto sin cambio";
  });
  document.querySelector("[name='paid']").addEventListener("input", event => {
    document.querySelector("#change-preview").textContent = `Cambio: ${money.format(Math.max(0, Number(event.target.value) - total))}`;
  });
  document.querySelector("#charge-form").addEventListener("submit", event => {
    event.preventDefault();
    const data = Object.fromEntries(new FormData(event.target));
    const paid = data.paymentMethod === "efectivo" ? Number(data.paid) : total;
    if (data.paymentMethod === "efectivo" && paid < total) return toast("El pago recibido es menor al total");
    validateSaleFolio(paid, data.paymentMethod, data.ticketFolio);
  });
}

function validateSaleFolio(paid, paymentMethod, ticketFolio) {
  const folio = ticketFolio.trim();
  const cash = openCash();
  const duplicated = state.sales.find(sale => sale.status !== "cancelada" && (sale.ticketFolio || "").trim().toLowerCase() === folio.toLowerCase());
  if (!duplicated) {
    completeSale(paid, paymentMethod, folio);
    return;
  }
  if (duplicated.cashId !== cash?.id) {
    showModal(`
      <h2>Folio ya utilizado</h2>
      <p>La nota <strong>${escapeHtml(folio)}</strong> ya pertenece a otra caja o a un corte anterior.</p>
      <p class="muted">Para continuar debes modificar el folio de la venta actual.</p>
      <div class="actions"><button class="primary" id="change-duplicate-folio">Modificar folio</button><button type="button" class="ghost" data-close-modal>Cancelar</button></div>
    `);
    document.querySelector("#change-duplicate-folio").addEventListener("click", showChargeModal);
    return;
  }
  showDuplicateFolioModal(duplicated, paid, paymentMethod, folio);
}

function showDuplicateFolioModal(existingSale, paid, paymentMethod, folio) {
  showModal(`
    <h2>Folio ya registrado</h2>
    <p>La nota <strong>${escapeHtml(folio)}</strong> ya existe en esta caja.</p>
    <div class="panel compact">
      <p>Total actual: <strong>${money.format(existingSale.total)}</strong></p>
      <p>Vendedor: ${escapeHtml(userName(existingSale.userId))} | Hora: ${existingSale.time}</p>
    </div>
    <p class="muted">Si el cliente regreso por otro producto, puedes agregar esta venta al mismo folio con autorizacion de supervisor/admin.</p>
    <div class="actions">
      <button class="primary" id="append-existing-folio">Agregar a este folio</button>
      <button class="secondary" id="change-existing-folio">Modificar folio</button>
      <button type="button" class="ghost" data-close-modal>Cancelar</button>
    </div>
  `);
  document.querySelector("#append-existing-folio").addEventListener("click", () => {
    authorize("append",code=>completeSale(paid,paymentMethod,folio,{saleId:existingSale.id,code}));
  });
  document.querySelector("#change-existing-folio").addEventListener("click", showChargeModal);
}

function salePayments(sale) {
  if (Array.isArray(sale.payments) && sale.payments.length) return sale.payments;
  const method = sale.paymentMethod || "efectivo";
  return [{ method, amount: sale.total || 0, paid: sale.paid ?? sale.total ?? 0, change: sale.change || 0, time: sale.time }];
}

function salePaymentAmount(sale, method) {
  return salePayments(sale).filter(payment => payment.method === method).reduce((sum, payment) => sum + Number(payment.amount || 0), 0);
}

function paymentLabel(sale) {
  const methods = [...new Set(salePayments(sale).map(payment => payment.method))];
  return methods.length === 1 ? methods[0] : "mixto";
}
function notifyLowStockOnce(product) {
  const cash = openCash();
  const key = `${cash?.id}-${product.id}`;
  if (product.units <= product.minStock && !lowStockNotified.has(key)) {
    lowStockNotified.add(key);
    saveSession();
    toast(`${product.name} · ${categoryName(product.categoryId)} · Quedan ${unitLabel(product)}`);
  }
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

function renderInventory(root) {
  root.innerHTML = `
    <div class="panel">
      <div class="toolbar">
        <label>Buscar producto <input id="inventory-search" placeholder="Nombre, codigo o tipo"></label>
        ${can("admin", "supervisor") ? `<button class="primary compact" id="new-product">Agregar producto</button>` : ""}
        ${can("admin", "supervisor") ? `<button class="ghost compact" id="new-category">Nuevo tipo</button>` : ""}
        ${can("admin", "supervisor") ? `<button class="ghost compact" id="category-settings">Tipos y mayoreo</button>` : ""}
        ${can("admin", "supervisor") ? `<label><input id="show-inactive-products" type="checkbox"> Mostrar eliminados</label>` : ""}
      </div>
      <div id="inventory-table"></div>
    </div>
    ${can("admin", "supervisor") ? `
    <details class="panel disclosure">
      <summary>Historial de entradas y salidas</summary>
      <div id="movement-list">${movementTable(state.movements.slice(0, 30))}</div>
    </details>` : ""}
  `;
  document.querySelector("#inventory-search").addEventListener("input", drawInventoryTable);
  document.querySelector("#show-inactive-products")?.addEventListener("change", drawInventoryTable);
  document.querySelector("#new-product")?.addEventListener("click", () => productModal());
  document.querySelector("#new-category")?.addEventListener("click", () => categoryModal());
  document.querySelector("#category-settings")?.addEventListener("click", categorySettingsModal);
  drawInventoryTable();
}

function drawInventoryTable() {
  const search = document.querySelector("#inventory-search")?.value.toLowerCase() || "";
  const showInactive = document.querySelector("#show-inactive-products")?.checked || false;
  const products = state.products.filter(product => {
    if (!product.active && !showInactive) return false;
    const text = `${escapeHtml(product.name)} ${escapeHtml(product.code)} ${escapeHtml(categoryName(product.categoryId))}`.toLowerCase();
    return text.includes(search);
  });
  document.querySelector("#inventory-table").innerHTML = productTable(products);
  document.querySelectorAll("[data-edit-product]").forEach(button => button.addEventListener("click", () => productModal(button.dataset.editProduct)));
  document.querySelectorAll("[data-stock-product]").forEach(button => button.addEventListener("click", () => stockModal(button.dataset.stockProduct)));
  document.querySelectorAll("[data-delete-product]").forEach(button => button.addEventListener("click", () => deleteProduct(button.dataset.deleteProduct)));
}

function productTable(products) {
  if (!products.length) return `<p class="empty">No hay productos.</p>`;
  return `<div class="table-wrap"><table>
    <thead><tr><th>Producto</th><th>Codigo</th><th>Tipo</th><th>Cantidad disponible</th><th>Lo que costo</th><th>Precio al publico</th><th>Se vende como</th><th>Acciones</th></tr></thead>
    <tbody>${products.map(product => `<tr>
      <td>${escapeHtml(product.name)} ${product.active ? "" : `<span class="badge danger">Inactivo</span>`}</td>
      <td>${escapeHtml(product.code)}</td>
      <td>${escapeHtml(categoryName(product.categoryId))}</td>
      <td><span class="badge ${product.units <= product.minStock ? "warn" : "ok"}">${unitLabel(product)}</span><br><small class="muted">Avisar en: ${unitLabel(product, product.minStock)}</small>${product.location ? `<br><small class="muted">Ubicacion: ${escapeHtml(product.location)}</small>` : ""}</td>
      <td>${money.format(product.cost)}</td>
      <td>${money.format(product.price)}</td>
      <td>${saleOptions(product).map(option => escapeHtml(option.name)).join(", ")}</td>
      <td><div class="actions">
        ${product.active && can("admin", "supervisor") ? `<button class="tiny" data-stock-product="${product.id}">Ajustar existencias</button>` : ""}
        ${can("admin", "supervisor") ? `<button class="tiny" data-edit-product="${product.id}">Modificar</button><button class="tiny ${product.active ? "danger" : "warning"}" data-delete-product="${product.id}">${product.active ? "Eliminar" : "Restaurar"}</button>` : ""}
      </div></td>
    </tr>`).join("")}</tbody></table></div>`;
}

function productModal(productId) {
  if (!can("admin", "supervisor")) return toast("Solo administracion puede crear o editar productos");
  const product = normalizeProduct(state.products.find(item => item.id === productId) || {});
  const mode = isWeightProduct(product) ? "peso" : product.stockUnit === "paquete" ? "paquete" : "unidad";
  const presentationText = presentationsToText(product.salePresentations || []);
  showModal(`
    <h2>${productId ? "Editar producto" : "Agregar producto"}</h2>
    <form id="product-form" class="stack">
      <div class="grid cols-2">
        <label>Nombre del producto <input name="name" required value="${escapeHtml(product.name || "")}"></label>
        <label>Codigo de barras o interno <input name="code" required value="${escapeHtml(product.code || "")}"></label>
        <label>Tipo de producto <select name="categoryId">${state.categories.map(c => `<option value="${c.id}" ${product.categoryId === c.id ? "selected" : ""}>${escapeHtml(c.name)}</option>`).join("")}</select></label>
        <label>Como se maneja este producto
          <select name="productMode" id="product-mode">
            <option value="unidad" ${mode === "unidad" ? "selected" : ""}>Por piezas o unidades</option>
            <option value="paquete" ${mode === "paquete" ? "selected" : ""}>Por cajas o paquetes</option>
            <option value="peso" ${mode === "peso" ? "selected" : ""}>Por peso</option>
          </select>
        </label>
      </div>

      <div class="panel compact">
        <button type="button" class="ghost compact" id="toggle-alias">Agregar otro codigo</button>
        <label id="alias-box" class="wide" style="display:${(product.aliasCodes || []).length ? "grid" : "none"}">Otros codigos para el mismo producto <textarea name="aliasCodes" placeholder="Uno por linea">${(product.aliasCodes || []).join("\n")}</textarea></label>
        <p class="hint">Usalo si el producto llega con otro codigo de barras o si quieres manejar un codigo interno extra.</p>
      </div>

      <div class="grid cols-2">
        <label id="stock-unit-label">Como se cuenta en la tienda
          <select name="stockUnit">
            <option value="pieza" ${product.stockUnit === "pieza" ? "selected" : ""}>Piezas o unidades</option>
            <option value="paquete" ${product.stockUnit === "paquete" ? "selected" : ""}>Paquetes</option>
          </select>
        </label>
        <label id="weight-unit-label">Como se guardara la cantidad
          <select name="weightUnit">
            <option value="kilogramo" ${product.stockUnit === "kilogramo" ? "selected" : ""}>Kilogramos</option>
            <option value="gramo" ${product.stockUnit === "gramo" || !isWeightProduct(product) ? "selected" : ""}>Gramos</option>
            <option value="miligramo" ${product.stockUnit === "miligramo" ? "selected" : ""}>Miligramos</option>
          </select>
        </label>
        <label>Cantidad inicial <input name="units" type="number" min="0" step="0.001" required value="${product.units ?? 0}"></label>
        <label>Cuanto costo comprarlo <input name="cost" type="number" min="0" step="0.01" required value="${product.cost ?? 0}"></label>
        <label>Precio al publico <input name="price" type="number" min="0" step="0.01" required value="${product.price ?? 0}"></label>
        <label>Avisar cuando queden <input name="minStock" type="number" min="0" step="0.001" required value="${product.minStock ?? 1}"></label>
        <label>Proveedor <input name="supplier" value="${escapeHtml(product.supplier || "")}" placeholder="Opcional"></label>
        <label>Ubicacion <input name="location" value="${escapeHtml(product.location || "")}" placeholder="Anaquel, caja o zona"></label>
        <label class="wide">Observaciones <textarea name="notes" placeholder="Presentacion, contenido pendiente, proveedor alterno">${escapeHtml(product.notes || "")}</textarea></label>
      </div>

      <div class="panel compact" id="package-fields">
        <h3>Presentaciones de venta opcionales</h3>
        <label class="wide">Una presentacion por linea
          <textarea name="salePresentations" placeholder="Paquete de 12 | 12 | 100&#10;Caja de 10 paquetes | 120 | 900&#10;100 g | 100 | 45">${escapeHtml(presentationText)}</textarea>
        </label>
        <p class="hint">Formato: Nombre | cantidad que descuenta del inventario | precio de venta | minimo opcional. Aplica para piezas, paquetes, cajas, kilos, gramos o miligramos. Para mayoreo general usa Tipos y mayoreo.</p>
      </div>

      <div class="panel compact" id="weight-help">
        <h3>Producto que se vende por peso</h3>
        <p class="hint">Para productos por peso puedes recibir kilos, gramos o miligramos en la entrada de stock. El sistema hara la conversion automaticamente.</p>
      </div>

      ${productId && product.priceHistory?.length ? `<div class="panel compact">
        <h3>Historial de costo y precio</h3>
        <div class="table-wrap"><table><thead><tr><th>Fecha</th><th>Costo anterior</th><th>Costo nuevo</th><th>Precio anterior</th><th>Precio nuevo</th></tr></thead><tbody>${product.priceHistory.slice(0, 5).map(item => `<tr><td>${item.date} ${item.time}</td><td>${money.format(item.beforeCost)}</td><td>${money.format(item.afterCost)}</td><td>${money.format(item.beforePrice)}</td><td>${money.format(item.afterPrice)}</td></tr>`).join("")}</tbody></table></div>
      </div>` : ""}

      <div class="actions"><button class="primary">Guardar</button><button type="button" class="ghost" data-close-modal>Cancelar</button></div>
    </form>
  `);
  const form = document.querySelector("#product-form");
  const syncProductMode = () => {
    const selected = form.productMode.value;
    document.querySelector("#package-fields").style.display = "block";
    document.querySelector("#weight-help").style.display = selected === "peso" ? "block" : "none";
    document.querySelector("#stock-unit-label").style.display = selected === "peso" ? "none" : "grid";
    document.querySelector("#weight-unit-label").style.display = selected === "peso" ? "grid" : "none";
  };
  document.querySelector("#toggle-alias").addEventListener("click", () => {
    const box = document.querySelector("#alias-box");
    box.style.display = box.style.display === "none" ? "grid" : "none";
  });
  form.productMode.addEventListener("change", syncProductMode);
  syncProductMode();
  form.addEventListener("submit", event => {
    event.preventDefault();
    const data = Object.fromEntries(new FormData(event.target));
    const aliases = (data.aliasCodes || "").split(/\r?\n/).map(code => code.trim()).filter(Boolean);
    const duplicate = state.products.find(p => [p.code, ...(p.aliasCodes || [])].includes(data.code) && p.id !== productId);
    if (duplicate) return toast("Ya existe un producto con ese codigo");
    const stockUnit = data.productMode === "peso" ? data.weightUnit : data.stockUnit;
    if (productId && product.units > 0 && stockUnit !== product.stockUnit) {
      return toast("Para cambiar la unidad de medida, primero deja la existencia en cero");
    }
    const salePresentations = parseSalePresentations(data.salePresentations || "");
    if (productId) {
      const before = product.units;
      const beforeCost = product.cost;
      const beforePrice = product.price;
      Object.assign(product, {
        name: data.name,
        code: data.code,
        aliasCodes: aliases,
        categoryId: data.categoryId,
        stockUnit,
        units: Number(data.units),
        cost: Number(data.cost),
        price: Number(data.price),
        minStock: Number(data.minStock),
        supplier: data.supplier || "",
        location: data.location || "",
        notes: data.notes || "",
        salePresentations,
        packageUnits: 0,
        packagePrice: 0,
        wholesaleMin: 0,
        wholesalePrice: 0
      });
      recordProductPriceChange(product, beforeCost, beforePrice, "Edicion manual");
      if (before !== product.units) addMovement(product, "Ajuste por edicion", before, product.units - before, product.units, product.id);
      logOperation("editar_producto", "products", product.id, `Edito ${escapeHtml(product.name)}`);
    } else {
      const created = {
        id: uid("prd"),
        name: data.name,
        code: data.code,
        aliasCodes: aliases,
        categoryId: data.categoryId,
        stockUnit,
        units: Number(data.units),
        cost: Number(data.cost),
        price: Number(data.price),
        minStock: Number(data.minStock),
        supplier: data.supplier || "",
        location: data.location || "",
        notes: data.notes || "",
        salePresentations,
        packageUnits: 0,
        packagePrice: 0,
        wholesaleMin: 0,
        wholesalePrice: 0,
        active: true
      };
      normalizeProduct(created);
      state.products.unshift(created);
      addMovement(created, "Alta de producto", 0, created.units, created.units, created.id);
      logOperation("alta_producto", "products", created.id, `Creo ${created.name}`);
    }
    saveState();
  });
}

function stockModal(productId) {
  if (!can("admin", "supervisor")) return toast("Solo administracion puede ajustar existencias");
  const product = state.products.find(item => item.id === productId);
  const isWeight = isWeightProduct(product);
  const baseWeightLabel = ({ kilogramo: "Kilogramos", gramo: "Gramos", miligramo: "Miligramos" })[product.stockUnit];
  const receiptOptions = isWeight
    ? `<option value="base">${baseWeightLabel}</option><option value="kg">Kilos</option><option value="g">Gramos</option><option value="mg">Miligramos</option>`
    : `<option value="base">${product.stockUnit === "paquete" ? "Paquetes" : "Unidades sueltas"}</option><option value="box">Cajas</option><option value="largePackage">Paquetes recibidos</option>`;
  showModal(`
    <h2>Agregar o quitar producto</h2>
    <p>${escapeHtml(product.name)}: <strong>${unitLabel(product)}</strong> actuales.</p>
    <form id="stock-form" class="stack">
      <label>Que quieres hacer
        <select name="type"><option value="Entrada manual">Agregar producto</option><option value="Salida manual">Quitar producto</option></select>
      </label>
      <label>Como lo estas registrando
        <select name="receiptType" id="receipt-type">${receiptOptions}</select>
      </label>
      <label>Cantidad <input name="qty" type="number" min="0.001" step="0.001" required></label>
      <label id="container-label">Cuantas unidades base trae cada caja/paquete <input name="unitsPerContainer" type="number" min="0.001" step="0.001" value="${defaultContainerUnits(product)}"></label>
      <label id="cost-mode-label">El costo corresponde a
        <select name="costMode">
          <option value="base">Cada pieza/unidad del inventario</option>
          <option value="received">Cada caja, paquete o medida recibida</option>
        </select>
      </label>
      <label><span id="cost-label-text">Costo por pieza/unidad</span> <input name="cost" type="number" min="0" step="0.01" value="${product.cost || 0}"></label>
      <p id="stock-preview" class="badge">Conversion pendiente</p>
      <p class="hint">Si escribes el costo de una caja o paquete, el sistema lo divide entre su contenido para calcular el costo real por pieza.</p>
      <div class="actions"><button class="primary">Guardar</button><button type="button" class="ghost" data-close-modal>Cancelar</button></div>
    </form>
  `);
  const form = document.querySelector("#stock-form");
  const updateStockPreview = (receiptChanged = false) => {
    const data = Object.fromEntries(new FormData(form));
    const receiptType = data.receiptType;
    const usesContainer = ["box", "largePackage"].includes(receiptType);
    document.querySelector("#container-label").style.display = usesContainer ? "grid" : "none";
    if (receiptChanged) form.costMode.value = receiptType === "base" ? "base" : "received";
    const currentCostMode = form.costMode.value;
    document.querySelector("#cost-mode-label").style.display = receiptType === "base" ? "none" : "grid";
    document.querySelector("#cost-label-text").textContent = currentCostMode === "received"
      ? `Costo de cada ${receivedUnitName(receiptType)}`
      : `Costo por ${product.stockUnit === "pieza" ? "pieza" : product.stockUnit}`;
    const qty = Number(data.qty || 0);
    const unitsPerContainer = Number(data.unitsPerContainer || 1);
    const converted = convertStockInput(product, receiptType, qty, unitsPerContainer);
    const enteredCost = Number(data.cost || 0);
    const unitCost = calculateUnitCost(product, receiptType, enteredCost, unitsPerContainer, currentCostMode);
    const quantityText = qty > 0 ? `Equivale a ${unitLabel(product, converted)}` : "Conversion pendiente";
    const costText = enteredCost >= 0 ? `Costo calculado por ${product.stockUnit === "pieza" ? "pieza" : product.stockUnit}: ${money.format(unitCost)}` : "";
    document.querySelector("#stock-preview").textContent = `${quantityText} | ${costText}`;
  };
  form.receiptType.addEventListener("change", () => updateStockPreview(true));
  form.qty.addEventListener("input", () => updateStockPreview(false));
  form.unitsPerContainer.addEventListener("input", () => updateStockPreview(false));
  form.costMode.addEventListener("change", () => updateStockPreview(false));
  form.cost.addEventListener("input", () => updateStockPreview(false));
  updateStockPreview();
  form.addEventListener("submit", event => {
    event.preventDefault();
    const data = Object.fromEntries(new FormData(event.target));
    const unitsPerContainer = Number(data.unitsPerContainer || 1);
    const qty = convertStockInput(product, data.receiptType, Number(data.qty), unitsPerContainer);
    const unitCost = calculateUnitCost(product, data.receiptType, Number(data.cost || 0), unitsPerContainer, data.costMode);
    const change = data.type === "Salida manual" ? -qty : qty;
    if (product.units + change < 0) return toast("No puedes dejar cantidades negativas");
    const before = product.units;
    product.units += change;
    if (change > 0) {
      const beforeCost = product.cost;
      const beforePrice = product.price;
      product.cost = unitCost;
      recordProductPriceChange(product, beforeCost, beforePrice, "Entrada de inventario");
      addLot(product, change, unitCost, `${data.receiptType}/${data.costMode}`);
    }
    addMovement(product, data.type, before, change, product.units, product.id);
    logOperation("stock", "products", product.id, `${data.type} de ${unitLabel(product, qty)} con costo unitario ${money.format(unitCost)}`);
    saveState();
  });
}

function categorySettingsModal() {
  if (!can("admin", "supervisor")) return toast("Solo administracion puede configurar tipos");
  showModal(`
    <h2>Tipos y mayoreo</h2>
    <p class="hint">El mayoreo por tipo aplica cuando la cuenta suma la cantidad minima entre productos del mismo tipo vendidos por unidad base.</p>
    <div class="table-wrap"><table>
      <thead><tr><th>Tipo</th><th>Minimo mayoreo</th><th>Precio mayoreo</th><th>Acciones</th></tr></thead>
      <tbody>${state.categories.map(category => `<tr>
        <td>${escapeHtml(category.name)}</td>
        <td>${category.wholesaleMin || "-"}</td>
        <td>${category.wholesalePrice ? money.format(category.wholesalePrice) : "-"}</td>
        <td><button class="tiny" data-edit-category="${category.id}">Editar</button></td>
      </tr>`).join("")}</tbody>
    </table></div>
    <div class="actions"><button class="primary" id="category-settings-new">Nuevo tipo</button><button type="button" class="ghost" data-close-modal>Cerrar</button></div>
  `);
  document.querySelector("#category-settings-new").addEventListener("click", () => categoryModal());
  document.querySelectorAll("[data-edit-category]").forEach(button => {
    button.addEventListener("click", () => categoryModal(button.dataset.editCategory));
  });
}

function categoryModal(categoryId = null) {
  if (!can("admin", "supervisor")) return toast("Solo administracion puede modificar tipos");
  const category = normalizeCategory(state.categories.find(item => item.id === categoryId) || {});
  showModal(`
    <h2>${categoryId ? "Editar tipo de producto" : "Nuevo tipo de producto"}</h2>
    <form id="category-form" class="stack">
      <label>Nombre <input name="name" required value="${escapeHtml(categoryId ? category.name : "")}"></label>
      <div class="grid cols-2">
        <label>Mayoreo desde cuantas unidades <input name="wholesaleMin" type="number" min="0" step="0.001" value="${category.wholesaleMin || 0}"></label>
        <label>Precio por unidad en mayoreo <input name="wholesalePrice" type="number" min="0" step="0.01" value="${category.wholesalePrice || 0}"></label>
      </div>
      <p class="hint">Si no quieres mayoreo para este tipo, deja ambos campos en 0. El minimo se suma entre productos del mismo tipo dentro de la misma cuenta.</p>
      <div class="actions"><button class="primary">Guardar</button><button type="button" class="ghost" data-close-modal>Cancelar</button></div>
    </form>
  `);
  document.querySelector("#category-form").addEventListener("submit", event => {
    event.preventDefault();
    const data = Object.fromEntries(new FormData(event.target));
    const name = data.name.trim();
    if (state.categories.some(item => item.name.toLowerCase() === name.toLowerCase() && item.id !== categoryId)) return toast("Ese tipo ya existe");
    if (categoryId) {
      Object.assign(category, {
        name,
        wholesaleMin: Number(data.wholesaleMin || 0),
        wholesalePrice: Number(data.wholesalePrice || 0)
      });
      logOperation("editar_tipo", "categories", category.id, `Edito tipo ${name}`);
    } else {
      Object.assign(category, {
        id: uid("cat"),
        name,
        wholesaleMin: Number(data.wholesaleMin || 0),
        wholesalePrice: Number(data.wholesalePrice || 0)
      });
      state.categories.push(category);
      logOperation("alta_tipo", "categories", category.id, `Creo tipo ${name}`);
    }
    saveState();
  });
}

function deleteProduct(productId) {
  if (!can("admin", "supervisor")) return toast("Solo administracion puede eliminar productos");
  const product = state.products.find(item => item.id === productId);
  if (!product.active) {
    product.active = true;
    logOperation("restaurar_producto", "products", product.id, `Restauro ${escapeHtml(product.name)}`);
    saveState("Producto restaurado");
    return;
  }
  showModal(`
    <h2>Eliminar producto</h2>
    <p>Se quitara <strong>${escapeHtml(product.name)}</strong> del inventario y del punto de venta.</p>
    <p class="muted">Su historial se conservara para no alterar ventas, costos ni reportes anteriores.</p>
    <div class="actions">
      <button class="danger" id="confirm-delete-product">Eliminar</button>
      <button class="ghost" data-close-modal>Cancelar</button>
    </div>
  `);
  document.querySelector("#confirm-delete-product").addEventListener("click", () => {
    product.active = false;
    logOperation("eliminar_producto", "products", product.id, `Elimino ${escapeHtml(product.name)} del catalogo`);
    saveState("Producto eliminado del catalogo");
  });
}

function renderExpenses(root) {
  const cash = openCash();
  const expenses = visibleExpenses();
  root.innerHTML = `
    <div class="grid cols-2">
      <div class="panel">
        <h2>Registrar gasto de caja</h2>
        ${canAccess("treasury")?'<div class="actions"><button class="ghost" id="external-expense">Gasto de sucursal, banco o resguardo</button><button class="ghost" id="withdraw">Retiro</button></div>':""}
        <form id="expense-form" class="stack">
          <label>Descripcion <textarea name="description" required placeholder="Ej. Retiro para proveedor"></textarea></label>
          <label>Monto <input name="amount" type="number" min="0.01" step="0.01" required></label>
          <button class="primary" ${cash ? "" : "disabled"}>Registrar gasto</button>
          ${cash ? "" : `<p class="hint">Debes abrir caja antes de registrar gastos.</p>`}
        </form>
      </div>
      <div class="panel">
        <h2>${can("admin", "supervisor") ? "Gastos recientes" : "Mis gastos de caja"}</h2>
        <div id="expense-list">${expenseTable(expenses.slice(0,15))}</div>
      </div>
    </div>
  `;
  root.querySelector("#external-expense")?.addEventListener("click",()=>financeForm("expense",{source:"bank"}));
  root.querySelector("#withdraw")?.addEventListener("click",()=>financeForm("withdraw"));
  document.querySelector("#expense-form").addEventListener("submit", event => {
    event.preventDefault();
    if (!openCash()) return toast("No hay caja abierta");
    const data = Object.fromEntries(new FormData(event.target));
    const submit=code=>perform({kind:"expense",cashId:cash.id,amount:Number(data.amount),description:data.description,code},"Gasto registrado");
    if (currentUser().role==="vendedor") authorize("expense",submit);
    else submit();
  });
}
function renderSales(root) {
  root.innerHTML = `
    <div class="panel">
      <div class="split"><h2>Ventas</h2>${can("admin") ? `<button class="primary compact" id="new-historical-sale">Agregar venta pasada</button>` : ""}</div>
      <details class="disclosure" open>
        <summary>Buscar y filtrar ventas</summary>
        <div class="toolbar">
          <label>Fecha <input type="date" id="sales-date" ${currentUser().role==="vendedor"?"disabled":""} value="${today()}"></label>
          <label>Busqueda <input id="sales-search" placeholder="Folio, vendedor o producto"></label>
        </div>
      </details>
      <div id="sales-table"></div>
    </div>
  `;
  document.querySelector("#sales-date").addEventListener("change", drawSales);
  document.querySelector("#sales-search").addEventListener("input", drawSales);
  document.querySelector("#new-historical-sale")?.addEventListener("click", historicalSaleModal);
  drawSales();
}

function historicalSaleModal() {
  if (!can("admin")) return toast("Solo el administrador puede registrar ventas pasadas");
  const availableProducts = state.products.filter(product => product.active);
  if (!availableProducts.length) return toast("Primero registra al menos un producto");
  let lines = [{ productId: availableProducts[0].id, qty: 1, price: availableProducts[0].price || 0, cost: availableProducts[0].cost || 0 }];
  const renderLines = () => {
    document.querySelector("#historical-lines").innerHTML = lines.map((line, index) => `
      <div class="historical-line" data-historical-line="${index}">
        <label>Producto <select data-historical-product="${index}">${availableProducts.map(product => `<option value="${product.id}" ${product.id === line.productId ? "selected" : ""}>${escapeHtml(product.name)} (${unitLabel(product)})</option>`).join("")}</select></label>
        <label>Cantidad <input data-historical-qty="${index}" type="number" min="0.001" step="0.001" value="${line.qty}"></label>
        <label>Precio vendido <input data-historical-price="${index}" type="number" min="0" step="0.01" value="${line.price}"></label>
        <label>Costo en esa fecha <input data-historical-cost="${index}" type="number" min="0" step="0.01" value="${line.cost}"></label>
        <button type="button" class="tiny danger" data-remove-historical="${index}" ${lines.length === 1 ? "disabled" : ""}>Quitar</button>
      </div>`).join("");
    document.querySelectorAll("[data-historical-product]").forEach(input => input.addEventListener("change", event => {
      const index = Number(event.target.dataset.historicalProduct);
      const product = state.products.find(item => item.id === event.target.value);
      lines[index] = { ...lines[index], productId: product.id, price: product.price || 0, cost: product.cost || 0 };
      renderLines();
    }));
    [["qty", "data-historical-qty"], ["price", "data-historical-price"], ["cost", "data-historical-cost"]].forEach(([field, attribute]) => {
      document.querySelectorAll(`[${attribute}]`).forEach(input => input.addEventListener("input", event => { lines[Number(event.target.getAttribute(attribute))][field] = Number(event.target.value || 0); }));
    });
    document.querySelectorAll("[data-remove-historical]").forEach(button => button.addEventListener("click", () => { lines.splice(Number(button.dataset.removeHistorical), 1); renderLines(); }));
  };
  showModal(`
    <h2>Registrar venta pasada</h2>
    <p class="hint">No modifica una caja abierta. Descuenta inventario y conserva el precio y costo indicados para calcular la ganancia histórica.</p>
    <form id="historical-sale-form" class="stack">
      <div class="grid cols-2">
        <label>Fecha real <input name="date" type="date" max="${today()}" required value="${today()}"></label>
        <label>Hora aproximada <input name="time" type="time" required value="${new Date().toTimeString().slice(0, 5)}"></label>
        <label>Forma de pago <select name="paymentMethod"><option value="efectivo">Efectivo</option><option value="tarjeta">Tarjeta</option><option value="transferencia">Transferencia</option><option value="mixto">Mixto</option></select></label>
        <label>Folio o nota <input name="ticketFolio" placeholder="Opcional"></label>
      </div>
      <div id="historical-lines" class="stack"></div>
      <button type="button" class="ghost" id="add-historical-line">+ Agregar producto</button>
      <details class="disclosure"><summary>Nota interna opcional</summary><label>Motivo o fuente <textarea name="note" placeholder="Ej. Venta capturada desde libreta del 8 de julio"></textarea></label></details>
      <div class="actions"><button class="primary">Guardar venta pasada</button><button type="button" class="ghost" data-close-modal>Cancelar</button></div>
    </form>
  `);
  renderLines();
  document.querySelector("#add-historical-line").addEventListener("click", () => { const product = availableProducts[0]; lines.push({ productId: product.id, qty: 1, price: product.price || 0, cost: product.cost || 0 }); renderLines(); });
  document.querySelector("#historical-sale-form").addEventListener("submit", event => {
    event.preventDefault();
    const data = Object.fromEntries(new FormData(event.target));
    const prepared = lines.map(line => ({ ...line, qty: Number(line.qty), price: Number(line.price), cost: Number(line.cost) }));
    if (prepared.some(line => line.qty <= 0 || line.price < 0 || line.cost < 0)) return toast("Revisa cantidades, precios y costos");
    const neededByProduct = prepared.reduce((totals, line) => ({ ...totals, [line.productId]: (totals[line.productId] || 0) + line.qty }), {});
    const insufficient = Object.entries(neededByProduct).find(([productId, qty]) => state.products.find(product => product.id === productId).units < qty);
    if (insufficient) return toast("No hay inventario suficiente para registrar esta venta; primero corrige existencias");
    const total=prepared.reduce((sum,line)=>sum+line.price*line.qty,0);
    perform({kind:"history",lines:prepared,total,paid:total,method:data.paymentMethod,folio:data.ticketFolio,date:data.date,time:data.time,note:data.note},"Venta pasada registrada");
  });
}

function drawSales() {
  const date = document.querySelector("#sales-date").value;
  const search = document.querySelector("#sales-search").value.toLowerCase();
  const sales = visibleSales().filter(sale => sale.date === date).filter(sale => {
    const text = `${sale.id} ${sale.ticketFolio || ""} ${escapeHtml(userName(sale.userId))} ${sale.items.map(item => item.name).join(" ")}`.toLowerCase();
    return text.includes(search);
  });
  document.querySelector("#sales-table").innerHTML = salesTable(sales, true);
  bindSales();
}
function personalSales(rows) {
  if (!rows.length) return `<p class="empty">Sin ventas para mostrar.</p>`;
  return `<div class="personal-sales">${rows.map(s=>{
    const canReturn=s.status!=="cancelada" && s.items.some(i=>i.qty>(i.returnedQty||0));
    return `<article class="sale-entry"><div class="split">
      <b>Nota ${escapeHtml(s.ticketFolio || s.id)}</b><strong>${money.format(s.total)}</strong></div>
      <div class="muted">${escapeHtml(s.time)} · ${escapeHtml(paymentLabel(s))} · ${escapeHtml(s.status)}</div>
      <div class="actions"><button class="ghost" data-view-sale="${s.id}">Ver detalle</button>
      ${canReturn?`<button class="primary" data-return-sale="${s.id}">Devolución</button>`:""}</div>
      </article>`;
  }).join("")}</div>`;
}
function salesTable(sales, actions) {
  if (currentUser().role==="vendedor") return personalSales(sales);
  if (!sales.length) return `<p class="empty">No hay ventas para mostrar.</p>`;
  return `<div class="table-wrap"><table><thead><tr><th>Venta</th><th>Nota</th><th>Fecha</th><th>Hora</th><th>Vendedor</th><th>Total</th><th>Estado</th>${actions ? "<th>Acciones</th>" : ""}</tr></thead>
    <tbody>${sales.map(sale => `<tr>
      <td>${sale.id.slice(0, 12)}${sale.historical ? `<br><span class="badge warn">Histórica</span>` : ""}</td><td>${escapeHtml(sale.ticketFolio || "-")}</td><td>${sale.date}</td><td>${sale.time}</td><td>${escapeHtml(userName(sale.userId))}</td><td>${money.format(sale.total)}<br><small class="muted">${paymentLabel(sale)}</small></td><td><span class="badge ${sale.status === "cancelada" ? "danger" : sale.status === "parcialmente devuelta" ? "warn" : "ok"}">${sale.status}</span></td>
      ${actions ? `<td><div class="actions"><button class="tiny" data-view-sale="${sale.id}">Ver</button><button class="tiny warning" data-return-sale="${sale.id}" ${sale.status === "cancelada" ? "disabled" : ""}>Devolución</button>${can("admin", "supervisor") ? `<button class="tiny danger" data-cancel-sale="${sale.id}" ${sale.status === "cancelada" ? "disabled" : ""}>Cancelar</button>` : ""}</div></td>` : ""}
    </tr>`).join("")}</tbody></table></div>`;
}

function saleDetailModal(saleId) {
  const sale=visibleSales().find(s=>s.id===saleId);
  if (!sale) return toast("Venta no disponible.");
  const sellerView = currentUser().role === "vendedor";
  showModal(`
    <h2>Detalle de venta</h2>
    <p>Folio: ${sale.id}</p>
    <p>Nota/ticket: ${escapeHtml(sale.ticketFolio || "-")} | Vendedor: ${escapeHtml(userName(sale.userId))} | Fecha: ${sale.date} ${sale.time} | Pago: ${paymentLabel(sale)}</p>
    <div class="table-wrap"><table><thead><tr><th>Producto</th><th>Forma de venta</th><th>Cant.</th><th>Salio del inventario</th>${sellerView ? "" : "<th>Lo que costo</th>"}<th>Precio</th><th>Total</th>${sellerView ? "" : "<th>Ganancia</th>"}</tr></thead>
    <tbody>${sale.items.map(item => `<tr><td>${escapeHtml(item.name)}</td><td>${item.optionName || "Por pieza"}</td><td>${item.qty - (item.returnedQty || 0)}</td><td>${itemStockQty(item) - (item.returnedStockQty || 0)}</td>${sellerView ? "" : `<td>${money.format(itemNetCost(item))}</td>`}<td>${money.format(item.price)}</td><td>${money.format(itemNetSold(item))}</td>${sellerView ? "" : `<td>${money.format(itemNetProfit(item))}</td>`}</tr>`).join("")}</tbody></table></div>
    <button class="ghost" data-close-modal>Cerrar</button>
  `);
}

function renderCash(root) {
  const cash = openCash();
  root.innerHTML = `
    <div class="grid cols-2">
      <div class="panel">
        <h2>${cash ? "Caja abierta" : "Abrir caja"}</h2>
        ${cash ? cashSummary(cash) : `<form id="open-cash-form" class="stack"><label>Monto inicial <input name="amount" type="number" min="0" step="0.01" required></label><button class="primary">Abrir caja</button></form>`}
      </div>
      <div class="panel">
        <h2>Historial de cajas</h2>
        ${cashTable(state.cashRegisters.filter(c => can("admin", "supervisor") || c.userId === session.userId && (c.dateOpen===today() || c.dateClose===today() || c.status==="abierta")).slice(0, 12))}
      </div>
    </div>
  `;
  document.querySelector("#open-cash-form")?.addEventListener("submit", handleOpenCash);
  document.querySelector("#close-cash")?.addEventListener("click", closeCash);
}

function cashSummary(cash) {
  const sales = state.sales.filter(sale => sale.cashId === cash.id && sale.status !== "cancelada");
  const {sold,spent,efectivo:cashSold,tarjeta:cardSold,transferencia:transferSold}=registerTotals(cash);
  const ticketSold=cardSold+transferSold;
  const expected = cash.initialAmount + cashSold - spent;
  const expectedWithTickets = expected + ticketSold;
  const noteRows = sales.map(sale => `<tr><td>${escapeHtml(sale.ticketFolio || "-")}</td><td>${sale.time}</td><td>${paymentLabel(sale)}</td><td>${money.format(sale.total)}</td></tr>`).join("");
  return `
    <div class="grid cols-3">
      ${metric("Monto inicial", money.format(cash.initialAmount))}
      ${metric("Ventas totales", money.format(sold))}
      ${metric("Efectivo", money.format(cashSold))}
      ${metric("Tarjeta", money.format(cardSold))}
      ${metric("Transferencia", money.format(transferSold))}
      ${metric("Tarjeta/transferencia", money.format(ticketSold))}
      ${metric("Gastos", money.format(spent))}
      ${metric("Efectivo libre", money.format(cashSold-spent))}
      ${metric("Esperado en caja", money.format(expected))}
      ${metric("Cuadre completo", money.format(expectedWithTickets))}
    </div>
    <div class="panel">
      <h3>Notas registradas en esta caja</h3>
      ${sales.length ? `<div class="table-wrap"><table><thead><tr><th>Nota</th><th>Hora</th><th>Pago</th><th>Total</th></tr></thead><tbody>${noteRows}</tbody></table></div>` : `<p class="empty">No hay notas registradas.</p>`}
    </div>
    <button class="primary" id="close-cash">Cerrar caja / corte</button>
  `;
}
function renderReports(root) {
  root.innerHTML = `
    <div class="panel">
      <div class="toolbar">
        <label>Desde <input type="date" id="report-start" value="${today()}"></label>
        <label>Hasta <input type="date" id="report-end" value="${today()}"></label>
      </div>
      ${reportTools()}
      <div id="report-content"></div>
    </div>
  `;
  root.querySelector("#preset").onchange=e=>reportDates(e.target.value);
  for(const el of root.querySelectorAll("#by-user,#by-cash,#by-pay"))el.onchange=drawReports;
  for(const el of root.querySelectorAll("input[type=date]"))el.onchange=()=>root.querySelector("#preset").value="dates";
  document.querySelector("#report-start").addEventListener("change", drawReports);
  document.querySelector("#report-end").addEventListener("change", drawReports);
  drawReports();
}

function drawReports() {
  const start = document.querySelector("#report-start").value;
  const end = document.querySelector("#report-end").value;
  const filter={from:start,to:end,user:document.querySelector("#by-user").value,cashId:document.querySelector("#by-cash").value};
  const f=fin.summarize(state,filter);
  const sales=f.sales;
  const match=e=>(!start||e.date>=start)&&(!end||e.date<=end)&&(!filter.user||filter.user===e.userId)&&(!filter.cashId||filter.cashId===e.cashId);
  const expenses=[...state.expenses.filter(match),...state.ledger.filter(e=>e.spent&&match(e)).map(e=>({...e,description:e.reason,amount:e.spent/100}))];
  const rows = sales.flatMap(sale => sale.items.map(item => ({ type: `producto/${sale.paymentMethod || "efectivo"}`, date: sale.date, time: sale.time, name: `${escapeHtml(item.name)} (${item.optionName || "Unidad"}) - Nota ${sale.ticketFolio || "-"}`, qty: item.qty - (item.returnedQty || 0), cost: itemNetCost(item), sold: itemNetSold(item), profit: itemNetProfit(item) })));
  expenses.forEach(expense => rows.push({ type: "gasto", date: expense.date, time: expense.time, name: expense.description, qty: 1, cost: 0, sold: -expense.amount, profit: -expense.amount }));
  const sellerTotals = sales.reduce((map, sale) => {
    const current = map.get(sale.userId) || { userId: sale.userId, sales: 0, total: 0 };
    current.sales += 1;
    current.total += sale.total;
    map.set(sale.userId, current);
    return map;
  }, new Map());
  const totals = rows.reduce((acc, row) => {
    acc.cost += row.cost;
    acc.sold += row.sold;
    acc.profit += row.profit;
    return acc;
  }, { cost: 0, sold: 0, profit: 0 });
  document.querySelector("#report-content").innerHTML = `
    <div class="grid cols-3">
      ${metric("Lo que costo", money.format(totals.cost))}
      ${metric("Ventas antes de gastos", mx(f.sum.gross))}
      ${metric("Ganancia neta", money.format(totals.profit-f.sum.fee/100))}
    </div>
    ${dailyReport(f)}
    <div class="grid cols-2">
      <div class="panel">
        <h2>Productos mas vendidos</h2>
        ${topSoldProducts(sales, 10).length ? topProductsTable(topSoldProducts(sales, 10)) : `<p class="empty">Sin ventas en el periodo.</p>`}
      </div>
      <div class="panel">
        <h2>Ventas por usuario</h2>
        ${sellerTotals.size ? `<div class="table-wrap"><table><thead><tr><th>Usuario</th><th>Ventas</th><th>Total</th></tr></thead><tbody>${[...sellerTotals.values()].map(row => `<tr><td>${escapeHtml(userName(row.userId))}</td><td>${row.sales}</td><td>${money.format(row.total)}</td></tr>`).join("")}</tbody></table></div>` : `<p class="empty">Sin ventas por usuario.</p>`}
      </div>
    </div>
    ${rows.length ? `<div class="table-wrap"><table><thead><tr><th>Tipo</th><th>Nombre</th><th>Fecha</th><th>Hora</th><th>Cantidad</th><th>Lo que costo</th><th>Venta o gasto</th><th>Ganancia</th></tr></thead><tbody>${rows.map(row => `<tr><td>${row.type}</td><td>${escapeHtml(row.name)}</td><td>${row.date}</td><td>${row.time}</td><td>${row.qty}</td><td>${money.format(row.cost)}</td><td>${money.format(row.sold)}</td><td>${money.format(row.profit)}</td></tr>`).join("")}</tbody></table></div>` : `<p class="empty">Sin movimientos para este periodo.</p>`}
  `;
}

function announcementsHtml() {
  const active = (state.announcements || []).filter(item => item.active).slice(0, 4);
  if (!active.length) return `<p class="empty">No hay novedades o promociones activas.</p>`;
  return `<div class="grid">${active.map(item => `
    <div class="panel">
      <div class="split"><span class="badge">${escapeHtml(item.type)}</span><span class="muted">${escapeHtml(item.date)}</span></div>
      <h3>${escapeHtml(item.title)}</h3>
      <p class="muted">${escapeHtml(item.text)}</p>
    </div>
  `).join("")}</div>`;
}

function renderSite(root) {
  root.innerHTML = `
    <div class="grid cols-2">
      <div class="panel">
        <h2>Identidad visual y textos</h2>
        <form id="site-form" class="grid cols-2">
          <label>Nombre del sitio <input name="siteName" required value="${escapeHtml(siteSettings().siteName)}"></label>
          <label>Logo textual <input name="logoText" maxlength="4" required value="${escapeHtml(siteSettings().logoText)}"></label>
          <label>Nombre de la institucion <input name="institutionName" required value="${escapeHtml(siteSettings().institutionName)}"></label>
          <label>Lema / subtitulo <input name="tagline" required value="${escapeHtml(siteSettings().tagline)}"></label>
          <label>Titulo de bienvenida <input name="welcomeTitle" required value="${escapeHtml(siteSettings().welcomeTitle)}"></label>
          <label>Color principal <input name="primaryColor" type="color" value="${escapeHtml(siteSettings().primaryColor)}"></label>
          <label>Color de acento <input name="accentColor" type="color" value="${escapeHtml(siteSettings().accentColor)}"></label>
          <label class="wide">Texto de bienvenida <textarea name="welcomeText" required>${escapeHtml(siteSettings().welcomeText)}</textarea></label>
          <label>Titulo de informacion <input name="infoTitle" required value="${escapeHtml(siteSettings().infoTitle)}"></label>
          <label class="wide">Informacion general <textarea name="infoText" required>${escapeHtml(siteSettings().infoText)}</textarea></label>
          <div class="actions"><button class="primary">Guardar personalizacion</button></div>
        </form>
      </div>
      <div class="panel">
        <div class="split"><h2>Novedades y promociones</h2><button class="primary tiny" id="new-announcement">Nueva</button></div>
        ${announcementTable()}
      </div>
    </div>
  `;
  document.querySelector("#site-form").addEventListener("submit", event => {
    event.preventDefault();
    const data = Object.fromEntries(new FormData(event.target));
    state.settings = { ...siteSettings(), ...data };
    logOperation("personalizacion", "settings", "site", "Actualizo identidad visual y textos del sitio");
    saveState("Sitio actualizado");
  });
  document.querySelector("#new-announcement").addEventListener("click", () => announcementModal());
  document.querySelectorAll("[data-edit-announcement]").forEach(button => button.addEventListener("click", () => announcementModal(button.dataset.editAnnouncement)));
  document.querySelectorAll("[data-toggle-announcement]").forEach(button => button.addEventListener("click", () => toggleAnnouncement(button.dataset.toggleAnnouncement)));
}

function announcementTable() {
  if (!state.announcements?.length) return `<p class="empty">No hay novedades registradas.</p>`;
  return `<div class="table-wrap"><table><thead><tr><th>Tipo</th><th>Titulo</th><th>Fecha</th><th>Estado</th><th>Acciones</th></tr></thead><tbody>${state.announcements.map(item => `
    <tr>
      <td>${escapeHtml(item.type)}</td>
      <td>${escapeHtml(item.title)}</td>
      <td>${escapeHtml(item.date)}</td>
      <td><span class="badge ${item.active ? "ok" : "danger"}">${item.active ? "Activa" : "Oculta"}</span></td>
      <td><div class="actions"><button class="tiny" data-edit-announcement="${item.id}">Editar</button><button class="tiny warning" data-toggle-announcement="${item.id}">${item.active ? "Ocultar" : "Mostrar"}</button></div></td>
    </tr>`).join("")}</tbody></table></div>`;
}

function announcementModal(id) {
  const item = state.announcements.find(announcement => announcement.id === id) || {};
  showModal(`
    <h2>${id ? "Editar novedad" : "Nueva novedad o promocion"}</h2>
    <form id="announcement-form" class="stack">
      <label>Tipo <select name="type"><option value="Novedad" ${item.type === "Novedad" ? "selected" : ""}>Novedad</option><option value="Promocion" ${item.type === "Promocion" ? "selected" : ""}>Promocion</option><option value="Aviso" ${item.type === "Aviso" ? "selected" : ""}>Aviso</option></select></label>
      <label>Titulo <input name="title" required value="${escapeHtml(item.title || "")}"></label>
      <label>Texto <textarea name="text" required>${escapeHtml(item.text || "")}</textarea></label>
      <label>Fecha <input name="date" type="date" required value="${item.date || today()}"></label>
      <div class="actions"><button class="primary">Guardar</button><button type="button" class="ghost" data-close-modal>Cancelar</button></div>
    </form>
  `);
  document.querySelector("#announcement-form").addEventListener("submit", event => {
    event.preventDefault();
    const data = Object.fromEntries(new FormData(event.target));
    if (id) {
      Object.assign(item, data);
      logOperation("editar_novedad", "announcements", id, `Edito ${data.title}`);
    } else {
      const created = { id: uid("ann"), ...data, active: true };
      state.announcements.unshift(created);
      logOperation("alta_novedad", "announcements", created.id, `Creo ${created.title}`);
    }
    saveState();
  });
}

function toggleAnnouncement(id) {
  const item = state.announcements.find(announcement => announcement.id === id);
  item.active = !item.active;
  logOperation("estado_novedad", "announcements", id, `${item.active ? "Mostro" : "Oculto"} ${item.title}`);
  saveState();
}

function renderUsers(root) {
  const canCreate = isMaster() || currentUser().role === "admin";
  root.innerHTML = `
    <div class="panel">
      <div class="split"><h2>Usuarios y accesos</h2><button class="primary" id="new-user" ${canCreate ? "" : "disabled"}>Nuevo usuario</button></div>
      <p class="muted">Activa o quita accesos por usuario. Solo el Dueno/Master puede modificar administradores; nadie puede desactivar o cambiar al Master.</p>
      ${userTable()}
    </div>
  `;
  document.querySelector("#new-user").addEventListener("click", () => userModal());
  document.querySelectorAll("[data-edit-user]").forEach(button => button.addEventListener("click", () => userModal(button.dataset.editUser)));
  document.querySelectorAll("[data-toggle-user]").forEach(button => button.addEventListener("click", () => toggleUser(button.dataset.toggleUser)));
}

function userTable() {
  return `<div class="table-wrap"><table><thead><tr><th>Nombre</th><th>Usuario</th><th>Correo Auth</th><th>Tipo de usuario</th><th>Accesos</th><th>Estado</th><th>Acciones</th></tr></thead><tbody>${state.users.map(user => {
    const accessCount = VIEW_ACCESS.filter(item => canAccess(item.id, user)).length;
    const editable = canEditUser(user);
    const canToggle = editable && user.id !== session.userId && !isMaster(user);
    return `<tr>
      <td>${escapeHtml(user.name)}</td>
      <td>${escapeHtml(user.username)}</td>
      <td>${escapeHtml(user.authEmail || authEmailForUsername(user.username))}</td>
      <td>${roleLabel(user.role)}</td>
      <td>${isMaster(user) ? "Todos" : `${accessCount} de ${VIEW_ACCESS.length}`}</td>
      <td><span class="badge ${user.active ? "ok" : "danger"}">${user.active ? "Activo" : "Inactivo"}</span></td>
      <td><div class="actions">
        <button class="tiny" data-edit-user="${user.id}" ${editable ? "" : "disabled"}>Editar</button>
        <button class="tiny danger" data-toggle-user="${user.id}" ${canToggle ? "" : "disabled"}>${user.active ? "Desactivar" : "Activar"}</button>
      </div></td>
    </tr>`;
  }).join("")}</tbody></table></div>`;
}

function userModal(userId) {
  const existing = state.users.find(item => item.id === userId);
  if (!userId && !isMaster() && currentUser().role !== "admin") return toast("Solo administracion puede crear usuarios");
  if (userId && !canEditUser(existing)) return toast("No tienes permiso para modificar ese usuario");
  const user = existing || { role: "vendedor", access: defaultAccessForRole("vendedor") };
  const actorIsMaster = isMaster();
  const targetIsMaster = isMaster(user);
  const selectedAccess = { ...defaultAccessForRole(user.role), ...(user.access || {}) };
  const authFields = `<label>Correo de acceso Supabase <input name="authEmail" type="email" required value="${escapeHtml(user.authEmail || authEmailForUsername(user.username || ""))}"></label>`;
  const roleOptions = targetIsMaster
    ? `<option value="master" selected>Dueno/Master</option>`
    : `${actorIsMaster ? `<option value="admin" ${user.role === "admin" ? "selected" : ""}>Administrador</option>` : ""}<option value="supervisor" ${user.role === "supervisor" ? "selected" : ""}>Supervisor</option><option value="vendedor" ${user.role === "vendedor" ? "selected" : ""}>Vendedor</option>`;
  showModal(`
    <h2>${userId ? "Editar usuario" : "Nuevo usuario"}</h2>
    <form id="user-form" class="stack">
      <div class="grid cols-2">
        <label>Nombre <input name="name" required value="${escapeHtml(user.name || "")}"></label>
        <label>Usuario <input name="username" required value="${escapeHtml(user.username || "")}"></label>
        ${authFields}
        <label>Tipo de usuario <select name="role" ${targetIsMaster ? "disabled" : ""}>${roleOptions}</select></label>
      </div>
      <div class="panel compact">
        <h3>Accesos permitidos</h3>
        <div class="grid cols-2" id="user-access-list">
          ${VIEW_ACCESS.map(item => `<label><input type="checkbox" name="access" value="${item.id}" ${selectedAccess[item.id] ? "checked" : ""} ${targetIsMaster ? "disabled" : ""}> ${item.label}</label>`).join("")}
        </div>
        <p class="hint">La cuenta de Supabase debe existir. El panel del vendedor solo muestra sus propias operaciones y los apartados que tenga habilitados.</p>
      </div>
      <div class="actions"><button class="primary">Guardar</button><button type="button" class="ghost" data-close-modal>Cancelar</button></div>
    </form>
  `);
  const form = document.querySelector("#user-form");
  function syncAvailableViews(role) {
    form.querySelectorAll("[name='access']").forEach(box=>{
      const seller=role==="vendedor";
      box.disabled=targetIsMaster || box.value==="treasury"&&!actorIsMaster || seller && (!SELLER_VIEWS.includes(box.value) || box.value==="dashboard") || role==="supervisor" && ["backup","site","users"].includes(box.value);
      if (!targetIsMaster && box.disabled && box.value!=="treasury") box.checked=box.value==="dashboard";
      if(seller&&box.value==="treasury")box.checked=false;
    });
  }
  syncAvailableViews(user.role);
  form.elements.role?.addEventListener("change", event => {
    const defaults = defaultAccessForRole(event.target.value);
    form.querySelectorAll("[name='access']").forEach(input => {
      input.checked = Boolean(defaults[input.value]);
    });
    syncAvailableViews(event.target.value);
  });
  form.addEventListener("submit", async event => {
    event.preventDefault();
    const formData = new FormData(event.target);
    const data = Object.fromEntries(formData);
    const role = targetIsMaster ? "master" : data.role;
    if ((role === "admin" || role === "master") && !actorIsMaster) return toast("Solo el Master puede asignar administradores");
    if (state.users.some(item => item.username === data.username && item.id !== userId)) return toast("Ese usuario ya existe");
    const selected = formData.getAll("access");
    const access = targetIsMaster
      ? { ...DEFAULT_ACCESS.master }
      : Object.fromEntries(VIEW_ACCESS.map(item => [item.id, selected.includes(item.id)]));
    if (role !== "admin") access.users = false;
    if (role==="vendedor") for (const k in access) access[k]=k==="dashboard" || (SELLER_VIEWS.includes(k) && access[k]);
    if (userId) {
      const update = { name: data.name, username: data.username, authEmail: data.authEmail || authEmailForUsername(data.username), role, access };

      Object.assign(user, update);
      logOperation("editar_usuario", "users", user.id, `Edito usuario ${user.name}`);
    } else {
      const createdData = { id: uid("usr"), name: data.name, username: data.username, authEmail: data.authEmail || authEmailForUsername(data.username), role, access, active: true };

      const created = normalizeUser(createdData);
      state.users.push(created);
      logOperation("alta_usuario", "users", created.id, `Creo usuario ${created.name}`);
    }
    saveState();
  });
}

function toggleUser(userId) {
  const user = state.users.find(item => item.id === userId);
  if (!canEditUser(user) || isMaster(user) || user.id === session.userId) return toast("No puedes cambiar el estado de ese usuario");
  user.active = !user.active;
  logOperation("estado_usuario", "users", user.id, `${user.active ? "Activo" : "Desactivo"} usuario ${user.name}`);
  saveState();
}

function renderBackup(root) {
  root.innerHTML = `
    <div class="grid cols-2">
      <div class="panel">
        <h2>Respaldo de informacion</h2>
        <p class="muted">Descarga una copia de productos, ventas, cajas, usuarios, gastos y bitacora.</p>
        <div class="actions"><button class="primary" id="make-backup">Generar respaldo</button><button class="ghost" id="load-cloud-backups">Actualizar lista nube</button></div>
      </div>
      <div class="panel">
        <h2>Restaurar respaldo</h2>
        <label>Archivo JSON <input type="file" id="restore-file" accept="application/json"></label>
        <button class="warning" id="restore-backup">Restaurar</button>
      </div>
    </div>
    <div class="panel"><h2>Historial de respaldos</h2>${backupTable()}</div>
  `;
  document.querySelector("#make-backup").addEventListener("click", makeBackup);
  document.querySelector("#load-cloud-backups").addEventListener("click", loadCloudBackups);
  document.querySelector("#restore-backup").addEventListener("click", restoreBackup);
  document.querySelectorAll("[data-download-backup]").forEach(button => button.addEventListener("click", () => downloadBackupById(button.dataset.downloadBackup)));
}

function downloadBackup(backup) {
  const blob = new Blob([JSON.stringify(backup, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = backup.filename;
  link.click();
  URL.revokeObjectURL(url);
}

function backupTable() {
  if (!state.backups.length) return `<p class="empty">Aun no hay respaldos registrados.</p>`;
  return `<div class="table-wrap"><table><thead><tr><th>Archivo</th><th>Tipo</th><th>Fecha</th><th>Hora</th><th>Usuario</th><th>Acciones</th></tr></thead><tbody>${state.backups.map(backup => `<tr><td>${escapeHtml(backup.filename)}</td><td>${backup.kind || "manual"}</td><td>${backup.date}</td><td>${backup.time}</td><td>${escapeHtml(userName(backup.userId))}</td><td><button class="tiny" data-download-backup="${backup.id}">Descargar</button></td></tr>`).join("")}</tbody></table></div>`;
}

function expenseTable(expenses) {
  if (!expenses.length) return `<p class="empty">No hay gastos registrados.</p>`;
  return `<div class="table-wrap"><table><thead><tr><th>Descripcion</th><th>Monto</th><th>Fecha</th><th>Usuario</th></tr></thead><tbody>${expenses.map(expense => `<tr><td>${escapeHtml(expense.description)}</td><td>${money.format(expense.amount)}</td><td>${expense.date} ${expense.time}</td><td>${escapeHtml(userName(expense.userId))}</td></tr>`).join("")}</tbody></table></div>`;
}

function movementTable(movements) {
  if (!movements.length) return `<p class="empty">Sin movimientos de inventario.</p>`;
  return `<div class="table-wrap"><table><thead><tr><th>Producto</th><th>Operacion</th><th>Antes</th><th>Cambio</th><th>Despues</th><th>Usuario</th><th>Fecha</th></tr></thead><tbody>${movements.map(mov => `<tr><td>${state.products.find(p => p.id === mov.productId)?.name || "Producto"}</td><td>${escapeHtml(mov.type)}</td><td>${mov.before}</td><td>${mov.change}</td><td>${mov.after}</td><td>${escapeHtml(userName(mov.userId))}</td><td>${mov.date} ${mov.time}</td></tr>`).join("")}</tbody></table></div>`;
}

function simpleLogTable(logs) {
  return `<div class="table-wrap"><table><thead><tr><th>Operacion</th><th>Usuario</th><th>Fecha</th></tr></thead><tbody>${logs.map(log => `<tr><td>${escapeHtml(log.description)}</td><td>${escapeHtml(userName(log.userId))}</td><td>${log.date} ${log.time}</td></tr>`).join("")}</tbody></table></div>`;
}

function cashTable(cashes) {
  if (!cashes.length) return `<p class="empty">Sin cajas para mostrar.</p>`;
  return `<div class="table-wrap"><table><thead><tr><th>Usuario</th><th>Apertura</th><th>Inicio de caja</th><th>Estado</th><th>Efectivo final</th><th>Tarjeta/transf.</th></tr></thead><tbody>${cashes.map(cash => `<tr><td>${escapeHtml(userName(cash.userId))}</td><td>${cash.dateOpen} ${cash.timeOpen}</td><td>${money.format(cash.initialAmount)}</td><td><span class="badge ${cash.status === "abierta" ? "ok" : ""}">${cash.status}</span></td><td>${cash.finalAmount == null ? "-" : money.format(cash.finalAmount)}</td><td>${cash.ticketAmount == null ? "-" : money.format(cash.ticketAmount)}</td></tr>`).join("")}</tbody></table></div>`;
}

function showModal(html) {
  closeModal();
  editVersion=version;
  const modal = document.createElement("div");
  modal.className = "modal";
  modal.innerHTML = `<div class="modal-card">${html}</div>`;
  document.body.appendChild(modal);
  modal.addEventListener("click", event => {
    if (event.target.matches(".modal, [data-close-modal]")) closeModal();
  });
}

function closeModal() {
  document.querySelector(".modal")?.remove();
  editVersion=null;
  if (stale && !busy) queueMicrotask(()=>{if (!document.querySelector(".modal") && stale) refreshScreen();});
}

function toast(message) {
  document.querySelector(".toast")?.remove();
  const node = document.createElement("div");
  node.className = "toast";
  node.textContent = message;
  document.body.appendChild(node);
  setTimeout(() => node.remove(), 5200);
}
// Etiquetas de columna para las tablas que se apilan en espacios estrechos.
function labelTables(node) {
  const tables=node.matches?.("table")?[node]:node.querySelectorAll?.("table")||[];
  for (const table of tables) {
    const labels=Array.from(table.querySelectorAll("thead th"),th=>th.textContent);
    for (const tr of table.querySelectorAll("tbody tr")) Array.from(tr.cells).forEach((td,i)=>td.dataset.label=labels[i]||"");
  }
}
new MutationObserver(changes=>{
  for(const change of changes) for(const node of change.addedNodes) if(node.nodeType===1) labelTables(node);
}).observe(document.body,{childList:true,subtree:true});
boot();
window.addEventListener("beforeunload", event => {
  if (busy || session && openCash()) {
    event.preventDefault();
    event.returnValue = "Debes cerrar caja y realizar corte antes de salir.";
  }
});
