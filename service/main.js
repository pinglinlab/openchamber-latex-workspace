import http from 'node:http';
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { createOverleafClient, readConfig } from 'overleaf-web-mcp/core';

const run = promisify(execFile);
const extension = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const data = process.env.OPENCHAMBER_SERVICE_DATA_DIR || path.join(extension, 'data');
const python = path.join(extension, '.venv', 'Scripts', 'python.exe');
const miktex = process.env.MIKTEX_BIN || path.join(os.homedir(), 'AppData', 'Local', 'Programs', 'MiKTeX', 'miktex', 'bin', 'x64');
const token = process.env.OPENCHAMBER_SERVICE_TOKEN;
const port = Number(process.env.OPENCHAMBER_SERVICE_PORT);
if (!token || !port) throw new Error('OpenChamber service credentials are required.');
await fs.mkdir(data, { recursive: true });
const jobs = new Map();
const plans = new Map();
const remoteTasks = new Map();
let remoteClient;
let remoteQueue = Promise.resolve();
let loginProcess;
let loginState = 'idle';
const authEnv = { ...process.env,
  OVERLEAF_COOKIE_JAR_FILE: path.join(os.homedir(), 'AppData', 'Roaming', 'overleaf-web-mcp', 'cookies.txt'),
  OVERLEAF_BROWSER_PROFILE_DIR: path.join(os.homedir(), 'AppData', 'Roaming', 'overleaf-web-mcp', 'brave-profile'),
  OVERLEAF_BROWSER_PATH: process.env.OVERLEAF_BROWSER_PATH || 'C:\\Program Files\\BraveSoftware\\Brave-Browser\\Application\\brave.exe',
};

function remoteTask(action) {
  const id = createHash('sha256').update(String(Date.now()) + Math.random()).digest('hex').slice(0, 24);
  const task = { id, status: 'running' };
  remoteTasks.set(id, task);
  void action().then(result => { task.status = 'done'; task.result = result; }, error => { task.status = 'error'; task.error = error.message; });
  const expiry = setTimeout(() => remoteTasks.delete(id), 30 * 60 * 1000);
  expiry.unref();
  return { taskId: id };
}

function inside(root, file) {
  const relative = path.relative(root, file);
  return relative === '' || (!relative.startsWith('..' + path.sep) && relative !== '..' && !path.isAbsolute(relative));
}

async function project(input) {
  if (typeof input.directory !== 'string' || !path.isAbsolute(input.directory)) throw new Error('Select an OpenChamber project first.');
  const directory = await fs.realpath(input.directory);
  let candidate;
  if (input.main) {
    candidate = path.resolve(directory, input.main);
  } else {
    const source = path.resolve(directory, input.path || 'main.tex');
    if (!inside(directory, source)) throw new Error('The file must be inside the selected project.');
    const content = await fs.readFile(source, 'utf8');
    const magic = content.match(/^\s*%\s*!\s*TEX\s+root\s*=\s*(.+?)\s*$/im);
    if (magic) candidate = path.resolve(path.dirname(source), magic[1]);
    else if (/\\documentclass(?:\[|\{)/.test(content)) candidate = source;
    else candidate = path.join(directory, 'main.tex');
  }
  if (!inside(directory, candidate) || path.extname(candidate).toLowerCase() !== '.tex') throw new Error('Main document must be a .tex file inside the project.');
  const main = await fs.realpath(candidate);
  if (!inside(directory, main)) throw new Error('Main document resolves outside the project.');
  const id = createHash('sha256').update(directory.toLowerCase() + '\0' + main.toLowerCase()).digest('hex').slice(0, 24);
  return { directory, main, id };
}

async function fingerprint(directory, outputPdf) {
  const hash = createHash('sha256');
  let count = 0;
  async function visit(folder) {
    const entries = await fs.readdir(folder, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (entry.name.startsWith('.') || entry.name === 'node_modules' || entry.name === 'build') continue;
      const full = path.join(folder, entry.name);
      if (full.toLowerCase() === outputPdf.toLowerCase()) continue;
      if (entry.isDirectory()) await visit(full);
      else if (entry.isFile() && /\.(tex|bib|sty|cls|bst|png|jpe?g|pdf|eps|svg|dat|csv)$/i.test(entry.name)) {
        if (++count > 10000) throw new Error('Use a smaller LaTeX project folder.');
        const stat = await fs.stat(full);
        hash.update(path.relative(directory, full) + ':' + stat.size + ':' + stat.mtimeMs + '\0');
      }
    }
  }
  await visit(directory);
  return hash.digest('hex');
}

function publicJob(job) {
  return { id: job.id, status: job.status, main: job.main, pages: job.pages || 0, sizes: job.sizes, revision: job.revision || '',
    error: job.error || null, log: job.log || '', fingerprint: job.fingerprint, pdf: job.pdf || null,
    savedPdf: job.savedPdf || null, saveError: job.saveError || null };
}

async function saveProjectPdf(job, pdf) {
  const temporary = path.join(path.dirname(job.outputPdf), '.' + randomUUID() + '.pdf.tmp');
  try {
    await fs.copyFile(pdf, temporary);
    await fs.rename(temporary, job.outputPdf);
    job.savedPdf = path.basename(job.outputPdf);
  } catch (error) {
    job.saveError = `Preview compiled, but ${path.basename(job.outputPdf)} could not be saved (${error.code || error.message}).`;
  } finally {
    await fs.unlink(temporary).catch(() => {});
  }
}

async function build(job, compiler) {
  const output = path.join(data, job.id, 'build-' + Date.now());
  await fs.mkdir(output, { recursive: true });
  let log = '';
  try {
    const executable = path.join(miktex, compiler + '.exe');
    const name = path.basename(job.main, path.extname(job.main));
    for (let pass = 0; pass < 3; pass++) {
      const result = await run(executable, ['--disable-installer', '-interaction=nonstopmode', '-halt-on-error', '-no-shell-escape', '-synctex=1', '-file-line-error', '-output-directory=' + output, path.basename(job.main)], {
        cwd: path.dirname(job.main), windowsHide: true, timeout: 90000, maxBuffer: 2 * 1024 * 1024,
        env: { ...process.env, PATH: miktex + path.delimiter + (process.env.PATH || '') },
      });
      log = result.stdout + result.stderr;
      if (pass === 0) {
        let bibliography = null;
        try { await fs.access(path.join(output, name + '.bcf')); bibliography = 'biber'; } catch {}
        if (!bibliography) {
          const aux = await fs.readFile(path.join(output, name + '.aux'), 'utf8').catch(() => '');
          if (aux.includes('\\bibdata{')) bibliography = 'bibtex';
        }
        if (bibliography) {
          const result = await run(path.join(miktex, bibliography + '.exe'), ['--disable-installer', name], {
            cwd: output, windowsHide: true, timeout: 90000, maxBuffer: 2 * 1024 * 1024,
            env: { ...process.env, BIBINPUTS: path.dirname(job.main) + path.delimiter, BSTINPUTS: path.dirname(job.main) + path.delimiter },
          });
          log += result.stdout + result.stderr;
        }
      }
    }
    const pdf = path.join(output, name + '.pdf');
    const result = await run(python, [path.join(extension, 'service', 'pdf.py'), pdf], { windowsHide: true, timeout: 15000 });
    const metadata = JSON.parse(result.stdout);
    job.pdf = pdf;
    job.pages = metadata.pages; job.sizes = metadata.sizes;
    job.revision = String(Date.now());
    if (job.exportPdf) await saveProjectPdf(job, pdf);
    job.status = 'ready';
    job.error = null;
    // Only completed previews are replaced. Failed builds keep the previous PDF.
    const builds = await fs.readdir(path.dirname(output), { withFileTypes: true });
    for (const item of builds) {
      if (item.isDirectory() && item.name.startsWith('build-') && item.name !== path.basename(output)) {
        await fs.rm(path.join(path.dirname(output), item.name), { recursive: true, force: true });
      }
    }
  } catch (error) {
    log = String(error.stdout || '') + String(error.stderr || '') + '\n' + error.message;
    job.status = 'error';
    job.error = 'Compilation failed. The previous preview is preserved.';
  }
  job.log = log.slice(-16000);
}

async function compile(input) {
  const selected = await project(input);
  let compiler = input.compiler || 'auto';
  if (compiler === 'auto') {
    const source = await fs.readFile(selected.main, 'utf8');
    const directive = source.match(/^\s*%\s*(?:!\s*TEX\s+program\s*=|Compiler\s*:)\s*(pdflatex|xelatex)\b/im);
    compiler = directive?.[1].toLowerCase() || 'xelatex';
  }
  if (!['xelatex', 'pdflatex'].includes(compiler)) throw new Error('Unsupported compiler.');
  const root = path.dirname(selected.main);
  const outputPdf = path.join(root, path.basename(selected.main, path.extname(selected.main)) + '.pdf');
  const digest = await fingerprint(root, outputPdf) + ':' + compiler;
  let job = jobs.get(selected.id);
  if (job?.status === 'compiling') {
    if (input.exportPdf === true) job.exportPdf = true;
    return publicJob(job);
  }
  const retryFailedBuild = input.retryFailed === true && job?.status === 'error';
  if (job?.fingerprint === digest && !input.force && !retryFailedBuild) return publicJob(job);
  job = { ...job, ...selected, outputPdf, exportPdf: input.exportPdf === true, savedPdf: null, saveError: null,
    fingerprint: digest, status: 'compiling', error: null };
  jobs.set(selected.id, job);
  void build(job, compiler);
  return publicJob(job);
}

async function overleaf(operation, input) {
  // Serialize SDK operations so one saved session and one sync plan stay coherent.
  const task = remoteQueue.then(async () => {
    remoteClient ||= await createOverleafClient({ config: readConfig(authEnv) });
    return operation(remoteClient, input);
  });
  remoteQueue = task.catch(() => {});
  return task;
}

const send = (res, status, value) => {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(value));
};

async function body(req) {
  let content = '';
  for await (const chunk of req) {
    content += chunk;
    if (content.length > 80000) throw new Error('Request is too large.');
  }
  return content ? JSON.parse(content) : {};
}


async function locate(input) {
  const j = jobs.get(input.id);
  if (!j || j.status !== 'ready' || j.revision !== input.revision) throw Error('Preview changed. Try again after compilation.');
  const cwd = path.dirname(j.main);
  const src = await fs.realpath(path.resolve(j.directory, input.path));
  if (!inside(j.directory,src) || !/\.tex$/i.test(src)) throw Error('Invalid source.');
  if (!j.fingerprint.startsWith(await fingerprint(cwd,j.outputPdf))) throw Error('Files changed. Recompile first.');
  const forward = input.direction === 'view';
  let arg;
  if (forward) {
    if (!Number.isSafeInteger(input.line) || input.line < 1) throw Error('Invalid line.');
    arg = ['view','-i',input.line+':0:'+src.replaceAll('\\','/'),'-o',j.pdf];
  } else {
    const {page,x,y} = input;
    if (!Number.isInteger(page) || !j.sizes[page-1] || ![x,y].every(v=>Number.isFinite(v)&&v>=0&&v<=1)) throw Error('Invalid point.');
    const [w,h]=j.sizes[page-1];
    arg = ['edit','-o',page+':'+(x*w).toFixed(3)+':'+(y*h).toFixed(3)+':'+j.pdf];
  }
  const {stdout} = await run(path.join(miktex,'synctex.exe'),arg,{cwd,windowsHide:true,timeout:5000});
  const fields = Object.create(null);
  for (const m of stdout.matchAll(/^([A-Za-z]+):(.+)$/gm)) fields[m[1]] ??= m[2].trim();
  if(forward){
    const page=Number(fields.Page), size=j.sizes[page-1];
    const x=Number(fields.x),y=Number(fields.y);
    if(size && Number.isFinite(x+y)) return {page,x:x/size[0],y:y/size[1]};
  } else if (fields.Input && Number(fields.Line)>0) {
    const linked=path.resolve(cwd,fields.Input);
    if (path.relative(src,linked)) throw Error('Open '+path.basename(linked)+' at line '+fields.Line+' to edit this location.');
    return {line:Number(fields.Line)};
  }
  throw Error('No SyncTeX match. Try a nearby line of text.');
}

const server = http.createServer(async (req, res) => {
  if (req.headers.authorization !== 'Bearer ' + token) return send(res, 401, { error: 'Unauthorized' });
  try {
    const url = new URL(req.url, 'http://127.0.0.1');
    if (url.pathname === '/health') return send(res, 200, { ok: true });
    if (url.pathname === '/task') {
      const task = remoteTasks.get(url.searchParams.get('id'));
      return send(res, task ? 200 : 404, task || { error: 'Task expired. Check Overleaf before retrying a write.' });
    }
    if (url.pathname === '/locate' && req.method === 'POST') return send(res,200,await locate(await body(req)));
    if (url.pathname === '/compile' && req.method === 'POST') return send(res, 200, await compile(await body(req)));
    if (url.pathname === '/status') {
      const job = jobs.get(url.searchParams.get('id'));
      return send(res, job ? 200 : 404, job ? publicJob(job) : { error: 'Compile this file first.' });
    }
    if (url.pathname === '/page') {
      const job = jobs.get(url.searchParams.get('id'));
      const page = Number(url.searchParams.get('page') || 0);
      if (!job?.pdf || !Number.isInteger(page) || page < 0 || page >= job.pages) throw new Error('PDF page is unavailable.');
      const result = await run(python, [path.join(extension, 'service', 'pdf.py'), job.pdf, String(page)], { windowsHide: true, timeout: 15000, maxBuffer: 8 * 1024 * 1024 });
      return send(res, 200, JSON.parse(result.stdout));
    }
    if (url.pathname === '/overleaf/projects') {
      return send(res, 200, await overleaf(client => client.listProjects({ limit: 50 })));
    }
    if (url.pathname === '/overleaf/login' && req.method === 'POST') {
      if (loginProcess && loginProcess.exitCode === null) return send(res, 200, { status: 'running' });
      await remoteClient?.close();
      remoteClient = null;
      loginState = 'running';
      loginProcess = spawn(process.execPath, [path.join(extension, 'node_modules', 'overleaf-web-mcp', 'dist', 'cli.js'), 'login'], { env: authEnv, windowsHide: true, stdio: 'ignore' });
      loginProcess.on('error', () => { loginState = 'failed'; });
      loginProcess.on('exit', code => { loginState = code === 0 ? 'signed-in' : 'failed'; });
      return send(res, 200, { status: loginState });
    }
    if (url.pathname === '/overleaf/login-status') return send(res, 200, { status: loginState });
    if (url.pathname === '/overleaf/import' && req.method === 'POST') {
      const input = await body(req);
      if (!/^[a-f0-9]{24}$/i.test(input.projectId)) throw new Error('Invalid project ID.');
      const directory = await fs.realpath(input.directory);
      const target = path.join(directory, 'Overleaf-' + input.projectId);
      try { await fs.stat(target); throw new Error('Import folder already exists. Open that folder to continue.'); }
      catch (error) { if (error.code !== 'ENOENT') throw error; }
      const zip = path.join(data, 'import-' + input.projectId + '-' + Date.now() + '.zip');
      return send(res, 200, remoteTask(async () => {
        await overleaf(client => client.downloadProjectZip({ projectId: input.projectId, localPath: zip }));
        await run(python, [path.join(extension, 'service', 'extract.py'), zip, target], { windowsHide: true, timeout: 60000 });
        await fs.unlink(zip);
        return { directory: target, message: 'Imported into ' + target + '. Open a .tex file there in Files.' };
      }));
    }
    if (url.pathname === '/overleaf/plan' && req.method === 'POST') {
      const input = await body(req);
      const selected = await project(input);
      const source = await fs.realpath(path.resolve(selected.directory, input.path || selected.main));
      if (!inside(selected.directory, source)) throw new Error('Open a source file inside the selected project.');
      let directory = path.dirname(source);
      while (inside(selected.directory, directory) && !/^Overleaf-[a-f0-9]{24}$/i.test(path.basename(directory))) {
        if (directory === selected.directory) break;
        directory = path.dirname(directory);
      }
      const imported = /^Overleaf-([a-f0-9]{24})$/i.exec(path.basename(directory));
      if (imported && imported[1].toLowerCase() !== String(input.projectId).toLowerCase()) {
        throw new Error('The open file belongs to a different Overleaf project.');
      }
      if (!imported) {
        directory = path.dirname(selected.main);
        const folders = await fs.readdir(directory, { withFileTypes: true });
        if (folders.some(entry => entry.isDirectory() && /^Overleaf-[a-f0-9]{24}$/i.test(entry.name))) {
          throw new Error('Open the .tex file inside the imported Overleaf folder before reviewing an upload.');
        }
      }
      const generatedPdf = path.join(path.dirname(selected.main), path.basename(selected.main, path.extname(selected.main)) + '.pdf');
      const ignore = inside(directory, generatedPdf) ? ['/' + path.relative(directory, generatedPdf).split(path.sep).join('/')] : [];
      return send(res, 200, remoteTask(async () => {
        const result = await overleaf(client => client.planSync({ projectId: input.projectId, localFolderPath: directory, ignore }));
        plans.set(result.planToken, { projectId: input.projectId, directory, ignore });
        return result;
      }));
    }
    if (url.pathname === '/overleaf/sync' && req.method === 'POST') {
      const input = await body(req);
      const plan = plans.get(input.planToken);
      if (!plan) throw new Error('Review a fresh sync plan first.');
      plans.delete(input.planToken);
      return send(res, 200, remoteTask(() => overleaf(client => client.syncDirectory({ projectId: plan.projectId, localFolderPath: plan.directory, mode: 'additive', planToken: input.planToken, ignore: plan.ignore, writeMode: 'untracked' }))));
    }
    return send(res, 404, { error: 'Not found' });
  } catch (error) {
    send(res, 400, { error: error.message, code: error.code || 'FAILED' });
  }
});
server.listen(port, '127.0.0.1');
async function shutdown() {
  server.close();
  await remoteClient?.close();
  process.exit(0);
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
