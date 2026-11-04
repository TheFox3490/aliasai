const { spawn } = require('node:child_process');
const path = require('node:path');

const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
const child = spawn(require('electron'), [path.join(__dirname, '../tests/electron-synthesis-smoke.cjs')], {
  env, stdio: 'inherit', windowsHide: true,
});
const timeout = setTimeout(() => { child.kill(); process.exitCode = 1; }, 180000);
child.once('exit', code => { clearTimeout(timeout); process.exitCode = code ?? 1; });
child.once('error', error => { clearTimeout(timeout); console.error(error); process.exitCode = 1; });
