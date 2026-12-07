const Module = require('node:module');
const path = require('node:path');

if (process.env.STUDIO_ROLLUP_WASM === '1') {
  const web = Module.createRequire(path.resolve(__dirname,'../../workbench/web/package.json'));
  let binding;
  try { binding = web.resolve('@rollup/wasm-node/dist/native.js'); } catch {}
  if (binding) {
    const load = Module._load;
    Module._load = function (request, parent, isMain) {
      if (parent && /[\\/]rollup[\\/]dist[\\/]/.test(parent.filename) &&
          (request.startsWith('@rollup/rollup-') || /(?:^|\/)rollup\.[^/]+\.node$/.test(request))) {
        return load.call(this, binding, parent, isMain);
      }
      return load.call(this, request, parent, isMain);
    };
  }
}

