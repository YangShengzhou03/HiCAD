/* Compile-and-call check of the Win32 shim the launcher uses for the 截图反馈 capture.
 *
 *   node tools/host-shot-check.mjs
 *
 * It writes the agent script to %TEMP%, compiles the C# type and calls Status / WorkArea / Shot.
 * On a machine with no HiCAD window it answers "no-window" (that is the pass condition here); on
 * the machine actually running HiCAD it also writes the captured PNG next to the temp script so
 * the picture can be looked at. Kept out of the browser probes: this path is PowerShell + Win32,
 * not the page. */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, existsSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AGENT_SCRIPT } from '../dist/server/tray.js';

const dir = mkdtempSync(join(tmpdir(), 'hicad-shim-'));
/* the C# type as the agent embeds it */
const type = AGENT_SCRIPT.split("@'\n")[1].split("\n'@")[0];
const png = join(dir, 'shot.png');
const script = `$ErrorActionPreference = 'Continue'
Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName System.Windows.Forms
Add-Type -TypeDefinition @'
${type}
'@ -ReferencedAssemblies ([System.Drawing.Bitmap].Assembly.Location)
try { Write-Output ("status=" + [HiCadWindow]::Status()) } catch { Write-Output ("status ERR " + $_.Exception.Message) }
try { Write-Output ("workarea=" + [HiCadWindow]::WorkArea()) } catch { Write-Output ("workarea ERR " + $_.Exception.Message) }
try { Write-Output ("taskbar=" + [HiCadWindow]::Taskbar()) } catch { Write-Output ("taskbar ERR " + $_.Exception.Message) }
try { Write-Output ("shot=" + [HiCadWindow]::Shot('${png.replace(/\\/g, '\\\\')}')) } catch { Write-Output ("shot ERR " + $_.Exception.Message) }
`;
const file = join(dir, 'shim.ps1');
writeFileSync(file, '\uFEFF' + script, 'utf8');
const r = spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', file],
  { encoding: 'utf8', timeout: 90000 });
const out = String(r.stdout || '').trim();
const err = String(r.stderr || '').trim();
console.log(out);
if (err) console.log('stderr:', err.slice(0, 800));
const compiled = /status=/.test(out) && !/ERR/.test(out);
const hasWindow = /status=visible|status=hidden/.test(out);
if (existsSync(png)) {
  const size = statSync(png).size;
  console.log(`capture: ${png} (${size} bytes)`);
  const pngOk = size > 2000 && statSync(png).isFile();
  console.log(compiled ? 'shim compiles ✓' : 'shim FAILED ✗', hasWindow ? 'window captured ✓' : 'no HiCAD window on this session', pngOk ? 'png written ✓' : '');
  process.exit(compiled ? 0 : 1);
}
console.log(compiled ? 'shim compiles ✓ (no window to capture: expected without HiCAD running)' : 'shim FAILED ✗');
process.exit(compiled ? 0 : 1);
