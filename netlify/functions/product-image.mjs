// Serve as fotos de produto enviadas pelo painel (ver admin-image.mjs). O id é o hash do conteúdo:
// foto nova = id novo, então pode ficar em cache pra sempre.
import { withStore } from './lib/blob-store.mjs';
import { withErrorReporting } from './lib/sentry.mjs';

const TYPES = { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp' };

export default withErrorReporting(async (req) => {
  const id = new URL(req.url).searchParams.get('id') || '';
  const match = /^[a-f0-9]{32}\.(jpg|png|webp)$/.exec(id);
  const data = match && (await withStore('product-images', (s) => s.get(id, { type: 'arrayBuffer' })));
  if (!data) return new Response('Foto não encontrada', { status: 404, headers: { 'Cache-Control': 'no-store' } });
  return new Response(data, {
    headers: {
      'Content-Type': TYPES[match[1]],
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'public, max-age=31536000, immutable',
      'Netlify-CDN-Cache-Control': 'public, max-age=31536000, immutable',
    },
  });
}, 'product-image');
