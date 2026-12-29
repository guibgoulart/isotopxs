// Catálogo e estoque editáveis pelo painel, num documento só no Netlify Blobs (store "catalog"):
//   { version, products: [...], movements: [...], write_id, updated_at }
// Um documento só pra preço, tamanhos e estoque mudarem juntos, de forma atômica.
//
// Enquanto ninguém editar nada no painel o documento não existe e vale data/products.json (a
// semente). A primeira edição grava o documento; dali em diante mexer no products.json não muda a
// loja, só o painel muda.
import { randomUUID } from 'node:crypto';
import catalogPkg from './catalog.js';
import { withStore } from './blob-store.mjs';

const { products: seedProducts } = catalogPkg;

const KEY = 'current';
const MAX_ATTEMPTS = 8;
// Histórico de estoque guardado junto (o painel mostra; também é o que impede baixa duplicada).
const MAX_MOVEMENTS = 300;

// Erro com mensagem pra mostrar no painel. Lançado de dentro de mutateCatalog, cancela a escrita.
export class CatalogError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.name = 'CatalogError';
    this.status = status;
  }
}

function seedDoc() {
  return {
    version: 1,
    products: structuredClone(seedProducts).map((p) => ({ ...p, stock: null, rev: 1 })),
    movements: [],
  };
}

function readEntry() {
  return withStore('catalog', (s) => s.getWithMetadata(KEY, { type: 'json' }));
}

export async function loadCatalog() {
  const entry = await readEntry();
  return entry ? entry.data : seedDoc();
}

export function logMovement(doc, movement) {
  doc.movements.unshift({ at: new Date().toISOString(), ...movement });
  doc.movements.length = Math.min(doc.movements.length, MAX_MOVEMENTS);
}

// Com escrita condicional, o @netlify/blobs 10 devolve `modified: true` pra qualquer status que não
// seja 412, até um 500 ou 409 (corrigido só na 11, que exige Node 22.12+). Escrita que deu certo
// traz ETag; sem ETag, relê e confere se o que está lá é mesmo a nossa versão.
async function writeLanded(result, writeId) {
  if (!result.modified) return false;
  if (result.etag) return true;
  const entry = await readEntry();
  return Boolean(entry && entry.data.write_id === writeId);
}

// Lê, aplica `fn` e grava só se ninguém gravou no meio (ETag); se gravou, relê e aplica `fn` de novo
// em cima da versão nova. É isso que impede duas vendas ao mesmo tempo, ou uma venda e uma edição no
// painel, de apagarem uma a outra. `fn` pode rodar mais de uma vez: só pode mexer no `doc` que
// recebe. Ela devolve { value, changed } — changed: false sai sem gravar.
// Se não conseguir gravar, lança: nunca grava "na marra" por cima da versão de outra pessoa.
export async function mutateCatalog(fn) {
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
    if (attempt) await new Promise((resolve) => setTimeout(resolve, 20 * attempt + Math.random() * 60));

    const entry = await readEntry();
    const doc = entry ? entry.data : seedDoc();
    const { value, changed = true } = fn(doc);
    if (!changed) return { doc, value };

    doc.write_id = randomUUID();
    doc.updated_at = new Date().toISOString();
    const condition = entry ? { onlyIfMatch: entry.etag } : { onlyIfNew: true };
    // set() e não setJSON(): no @netlify/blobs 10.0 o setJSON aceita a condição mas não a envia, e
    // sobrescreve calado. test/catalog-store.test.mjs pega isso.
    const result = await withStore('catalog', (s) => s.set(KEY, JSON.stringify(doc), condition));
    if (await writeLanded(result, doc.write_id)) return { doc, value };
  }
  throw new CatalogError('Não deu pra gravar agora. Espera uns segundos e tenta de novo.', 503);
}
