// 打 Windows 安装包和绿色版（32 位 + 64 位）。
// electron-builder 自带的下载器分 8 段同时下，镜像站断开一段就整体失败，也不能续传；
// 所以先在这里把 Electron 下载好（单线程、断点续传、自动重试、校验），再交给它打包。
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, createReadStream, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const electronDir = path.join(root, 'node_modules', 'electron');
const readJson = (file) => JSON.parse(readFileSync(file, 'utf8'));
const { version } = readJson(path.join(electronDir, 'package.json'));
const checksums = readJson(path.join(electronDir, 'checksums.json'));
const outDir = path.join(root, '.electron-cache'); // 和 package.json 里的 electronDist 一致
const ROUNDS = 5;

const sources = [
  ...new Set([
    process.env.ELECTRON_MIRROR && `${process.env.ELECTRON_MIRROR.replace(/\/*$/, '/')}${version}/`,
    `https://npmmirror.com/mirrors/electron/${version}/`,
    `https://github.com/electron/electron/releases/download/v${version}/`,
  ].filter(Boolean)),
];

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function isGood(file, name) {
  if (!existsSync(file)) return false;
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex') === checksums[name];
}

// npm install 时 Electron 自己下载过的包（一般是 64 位），能用就不再下载
async function findInstalled(name) {
  const dir =
    process.env.electron_config_cache ||
    (process.platform === 'win32'
      ? path.join(process.env.LOCALAPPDATA || path.join(homedir(), 'AppData', 'Local'), 'electron', 'Cache')
      : path.join(homedir(), '.cache', 'electron'));
  if (!existsSync(dir)) return null;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const file = entry.isDirectory() ? path.join(dir, entry.name, name) : path.join(dir, entry.name);
    if (path.basename(file) === name && (await isGood(file, name))) return file;
  }
  return null;
}

async function fetchElectron(arch) {
  const name = `electron-v${version}-win32-${arch}.zip`;
  const target = path.join(outDir, name);
  const part = `${target}.part`;
  if (await isGood(target, name)) return console.log(`已有 ${name}，不用下载`);
  const installed = await findInstalled(name);
  if (installed) {
    copyFileSync(installed, target);
    return console.log(`已有 ${name}（安装依赖时下载过），不用下载`);
  }

  for (let round = 1; round <= ROUNDS; round++) {
    for (const base of sources) {
      console.log(`下载 ${base}${name}（第 ${round}/${ROUNDS} 次，断开后会接着下）`);
      // Win10 / Win11 自带 curl；-C - 是断点续传；一分钟几乎没有速度就算断开
      const result = spawnSync(
        'curl',
        ['-fL', '-C', '-', '--connect-timeout', '20', '--speed-limit', '1024', '--speed-time', '60', '-w', '%{http_code}', '-o', part, base + name],
        { stdio: ['inherit', 'pipe', 'inherit'], encoding: 'utf8' },
      );
      if (result.error) throw new Error(`没法运行 curl：${result.error.message}`);
      if (await isGood(part, name)) {
        renameSync(part, target);
        return console.log(`${name} 下载完成，校验通过`);
      }
      // 下完了但内容不对，或者没法续传（416 / curl 33）：删掉重新下；其他情况留着半截文件，下次接着下
      if (result.status === 0 || result.status === 33 || result.stdout.trim() === '416') rmSync(part, { force: true });
    }
    if (round < ROUNDS) await sleep(3000);
  }
  throw new Error(
    `${name} 下载失败。请换个网络再运行一次（会接着上次的进度），或者用浏览器下载\n  ${sources[0]}${name}\n放到 ${outDir} 文件夹后再运行。`,
  );
}

// 返回 { code, output }；输出照常显示在窗口里
function runBuilder() {
  return new Promise((resolve, reject) => {
    const cli = path.join(root, 'node_modules', 'electron-builder', 'cli.js');
    const args = process.argv.slice(2);
    const child = spawn(process.execPath, [cli, '--win', ...(args.length ? args : ['nsis', 'portable', '--ia32', '--x64'])], {
      cwd: root,
      stdio: ['inherit', 'pipe', 'pipe'],
    });
    let output = '';
    for (const [from, to] of [[child.stdout, process.stdout], [child.stderr, process.stderr]]) {
      from.on('data', (chunk) => {
        output += chunk;
        to.write(chunk);
      });
    }
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, output }));
  });
}

try {
  mkdirSync(outDir, { recursive: true });
  for (const arch of ['x64', 'ia32']) await fetchElectron(arch);
  let result = await runBuilder();
  // 打包工具（nsis、winCodeSign）还是由 electron-builder 下载，断线时重试；其他错误不重试
  for (let retry = 1; result.code !== 0 && /pkg\/download/.test(result.output) && retry < ROUNDS; retry++) {
    console.log(`打包工具下载中断，重试（${retry}/${ROUNDS - 1}）...`);
    await sleep(3000);
    result = await runBuilder();
  }
  process.exitCode = result.code ?? 1;
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
