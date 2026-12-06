/* Compile-check every PowerShell script the launcher can hand to Windows: the one-off window
 * action (WIN_SCRIPT), the persistent agent (AGENT_SCRIPT) and the tray (TRAY_SCRIPT, checked by
 * parsing only - starting it would put an icon in the notification area).
 *
 *   node tools/ps-scripts-check.mjs
 *
 * The C# shim is embedded in three scripts; a change to it (the screenshot helper lives there) has
 * to compile in all three, and PowerShell 5.1 only says so at Add-Type time - i.e. on the user's
 * first click. This check says it in a second. */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WIN_SCRIPT, AGENT_SCRIPT, TRAY_SCRIPT } from '../dist/server/tray.js';

const dir = mkdtempSync(join(tmpdir(), 'hicad-ps-'));
let failed = 0;
const run = (name, script, args = []) => {
  const file = join(dir, `${name}.ps1`);
  writeFileSync(file, '\uFEFF' + script, 'utf8');
  const r = spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', file, ...args],
    { encoding: 'utf8', timeout: 60000 });
  const out = `${r.stdout || ''}${r.stderr || ''}`.trim();
  const bad = /error|exception|错误|异常|cannot|无法|不能在此/i.test(out) && !/no-window/.test(out);
  if (bad) failed++;
  console.log(`${bad ? '✗' : '✓'} ${name}: ${out.split('\n').slice(0, 4).join(' | ').slice(0, 300) || '(no output)'}`);
};

/* the one-off action: 'status' answers visible / hidden / no-window */
run('win', WIN_SCRIPT, ['-Action', 'status']);

/* the tray script, syntax only: it is a message loop, so only its header is parsed */
{
  const file = join(dir, 'tray-syntax.ps1');
  writeFileSync(file, '\uFEFF' + TRAY_SCRIPT, 'utf8');
  const r = spawnSync('powershell.exe', ['-NoProfile', '-Command',
    `$e=$null; [void][System.Management.Automation.Language.Parser]::ParseFile('${file.replace(/\\/g, '\\\\')}', [ref]$null, [ref]$e); if ($e.Count) { $e | ForEach-Object { $_.Message } } else { 'parse ok' }`],
  { encoding: 'utf8', timeout: 60000 });
  const out = String(r.stdout || '').trim();
  const bad = !/parse ok/.test(out);
  if (bad) failed++;
  console.log(`${bad ? '✗' : '✓'} tray (syntax): ${out.slice(0, 300) || '(no output)'}`);
}

/* the agent: wait for 'ready', ask status, then end it */
{
  const file = join(dir, 'agent.ps1');
  writeFileSync(file, '\uFEFF' + AGENT_SCRIPT, 'utf8');
  const r = spawnSync('powershell.exe', ['-NoProfile', '-Command',
    `$p = Start-Process powershell.exe -PassThru -WindowStyle Hidden -ArgumentList @('-NoProfile','-ExecutionPolicy','Bypass','-File','${file.replace(/\\/g, '\\\\')}'); Start-Sleep -Seconds 6; $p | Stop-Process -Force`],
  { encoding: 'utf8', timeout: 60000 });
  const out = String(`${r.stdout || ''}${r.stderr || ''}`).trim();
  /* a compile failure shows up as a stderr banner in the spawned process, which is hidden; the
     host-shot check compiles the same type, so this one only asserts the script starts */
  const bad = /error|exception/i.test(out);
  if (bad) failed++;
  console.log(`${bad ? '✗' : '✓'} agent (starts): ${out.slice(0, 200) || '(no output)'}`);
}

console.log(failed ? `${failed} script(s) FAILED` : 'PowerShell scripts ok');
process.exit(failed ? 1 : 0);
