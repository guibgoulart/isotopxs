import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { startMockBlobs } from '../scripts/mock-blobs.mjs';
import { loadCatalog, mutateCatalog } from '../netlify/functions/lib/catalog-store.mjs';
import { settleOrderStock, stockAction } from '../netlify/functions/lib/stock.mjs';
import { createOrder, getOrder, updateOrder } from '../netlify/functions/lib/orders-store.mjs';

let blobs;
before(async () => { blobs = await startMockBlobs(); });
after(() => blobs.stop());

beforeEach(async () => {
  blobs.clear();
  await mutateCatalog((doc) => {
    doc.products = [
      { id: 'camiseta', name: 'Camiseta', sizes: ['P', 'M'], stock: { P: 5, M: 1 }, active: true },
      { id: 'cd', name: 'CD', stock: { unico: 10 }, active: true },
      { id: 'livre', name: 'Livre', stock: null, active: true },
    ];
    return {};
  });
});

const item = (id, qty, size) => ({ id, qty, size, name: id });
async function order(items, extra) {
  return createOrder({ id: randomUUID(), status: 'pending', stock_state: null, items, ...extra });
}
async function setStatus(o, status) {
  const beforeOrder = await getOrder(o.id);
  return settleOrderStock(beforeOrder, await updateOrder(o.id, { status }));
}
async function stock() {
  const { products } = await loadCatalog();
  return Object.fromEntries(products.map((p) => [p.id, p.stock]));
}

test('pagamento aprovado desconta cada item; produto sem controle não muda', async () => {
  const o = await order([item('camiseta', 2, 'P'), item('cd', 1), item('livre', 3)]);
  const { order: paid, action } = await setStatus(o, 'paid');
  assert.equal(action, 'take');
  assert.deepEqual(await stock(), { camiseta: { P: 3, M: 1 }, cd: { unico: 9 }, livre: null });
  assert.equal(paid.stock_state, 'taken');
  assert.deepEqual(paid.stock_short, []);
});

test('Mercado Pago repetindo a notificação não desconta de novo (em sequência e ao mesmo tempo)', async () => {
  const o = await order([item('cd', 2)]);
  const pending = await getOrder(o.id);
  const paid = await updateOrder(o.id, { status: 'paid' });
  await Promise.all(Array.from({ length: 4 }, () => settleOrderStock(pending, paid)));
  await setStatus(o, 'paid');
  await setStatus(o, 'shipped');
  await setStatus(o, 'delivered');
  assert.equal((await stock()).cd.unico, 8);
});

test('vários pedidos pagos no mesmo instante: todos descontados, nenhum se perde', async () => {
  const orders = await Promise.all(Array.from({ length: 5 }, () => order([item('cd', 1)])));
  const results = await Promise.all(orders.map((o) => setStatus(o, 'paid')));
  assert.ok(results.every((r) => r.order.stock_state === 'taken'), JSON.stringify(results.map((r) => r.order.stock_error)));
  assert.equal((await stock()).cd.unico, 5);
});

test('duas pessoas pagam a última peça: estoque para em 0 e o segundo pedido fica marcado', async () => {
  const [a, b] = await Promise.all([order([item('camiseta', 1, 'M')]), order([item('camiseta', 1, 'M')])]);
  const results = await Promise.all([setStatus(a, 'paid'), setStatus(b, 'paid')]);
  assert.equal((await stock()).camiseta.M, 0);
  const short = results.map((r) => r.order.stock_short).filter((s) => s.length);
  assert.deepEqual(short, [[{ id: 'camiseta', name: 'Camiseta', size: 'M', qty: 1 }]]);
});

test('cancelar devolve só o que saiu de verdade; voltar pra pago desconta de novo', async () => {
  const o = await order([item('camiseta', 3, 'M'), item('livre', 1)]); // só tem 1 M
  await setStatus(o, 'paid');
  assert.equal((await stock()).camiseta.M, 0);

  assert.equal((await setStatus(o, 'cancelled')).action, 'return');
  assert.equal((await stock()).camiseta.M, 1, 'não inventa as 2 que nunca existiram');
  await setStatus(o, 'cancelled');
  assert.equal((await stock()).camiseta.M, 1, 'cancelar de novo não devolve em dobro');

  assert.equal((await setStatus(o, 'paid')).action, 'take');
  assert.equal((await stock()).camiseta.M, 0);
});

test('devolução com produto removido, tamanho removido ou controle desligado não quebra nem inventa estoque', async () => {
  const o = await order([item('camiseta', 1, 'P'), item('cd', 1)]);
  await setStatus(o, 'paid');
  await mutateCatalog((doc) => {
    doc.products[0].sizes = ['M'];
    doc.products[0].stock = { M: 1 };
    doc.products.splice(1, 1);
    return {};
  });
  const { order: cancelled } = await setStatus(o, 'cancelled');
  assert.equal(cancelled.stock_state, 'returned');
  assert.deepEqual((await stock()).camiseta, { M: 1 });
});

test('pedido de antes do controle de estoque: já pago não desconta ao enviar nem devolve ao cancelar', async () => {
  const legacy = await createOrder({ id: randomUUID(), status: 'paid', items: [item('cd', 1)] });
  assert.equal((await setStatus(legacy, 'shipped')).action, null);
  assert.equal((await setStatus(legacy, 'cancelled')).action, null);
  assert.equal((await stock()).cd.unico, 10);

  const pendente = await createOrder({ id: randomUUID(), status: 'pending', items: [item('cd', 1)] });
  assert.equal((await setStatus(pendente, 'paid')).action, 'take', 'mas se foi pago depois, desconta');
});

test('falha ao gravar o estoque não lança, fica marcada no pedido e a próxima tentativa resolve', async () => {
  const o = await order([item('cd', 1)]);
  for (let i = 0; i < 8; i += 1) blobs.failNextPut('site:catalog', 409); // todas as tentativas
  const { order: failed } = await setStatus(o, 'paid');
  assert.equal(failed.stock_error, 'take');
  assert.equal(failed.status, 'paid', 'o pagamento fica confirmado mesmo assim');
  assert.equal((await stock()).cd.unico, 10);

  const { order: ok } = await setStatus(o, 'paid');
  assert.equal(ok.stock_error, null);
  assert.equal((await stock()).cd.unico, 9);
});

test('stockAction: pagamento recusado ou pendente não mexe no estoque', () => {
  for (const status of ['pending', 'failed', 'cancelled']) {
    assert.equal(stockAction({ status: 'pending' }, { status, stock_state: null }), null, status);
  }
});
