const fs=require("node:fs");
const path=require("node:path");
const web=path.resolve(__dirname,"..")+path.sep;
const read=p=>fs.readFileSync(p,"utf8").replace(/\r\n/g,"\n");
const core=read(web+"supabase/functions/pos-v20/finance.js")+"\n"+read(web+"supabase/functions/pos-v20/core.mjs").replace('import "./finance.js";','').replace("export {execute, PosError};","");
const fixture=read(web+"tests/fixture.mjs").split("export function fixture")[1];
if (!fixture || core.includes("export ")) throw Error("Revisar el formato de las reglas de la demostración.");
const demo="function fixture"+fixture.trimEnd()+"\n"+read(web+"tests/local.js");
const img=fs.readFileSync(web+"logo-cliente-original.png").toString("base64");
const html=read(web+"index.html")
.replace(/  <link rel="manifest"[\s\S]*?<\/head>/,()=>"<style>"+read(web+"styles.css")+"</style></head>")
.replace(/  <script>[\s\S]*?<\/body>/,()=>"<script>\n(()=>{\n"+core+"\n"+demo+"\n})();\n</script><script>\n"+read(web+"treasury.js")+"\n"+read(web+"app.js")+"\n</script></body>")
.replaceAll("logo-cliente-original.png","data:image/png;base64,"+img)
.replace("<title>7 Chakras</title>","<title>7 Chakras · Prueba local</title>");
if(html.includes("https://")||html.includes("cloud-config.js")||html.includes("serviceWorker.register"))throw Error("Revisar aislamiento");
fs.writeFileSync(web+"Prueba-7-Chakras.html",html);
console.log("Demostración generada en Prueba-7-Chakras.html");
