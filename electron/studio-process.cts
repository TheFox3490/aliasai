import { spawn } from 'node:child_process';
import path from 'node:path';

export function runStudioPython(root: string, envName: string, args: string[], input: unknown, signal: AbortSignal): Promise<unknown> {
  signal.throwIfAborted();
  const executable = path.join(root, 'ml', envName, '.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
  return new Promise((resolve, reject) => {
    const child = spawn(executable, args, { cwd: root, stdio: 'pipe', windowsHide: true,
      env: { ...process.env, PYTHONUTF8: '1', HF_HUB_OFFLINE: '1', HF_HUB_DISABLE_TELEMETRY: '1' } });
    let output = '', errorText = '', stopping: Promise<void> | undefined;
    const stop = () => {
      if (stopping) return;
      stopping = new Promise(resolve => {
        if (child.exitCode !== null || child.signalCode !== null) { resolve(); return; }
        if (child.pid && process.platform === 'win32') {
          const kill = spawn('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
          kill.once('error', () => { child.kill(); resolve(); });
          kill.once('close', code => { if (code !== 0) child.kill(); resolve(); });
        } else { child.kill(); resolve(); }
      });
    };
    signal.addEventListener('abort', stop, { once: true });
    child.stdout.setEncoding('utf8').on('data', chunk => { output += chunk; if (output.length > 2_000_000) stop(); });
    child.stderr.setEncoding('utf8').on('data', chunk => { errorText = (errorText + chunk).slice(-2400); });
    child.stdin.on('error', () => {});
    child.on('error', error => reject(new Error(`Не удалось запустить ${envName}: ${error.message}`)));
    child.once('close', async code => {
      signal.removeEventListener('abort', stop);
      await stopping;
      if (signal.aborted) { reject(signal.reason); return; }
      if (code !== 0) { reject(new Error(`Ошибка ${envName} (${code}). ${errorText.trim()}`)); return; }
      try { resolve(JSON.parse(output)); } catch { reject(new Error(`Некорректный результат ${envName}.`)); }
    });
    child.stdin.end(JSON.stringify(input));
  });
}
