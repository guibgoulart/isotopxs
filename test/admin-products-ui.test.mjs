import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const window = vm.createContext({});
vm.runInContext(readFileSync(new URL('../assets/js/admin-products.js', import.meta.url), 'utf8'), window);

test('parsePrice: entende os jeitos comuns de escrever preço', () => {
  const cases = {
    70: 7000, '70,00': 7000, '70,5': 7050, '70.50': 7050, 'R$ 70,00': 7000, 'R$ 1.234,56': 123456, '1.500': 150000,
    '19,99': 1999, '0,10': 10, '': null, abc: null, '-5': null, '70,123': null, '1,2,3': null,
  };
  for (const [text, cents] of Object.entries(cases)) assert.equal(window.parsePrice(text), cents, text);
});

test('parseDecimal: vírgula ou ponto, vazio vira null, lixo não vira vazio', () => {
  assert.equal(window.parseDecimal('23,5'), 23.5);
  assert.equal(window.parseDecimal(' 24 '), 24);
  assert.equal(window.parseDecimal(''), null);
  assert.equal(typeof window.parseDecimal('5x'), 'string');
});

test('parseSizeList: vírgula, ponto e vírgula, repetidos e espaços', () => {
  assert.deepEqual([...window.parseSizeList(' p, M;g ,, m, baby  look')], ['P', 'M', 'G', 'BABY LOOK']);
  assert.deepEqual([...window.parseSizeList('')], []);
});
