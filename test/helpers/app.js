// This app the way it runs on cloudflare: files in assets/ served as is (a
// page without its .html, like /docs for docs.html),
// except / which runs the worker first (run_worker_first = ["/"]), and
// everything else through the real worker, on blogroll.localhost. Other
// hosts get pages[path](port), for a blog with the embed on it.
import { createServer } from 'node:http'
import { readFileSync } from 'node:fs'
import worker from '../../worker/index.js'

const TYPES = { js: 'text/javascript', css: 'text/css', html: 'text/html', woff2: 'font/woff2', svg: 'image/svg+xml' }

const asset = path => {
  const file = path === '/' ? '/index.html' : path.includes('.') ? path : `${path}.html`
  if (file.includes('..')) return null
  try { return { body: readFileSync(`assets${file}`), type: TYPES[file.split('.').pop()] || 'application/octet-stream' } } catch { return null }
}

// env.ASSETS as cloudflare gives it: the real files in assets/, / is index.html.
// files maps a path to text to serve instead, or null for missing
export const assetsBinding = (files = {}) => ({
  fetch: async req => {
    const path = new URL(req.url).pathname
    if (Object.hasOwn(files, path)) {
      return files[path] === null
        ? new Response('not found', { status: 404 })
        : new Response(files[path], { headers: { 'content-type': 'text/plain' } })
    }
    const file = asset(path)
    return file
      ? new Response(file.body, { headers: { 'content-type': file.type } })
      : new Response('not found', { status: 404 })
  }
})

export const serveApp = async (env, pages = {}) => {
  env = { ASSETS: assetsBinding(), ...env }
  const server = createServer(async (req, res) => {
    const host = req.headers.host
    const path = new URL(req.url, 'http://x').pathname
    if (host.startsWith('blogroll.')) {
      const file = path !== '/' && asset(path)
      if (file) {
        res.writeHead(200, { 'content-type': file.type })
        return res.end(file.body)
      }
      // headers go through too, as cloudflare passes them: the page's
      // x-toilet-paper header has to reach the worker
      const response = await worker.fetch(new Request(`http://${host}${req.url}`, { headers: req.headers }), env)
      res.writeHead(response.status, Object.fromEntries(response.headers))
      return res.end(await response.text())
    }
    const page = pages[path]
    if (!page) { res.writeHead(404); return res.end() }
    res.writeHead(200, { 'content-type': 'text/html' })
    res.end(page(server.address().port))
  })
  await new Promise(resolve => server.listen(0, resolve))
  const port = server.address().port
  return {
    port,
    at: (name, path = '/') => `http://${name}.localhost:${port}${path}`,
    // a browser holds keep-alive connections open, and close waits for every
    // one: cut them, or the first test hangs on its way out
    close: () => new Promise(resolve => { server.close(resolve); server.closeAllConnections() })
  }
}
