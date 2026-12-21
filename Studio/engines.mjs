// Optional downloads only after the user selects a package.
import fs from "node:fs";
import {join,resolve} from "node:path";
import {createHash} from "node:crypto";
const cpuFiles={
 "triposr-decoder":"1604a0dc1903eee485d5a388dd2b4bcac8fad484a96010a797d7c1f40583d985",
 "triposr-encoder":"363bcb6cbe44a144ab478a17f29b01af6378e25d81cdc0e04141b69fdb684008",
 "u2net":"8d10d2f3bb75ae3b6d527c77944fc5e7dcd94b29809d47a739a7a728a912b491"
};
const files=()=>fs.readFileSync("weights.sha256","utf8").trim().split(/\r?\n/).map(l=>l.trim().split(/\s+/)).filter(([name])=>/^(birefnet|dinov3|shape_dec|shape_flow_(512|1024)|ss_dec|ss_flow|tex_dec|tex_flow_(512|1024))\.gguf$/.test(name));
const present=f=>fs.statSync(f,{throwIfNoEntry:false})?.size>0;
export function availability(){
 const cpu=present("engines/modelado/modelado-cli.exe")&&Object.keys(cpuFiles).every(k=>present("engines/tripo/"+k+"/fp32.onnx"));
 const gpu=present("engines/trellis/trellis-cli.exe")&&files().filter(([k])=>!k.includes("1024")).every(([k])=>present("engines/trellis-models/"+k));
 return {cpu,gpu};
}
async function digest(path){
 const hash=createHash("sha256");
 for await(const c of fs.createReadStream(path))hash.update(c);
 return hash.digest("hex");
}
export async function installEngine(mode,run,progress,cancelled){
 const system=join(process.env.SystemRoot,"System32");
 const exec=(exe,args)=>run(exe,args,process.cwd(),true);
 const check=()=>{if(cancelled())throw Error("İndirme durdu.")};
 async function download(url,dst,expected){
  check();
  fs.mkdirSync(resolve(dst,".."),{recursive:true});
  if(present(dst)&&await digest(dst)===expected.toLowerCase())return;
  const part=dst+".part";
  if(!present(part)||await digest(part)!==expected.toLowerCase()){
   await exec(join(system,"curl.exe"),["--fail","--silent","--show-error","--location","--proto","=https","--retry","3","--connect-timeout","30","--continue-at","-","--output",part,url]);
   check();
   if(await digest(part)!==expected.toLowerCase()){
    fs.rmSync(part,{force:true});throw Error("Dosya doğrulanamadı. Yeniden indirmeyi dene.");
   }
  }
  check();fs.renameSync(part,dst);
 }
 if(mode==="cpu"){
  const exe=resolve("engines/modelado/modelado-cli.exe");
  if(!present(exe)){
   const setup=resolve("engines/ModeladoSetup.exe");
   progress("İşlemci aracı indiriliyor",10);
   await download("https://github.com/alegauss/modelado/releases/download/v0.3.0/Modelado-Setup-0.3.0.exe",setup,"075924c84a7cbcc7ec45f5d9543754765684d94a8658532f8926bebf735342bc");
   check();progress("İşlemci aracı hazırlanıyor",26);
   await exec(setup,["/VERYSILENT","/SUPPRESSMSGBOXES","/NORESTART","/SP-","/CURRENTUSER","/DIR="+resolve("engines/modelado")]);
  }
  fs.mkdirSync("engines/tripo",{recursive:true});
  progress("İşlemci için gerekli dosyalar alınıyor",42);
  await exec(exe,["download","object","--provider","cpu","--models",resolve("engines/tripo")]);
  progress("Dosyalar kontrol ediliyor",90);
  for(const [name,expected] of Object.entries(cpuFiles)){
   check();const path="engines/tripo/"+name+"/fp32.onnx";
   if(await digest(path)!==expected){
    fs.renameSync(path,path+".unverified-"+Date.now());
    throw Error("Dosya kontrolü başarısız. Güncel paketi indir.");
   }
  }
 }else if(mode==="gpu"){
  if(!present("engines/trellis/trellis-cli.exe")){
   progress("Ekran kartı aracı indiriliyor",5);
   await download("https://github.com/pwilkin/trellis.cpp/releases/download/v0.8.1/trellis-cuda-windows-x64.zip","engines/trellis.zip","d2ea7b57174d3bff438064faf0b5fbcc55c29c31e6bba5f41030936fa366ed48");
   fs.mkdirSync("engines/trellis",{recursive:true});
   await exec(join(system,"tar.exe"),["-xf","engines/trellis.zip","-C","engines/trellis"]);
   fs.rmSync("engines/trellis.zip",{force:true});
  }
  const list=files(); let i=0;
  for(const [file,hash] of list){
   progress("Ekran kartı dosyaları · "+(++i)+" / "+list.length,10+Math.round((i-1)*88/list.length));
   await download("https://huggingface.co/ilintar/trellis2-gguf/resolve/main/"+file,"engines/trellis-models/"+file,hash);
  }
 }else throw Error("Bir seçenek belirle.");
 if(!availability()[mode])throw Error("Bazı dosyalar eksik kaldı. Tekrar dene.");
}
