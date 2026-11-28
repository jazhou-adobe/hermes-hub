// PROTOTYPE · throwaway. Serves the Design Review viewer prototype and fake Revision contents the way the Hub would:
// the app on /, the copied design system on /ds/, and Revision contents under /r/<token>/ with the CSP sandbox header (#47).
// Run from the worktree root: PORT=4791 bun prototype/design-review-viewer/server.ts
import { networkInterfaces } from 'node:os';
import { fixture } from './fixtures';

const ROOT = import.meta.dir;
const DS = `${ROOT}/../../web/design-system`;
let devUp = true;

// Injected at the very start of <head>, before any design <meta> CSP or script (the probe shows this order runs).
const SHIM = `<script>(()=>{const mk=()=>{const m=new Map();return{getItem:k=>m.has(String(k))?m.get(String(k)):null,setItem:(k,v)=>{m.set(String(k),String(v))},removeItem:k=>{m.delete(String(k))},clear:()=>m.clear(),key:i=>[...m.keys()][i]??null,get length(){return m.size}}};for(const n of['localStorage','sessionStorage'])Object.defineProperty(window,n,{value:mk(),configurable:true});})();</script>`;
const BRIDGE = `<script>(()=>{const q=matchMedia('(prefers-color-scheme: dark)');const a=()=>{const r=document.documentElement,d=q.matches;r.dataset.theme=d?'dark':'light';r.classList.toggle('dark',d)};a();q.addEventListener('change',a);})();</script>`;

const server = Bun.serve({
  hostname: '0.0.0.0',
  port: Number(process.env.PORT ?? 4791),
  async fetch(req) {
    const url = new URL(req.url);
    const p = url.pathname;
    if (p === '/proto/dev') {
      if (req.method === 'POST') devUp = (await req.json()).up;
      return Response.json({ up: devUp });
    }
    if (p.startsWith('/r/')) {
      const [, , token, ...rest] = p.split('/');
      // token "dev-tt" stands for the preview proxy port of a dev server; it fails while the fake dev server is down.
      if (token === 'dev-tt' && !devUp) return new Response('upstream not responding', { status: 502 });
      const f = fixture(rest.join('/'));
      if (!f) return new Response('not found', { status: 404 });
      let body = f.body;
      const q = url.searchParams;
      if (f.type === 'text/html') {
        const inject = (q.get('shim') === '1' ? SHIM : '') + (q.get('bridge') === '1' ? BRIDGE : '');
        if (inject) body = body.replace('<head>', `<head>${inject}`);
      }
      const sandbox = `sandbox allow-scripts allow-forms allow-modals${q.get('popups') === '1' ? ' allow-popups' : ''}`;
      return new Response(body, {
        headers: {
          'content-type': f.type,
          'content-security-policy': `${sandbox}; frame-ancestors 'self'`,
          'access-control-allow-origin': '*',
          'cache-control': 'no-store',
        },
      });
    }
    if (p.startsWith('/ds/')) {
      const file = Bun.file(`${DS}/${p.slice(4)}`);
      return (await file.exists()) ? new Response(file) : new Response('not found', { status: 404 });
    }
    const rel = p === '/' ? 'index.html' : p.slice(1);
    const file = Bun.file(`${ROOT}/public/${rel}`);
    if (await file.exists()) return new Response(file, { headers: { 'cache-control': 'no-store' } });
    return new Response(Bun.file(`${ROOT}/public/index.html`)); // client-side routes
  },
});

const lan = Object.values(networkInterfaces()).flat().filter((i) => i && i.family === 'IPv4' && !i.internal).map((i) => `http://${i!.address}:${server.port}/`);
console.log(`DR viewer prototype on http://127.0.0.1:${server.port}/  · iPad: ${lan.join(', ')}`);
