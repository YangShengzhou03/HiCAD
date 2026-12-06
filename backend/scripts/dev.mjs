/* 开发双进程：后端 8081 + 前端 8080（Vite 把 /api、/vendor、/assets、/files 代理到 8081）。
 *
 *   npm run dev
 *
 * 用 Node 起两个子进程，替代 dev.ps：不引入 concurrently，Windows / Linux 行为一致。
 * 任一端退出（或 Ctrl+C）就把另一端连同它的子孙进程一起收掉，避免留下占端口的孤儿进程。 */
import { spawn, spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const isWin = process.platform === 'win32';

console.log('HiCAD dev: backend http://127.0.0.1:8081/  ·  frontend http://localhost:8080/');

/* shell 命令字符串而不是「程序 + 参数数组」：Windows 上 npm 是 .cmd，必须经 shell，
 * 而带参数的 shell 形式在新版 Node 会触发 DEP0190 警告。 */
const jobs = [
  spawn('npm --prefix backend run dev', { cwd: root, stdio: 'inherit', shell: true }),
  spawn('npm --prefix frontend run dev', { cwd: root, stdio: 'inherit', shell: true })
];

let stopping = false;
function stop(code) {
  if (stopping) return;
  stopping = true;
  for (const job of jobs) {
    if (job.exitCode !== null || !job.pid) continue;
    /* npm.cmd → node → vite/server.js 是一棵进程树；只 kill 父级会留下占端口的孙进程。
     * Windows 用 taskkill /T 整棵树收掉，其余平台交给 SIGTERM。 */
    if (isWin) spawnSync('taskkill', ['/pid', String(job.pid), '/T', '/F'], { stdio: 'ignore' });
    else job.kill('SIGTERM');
  }
  process.exitCode = code;
}

for (const job of jobs) {
  job.on('exit', (code, signal) => {
    if (!stopping) console.log(`dev: 子进程退出（code=${code ?? signal}），停止另一端`);
    stop(code ?? 0);
  });
  job.on('error', (err) => {
    console.error(`dev: 子进程启动失败：${err.message}`);
    stop(1);
  });
}

/* Ctrl+C 在 Windows 上会同时发给子进程；这里只负责把退出码收干净。 */
process.on('SIGINT', () => stop(0));
process.on('SIGTERM', () => stop(0));
