const fs = require('fs');
const path = require('path');
const Module = require('module');

const parts = ['index.part0.js', 'index.part1.js', 'index.part2.js'];
const code = parts
  .map((name) => fs.readFileSync(path.join(__dirname, name), 'utf8'))
  .join('');

const filename = path.join(__dirname, 'index.runtime.js');
const mod = new Module(filename, module);
mod.filename = filename;
mod.paths = Module._nodeModulePaths(__dirname);
mod._compile(code, filename);
