import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm, copyFile, access } from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';

await access('dist/editor/main.js');
await access('dist/editor/index.html');
const tmp = await mkdtemp(path.join(os.tmpdir(), 'latex-test-'));
const project=path.join(tmp,'project'); await mkdir(project); await copyFile('examples/main.tex', path.join(project, 'main.tex'));
const server = net.createServer().listen(0, '127.0.0.1');
await once(server, 'listening');
const { port } = server.address();
server.close();
await once(server, 'close');
const token = randomUUID();
const child = spawn(process.execPath, ['service/main.js'], {
  stdio: 'inherit', windowsHide: true,
  env: { ...process.env, OPENCHAMBER_SERVICE_PORT: String(port),
    OPENCHAMBER_SERVICE_TOKEN: token, OPENCHAMBER_SERVICE_DATA_DIR: path.join(tmp, 'output') }
});
const exit = once(child, 'exit');
async function api(route, payload) {
  const response = await fetch('http://127.0.0.1:' + port + route, {
    headers: { authorization: 'Bearer ' + token },
    method: payload ? 'POST' : 'GET', body: JSON.stringify(payload)
  });
  const result = await response.json();
  assert.ok(response.ok, result.error);
  return result;
}
try {
  for (let i=0; i<50; i++) {
    try { await api('/health'); break; }
    catch (e) { if (child.exitCode !== null || i===49) throw e; await delay(200); }
  }
  let job = await api('/compile', {directory:project,path:'main.tex',compiler:'pdflatex'});
  for (let i=0; i<180 && job.status==='compiling'; i++) {
    await delay(500);
    job = await api('/status?id='+job.id);
  }
  assert.equal(job.status,'ready',job.log);
  assert.equal(job.pages,2);
  const image = await api('/page?id='+job.id+'&page=1');
  assert.ok(image.image.startsWith('iVBOR'));
  const source = {id:job.id,revision:job.revision,path:'main.tex'};
  const hit = await api('/locate',{...source,direction:'view',line:7});
  assert.equal(hit.page,2);
  const back = await api('/locate',{...source,...hit});
  assert.equal(back.line,7);
  console.log('OK: compile, PNG, line 7 -> page 2 -> line 7');
} finally {
  child.kill();
  await exit;
  await rm(tmp,{recursive:true,force:true,maxRetries:3});
}
