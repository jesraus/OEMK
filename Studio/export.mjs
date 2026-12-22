import fs from "node:fs";
import path from "node:path";
import { homedir } from "node:os";
const { resolve, join, basename } = path;
export const test = resolve("Deneme");
const registry = resolve("projects.json");
const registered = () =>
  fs.existsSync(registry) ? JSON.parse(fs.readFileSync(registry, "utf8")) : [];
export function projects() {
  const docs = join(homedir(), "Documents");
  const games = fs.existsSync(docs)
    ? fs
        .readdirSync(docs, { withFileTypes: true })
        .filter((x) => x.isDirectory() && !x.isSymbolicLink())
        .map((x) => join(docs, x.name))
        .filter(
          (x) =>
            fs.existsSync(join(x, "vendor", "three.module.js")) &&
            fs.existsSync(join(x, "index.html")),
        )
    : [];
  return [...new Set([test, ...games, ...registered()])]
    .filter((x) => fs.existsSync(x))
    .map((root) => {
      const publicDir = fs.existsSync(join(root, "public")) ? "public" : "";
      const dir = join(root, publicDir, "assets", "models", "OEMK");
      return {
        root,
        name: root === test ? "Deneme sahnesi" : basename(root),
        dir,
        publicDir,
      };
    });
}
export function addProject(p) {
  if (!p || !fs.statSync(p).isDirectory()) throw Error("Klasör seçilmedi.");
  if (
    !["package.json", "index.html", "src", "public"].some((f) =>
      fs.existsSync(join(p, f)),
    )
  )
    throw Error("Oyun projesinin ana klasörünü seç.");
  fs.writeFileSync(
    registry,
    JSON.stringify([...new Set([...registered(), fs.realpathSync(p)])]),
  );
}
export function transfer(src, root) {
  const project = projects().find((x) => x.root === root);
  if (!project) throw Error("Kayıtlı bir proje seç.");
  const { dir, publicDir } = project;
  for (let f = dir; f !== root; f = path.dirname(f)) {
    if (
      f === path.dirname(f) ||
      (fs.existsSync(f) && fs.lstatSync(f).isSymbolicLink())
    )
      throw Error("Sembolik klasör üzerinden aktarım kapalı.");
  }
  fs.mkdirSync(dir, { recursive: true });
  let dest = join(dir, basename(src, ".glb")),
    n = 1;
  while (fs.existsSync(dest))
    dest = join(dir, basename(src, ".glb") + "-" + ++n);
  fs.mkdirSync(dest);
  const filename = basename(src);
  const bytes = fs.readFileSync(src);
  const meta = JSON.parse(
    bytes.toString("utf8", 20, 20 + bytes.readUInt32LE(12)),
  );
  const walk = meta.animations?.some((a) => a.name === "Walk");
  const firstClip = walk ? "Walk" : meta.animations?.[0]?.name || "";
  fs.copyFileSync(src, join(dest, filename), fs.constants.COPYFILE_EXCL);
  const jsDir = publicDir ? join(root, "src", "oemk") : dest;
  if (publicDir) {
    for (const p of [join(root, "src"), jsDir])
      if (fs.existsSync(p) && fs.lstatSync(p).isSymbolicLink())
        throw Error("src klasörü sembolik bağlantı.");
    fs.mkdirSync(jsDir, { recursive: true });
  }
  const url = publicDir
    ? JSON.stringify("/assets/models/OEMK/" + basename(dest) + "/" + filename)
    : "new URL('./" + filename + "',import.meta.url).href";
  const module = join(jsDir, basename(dest) + ".mjs");
  const hasBones = Boolean(meta.skins?.length);
  const usesMeshopt = Boolean(
    meta.extensionsUsed?.includes("EXT_meshopt_compression") ||
      meta.extensionsRequired?.includes("EXT_meshopt_compression"),
  );
  fs.writeFileSync(
    module,
    `import {AnimationMixer} from 'three';
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js';
${usesMeshopt ? "import {MeshoptDecoder} from 'three/addons/libs/meshopt_decoder.module.js';\n" : ""}export async function addOEMK(scene, url = ${url}) {
 const loader=new GLTFLoader();
${usesMeshopt ? " await MeshoptDecoder.ready;\n loader.setMeshoptDecoder(MeshoptDecoder);\n" : ""} const {scene:model,animations}=await loader.loadAsync(url);
 scene.add(model);
 const mixer=new AnimationMixer(model);
 let current;
 function play(name,fade=.2){
  const clip=animations.find(x=>x.name===name);
  if(!clip)return false;
  const next=mixer.clipAction(clip);
  if(current===next)return true;
  current?.fadeOut(fade);current=next;current.reset().fadeIn(fade).play();return true;
 }
 async function attachProp(propUrl,boneName='RightHand',offset={}){
  const {scene:prop}=await loader.loadAsync(propUrl);
  const alt=boneName==='Chest'?'mixamorig:Spine2':('mixamorig:'+boneName);
  const bone=model.getObjectByName(boneName)||model.getObjectByName(alt)||model;
  if(offset.position)prop.position.set(...offset.position);
  if(offset.rotation)prop.rotation.set(...offset.rotation);
  if(offset.scale!=null)typeof offset.scale==='number'?prop.scale.setScalar(offset.scale):prop.scale.set(...offset.scale);
  bone.add(prop);
  return prop;
 }
 if(animations.length)play(animations[0].name,0);
 return {model,mixer,clips:animations.map(a=>a.name),play,attachProp,update:seconds=>mixer.update(seconds)};
}
`,
    { flag: "wx" },
  );
  return {
    path: dest,
    module,
    code:
      "import { addOEMK } from './" +
      path.relative(root, module).replaceAll("\\", "/") +
      "';\n" +
      (firstClip
        ? "const actor = await addOEMK(scene);\nactor.play(" +
          JSON.stringify(firstClip) +
          ");" +
          (hasBones
            ? "\n// İsteğe bağlı: ayrılan -Props.glb eşyasını ele/sırta bağla\n// await actor.attachProp('./Esya-Props.glb', 'RightHand');"
            : "") +
          "\n// Her karede, saniye cinsinden\nactor.update(delta);"
        : "const { model } = await addOEMK(scene);\nmodel.position.set(0, 0, 0);"),
  };
}
