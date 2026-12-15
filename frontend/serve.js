/**
 * Zero-dependency static file server for the Farmer Portal frontend.
 * Not a build step — just serves the plain HTML/CSS/JS files as-is.
 * Usage: node serve.js [port]   (default port 5173)
 */
const http = require('http');
const fs = require('fs');
const path = require('path');

const PORT = Number(process.argv[2]) || 5173;
const ROOT = __dirname;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

const server = http.createServer((req, res) => {
  let reqPath = decodeURIComponent(req.url.split('?')[0]);
  if (reqPath === '/') reqPath = '/index.html';
  // หน้าเว็บจังหวัด — เหมือน rewrite ใน render.yaml (/province, /province/<ชื่อจังหวัด> → province.html)
  if (/^\/province(\/[a-z-]+)?\/?$/.test(reqPath)) reqPath = '/province.html';

  const filePath = path.join(ROOT, reqPath);
  // Prevent path traversal outside the frontend directory.
  if (!filePath.startsWith(ROOT)) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }

  fs.readFile(filePath, (err, data) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('404 Not Found: ' + reqPath);
      return;
    }
    const ext = path.extname(filePath);
    res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
    res.end(data);
  });
});

server.listen(PORT, () => {
  console.log(`[frontend] Farmer Portal served at http://localhost:${PORT}`);
});
