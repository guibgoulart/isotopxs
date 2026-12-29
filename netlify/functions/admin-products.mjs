// API de produtos e estoque do painel (admin.html). Tudo aqui exige sessão de admin.
//   GET    → catálogo completo (com estoque) + histórico de movimentações.
//   POST   → { product } cria.
//   PATCH  → { id, rev, product } edita · { id, stock } acerta estoque · { id, move } reordena.
//   DELETE → { id } remove.
// Toda resposta de sucesso traz o catálogo inteiro atualizado, pra tela nunca ficar pra trás.
import { isAdmin } from './lib/admin-auth.mjs';
import { CatalogError, loadCatalog, mutateCatalog } from './lib/catalog-store.mjs';
import { adjustStock, createProduct, editProduct, moveProduct, removeProduct } from './lib/product-admin.mjs';
import { withErrorReporting } from './lib/sentry.mjs';

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });
}

function apply(method, doc, body) {
  if (method === 'POST') return createProduct(doc, body.product);
  if (method === 'DELETE') return removeProduct(doc, body.id);
  if (body.stock) return adjustStock(doc, body.id, body.stock);
  if (body.move === 'up' || body.move === 'down') return moveProduct(doc, body.id, body.move);
  if (body.product) return editProduct(doc, body.id, body.rev, body.product);
  throw new CatalogError('Nada pra atualizar.');
}

export default withErrorReporting(async (req) => {
  if (!isAdmin(req)) return json({ error: 'Não autorizado' }, 401);

  if (req.method === 'GET') {
    const { products, movements } = await loadCatalog();
    return json({ products, movements });
  }
  if (!['POST', 'PATCH', 'DELETE'].includes(req.method)) return json({ error: 'Método não permitido' }, 405);

  // Mesma segunda camada contra CSRF de admin-orders.mjs.
  if (!(req.headers.get('content-type') || '').includes('application/json')) {
    return json({ error: 'Content-Type precisa ser application/json' }, 415);
  }
  let body = null;
  try {
    body = await req.json();
  } catch {
    body = null;
  }
  if (!body || typeof body !== 'object') return json({ error: 'JSON inválido' }, 400);

  try {
    const { doc, value } = await mutateCatalog((current) => ({ value: apply(req.method, current, body) }));
    return json({ products: doc.products, movements: doc.movements, id: value ? value.id : null });
  } catch (err) {
    if (err instanceof CatalogError) return json({ error: err.message }, err.status);
    throw err;
  }
}, 'admin-products');
