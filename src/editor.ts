import { connectHost, createFileSaveTracker } from '@openchamber/sdk';
import { applyHostReady } from '@openchamber/sdk/ui';
import { EditorState, Compartment } from '@codemirror/state';
import { EditorView, keymap, lineNumbers, highlightActiveLine, highlightActiveLineGutter, drawSelection } from '@codemirror/view';
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands';
import { StreamLanguage, syntaxHighlighting, HighlightStyle } from '@codemirror/language';
import { tags as t } from '@lezer/highlight';
import { stex } from '@codemirror/legacy-modes/mode/stex';

const host = connectHost({ requestTimeoutMs: 60000 });
const element = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const source = element<HTMLDivElement>('source');
const preview = element<HTMLDivElement>('preview');
const status = element<HTMLSpanElement>('status');
const log = element<HTMLPreElement>('log');
const main = element<HTMLInputElement>('main');
const auto = element<HTMLInputElement>('auto');
const compiler = element<HTMLSelectElement>('compiler');
const stateDot = element<HTMLSpanElement>('state');
const remoteStatus = element<HTMLPreElement>('remote-status');
const projectSelect = element<HTMLSelectElement>('remote-project');
let directory: string | null = null;
let file: { path: string; name: string; readOnly: boolean } | null = null;
let job: any = null;
let viewMode = 'code';
let tracker = createFileSaveTracker(null);
let version = 0;
let liveVersion = '';
let dirty = false;
let muted = false;
let saveTimer: ReturnType<typeof setTimeout>;
let saveWaiter: (() => void) | null = null;
let working = false;
let pendingExport = false;
let plan: any = null;
let planGeneration = 0;
let displayedRevision = '';
let generation = 0;
const readOnly = new Compartment();
// Token colours are mixed from the host theme so they stay readable in light and dark.
const mix = (c: string, pct: number) => `color-mix(in srgb, ${c} ${pct}%, var(--oc-fg, #1f2328))`;
const latexStyle = HighlightStyle.define([
  { tag: [t.keyword, t.tagName], color: mix('#2f6fe0', 70) },
  { tag: [t.atom, t.meta, t.attributeName], color: mix('#1f9d78', 70) },
  { tag: [t.string, t.number, t.bracket], color: mix('#a050c8', 65) },
  { tag: t.comment, color: 'var(--oc-muted, #656d76)', fontStyle: 'italic' },
  { tag: t.invalid, color: '#d64545' },
]);

async function call(path: string, body?: object, query?: Record<string, string>) {
  const response = await host.serviceRequest({ path, method: body ? 'POST' : 'GET', body: body ? JSON.stringify(body) : undefined, query });
  const data = JSON.parse(response.body);
  if (response.status >= 400) throw new Error(data.error || 'Request failed.');
  return data;
}

async function remoteCall(path: string, body: object) {
  const result = await call(path, body);
  if (!result.taskId) return result;
  for (let attempt = 0; attempt < 300; attempt++) {
    const task = await call('/task', undefined, { id: result.taskId });
    if (task.status === 'done') return task.result;
    if (task.status === 'error') throw new Error(task.error);
    await new Promise(resolve => setTimeout(resolve, 1000));
  }
  throw new Error('Operation is still running. Check Overleaf before retrying.');
}

// Colour the status dot from the message so every existing status update stays a one-liner.
new MutationObserver(() => {
  const text = status.textContent || '';
  stateDot.dataset.state = /compiling|loading/i.test(text) ? 'busy'
    : /unsaved/i.test(text) ? 'warn'
    : /fail|error|needs|before|wait|unavailable|open |select/i.test(text) ? 'error' : 'ok';
  status.title = text;
}).observe(status, { childList: true, characterData: true, subtree: true });

function toggle(button: HTMLElement, panel: HTMLElement, open?: boolean) {
  const next = open ?? panel.hidden;
  panel.hidden = !next;
  button.setAttribute('aria-expanded', String(next));
  editor.requestMeasure();
}
const dockPanels: [string, string][] = [['tab-log', 'panel-log'], ['tab-remote', 'panel-remote']];
for (const [tab, panel] of dockPanels) {
  element(tab).onclick = () => {
    const opening = element(panel).hidden;
    for (const [t, p] of dockPanels) toggle(element(t), element(p), false);
    if (opening) toggle(element(tab), element(panel), true);
  };
}
element('options').onclick = () => toggle(element('options'), element('settings'));

function notify(error: unknown) {
  status.textContent = error instanceof Error ? error.message : String(error);
}

const editor = new EditorView({
  parent: source,
  state: EditorState.create({ extensions: [lineNumbers(), highlightActiveLineGutter(), history(), drawSelection(), highlightActiveLine(),
    keymap.of([{key:'Mod-Enter',run:()=>{void jump(undefined,false,undefined,false);return true}},...defaultKeymap, ...historyKeymap]), StreamLanguage.define(stex), syntaxHighlighting(latexStyle),
    EditorView.lineWrapping, readOnly.of(EditorState.readOnly.of(false)),
    EditorView.theme({ '&': { height: '100%', color: 'var(--oc-fg)', backgroundColor: 'var(--oc-bg)' },
      '.cm-scroller': { fontFamily: '"Cascadia Code", "JetBrains Mono", Consolas, monospace', fontSize: '13px', lineHeight: '1.65' }, '.cm-content': { padding: '10px 0' }, '.cm-line': { padding: '0 12px' }, '.cm-activeLine': { backgroundColor: 'color-mix(in srgb, var(--oc-primary, #2f55d4) 8%, transparent)' }, '.cm-activeLineGutter': { backgroundColor: 'transparent', color: 'var(--oc-fg)' }, '.cm-selectionBackground, &.cm-focused .cm-selectionBackground': { backgroundColor: 'color-mix(in srgb, var(--oc-primary, #2f55d4) 25%, transparent) !important' }, '.cm-gutters': { backgroundColor: 'var(--oc-bg)', color: 'var(--oc-muted)', borderRight: '1px solid var(--oc-border)' } }),
    EditorView.updateListener.of(update => {
      if (!muted && (update.selectionSet || update.docChanged)) scheduleFollow();
      if (!update.docChanged || muted) return;
      liveVersion = String(++version);
      const change = tracker.observe(liveVersion);
      dirty = change.dirty;
      host.reportFileChange(change);
      status.textContent = 'Unsaved changes';
      clearTimeout(saveTimer);
      if (auto.checked) saveTimer = setTimeout(() => host.requestFileSave(), 1200);
    }),
  ] }),
});

function parameters() {
  if (!directory || !file) throw new Error('Open a .tex file in Files first.');
  return { directory, path: file.path, main: main.value.trim(), compiler: compiler.value };
}

async function saved() {
  if (!dirty) return;
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => { saveWaiter = null; reject(new Error('Save the file before compiling.')); }, 15000);
    saveWaiter = () => { clearTimeout(timer); resolve(); };
    host.requestFileSave();
  });
}

const pageObserver = new IntersectionObserver(entries => {
  for (const entry of entries) {
    if (!entry.isIntersecting) continue;
    const page = entry.target as HTMLElement;
    pageObserver.unobserve(page);
    void loadPage(page);
  }
}, { root: preview, rootMargin: '320px 0px' });

async function loadPage(page: HTMLElement) {
  if (!preview.contains(page)) return;
  const number = Number(page.dataset.number);
  if(!page.querySelector('.hit'))page.textContent = `Loading page ${number + 1}…`;
  try {
    const result = await call('/page', undefined, { id: page.dataset.job!, page: String(number) });
    if (!preview.contains(page)) return;
    const image = new Image();
    image.alt = `Compiled PDF page ${number + 1}`;
    image.onload = () => { page.style.aspectRatio = `${image.naturalWidth} / ${image.naturalHeight}`; };
    image.src = 'data:image/png;base64,' + result.image;
    page.replaceChildren(image,...page.querySelectorAll('.hit'));
  } catch (error) {
    if (!preview.contains(page)) return;
    const retry = document.createElement('button');
    retry.textContent = `Retry page ${number + 1}`;
    retry.title = error instanceof Error ? error.message : String(error);
    retry.onclick = () => { void loadPage(page); };
    page.replaceChildren(retry);
  }
}

function renderPages() {
  if (!job?.pages || !job.revision) return;
  const revision = `${job.id}:${job.revision}`;
  if (revision === displayedRevision) return;
  displayedRevision = revision;
  const scrollTop = preview.scrollTop;
  pageObserver.disconnect();
  const pages = Array.from({ length: job.pages }, (_, index) => {
    const page = document.createElement('div');
    page.className = 'preview-page';
    if (job.sizes?.[index]) page.style.aspectRatio = job.sizes[index].join('/');
    page.dataset.job = job.id;
    page.dataset.number = String(index);
    page.dataset.label = `${index + 1} / ${job.pages}`;
    return page;
  });
  preview.replaceChildren(...pages);
  preview.scrollTop = scrollTop;
  pages.forEach(page => pageObserver.observe(page));
}

async function showJob(next: any) {
  const changed=next.status==='ready'&&next.revision!==job?.revision;
  job = next;
  if(changed && !working)scheduleFollow();
  status.textContent = next.status === 'compiling' ? 'Compiling…'
    : next.error || next.saveError || (next.savedPdf ? `Saved ${next.savedPdf}` : 'Preview up to date');
  log.textContent = next.log || 'No compile output yet.';
  element('tab-log').dataset.failed = String(next.status === 'error');
  if (viewMode !== 'code') renderPages();
}

async function compile(force = false, exportPdf = false, retryFailed = false) {
  if (!file || !directory) return;
  if (working) {
    if (exportPdf) pendingExport = true;
    return;
  }
  working = true;
  const context = generation;
  try {
    await saved();
    const result = await call('/compile', { ...parameters(), force, exportPdf, retryFailed });
    if (context === generation) await showJob(result);
  } catch (error) { notify(error); }
  finally {
    working = false;
    if (pendingExport) {
      pendingExport = false;
      if (context === generation) void compile(true, true);
    }
  }
}


const content=element('content'), divider=element('divider'), follow=element<HTMLInputElement>('follow');
let seq=0, followTimer:number, reverse=false;
function mode(value:string, refresh=true) {
  ++seq;
  clearTimeout(followTimer);
  viewMode=value;
  source.hidden=value==='preview';
  preview.hidden=value==='code';
  divider.hidden=value!=='split';
  content.classList.toggle('split',value==='split');
  for(const [id,v] of [['code','code'],['preview-button','preview'],['split','split']])
    element(id).setAttribute('aria-pressed',String(value===v));
  element('jump-label').textContent=value==='preview'?'Back to code':'Sync to PDF';
  if(value!=='code'){renderPages();if(refresh)void compile(false,false,true)}
  if(value!=='preview')editor.requestMeasure();
}
function resize(r:number){
  const ratio=Math.min(80,Math.max(20,r));
  content.style.setProperty('--ratio',ratio+'%');
  divider.setAttribute('aria-valuenow',String(Math.round(ratio)));
  editor.requestMeasure();
}
divider.onpointerdown=e=>{divider.setPointerCapture(e.pointerId);e.preventDefault()};
divider.onpointermove=e=>{
  if(!divider.hasPointerCapture(e.pointerId))return;
  const rect=content.getBoundingClientRect();
  resize(100*(e.clientX-rect.left)/rect.width);
};
divider.ondblclick=()=>resize(50);
divider.onkeydown=e=>{
  if(['ArrowLeft','ArrowRight'].includes(e.key)){
    e.preventDefault();resize((Number(divider.getAttribute('aria-valuenow'))||50)+(e.key==='ArrowLeft'?-5:5));
  }
};
element('split').onclick=()=>mode('split');
if(!document.fullscreenEnabled)element('full').title='Focus mode (full screen is in the file header)';
element('full').onclick=async()=>{
  if(!document.fullscreenEnabled){
    const compact=element('workspace').classList.toggle('compact');
    element('full').setAttribute('aria-pressed',String(compact));
    element('full').title=compact?'Exit focus mode':'Focus mode (full screen is in the file header)';
    status.textContent=compact?'Focus mode. Use the expand icon in the file header for full screen.':'Ready';
    editor.requestMeasure();return;
  }
  try{
    if(document.fullscreenElement)await document.exitFullscreen();
    else await element('workspace').requestFullscreen();
  }catch{status.textContent='Use the expand icon in the OpenChamber file header to maximize this panel.'}
};
document.onfullscreenchange=()=>{element('full').title=document.fullscreenElement?'Exit full screen':'Full screen';editor.requestMeasure()};
function scheduleFollow(){
  clearTimeout(followTimer);
  if(!reverse && follow.checked && viewMode==='split')
    followTimer=window.setTimeout(()=>{if(!dirty&&!working&&job?.status==='ready')void jump(undefined,true)},450);
}
follow.onchange=scheduleFollow;
function selectLine(line:number){
  if(line<1||line>editor.state.doc.lines)throw Error('Recompile before syncing.');
  if(viewMode==='preview')mode('code',false);
  const l=editor.state.doc.line(line);
  reverse=true;
  try{
    editor.dispatch({selection:{anchor:l.to,head:l.from},effects:EditorView.scrollIntoView(l.from,{y:'center'})});
    editor.focus();
  }finally{reverse=false}
}
const sleep=(ms:number)=>new Promise(r=>setTimeout(r,ms));
// reveal=false (shortcuts) only draws the marker; reveal=true (button, Follow cursor) also scrolls the PDF to it.
async function jump(line?:number,passive=false,point?:{page:number,x:number,y:number},reveal=true){
  clearTimeout(followTimer);
  const ticket=++seq,ctx=generation,ver=liveVersion;
  const current=()=>ticket===seq&&ctx===generation&&ver===liveVersion;
  try{
    const params=parameters();
    line??=editor.state.doc.lineAt(editor.state.selection.main.head).number;
    if(point && (dirty||job?.status!=='ready'||displayedRevision!==job.id+':'+job.revision))
      throw Error('Wait for the latest preview before locating code.');
    if(!point&&!passive){
      await compile(false,false,true);
      for(let i=0;i<240&&current()&&(working||job?.status==='compiling');i++){
        await sleep(500);
        if(current()&&!working&&job?.status==='compiling'){
          const result=await call('/status',undefined,{id:job.id});
          if(current()&&result.id===job?.id)await showJob(result);
        }
      }
    }
    if(!current())return;
    if(dirty||job?.status!=='ready')throw Error('Sync needs a successful compile.');
    const {id,revision}=job;
    const hit=await call('/locate',{id,revision,path:params.path,...(point||{direction:'view',line})});
    if(!current()||job?.id!==id||job.revision!==revision||job.status!=='ready')return;
    if(point){selectLine(hit.line);return}
    if(viewMode==='code')mode('preview',false);
    const page=preview.children[hit.page-1] as HTMLElement;
    if(!page)throw Error('Page unavailable.');
    preview.querySelectorAll('.hit').forEach(el=>el.remove());
    const marker=document.createElement('span');
    marker.className='hit';marker.style.top=hit.y*100+'%';marker.style.setProperty('--point',hit.x*100+'%');
    page.append(marker);
    setTimeout(()=>marker.remove(),2700);
    if(!reveal)return;
    const a=page.getBoundingClientRect(),b=preview.getBoundingClientRect();
    // One call: separate scrollTop/scrollLeft writes cancel each other's smooth animation.
    preview.scrollBy({top:a.top-b.top+a.height*hit.y-b.height/2,left:a.left-b.left+a.width*hit.x-b.width/2,behavior:'instant' as ScrollBehavior});
  }catch(e){if(current()&&!passive)notify(e)}
}
element('jump').onclick=()=>{
  if(viewMode!=='preview'){void jump();return}
  const r=preview.getBoundingClientRect(),y=r.top+r.height/2;
  const page=[...preview.querySelectorAll<HTMLElement>('.preview-page')].find(p=>{const a=p.getBoundingClientRect();return a.top<=y&&a.bottom>=y});
  if(page)void jump(undefined,false,{page:Number(page.dataset.number)+1,x:.5,y:(y-page.getBoundingClientRect().top)/page.clientHeight});
  else status.textContent='Double-click a line in the PDF to jump to code.';
};
source.addEventListener('click',e=>{
  if(!e.ctrlKey&&!e.metaKey)return;
  const pos=editor.posAtCoords({x:e.clientX,y:e.clientY});
  if(pos!==null)void jump(editor.state.doc.lineAt(pos).number,false,undefined,false);
});
function back(img:HTMLImageElement,x:number,y:number){
  const r=img.getBoundingClientRect();
  void jump(undefined,false,{page:Number(img.parentElement!.dataset.number)+1,x:(x-r.left)/r.width,y:(y-r.top)/r.height});
}
preview.ondblclick=e=>{if(e.target instanceof HTMLImageElement)back(e.target,e.clientX,e.clientY)};
let tap:any;
preview.onpointerup=e=>{
  if(e.pointerType==='mouse'||!(e.target instanceof HTMLImageElement))return;
  if(tap&&tap.target===e.target&&e.timeStamp-tap.timeStamp<350&&Math.hypot(e.clientX-tap.clientX,e.clientY-tap.clientY)<22){
    back(e.target,e.clientX,e.clientY);tap=null;
  }else tap=e;
};
host.onReady(context => {
  applyHostReady(context, document.documentElement);
  directory = context.directory;
});
host.onDirectory(value => { directory = value; });
host.onFileOpen(document => {
  if (document.encoding !== 'text') { host.reportFileUnsupported(); return; }
  const same = file?.path === document.path;
  clearTimeout(saveTimer);
  generation++;
  file = document;
  muted = true;
  editor.dispatch({ changes: { from: 0, to: editor.state.doc.length, insert: document.content }, effects: readOnly.reconfigure(EditorState.readOnly.of(document.readOnly)) });
  muted = false;
  liveVersion = String(++version);
  tracker = createFileSaveTracker(liveVersion);
  dirty = false;
  host.reportFileChange(tracker.observe(liveVersion));
  element('empty').hidden = true;
  element('workspace').hidden = false;
  if (!same) {
    clearPlan();
    job = null;
    main.value = '';
    displayedRevision = '';
    pageObserver.disconnect();
    preview.replaceChildren();
    mode('code');
  }
  status.textContent = 'Saved';
  if (auto.checked) void compile();
});
host.onFileSnapshot(() => ({ version: liveVersion, content: editor.state.doc.toString() }));
host.onFileSaved(value => {
  dirty = tracker.markSaved(value);
  if (!dirty) { saveWaiter?.(); saveWaiter = null; }
  status.textContent = dirty ? 'Unsaved changes' : 'Saved';
  if (auto.checked && !dirty) void compile();
});

element('code').onclick = () => mode('code');
element('preview-button').onclick = () => mode('preview');
element('compile').onclick = () => { void compile(true, true); };
element('save').onclick = () => host.requestFileSave();
element<HTMLSelectElement>('zoom').onchange = event => {
  const value = (event.target as HTMLSelectElement).value;
  preview.style.setProperty('--preview-page-width', value === 'fit' ? '100%' : `${850 * Number(value)}px`);
  preview.style.setProperty('--preview-page-max-width', value === 'fit' ? '1200px' : 'none');
};
main.onchange = () => { job = null; void compile(); };
compiler.onchange = () => { void compile(true); };
auto.onchange = () => { if (auto.checked) void compile(); };
element('remote-load').onclick = async () => {
  clearPlan();
  remoteStatus.textContent = 'Loading projects…';
  try {
    const result = await call('/overleaf/projects');
    const projects = result.projects || [];
    projectSelect.replaceChildren(new Option('Select Overleaf project', ''), ...projects.map((item: any) => new Option(item.name, item.id || item.projectId)));
    remoteStatus.textContent = projects.length + ' projects available.';
  } catch (error) { remoteStatus.textContent = (error as Error).message; }
};
element('remote-login').onclick = async () => {
  try {
    await call('/overleaf/login', {});
    remoteStatus.textContent = 'Sign in using the browser window on the host computer, then click Load projects.';
  } catch (error) { remoteStatus.textContent = (error as Error).message; }
};
element('remote-import').onclick = async () => {
  try {
    if (!directory || !projectSelect.value) throw new Error('Select an Overleaf project first.');
    remoteStatus.textContent = 'Downloading into a new project subfolder…';
    const result = await remoteCall('/overleaf/import', { directory, projectId: projectSelect.value });
    remoteStatus.textContent = result.message;
  } catch (error) { remoteStatus.textContent = (error as Error).message; }
};
function clearPlan() {
  plan = null;
  planGeneration++;
  (element('remote-sync') as HTMLButtonElement).disabled = true;
}

projectSelect.onchange = () => { clearPlan(); remoteStatus.textContent = ''; };
element('remote-plan').onclick = async () => {
  clearPlan();
  const reviewGeneration = planGeneration;
  try {
    await saved();
    if (!directory || !projectSelect.value) throw new Error('Select a project first.');
    remoteStatus.textContent = 'Comparing local and remote files…';
    const result = await remoteCall('/overleaf/plan', { ...parameters(), projectId: projectSelect.value });
    if (reviewGeneration !== planGeneration) return;
    const files = result.toUpload.map((entry: any) => `${entry.reason}  ${entry.destinationPath}`);
    remoteStatus.textContent = [`${files.length} file(s) to upload`, result.localFolderPath, ...files,
      ...(result.conflicts.length ? [`${result.conflicts.length} conflict(s). Resolve them before uploading.`] : [])].join('\n');
    if (files.length && !result.conflicts.length) {
      plan = result;
      (element('remote-sync') as HTMLButtonElement).disabled = false;
    }
  } catch (error) { remoteStatus.textContent = (error as Error).message; }
};
element('remote-sync').onclick = async () => {
  const button = element<HTMLButtonElement>('remote-sync');
  button.disabled = true;
  try {
    remoteStatus.textContent = 'Uploading the reviewed changes…';
    const result = await remoteCall('/overleaf/sync', { planToken: plan.planToken });
    remoteStatus.textContent = JSON.stringify(result, null, 2);
    plan = null;
  } catch (error) { remoteStatus.textContent = (error as Error).message; }
};

setInterval(() => {
  if (document.visibilityState !== 'visible') return;
  if (job?.status === 'compiling') {
    const expected=job; void call('/status', undefined, { id: job.id }).then(j=>{if(job===expected)return showJob(j)}).catch(notify);
  } else if (auto.checked && file && !dirty) void compile();
}, 3000);
window.addEventListener('pagehide', () => { clearTimeout(saveTimer); pageObserver.disconnect(); host.dispose(); editor.destroy(); });
