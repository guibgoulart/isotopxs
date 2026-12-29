// Upload de foto de produto pelo painel. Corpo = os bytes da imagem (o painel já reduz antes de
// mandar). Devolve { url } pra salvar no produto.
import { createHash } from 'node:crypto';
import { isAdmin } from './lib/admin-auth.mjs';
import { withStore } from './lib/blob-store.mjs';
import { withErrorReporting } from './lib/sentry.mjs';

const MAX_BYTES = 3 * 1024 * 1024;

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });
}

// Decide o tipo pelos bytes, não pelo que o navegador diz. SVG fica de fora de propósito: pode
// carregar script.
export function imageExtension(bytes) {
  const starts = (...sig) => sig.every((b, i) => bytes[i] === b);
  if (starts(0xff, 0xd8, 0xff)) return 'jpg';
  if (starts(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return 'png';
  if (starts(0x52, 0x49, 0x46, 0x46) && [0x57, 0x45, 0x42, 0x50].every((b, i) => bytes[8 + i] === b)) return 'webp';
  return null;
}

export default withErrorReporting(async (req) => {
  if (!isAdmin(req)) return json({ error: 'Não autorizado' }, 401);
  if (req.method !== 'POST') return json({ error: 'Método não permitido' }, 405);
  // image/* não sai de <form> de outro site (ver nota de CSRF em admin-orders.mjs).
  if (!(req.headers.get('content-type') || '').startsWith('image/')) {
    return json({ error: 'Manda um arquivo de imagem' }, 415);
  }
  const bytes = new Uint8Array(await req.arrayBuffer());
  if (bytes.length > MAX_BYTES) return json({ error: 'Foto grande demais (máximo 3 MB)' }, 413);
  const extension = imageExtension(bytes);
  if (!extension) return json({ error: 'Formato não aceito. Usa JPG, PNG ou WebP.' }, 415);

  const id = `${createHash('sha256').update(bytes).digest('hex').slice(0, 32)}.${extension}`;
  await withStore('product-images', (s) => s.set(id, bytes.buffer));
  return json({ url: `/.netlify/functions/product-image?id=${id}` }, 201);
}, 'admin-image');
