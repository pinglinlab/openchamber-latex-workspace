// Stand-in for @openchamber/sdk so the editor UI can run in a plain browser (used for README screenshots).
// Pages are drawn on a canvas; no LaTeX, MiKTeX or OpenChamber host is involved.
const SOURCE = String.raw`\documentclass[11pt]{article}
\usepackage{amsmath}
\title{Transient Heat Conduction in a Slab}
\author{A. Researcher}

\begin{document}
\maketitle

\begin{abstract}
We solve the one-dimensional heat equation on a finite slab
and compare an implicit scheme with the analytic series.
\end{abstract}

\section{Governing equation}
Temperature $T(x,t)$ in a slab of thickness $L$ obeys
\begin{equation}
  \frac{\partial T}{\partial t} = \alpha\,\frac{\partial^2 T}{\partial x^2},
  \qquad 0 < x < L.
\end{equation}

\section{Numerical scheme}
We use backward Euler in time and central differences in space,
which is unconditionally stable for any $\Delta t$.
% TODO: add the tridiagonal solver description
\newpage
\section{Results}
The error decays as $O(\Delta x^2)$ for fixed $\Delta t$.
\end{document}
`;
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const W = 612, H = 792;
// source line -> [page, y fraction]
const LOCATE: Record<number, [number, number]> = { 17: [1, .435], 10: [1, .3], 9: [1, .18], 16: [1, .36], 18: [1, .42], 24: [1, .72], 27: [1, .78], 29: [2, .12], 30: [2, .16] };
let compiled = 0;

function pagePng(n: number): string {
  const c = document.createElement('canvas'); c.width = W * 2; c.height = H * 2;
  const g = c.getContext('2d')!; g.scale(2, 2);
  g.fillStyle = '#fff'; g.fillRect(0, 0, W, H); g.fillStyle = '#1a1a1a';
  const serif = '"Liberation Serif","Times New Roman",serif';
  const line = (t: string, x: number, y: number, size = 11, style = '', align: CanvasTextAlign = 'left') => {
    g.font = `${style} ${size}px ${serif}`; g.textAlign = align; g.fillText(t, x, y);
  };
  const para = (lines: string[], y: number) => lines.forEach((t, i) => line(t, 108, y + i * 14.5));
  if (n === 1) {
    line('Transient Heat Conduction in a Slab', W / 2, 142, 20, 'bold', 'center');
    line('A. Researcher', W / 2, 172, 13, '', 'center');
    line('Abstract', W / 2, 214, 10.5, 'bold', 'center');
    para(['We solve the one-dimensional heat equation on a finite slab and', 'compare an implicit scheme with the analytic series.'], 232);
    line('1  Governing equation', 108, 290, 13, 'bold');
    para(['Temperature T(x, t) in a slab of thickness L obeys'], 313);
    line('∂T        ∂²T', W / 2, 346, 12, 'italic', 'center'); line('—  =  α  —— ,      0 < x < L.', W / 2 - 14, 358, 12, 'italic', 'center'); line('(1)', 504, 352, 11, '', 'right');
    line('2  Numerical scheme', 108, 408, 13, 'bold');
    para(['We use backward Euler in time and central differences in space,', 'which is unconditionally stable for any Δt.'], 431);
    line('1', W / 2, 740, 10, '', 'center');
  } else {
    line('3  Results', 108, 150, 13, 'bold');
    para(['The error decays as O(Δx²) for fixed Δt.'], 173);
    line('2', W / 2, 740, 10, '', 'center');
  }
  return c.toDataURL('image/png').split(',')[1];
}

export function connectHost(_options?: unknown) {
  let ready: (c: any) => void = () => {}, open: (d: any) => void = () => {};
  let fileSnapshot: (() => { version: string; content: string }) | null = null;
  const api = {
    onReady(cb: (c: any) => void) { ready = cb; setTimeout(() => ready({ directory: '/demo/thesis', theme: {} }), 0); },
    onDirectory() {}, onFileSnapshot(cb: any) { fileSnapshot = cb; }, onFileSaved() {},
    onFileOpen(cb: (d: any) => void) { open = cb; setTimeout(() => open({ path: 'main.tex', name: 'main.tex', encoding: 'text', readOnly: false, content: SOURCE }), 30); },
    reportFileChange() {}, reportFileUnsupported() {}, requestFileSave() {}, dispose() {},
    async serviceRequest({ path, query, body }: { path: string; query?: Record<string, string>; body?: string }) {
      const ok = (body: object) => ({ status: 200, body: JSON.stringify(body) });
      if (path === '/compile') {
        if (!compiled || JSON.parse(body || '{}').force) compiled++; await sleep(compiled === 1 ? 500 : 0);
        return ok({ id: 'demo', status: 'ready', pages: 2, sizes: [[W, H], [W, H]], revision: String(compiled), error: null, savedPdf: null,
          log: 'This is XeTeX, Version 3.141592653 (MiKTeX)\n(main.tex\nLaTeX2e <2024-11-01>\n(article.cls) (amsmath.sty)\nOutput written on main.pdf (2 pages).\nTranscript written on main.log.' });
      }
      if (path === '/status') return ok({ id: 'demo', status: 'ready', pages: 2, sizes: [[W, H], [W, H]], revision: String(compiled), log: '' });
      if (path === '/page') return ok({ image: pagePng(Number(query?.page) + 1) });
      if (path === '/locate') { const hit = LOCATE[(arguments as any)[0]?.body && 0] ; void hit; return ok({}); }
      if (path === '/overleaf/projects') return ok({ projects: [{ id: 'a'.repeat(24), name: 'Heat conduction paper' }, { id: 'b'.repeat(24), name: 'Thesis, chapter 3' }] });
      return ok({});
    },
  };
  // /locate needs the request body, so wrap serviceRequest.
  const base = api.serviceRequest;
  api.serviceRequest = async (req: any) => {
    if (req.path === '/locate') {
      const b = JSON.parse(req.body);
      if (b.direction === 'view') { const [page, y] = LOCATE[b.line] ?? [1, .3]; return { status: 200, body: JSON.stringify({ page, x: .32, y }) }; }
      return { status: 200, body: JSON.stringify({ line: 16 }) };
    }
    return base(req);
  };
  void fileSnapshot;
  return api;
}
export function createFileSaveTracker(_v: string | null) {
  let saved: string | null = _v;
  return { observe: (v: string) => ({ version: v, dirty: v !== saved }), markSaved: (v: string) => { saved = v; return false; } };
}
export function applyHostReady(_c: unknown, _root: HTMLElement) {}
