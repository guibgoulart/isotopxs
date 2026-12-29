import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { startMockBlobs } from '../scripts/mock-blobs.mjs';
import { CatalogError, loadCatalog, mutateCatalog, logMovement } from '../netlify/functions/lib/catalog-store.mjs';
import catalogPkg from '../netlify/functions/lib/catalog.js';

let blobs;
before(async () => { blobs = await startMockBlobs(); });
after(() => blobs.stop());
beforeEach(() => { blobs.clear(); Object.assign(blobs.stats, { puts: 0, conflicts: 0 }); });

const setPrice = (price) => (doc) => {
  doc.products[0].price_cents = price;
  return { value: price };
};

test('sem nada salvo no painel vale o products.json, sem estoque controlado (loja igual a antes)', async () => {
  const { products } = await loadCatalog();
  assert.deepEqual(products.map((p) => [p.id, p.price_cents, p.active]), catalogPkg.products.map((p) => [p.id, p.price_cents, p.active]));
  assert.ok(products.every((p) => p.stock === null));
  assert.equal(blobs.has('catalog'), false, 'só ler não grava nada');
});

test('primeira edição grava o catálogo e não mexe na semente em memória', async () => {
  const original = catalogPkg.products[0].price_cents;
  await mutateCatalog(setPrice(123456));
  assert.equal((await loadCatalog()).products[0].price_cents, 123456);
  assert.equal(catalogPkg.products[0].price_cents, original);
});

test('changed: false não grava; erro dentro da alteração também não', async () => {
  await mutateCatalog(() => ({ changed: false }));
  await assert.rejects(mutateCatalog((doc) => { doc.products = []; throw new CatalogError('não'); }), /não/);
  assert.equal(blobs.stats.puts, 0);
});

test('alterações simultâneas: nenhuma se perde', async () => {
  await mutateCatalog(setPrice(0)); // cria o documento
  await Promise.all(Array.from({ length: 5 }, () => mutateCatalog((doc) => {
    doc.products[0].price_cents += 1;
    return {};
  })));
  assert.equal((await loadCatalog()).products[0].price_cents, 5);
  assert.ok(blobs.stats.conflicts > 0, 'o teste só vale se houve conflito de verdade');
});

test('duas primeiras edições simultâneas (documento ainda não existe): as duas ficam', async () => {
  await Promise.all([
    mutateCatalog((doc) => { doc.products[0].name = 'A'; return {}; }),
    mutateCatalog((doc) => { doc.products[1].name = 'B'; return {}; }),
  ]);
  const { products } = await loadCatalog();
  assert.deepEqual([products[0].name, products[1].name], ['A', 'B']);
});

// O @netlify/blobs 10 diz `modified: true` nestes casos (ver writeLanded).
test('escrita recusada com 409 não passa por sucesso: tenta de novo', async () => {
  await mutateCatalog(setPrice(100));
  blobs.failNextPut('site:catalog', 409);
  await mutateCatalog(setPrice(200));
  assert.equal((await loadCatalog()).products[0].price_cents, 200);
});

test('histórico guarda no máximo 300 movimentações, mais recentes primeiro', () => {
  const doc = { movements: [] };
  for (let i = 0; i < 350; i += 1) logMovement(doc, { delta: i });
  assert.equal(doc.movements.length, 300);
  assert.equal(doc.movements[0].delta, 349);
});
