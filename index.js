const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const Module = require('module');
const dir = __dirname;
const b64 = (
  fs.readFileSync(path.join(dir, 'index.payload.a'), 'utf8') +
  fs.readFileSync(path.join(dir, 'index.payload.b'), 'utf8')
).replace(/\s+/g, '');
const code = zlib.inflateSync(Buffer.from(b64, 'base64')).toString('utf8');
const filename = path.join(dir, 'index.runtime.js');
const mod = new Module(filename, module);
mod.filename = filename;
mod.paths = Module._nodeModulePaths(dir);
mod._compile(code, filename);
