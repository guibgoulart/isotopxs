import { test } from 'node:test';
import assert from 'node:assert/strict';
import { adjustStock, createProduct, editProduct, moveProduct, removeProduct } from '../netlify/functions/lib/product-admin.mjs';

const INPUT = {
  name: 'Boné Preto', price_cents: 6000, weight_g: 150, dims_cm: { length: 20, width: 20, height: 10 }, active: true,
};
const newDoc = () => ({ products: [], movements: [] });
const docWith = (...inputs) => {
  const doc = newDoc();
  inputs.forEach((input) => createProduct(doc, { ...INPUT, ...input }));
  return doc;
};
const status = (code) => (err) => err.name === 'CatalogError' && err.status === code;

test('createProduct: gera id do nome, sem acento e sem repetir', () => {
  const doc = docWith({}, {}, { name: '!!!' });
  assert.deepEqual(doc.products.map((p) => p.id), ['bone-preto', 'bone-preto-2', 'produto']);
  assert.equal(doc.products[0].thumb_label, 'BONÉ');
  assert.equal(doc.products[0].stock, null);
});

test('createProduct: recusa campos inválidos e não cria nada', () => {
  const bad = [
    { name: '' }, { price_cents: 0 }, { price_cents: 99.5 }, { price_cents: '6000' }, { price_cents: 1000001 },
    { weight_g: 0 }, { weight_g: null }, { dims_cm: null }, { dims_cm: { length: 20, width: 20, height: 0 } },
    { image: 'https://site-de-fora.com/x.jpg' }, { image: 'javascript:alert(1)' }, { image: 'assets/img/../../admin.html' },
    { sizes: ['P:M'] }, { sizes: ['<b>'] }, { sizes: 'P' }, { sizes: Array.from({ length: 13 }, (_, i) => `T${i}`) },
  ];
  for (const input of bad) {
    const doc = newDoc();
    assert.throws(() => createProduct(doc, { ...INPUT, ...input }), status(400), JSON.stringify(input));
    assert.equal(doc.products.length, 0);
  }
  assert.throws(() => createProduct(newDoc(), null), status(400));
});

test('createProduct: ignora campos que o painel não controla por ali (estoque, rev, id)', () => {
  const [product] = docWith({ id: 'outro', stock: { unico: 999 }, rev: 50, admin: true }).products;
  assert.equal(product.id, 'bone-preto');
  assert.equal(product.stock, null);
  assert.equal(product.rev, 1);
  assert.ok(!('admin' in product));
});

test('tamanhos: normaliza, tira repetido e vazio; lista vazia = produto sem tamanho', () => {
  const [a, b] = docWith({ sizes: [' p ', 'P', 'gg', '', 'baby look'] }, { sizes: [] }).products;
  assert.deepEqual(a.sizes, ['P', 'GG', 'BABY LOOK']);
  assert.equal(b.sizes, null);
});

test('tabela de medidas: acompanha os tamanhos, aceita buraco, recusa valor absurdo e tabela vazia', () => {
  const chart = { rows: [{ key: 'A', values: { P: 52, M: 54.5, XX: 9 } }], note: 'obs' };
  const [p] = docWith({ sizes: ['P', 'M', 'G'], size_chart: chart }).products;
  assert.deepEqual(p.size_chart.rows.map((r) => r.key), ['A', 'B', 'C']);
  assert.deepEqual(p.size_chart.rows[0].values, { P: 52, M: 54.5, G: null });
  assert.equal(docWith({ sizes: null, size_chart: chart }).products[0].size_chart, null);
  assert.throws(() => docWith({ sizes: ['P'], size_chart: { rows: [{ key: 'A', values: { P: 5000 } }] } }), status(400));
  assert.throws(() => docWith({ sizes: ['P'], size_chart: { rows: [] } }), status(400));
});

test('editProduct: muda só o que veio e sobe a versão', () => {
  const doc = docWith({ sizes: ['P'], service_fee: true });
  const edited = editProduct(doc, 'bone-preto', 1, { price_cents: 7500 });
  assert.equal(doc.products[0], edited);
  assert.deepEqual([edited.price_cents, edited.name, edited.sizes, edited.service_fee, edited.rev], [7500, 'Boné Preto', ['P'], true, 2]);
});

test('editProduct: duas pessoas editando — a segunda é avisada, não apaga a primeira', () => {
  const doc = docWith({});
  editProduct(doc, 'bone-preto', 1, { price_cents: 7500 });
  assert.throws(() => editProduct(doc, 'bone-preto', 1, { name: 'Outro nome' }), status(409));
  assert.deepEqual([doc.products[0].price_cents, doc.products[0].name], [7500, 'Boné Preto']);
  assert.throws(() => editProduct(doc, 'nao-existe', 1, {}), status(404));
});

test('mudar tamanhos preserva a contagem dos que ficam; novo entra zerado; removido vai pro histórico', () => {
  const doc = docWith({ sizes: ['P', 'M'] });
  adjustStock(doc, 'bone-preto', { track: true, counts: { P: { from: null, to: 5 }, M: { from: null, to: 7 } } });
  editProduct(doc, 'bone-preto', 1, { sizes: ['M', 'G'] });
  assert.deepEqual(doc.products[0].stock, { M: 7, G: 0 });
  assert.deepEqual([doc.movements[0].type, doc.movements[0].size, doc.movements[0].delta], ['size_removed', 'P', -5]);
});

test('adjustStock: liga o controle, acerta contagem, registra histórico e desliga', () => {
  const doc = docWith({ sizes: ['P', 'M'] });
  assert.throws(() => adjustStock(doc, 'bone-preto', { track: true, counts: { P: { from: null, to: 5 } } }), /Falta a quantidade do tamanho M/);
  assert.equal(doc.products[0].stock, null);

  adjustStock(doc, 'bone-preto', { track: true, counts: { P: { from: null, to: 5 }, M: { from: null, to: 0 } } });
  assert.deepEqual(doc.products[0].stock, { P: 5, M: 0 });
  adjustStock(doc, 'bone-preto', { track: true, counts: { P: { from: 5, to: 3 } } });
  assert.deepEqual(doc.products[0].stock, { P: 3, M: 0 });
  assert.deepEqual([doc.movements[0].delta, doc.movements[0].balance], [-2, 3]);
  assert.equal(doc.products[0].rev, 1, 'estoque não mexe na versão: venda não atrapalha quem edita o produto');

  adjustStock(doc, 'bone-preto', { track: false });
  assert.equal(doc.products[0].stock, null);
});

test('adjustStock: se vendeu enquanto a banda contava, recusa em vez de gravar por cima', () => {
  const doc = docWith({});
  adjustStock(doc, 'bone-preto', { track: true, counts: { unico: { from: null, to: 5 } } });
  doc.products[0].stock.unico = 4; // venda no meio
  assert.throws(() => adjustStock(doc, 'bone-preto', { track: true, counts: { unico: { from: 5, to: 15 } } }), status(409));
  assert.equal(doc.products[0].stock.unico, 4);
});

test('adjustStock: recusa quantidade negativa, quebrada, texto ou gigante', () => {
  for (const to of [-1, 1.5, '5', null, 10000, NaN]) {
    const doc = docWith({});
    assert.throws(() => adjustStock(doc, 'bone-preto', { track: true, counts: { unico: { from: null, to } } }), status(400), String(to));
    assert.equal(doc.products[0].stock, null);
  }
});

test('moveProduct e removeProduct', () => {
  const doc = docWith({ name: 'Aa' }, { name: 'Bb' }, { name: 'Cc' });
  const ids = () => doc.products.map((p) => p.id).join();
  moveProduct(doc, 'cc', 'up');
  assert.equal(ids(), 'aa,cc,bb');
  moveProduct(doc, 'aa', 'up'); // já é o primeiro
  assert.equal(ids(), 'aa,cc,bb');
  removeProduct(doc, 'cc');
  assert.equal(ids(), 'aa,bb');
  assert.throws(() => removeProduct(doc, 'cc'), status(404));
});
