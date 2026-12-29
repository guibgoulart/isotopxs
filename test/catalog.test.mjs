import { test } from 'node:test';
import assert from 'node:assert/strict';
import catalogPkg from '../netlify/functions/lib/catalog.js';

const { products: seed, priceCartItems, getProduct, lineItemName, publicProduct, cartProblem } = catalogPkg;

// Produtos de mentira: preço e o que está à venda mudam no painel, não podem quebrar teste.
const shirt = (extra) => ({
  id: 'camiseta', name: 'Camiseta', thumb_label: 'CAMISETA', price_cents: 7000, weight_g: 200,
  dims_cm: { length: 30, width: 25, height: 3 }, active: true, sizes: ['P', 'M', 'G'], stock: null, ...extra,
});
const cd = (extra) => ({
  id: 'cd', name: 'CD', thumb_label: 'CD', price_cents: 3500, weight_g: 100,
  dims_cm: { length: 14, width: 12, height: 1 }, active: true, stock: null, ...extra,
});
const PRODUCTS = [shirt(), cd(), cd({ id: 'escondido', active: false })];

test('priceCartItems soma subtotal e peso de itens válidos', () => {
  const { lineItems, subtotalCents, totalWeightG, errors } = priceCartItems([
    { id: 'camiseta', qty: 3, size: 'P' },
    { id: 'cd', qty: 1 },
  ], PRODUCTS);
  assert.deepEqual(errors, []);
  assert.equal(lineItems.length, 2);
  assert.equal(subtotalCents, 7000 * 3 + 3500);
  assert.equal(totalWeightG, 200 * 3 + 100);
});

test('priceCartItems ignora o preço mandado pelo cliente — só usa o do catálogo', () => {
  const { lineItems, subtotalCents } = priceCartItems([{ id: 'cd', qty: 1, price_cents: 1 }], PRODUCTS);
  assert.equal(lineItems[0].product.price_cents, 3500);
  assert.equal(subtotalCents, 3500);
});

test('priceCartItems rejeita produto inexistente ou fora de venda', () => {
  for (const id of ['nao-existe', 'escondido', undefined]) {
    const { lineItems, errors } = priceCartItems([{ id, qty: 1 }], PRODUCTS);
    assert.equal(lineItems.length, 0, `id=${id}`);
    assert.equal(errors.length, 1, `id=${id}`);
  }
  assert.equal(getProduct(PRODUCTS, 'escondido'), null);
});

test('priceCartItems rejeita quantidade zero, negativa ou acima do limite', () => {
  for (const qty of [0, -1, 21, NaN, 'x']) {
    const { lineItems, errors } = priceCartItems([{ id: 'cd', qty }], PRODUCTS);
    assert.equal(lineItems.length, 0, `qty=${qty} deveria ser rejeitada`);
    assert.equal(errors.length, 1, `qty=${qty} deveria gerar 1 erro`);
  }
});

// Comportamento real (não necessariamente o ideal): Math.floor roda ANTES da validação, então
// qty fracionária não é rejeitada — é truncada silenciosamente. Sem risco financeiro (o preço é
// sempre calculado sobre a qty já truncada), mas documentado aqui pra não virar surpresa.
test('priceCartItems trunca quantidade fracionária em vez de rejeitar', () => {
  const { lineItems, errors, subtotalCents } = priceCartItems([{ id: 'cd', qty: 1.9 }], PRODUCTS);
  assert.equal(errors.length, 0);
  assert.equal(lineItems[0].qty, 1);
  assert.equal(subtotalCents, 3500);
});

test('priceCartItems trata carrinho vazio ou malformado sem lançar', () => {
  for (const items of [[], null, undefined, 'x', [null]]) assert.deepEqual(priceCartItems(items, PRODUCTS).lineItems, []);
});

test('produto com tamanhos exige um tamanho do catálogo; sem tamanhos, ignora', () => {
  for (const size of [undefined, '', 'XG', 'G1', 'GG']) {
    const { lineItems, errors } = priceCartItems([{ id: 'camiseta', qty: 1, size }], PRODUCTS);
    assert.equal(lineItems.length, 0, `size=${size} deveria ser recusado`);
    assert.match(errors[0], /Tamanho inválido/);
  }
  const ok = priceCartItems([{ id: 'camiseta', qty: 2, size: 'g' }, { id: 'cd', qty: 1, size: 'M' }], PRODUCTS);
  assert.deepEqual(ok.errors, []);
  assert.equal(lineItemName(ok.lineItems[0]), 'Camiseta (tamanho G)');
  assert.equal(ok.lineItems[1].size, null);
  assert.equal(lineItemName(ok.lineItems[1]), 'CD');
});

test('estoque: sem controle vende sem limite; com controle, recusa esgotado e quantidade maior que a que tem', () => {
  assert.deepEqual(priceCartItems([{ id: 'cd', qty: 20 }], PRODUCTS).stockErrors, []);

  const products = [shirt({ stock: { P: 0, M: 3, G: 1 } }), cd({ stock: { unico: 2 } })];
  assert.deepEqual(priceCartItems([{ id: 'camiseta', qty: 3, size: 'M' }, { id: 'cd', qty: 2 }], products).stockErrors, []);
  assert.match(priceCartItems([{ id: 'camiseta', qty: 1, size: 'P' }], products).stockErrors[0], /Camiseta \(tamanho P\) esgotou/);
  assert.equal(priceCartItems([{ id: 'cd', qty: 3 }], products).stockErrors.length, 1);
});

test('estoque: linhas repetidas da mesma peça somam (não dá pra furar dividindo o pedido)', () => {
  const products = [shirt({ stock: { P: 0, M: 3, G: 1 } })];
  const { stockErrors } = priceCartItems([{ id: 'camiseta', qty: 2, size: 'M' }, { id: 'camiseta', qty: 2, size: 'm' }], products);
  assert.equal(stockErrors.length, 1);
});

test('mensagem de falta de estoque não revela quantas unidades existem', () => {
  const [message] = priceCartItems([{ id: 'cd', qty: 9 }], [cd({ stock: { unico: 7 } })]).stockErrors;
  assert.doesNotMatch(message, /7/);
});

test('cartProblem: null quando está ok, 400 pra carrinho inválido, 409 pra estoque', () => {
  assert.equal(cartProblem(priceCartItems([{ id: 'cd', qty: 1 }], PRODUCTS)), null);
  assert.deepEqual([400, 'cart_invalid'], (({ status, body }) => [status, body.code])(cartProblem(priceCartItems([], PRODUCTS))));
  const out = cartProblem(priceCartItems([{ id: 'cd', qty: 1 }], [cd({ stock: { unico: 0 } })]));
  assert.deepEqual([409, 'out_of_stock'], [out.status, out.body.code]);
});

test('publicProduct: diz o que esgotou, nunca quanto tem', () => {
  const some = publicProduct(shirt({ stock: { P: 0, M: 37, G: 41 }, rev: 9, service_fee: true }));
  assert.equal(some.sold_out, false);
  assert.deepEqual(some.sold_out_sizes, ['P']);
  const json = JSON.stringify(some);
  for (const leak of ['stock', '37', '41', 'rev', 'weight']) assert.ok(!json.includes(leak), `vazou ${leak}`);

  assert.equal(publicProduct(shirt({ stock: { P: 0, M: 0, G: 0 } })).sold_out, true);
  assert.equal(publicProduct(cd({ stock: { unico: 0 } })).sold_out, true);
  assert.equal(publicProduct(cd()).sold_out, false, 'sem controle de estoque nunca esgota');
});

test('data/products.json (semente e reserva) segue válido', () => {
  for (const p of seed) {
    assert.ok(p.id && p.name && Number.isInteger(p.price_cents) && p.weight_g > 0 && p.dims_cm, p.id);
    assert.equal(typeof p.active, 'boolean', p.id);
    assert.ok(!('stock' in p), 'arquivo é público: quantidade em estoque não pode entrar aqui');
  }
});
