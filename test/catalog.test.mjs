import { test } from 'node:test';
import assert from 'node:assert/strict';
import catalogPkg from '../netlify/functions/lib/catalog.js';

const { products, priceCartItems, getProduct, lineItemName } = catalogPkg;

// A camiseta está sem estoque (active: false), mas é o único produto com tamanho: os testes de
// tamanho a colocam à venda só durante a execução, pra regra seguir coberta quando ela voltar.
function withCamisetaOnSale(fn) {
  const camiseta = products.find((p) => p.id === 'camiseta');
  const { active } = camiseta;
  camiseta.active = true;
  try {
    fn();
  } finally {
    camiseta.active = active;
  }
}

test('priceCartItems soma subtotal e peso de itens válidos', () => {
  const { lineItems, subtotalCents, totalWeightG, errors } = priceCartItems([
    { id: 'cd', qty: 3 },
    { id: 'cd', qty: 1 },
  ]);

  const cd = getProduct('cd');

  assert.equal(errors.length, 0);
  assert.equal(lineItems.length, 2);
  assert.equal(subtotalCents, cd.price_cents * 4);
  assert.equal(totalWeightG, cd.weight_g * 4);
});

test('priceCartItems ignora o preço mandado pelo cliente — só usa o do catálogo', () => {
  const { lineItems, subtotalCents } = priceCartItems([
    { id: 'cd', qty: 1, price_cents: 1 },
  ]);

  assert.equal(lineItems[0].product.price_cents, getProduct('cd').price_cents);
  assert.equal(subtotalCents, getProduct('cd').price_cents);
});

test('priceCartItems rejeita id de produto inexistente', () => {
  const { lineItems, errors } = priceCartItems([{ id: 'produto-que-nao-existe', qty: 1 }]);
  assert.equal(lineItems.length, 0);
  assert.equal(errors.length, 1);
});

test('priceCartItems rejeita quantidade zero, negativa ou acima do limite', () => {
  for (const qty of [0, -1, 21]) {
    const { lineItems, errors } = priceCartItems([{ id: 'cd', qty }]);
    assert.equal(lineItems.length, 0, `qty=${qty} deveria ser rejeitada`);
    assert.equal(errors.length, 1, `qty=${qty} deveria gerar 1 erro`);
  }
});

// Comportamento real (não necessariamente o ideal): Math.floor roda ANTES da validação, então
// qty fracionária não é rejeitada — é truncada silenciosamente. Sem risco financeiro (o preço é
// sempre calculado sobre a qty já truncada), mas documentado aqui pra não virar surpresa.
test('priceCartItems trunca quantidade fracionária em vez de rejeitar', () => {
  const { lineItems, errors, subtotalCents } = priceCartItems([{ id: 'cd', qty: 1.9 }]);
  assert.equal(errors.length, 0);
  assert.equal(lineItems[0].qty, 1);
  assert.equal(subtotalCents, getProduct('cd').price_cents * 1);
});

test('priceCartItems trata carrinho vazio ou malformado sem lançar', () => {
  assert.deepEqual(priceCartItems([]).lineItems, []);
  assert.deepEqual(priceCartItems(null).lineItems, []);
  assert.deepEqual(priceCartItems(undefined).lineItems, []);
});

test('produto desativado no catálogo (active: false) não entra no carrinho', () => {
  const { lineItems, errors } = priceCartItems([{ id: 'adesivo', qty: 1 }]);
  assert.equal(lineItems.length, 0);
  assert.equal(errors.length, 1);
});

test('camiseta, quando à venda, exige tamanho do catálogo (P, M, G)', () => withCamisetaOnSale(() => {
  for (const size of [undefined, '', 'XG', 'G1', 'GG']) {
    const { lineItems, errors } = priceCartItems([{ id: 'camiseta', qty: 1, size }]);
    assert.equal(lineItems.length, 0, `size=${size} deveria ser recusado`);
    assert.match(errors[0], /Tamanho inválido/);
  }
  const ok = priceCartItems([{ id: 'camiseta', qty: 2, size: 'g' }]);
  assert.deepEqual(ok.errors, []);
  assert.equal(ok.lineItems[0].size, 'G');
  assert.equal(lineItemName(ok.lineItems[0]), 'Camiseta ISOTOPXS (tamanho G)');
}));

test('camiseta está sem estoque: o servidor recusa mesmo se o carrinho mandar', () => {
  assert.equal(getProduct('camiseta'), null);
  const { lineItems, errors } = priceCartItems([{ id: 'camiseta', qty: 1, size: 'M' }]);
  assert.equal(lineItems.length, 0);
  assert.equal(errors.length, 1);
});

test('CD está à venda por R$ 35 e ignora tamanho', () => {
  const { lineItems, subtotalCents, errors } = priceCartItems([{ id: 'cd', qty: 1, size: 'M' }]);
  assert.deepEqual(errors, []);
  assert.equal(subtotalCents, 3500);
  assert.equal(lineItems[0].size, null);
  assert.equal(lineItemName(lineItems[0]), getProduct('cd').name);
});
