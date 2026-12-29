// Netlify Blobs falso, em memória, só pra teste. Diferente do BlobsServer oficial (que confere o ETag
// e grava em dois passos, com arquivo em disco), aqui a escrita condicional é atômica como em
// produção — dá pra testar vendas simultâneas de verdade. Também simula falhas do servidor.
import http from 'node:http';
import { createHash } from 'node:crypto';
import { setEnvironmentContext } from '@netlify/blobs';

export async function startMockBlobs() {
  const entries = new Map(); // "/site/site:loja/chave" → { body, etag }
  const failures = []; // próximas escritas que devem falhar: { status, match }
  const stats = { puts: 0, conflicts: 0 };

  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const url = new URL(req.url, 'http://localhost');
      const path = decodeURIComponent(url.pathname);
      const current = entries.get(path);
      const send = (status, headers = {}, body) => res.writeHead(status, headers).end(body);

      if (req.method === 'PUT') {
        stats.puts += 1;
        const failure = failures.findIndex((f) => path.includes(f.match));
        if (failure !== -1) return send(failures.splice(failure, 1)[0].status);
        const ifMatch = req.headers['if-match'];
        const refused = (req.headers['if-none-match'] === '*' && current) || (ifMatch && (!current || current.etag !== ifMatch));
        if (refused) {
          stats.conflicts += 1;
          return send(412);
        }
        const body = Buffer.concat(chunks);
        const etag = `"${createHash('sha256').update(body).digest('hex')}"`;
        entries.set(path, { body, etag });
        return send(200, { etag });
      }
      if (req.method === 'DELETE') {
        entries.delete(path);
        return send(204);
      }
      if (path.split('/').length <= 3) {
        const blobs = [...entries].filter(([p]) => p.startsWith(`${path}/`)).map(([p, e]) => ({ key: p.slice(path.length + 1), etag: e.etag, size: e.body.length }));
        return send(200, { 'content-type': 'application/json' }, JSON.stringify({ blobs, directories: [] }));
      }
      if (!current) return send(404);
      return send(200, { etag: current.etag }, current.body);
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}`;
  setEnvironmentContext({ edgeURL: url, uncachedEdgeURL: url, token: 'test-token', siteID: 'test-site' });

  return {
    stats,
    clear: () => entries.clear(),
    has: (store) => [...entries.keys()].some((p) => p.includes(`site:${store}/`)),
    failNextPut: (match, status) => failures.push({ match, status }),
    stop: () => new Promise((resolve) => { server.close(resolve); server.closeAllConnections(); }),
  };
}
