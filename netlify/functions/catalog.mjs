// Catálogo público da loja: só os produtos à venda e só os campos de publicProduct (lib/catalog.js).
// Quantidade em estoque nunca sai daqui, só "esgotado". Se esta function falhar, o navegador cai
// pro data/products.json (ver loadCatalog em assets/js/cart-widget.js).
import catalogPkg from './lib/catalog.js';
import { loadCatalog } from './lib/catalog-store.mjs';
import { withErrorReporting } from './lib/sentry.mjs';

const { publicProduct } = catalogPkg;

export default withErrorReporting(async (req) => {
  if (req.method !== 'GET') {
    return new Response(JSON.stringify({ error: 'Método não permitido' }), { status: 405, headers: { 'Content-Type': 'application/json' } });
  }
  const { products } = await loadCatalog();
  return new Response(JSON.stringify({ products: products.filter((p) => p.active !== false).map(publicProduct) }), {
    headers: {
      'Content-Type': 'application/json',
      'Cache-Control': 'public, max-age=0, must-revalidate',
      // 30 s na CDN: segura um pico de visitas sem chamar a function a cada uma. Mudança no painel
      // demora no máximo isso pra aparecer, e o checkout confere preço e estoque de novo.
      'Netlify-CDN-Cache-Control': 'public, max-age=30',
    },
  });
}, 'catalog');
