const key="ch7-test-only-v20";
const backupKey=key+"-backups";
const read=()=>JSON.parse(localStorage.getItem(key)||"null")||fixture();
const backups=()=>JSON.parse(localStorage.getItem(backupKey)||"[]");
const broadcast=typeof BroadcastChannel!=="undefined"?new BroadcastChannel(key):null;
const db={
  read,
  async backups(id) {return id?byId(backups(),id):backups();},
  async commit(rev,doc,control,changes) {
    if (read().rev!==rev) return false;
    const b=changes.backup;
    if (b) localStorage.setItem(backupKey,JSON.stringify([{id:b.id,created_at:new Date().toISOString(),filename:b.filename,created_by:b.userId,backup_type:b.kind,state:b.data},...backups()].slice(0,30)));
    localStorage.setItem(key,JSON.stringify({doc,control,rev:rev+1}));
    broadcast?.postMessage(rev+1);
    return true;
  }
};
window.CH7_DEMO={
  run(id,cmd) {
    const action=()=>execute(db,{id,email:id+"@example.invalid"},cmd);
    return navigator.locks?navigator.locks.request(key,action):action();
  },
  on(f) {if(broadcast) broadcast.onmessage=f;},
  off() {if(broadcast) broadcast.onmessage=null;},
  login(form) {
    form.innerHTML=`<label>Perfil de prueba<select name="username">
      <option value="admin">Administración</option><option value="master">Master</option><option value="supervisor">Supervisión</option>
      <option value="vendedor">Andrea · Vendedora</option><option value="vendedor2">Bruno · Vendedor</option>
    </select></label><button class="primary">Entrar a la prueba</button>
    <button type="button" class="ghost" id="reset">Reiniciar datos ficticios</button>
    <p class="hint">Sin conexión a la tienda. No introduzcas datos ni claves reales.</p>`;
    form.querySelector("#reset").onclick=()=>{
      if (!confirm("Se borrarán solo los datos de demostración de este navegador. Cierra primero las otras pestañas de prueba.")) return;
      localStorage.removeItem(key);localStorage.removeItem(backupKey);
      location.reload();
    };
  }
};
