// Regras do catálogo: preço, tamanho e estoque. Funções puras — recebem a lista de produtos de quem
// chama (ver catalog-store.mjs, que lê o catálogo editado no painel). O front-end nunca manda preço,
// só id + tamanho + quantidade.
//
// `products` aqui é a SEMENTE (data/products.json): vale até a primeira edição feita no painel e,
// depois disso, só como reserva no navegador se a API do catálogo falhar.
// require() de JSON é inlinado pelo esbuild no bundle da function, então não precisa de
// `included_files` no netlify.toml nem de leitura via fs em runtime.
const { products } = require('../../../data/products.json');

const MAX_QTY_PER_ITEM = 20;

// Chave do estoque de produto sem tamanho. Minúscula de propósito: tamanho é sempre maiúsculo, então
// nunca colide com um tamanho chamado "UNICO".
const SINGLE_VARIANT = 'unico';

function getProduct(products, id) {
  return products.find((p) => p.id === id && p.active !== false) || null;
}

// Nome que aparece no pedido, no Mercado Pago, nos e-mails e no painel: inclui o tamanho.
function lineItemName({ product, size }) {
  return size ? `${product.name} (tamanho ${size})` : product.name;
}

function variantKeys(product) {
  return Array.isArray(product.sizes) ? product.sizes : [SINGLE_VARIANT];
}

// null = estoque não controlado (vende sem limite). Número = quantas unidades tem.
function stockCount(product, size) {
  if (!product.stock) return null;
  return product.stock[size || SINGLE_VARIANT] || 0;
}

// O que a loja pública pode saber de um produto. Lista fechada: campo novo no catálogo não vaza
// sozinho. Do estoque só sai "esgotado", nunca a quantidade.
function publicProduct(product) {
  const soldOutSizes = variantKeys(product).filter((key) => stockCount(product, key) === 0);
  return {
    id: product.id,
    name: product.name,
    thumb_label: product.thumb_label,
    image: product.image || undefined,
    image_alt: product.image_alt || undefined,
    image_fit: product.image_fit || undefined,
    price_cents: product.price_cents,
    sizes: product.sizes || undefined,
    size_chart: product.size_chart || undefined,
    sold_out: soldOutSizes.length === variantKeys(product).length,
    sold_out_sizes: product.sizes ? soldOutSizes : [],
  };
}

// items: [{id, qty, size?}] — vindo do cliente, portanto não confiável. Produto com `sizes` no
// catálogo exige um tamanho válido; nos outros o tamanho é ignorado.
// Retorna { lineItems, subtotalCents, totalWeightG, errors, stockErrors }.
function priceCartItems(items, products) {
  const lineItems = [];
  const errors = [];
  let subtotalCents = 0;
  let totalWeightG = 0;

  for (const raw of Array.isArray(items) ? items : []) {
    const product = getProduct(products, raw && raw.id);
    if (!product) {
      errors.push(`Produto inválido: ${raw && raw.id}`);
      continue;
    }
    const qty = Math.floor(Number(raw.qty));
    if (!Number.isFinite(qty) || qty < 1 || qty > MAX_QTY_PER_ITEM) {
      errors.push(`Quantidade inválida para ${product.id}`);
      continue;
    }
    let size = null;
    if (Array.isArray(product.sizes)) {
      size = String((raw && raw.size) || '').trim().toUpperCase();
      if (!product.sizes.includes(size)) {
        errors.push(`Tamanho inválido para ${product.id}`);
        continue;
      }
    }
    subtotalCents += product.price_cents * qty;
    totalWeightG += product.weight_g * qty;
    lineItems.push({ product, qty, size });
  }

  return { lineItems, subtotalCents, totalWeightG, errors, stockErrors: findStockErrors(lineItems) };
}

// Soma as linhas da mesma peça antes de comparar: "2× M" + "2× M" não passa com 3 em estoque.
// A mensagem vai pro cliente, então não diz quantas unidades existem.
function findStockErrors(lineItems) {
  const wanted = new Map();
  for (const item of lineItems) {
    const key = `${item.product.id}:${item.size || SINGLE_VARIANT}`;
    const entry = wanted.get(key) || { item, qty: 0 };
    entry.qty += item.qty;
    wanted.set(key, entry);
  }
  const messages = [];
  for (const { item, qty } of wanted.values()) {
    const available = stockCount(item.product, item.size);
    if (available === null || qty <= available) continue;
    messages.push(available === 0
      ? `${lineItemName(item)} esgotou.`
      : `Não temos ${qty} unidades de ${lineItemName(item)} agora. Diminui a quantidade e tenta de novo.`);
  }
  return messages;
}

// Resposta de erro do carrinho, igual em shipping-quote e create-preference. null = carrinho ok.
// `code` diz pro loja.js que o catálogo dele está velho e precisa recarregar.
function cartProblem({ lineItems, errors, stockErrors }) {
  if (errors.length || lineItems.length === 0) {
    return { status: 400, body: { error: 'Carrinho inválido', code: 'cart_invalid', details: errors } };
  }
  if (stockErrors.length) {
    return { status: 409, body: { error: stockErrors.join(' '), code: 'out_of_stock' } };
  }
  return null;
}

module.exports = {
  products,
  SINGLE_VARIANT,
  getProduct,
  lineItemName,
  variantKeys,
  stockCount,
  publicProduct,
  priceCartItems,
  cartProblem,
};
