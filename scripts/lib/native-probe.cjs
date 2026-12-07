const fs = require('node:fs');
const path = require('node:path');
const {createRequire} = require('node:module');
const web = createRequire(path.resolve(process.argv[2],'package.json'));

function resolved(loader, name) {
  try { return loader.resolve(name); }
  catch (e) { if(e.code !== 'MODULE_NOT_FOUND') throw e; }
}

// pnpm keeps transitive packages private to their importer.
try {
  const loaded=new Set();
  for (const [chain,addon] of [
    [[], 'rollup'], [['vite'], 'rollup'],
    [[], '@tailwindcss/oxide'], [['@tailwindcss/postcss'], '@tailwindcss/oxide'], [['@tailwindcss/postcss','@tailwindcss/node'], '@tailwindcss/oxide'], [['@tailwindcss/vite'], '@tailwindcss/oxide'],
    [[], 'lightningcss'], [['@tailwindcss/postcss','@tailwindcss/node'], 'lightningcss'], [['@tailwindcss/vite','@tailwindcss/node'], 'lightningcss'],
  ]) {
    let loader=web;
    for (const pkg of chain) {
      const file=loader.resolve.paths(pkg).map(dir=>path.join(dir,pkg,'package.json')).find(f=>fs.existsSync(f));
      if(!file) { loader=null;break; }
      loader=createRequire(fs.realpathSync(file));
    }
    if(loader){
      const addonPath=resolved(loader,addon);
      if(addonPath) {loader(addonPath);loaded.add(addon);}
    }
  }
  if(process.platform==='darwin'){
    const target='darwin-'+process.arch;
    for(const [loader,pkg] of [['rollup','@rollup/rollup-'],['@tailwindcss/oxide','@tailwindcss/oxide-'],['lightningcss','lightningcss-']]){
      if(loaded.has(loader)) continue;
      const file=resolved(web,pkg+target);
      if(file) web(file);
    }
  }
} catch (e) {
  // Node's inspector includes nested causes and the array of loader errors from oxide.
  console.error(e);
  process.exitCode=1;
}

