// TESTE DESCARTÁVEL, nunca vai pra master. blob-store.mjs aqui usa getDeployStore: os dados só
// existem neste deploy, separados dos da loja.
import { withStore } from './lib/blob-store.mjs';
import { loadCatalog, mutateCatalog } from './lib/catalog-store.mjs';
import { createOrder, updateOrder, getOrder } from './lib/orders-store.mjs';
import { settleOrderStock } from './lib/stock.mjs';

export default async (req) => {
  const q = new URL(req.url).searchParams;
  const op = q.get('op'); const id = q.get('id');
  const t0 = Date.now(); let out;
  try {
    if (op === 'raw') {
      const first = await withStore('raw', (s) => s.set('k', '1', { onlyIfNew: true }));
      const again = await withStore('raw', (s) => s.set('k', '2', { onlyIfNew: true }));
      const { etag } = await withStore('raw', (s) => s.getWithMetadata('k'));
      const ok = await withStore('raw', (s) => s.set('k', '3', { onlyIfMatch: etag }));
      const stale = await withStore('raw', (s) => s.set('k', '4', { onlyIfMatch: etag }));
      out = { node: process.version, first, again, ok, stale, final: await withStore('raw', (s) => s.get('k')) };
    } else if (op === 'name') {
      await mutateCatalog((doc) => { doc.products[Number(id)].name = `N${id}`; return {}; }); out = 'ok';
    } else if (op === 'stock') {
      await mutateCatalog((doc) => { doc.products.find((p) => p.id === 'cd').stock = { unico: Number(id) }; return {}; }); out = 'ok';
    } else if (op === 'pay') {
      const before = (await getOrder(id)) || await createOrder({ id, status: 'pending', stock_state: null, items: [{ id: 'cd', name: 'CD', qty: 1 }] });
      out = (await settleOrderStock(before, await updateOrder(id, { status: 'paid' }))).order;
    } else if (op === 'cancel') {
      out = (await settleOrderStock(await getOrder(id), await updateOrder(id, { status: 'cancelled' }))).order;
    } else {
      const doc = await loadCatalog();
      out = { names: doc.products.slice(0, 3).map((p) => p.name), cd: doc.products.find((p) => p.id === 'cd').stock, movements: doc.movements.length };
    }
  } catch (err) { out = { erro: `${err.name}: ${err.message}` }; }
  return Response.json({ out, ms: Date.now() - t0 });
};
