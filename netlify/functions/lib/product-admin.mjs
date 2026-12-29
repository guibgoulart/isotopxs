// O que o painel pode fazer com o catálogo: criar, editar, remover, reordenar e contar estoque.
// Cada função recebe o documento do catálogo (ver catalog-store.mjs), valida e altera ali mesmo.
// Entrada inválida lança CatalogError com mensagem pronta pra tela, e aí nada é gravado.
import catalogPkg from './catalog.js';
import { CatalogError, logMovement } from './catalog-store.mjs';

const { SINGLE_VARIANT, variantKeys, stockCount } = catalogPkg;

const MAX_PRODUCTS = 60;
const MAX_SIZES = 12;
const MAX_STOCK = 9999;
// Sem ":" (separa id e tamanho na chave do carrinho) nem nada que precise de escape.
const SIZE_RE = /^[A-Z0-9À-Ý][A-Z0-9À-Ý /.-]{0,11}$/;
const IMAGE_RE = /^(assets\/img\/[\w.-]+|\/\.netlify\/functions\/product-image\?id=[a-f0-9]{32}\.(jpg|png|webp))$/;

// O desenho da camiseta na loja marca A, B e C nestes lugares, então as três medidas são fixas.
const CHART_ROWS = [
  { key: 'A', label: 'Tórax (largura)' },
  { key: 'B', label: 'Comprimento do corpo' },
  { key: 'C', label: 'Comprimento da manga' },
];

function oneLine(value, max) {
  return String(value ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}

function slugify(name) {
  return String(name)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/, '');
}

function findProduct(doc, id) {
  const product = doc.products.find((p) => p.id === id);
  if (!product) throw new CatalogError('Produto não encontrado. Talvez alguém tenha removido.', 404);
  return product;
}

function isNumberIn(value, min, max) {
  return typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max;
}

function parseSizes(raw, errors) {
  if (raw === null || raw === undefined) return null;
  if (!Array.isArray(raw)) {
    errors.push('lista de tamanhos inválida');
    return null;
  }
  const sizes = [...new Set(raw.map((s) => oneLine(s, 40).toUpperCase()).filter(Boolean))];
  const bad = sizes.find((s) => !SIZE_RE.test(s));
  if (bad) errors.push(`tamanho inválido: "${bad}" (até 12 letras ou números)`);
  if (sizes.length > MAX_SIZES) errors.push(`no máximo ${MAX_SIZES} tamanhos`);
  return sizes.length ? sizes : null;
}

function parseSizeChart(raw, sizes, errors) {
  if (!raw || !sizes) return null;
  const rows = CHART_ROWS.map(({ key, label }) => {
    const source = (Array.isArray(raw.rows) ? raw.rows : []).find((r) => r && r.key === key);
    const values = {};
    for (const size of sizes) {
      const value = source && source.values ? source.values[size] : null;
      if (value === null || value === undefined || value === '') values[size] = null;
      else if (isNumberIn(value, 1, 300)) values[size] = value;
      else errors.push(`medida inválida em ${label}, tamanho ${size}`);
    }
    return { key, label, values };
  });
  if (rows.every((row) => Object.values(row.values).every((v) => v === null))) {
    errors.push('preenche a tabela de medidas ou desliga ela');
  }
  return { unit: 'cm', rows, note: oneLine(raw.note, 200) };
}

// Valida o produto inteiro: numa edição parcial, o que não veio na entrada fica como estava.
function buildProduct(current, input) {
  const source = { ...current, ...(input && typeof input === 'object' ? input : {}) };
  const errors = [];

  const name = oneLine(source.name, 120);
  if (name.length < 2) errors.push('nome');

  if (!Number.isInteger(source.price_cents) || !isNumberIn(source.price_cents, 100, 1000000)) {
    errors.push('preço entre R$ 1,00 e R$ 10.000,00');
  }
  if (!Number.isInteger(source.weight_g) || !isNumberIn(source.weight_g, 1, 30000)) {
    errors.push('peso em gramas (1 a 30000)');
  }
  const dims = source.dims_cm && typeof source.dims_cm === 'object' ? source.dims_cm : {};
  if (![dims.length, dims.width, dims.height].every((d) => isNumberIn(d, 0.1, 100))) {
    errors.push('medidas do pacote em cm (até 100)');
  }

  const image = String(source.image || '');
  if (image && !IMAGE_RE.test(image)) errors.push('foto inválida');

  const sizes = parseSizes(source.sizes, errors);
  const sizeChart = parseSizeChart(source.size_chart, sizes, errors);

  if (errors.length) throw new CatalogError(`Confere: ${errors.join('; ')}.`);

  return {
    id: current.id,
    name,
    thumb_label: oneLine(source.thumb_label, 20).toUpperCase() || name.split(' ')[0].slice(0, 20).toUpperCase(),
    image: image || null,
    image_alt: oneLine(source.image_alt, 200) || null,
    image_fit: source.image_fit === 'contain' ? 'contain' : 'cover',
    price_cents: source.price_cents,
    weight_g: source.weight_g,
    dims_cm: { length: dims.length, width: dims.width, height: dims.height },
    active: source.active === true,
    service_fee: source.service_fee === true,
    sizes,
    size_chart: sizeChart,
    stock: current.stock || null,
    rev: (current.rev || 0) + 1,
  };
}

export function createProduct(doc, input) {
  if (doc.products.length >= MAX_PRODUCTS) throw new CatalogError(`No máximo ${MAX_PRODUCTS} produtos. Remove algum antes.`);
  const base = slugify(input && input.name) || 'produto';
  let id = base;
  for (let n = 2; doc.products.some((p) => p.id === id); n += 1) id = `${base}-${n}`;
  const product = buildProduct({ id }, input);
  doc.products.push(product);
  return product;
}

// `rev` é a versão que a pessoa tinha na tela: se outra pessoa salvou depois, recusa em vez de
// apagar a mudança dela. Venda não mexe em rev, então não atrapalha quem está editando.
export function editProduct(doc, id, rev, input) {
  const current = findProduct(doc, id);
  if (rev !== current.rev) {
    throw new CatalogError('Outra pessoa editou este produto enquanto você mexia. Recarrega pra ver a versão nova.', 409);
  }
  const next = buildProduct(current, input);
  if (current.stock) {
    // Tamanho novo entra com 0 (esgotado até alguém contar). Tamanho que saiu leva o estoque junto,
    // e o histórico registra quanto era.
    next.stock = Object.fromEntries(variantKeys(next).map((key) => [key, current.stock[key] || 0]));
    for (const key of variantKeys(current)) {
      if (key in next.stock || !current.stock[key]) continue;
      logMovement(doc, movementFor(current, key, 'size_removed', -current.stock[key], 0));
    }
  }
  doc.products[doc.products.indexOf(current)] = next;
  return next;
}

export function removeProduct(doc, id) {
  const product = findProduct(doc, id);
  for (const key of variantKeys(product)) {
    const count = stockCount(product, key);
    if (count) logMovement(doc, movementFor(product, key, 'product_removed', -count, 0));
  }
  doc.products.splice(doc.products.indexOf(product), 1);
}

export function moveProduct(doc, id, direction) {
  const index = doc.products.indexOf(findProduct(doc, id));
  const target = index + (direction === 'up' ? -1 : 1);
  if (target < 0 || target >= doc.products.length) return;
  [doc.products[index], doc.products[target]] = [doc.products[target], doc.products[index]];
}

// stock: { track: false } desliga o controle; { track: true, counts: { M: { from, to } } } acerta a
// contagem. `from` é o número que estava na tela (null = sem controle). Se uma venda mudou o estoque
// nesse meio tempo, recusa: gravar "10" por cima ignoraria a peça que acabou de sair.
export function adjustStock(doc, id, stock) {
  const product = findProduct(doc, id);
  const input = stock && typeof stock === 'object' ? stock : {};

  if (input.track === false) {
    if (product.stock) logMovement(doc, { type: 'untracked', product_id: product.id, product_name: product.name });
    product.stock = null;
    return product;
  }

  const counts = input.counts && typeof input.counts === 'object' ? input.counts : {};
  const next = {};
  for (const key of variantKeys(product)) {
    const label = key === SINGLE_VARIANT ? 'do produto' : `do tamanho ${key}`;
    const current = stockCount(product, key);
    const change = Object.hasOwn(counts, key) ? counts[key] : null;
    if (!change || typeof change !== 'object') {
      if (current === null) throw new CatalogError(`Falta a quantidade ${label}.`);
      next[key] = current;
      continue;
    }
    if (!Number.isInteger(change.to) || !isNumberIn(change.to, 0, MAX_STOCK)) {
      throw new CatalogError(`Quantidade ${label} precisa ser um número inteiro de 0 a ${MAX_STOCK}.`);
    }
    if ((change.from ?? null) !== current) {
      const was = change.from ?? 'sem controle';
      throw new CatalogError(`O estoque ${label} mudou de ${was} pra ${current ?? 'sem controle'} enquanto você editava (provavelmente uma venda). Confere e salva de novo.`, 409);
    }
    next[key] = change.to;
    const delta = change.to - (current || 0);
    if (delta) logMovement(doc, movementFor(product, key, 'adjust', delta, change.to));
  }
  product.stock = next;
  return product;
}

export function movementFor(product, key, type, delta, balance) {
  return {
    type,
    product_id: product.id,
    product_name: product.name,
    size: key === SINGLE_VARIANT ? null : key,
    delta,
    balance,
  };
}
