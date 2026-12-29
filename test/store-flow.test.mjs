// Fluxo inteiro da loja chamando as functions de verdade: painel → vitrine → frete → checkout →
// webhook → estoque. Só o Blobs e a API do Mercado Pago são falsos.
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { startMockBlobs } from '../scripts/mock-blobs.mjs';

for (const key of ['POSTHOG_API_KEY', 'SENTRY_DSN', 'RESEND_API_KEY', 'BAND_NOTIFY_WHATSAPP', 'MELHOR_ENVIO_TOKEN', 'LOGGI_INTEGRATION_CODE', 'MP_WEBHOOK_SECRET']) delete process.env[key];
Object.assign(process.env, {
  ADMIN_PASSWORD: 'senha-de-teste-bem-longa', ADMIN_SESSION_SECRET: 'x'.repeat(48),
  MP_ACCESS_TOKEN: 'TEST-falso', MP_API_BASE: 'http://mp.falso', ORIGIN_CEP: '91910001', SITE_URL: 'http://localhost:8888',
});

const load = async (name) => (await import(`../netlify/functions/${name}.mjs`)).default;
const fn = {
  products: await load('admin-products'), orders: await load('admin-orders'), upload: await load('admin-image'),
  image: await load('product-image'), catalog: await load('catalog'), quote: await load('shipping-quote'),
  checkout: await load('create-preference'), webhook: await load('mp-webhook'), status: await load('order-status'),
};
const { createSessionToken, SESSION_COOKIE } = await import('../netlify/functions/lib/admin-auth.mjs');

let blobs;
let payment; // o que a API do Mercado Pago "responde"
const realFetch = globalThis.fetch;
before(async () => {
  blobs = await startMockBlobs();
  globalThis.fetch = async (url, init) => {
    if (!String(url).startsWith('http://mp.falso')) return realFetch(url, init);
    const body = String(url).includes('/v1/payments/') ? payment : { id: 'pref', init_point: 'http://mp.falso/pagar' };
    return Response.json(body);
  };
});
after(() => { globalThis.fetch = realFetch; return blobs.stop(); });
beforeEach(() => blobs.clear());

async function call(handler, method, { body, admin, query = '', type = 'application/json', raw } = {}) {
  const headers = {};
  if (admin) headers.cookie = `${SESSION_COOKIE}=${createSessionToken()}`;
  if (method !== 'GET') headers['content-type'] = type;
  const res = await handler(new Request(`http://localhost/x${query}`, { method, headers, body: raw ?? (body && JSON.stringify(body)) }), {});
  const text = await res.clone().text();
  let data = null;
  try { data = JSON.parse(text); } catch { /* imagem */ }
  return { status: res.status, data, res, text };
}
const admin = (method, body) => call(fn.products, method, { admin: true, body });

const SHIRT = {
  name: 'Camiseta Nova', price_cents: 8000, weight_g: 200, dims_cm: { length: 30, width: 25, height: 3 },
  sizes: ['P', 'M'], active: true, service_fee: true,
};
const BUYER = { name: 'Fulana Teste', email: 'fulana@example.com', phone: '51999990000', address: { street: 'Rua A', number: '1', district: 'Centro', city: 'Porto Alegre', state: 'RS' } };

async function newShirt(counts = { P: 5, M: 1 }) {
  const { data } = await admin('POST', { product: SHIRT });
  const change = Object.fromEntries(Object.entries(counts).map(([size, to]) => [size, { from: null, to }]));
  assert.equal((await admin('PATCH', { id: data.id, stock: { track: true, counts: change } })).status, 200);
  return data.id;
}
const stockOf = async (id) => (await admin('GET')).data.products.find((p) => p.id === id).stock;
const buy = (items, extra) => call(fn.checkout, 'POST', { body: { items, shipping: { destinationCep: '90010000', optionId: 'retirada_poa' }, buyer: BUYER, ...extra } });
async function pay(orderId, status = 'approved') {
  payment = { id: 1, status, external_reference: orderId };
  return call(fn.webhook, 'POST', { body: { type: 'payment', data: { id: '1' } } });
}

test('sem sessão, nenhuma rota do painel responde nem altera nada', async () => {
  for (const handler of [fn.products, fn.upload, fn.orders]) {
    for (const method of ['GET', 'POST', 'PATCH', 'DELETE']) {
      assert.equal((await call(handler, method, { body: method === 'GET' ? undefined : { product: SHIRT } })).status, 401);
    }
  }
  assert.equal(blobs.stats.puts, 0);
});

test('loja recém-publicada, sem ninguém ter mexido no painel: vende como antes', async () => {
  const { data } = await call(fn.catalog, 'GET');
  const product = data.products.find((p) => p.id === 'cd');
  assert.ok(product && !product.sold_out);
  const { status, data: order } = await buy([{ id: 'cd', qty: 20 }]);
  assert.equal(status, 200);
  await pay(order.order_id);
  assert.equal((await call(fn.status, 'GET', { query: `?order=${order.order_id}` })).data.status, 'paid');
  assert.equal(blobs.has('catalog'), false, 'vender sem controle de estoque não cria catálogo no Blobs');
});

test('produto criado no painel aparece na loja, é vendido, baixa uma vez só, e volta se cancelar', async () => {
  const id = await newShirt();
  const { data, res, text } = await call(fn.catalog, 'GET');
  assert.ok(data.products.some((p) => p.id === id && !p.sold_out));
  assert.doesNotMatch(text, /"stock"|movements|"rev"/);
  assert.match(res.headers.get('netlify-cdn-cache-control'), /max-age=30/);

  const quote = await call(fn.quote, 'POST', { body: { items: [{ id, qty: 1, size: 'M' }], destinationCep: '01310100' } });
  assert.equal(quote.status, 200);
  assert.equal(quote.data.options[0].service_fee_cents, 1000);

  const { data: order } = await buy([{ id, qty: 1, size: 'M' }]);
  assert.deepEqual(await stockOf(id), { P: 5, M: 1 }, 'checkout aberto não segura estoque');
  await pay(order.order_id);
  await pay(order.order_id);
  assert.deepEqual(await stockOf(id), { P: 5, M: 0 });

  assert.deepEqual((await call(fn.catalog, 'GET')).data.products.find((p) => p.id === id).sold_out_sizes, ['M']);
  const refused = await buy([{ id, qty: 1, size: 'M' }]);
  assert.deepEqual([refused.status, refused.data.code], [409, 'out_of_stock']);

  const cancelled = await call(fn.orders, 'PATCH', { admin: true, body: { id: order.order_id, status: 'cancelled' } });
  assert.equal(cancelled.data.stock_action, 'return');
  assert.deepEqual(await stockOf(id), { P: 5, M: 1 });
});

test('pagamento recusado não mexe no estoque', async () => {
  const id = await newShirt();
  const { data: order } = await buy([{ id, qty: 1, size: 'M' }]);
  await pay(order.order_id, 'rejected');
  assert.deepEqual(await stockOf(id), { P: 5, M: 1 });
});

test('preço subiu com a página aberta: não cobra a mais; baixou ou página antiga: segue', async () => {
  const id = await newShirt();
  const items = [{ id, qty: 1, size: 'P' }];
  const { rev } = (await admin('GET')).data.products.find((p) => p.id === id);
  assert.equal((await admin('PATCH', { id, rev, product: { price_cents: 9000 } })).status, 200);

  const up = await buy(items, { expected_total_cents: 8000 });
  assert.deepEqual([up.status, up.data.code], [409, 'total_changed']);
  assert.equal((await buy(items, { expected_total_cents: 9000 })).status, 200);
  assert.equal((await buy(items, { expected_total_cents: 9500 })).status, 200);
  assert.equal((await buy(items)).status, 200);
});

test('produto escondido ou removido sai da loja e o checkout recusa', async () => {
  const id = await newShirt();
  await admin('PATCH', { id, rev: 1, product: { active: false } });
  assert.ok(!(await call(fn.catalog, 'GET')).data.products.some((p) => p.id === id));
  assert.equal((await buy([{ id, qty: 1, size: 'P' }])).data.code, 'cart_invalid');
  assert.equal((await admin('DELETE', { id })).status, 200);
  assert.equal((await admin('DELETE', { id })).status, 404);
});

test('página pública do pedido não mostra nada de estoque', async () => {
  const id = await newShirt({ P: 0, M: 1 });
  const { data: order } = await buy([{ id, qty: 1, size: 'M' }]);
  await pay(order.order_id);
  assert.doesNotMatch((await call(fn.status, 'GET', { query: `?order=${order.order_id}` })).text, /stock/);
});

test('admin-products: recusa método, content-type e corpo inválidos', async () => {
  assert.equal((await admin('PUT', {})).status, 405);
  assert.equal((await call(fn.products, 'POST', { admin: true, type: 'text/plain', raw: '{}' })).status, 415);
  assert.equal((await call(fn.products, 'POST', { admin: true, raw: 'x' })).status, 400);
  assert.equal((await admin('PATCH', { id: 'cd' })).status, 400);
});

test('foto: aceita imagem de verdade, serve igual, recusa SVG/HTML disfarçado', async () => {
  const jpg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from('conteudo da foto')]);
  const up = await call(fn.upload, 'POST', { admin: true, type: 'image/jpeg', raw: jpg });
  assert.equal(up.status, 201);
  const served = await fn.image(new Request(`http://localhost${up.data.url}`), {});
  assert.equal(served.headers.get('content-type'), 'image/jpeg');
  assert.deepEqual(Buffer.from(await served.arrayBuffer()), jpg);

  const created = await admin('POST', { product: { ...SHIRT, image: up.data.url } });
  assert.equal(created.status, 200, 'o endereço devolvido é aceito no produto');

  const svg = await call(fn.upload, 'POST', { admin: true, type: 'image/png', raw: '<svg onload="alert(1)"/>' });
  assert.equal(svg.status, 415);
  assert.equal((await call(fn.upload, 'POST', { admin: true, type: 'text/html', raw: jpg })).status, 415);
  assert.equal((await call(fn.upload, 'POST', { admin: true, type: 'image/jpeg', raw: Buffer.concat([jpg, Buffer.alloc(3 * 1024 * 1024)]) })).status, 413);
  for (const id of ['', '../orders', 'a.jpg', `${'0'.repeat(32)}.jpg`]) {
    assert.equal((await call(fn.image, 'GET', { query: `?id=${encodeURIComponent(id)}` })).status, 404);
  }
});
