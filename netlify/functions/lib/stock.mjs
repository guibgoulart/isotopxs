// Baixa e devolução de estoque dos pedidos. A peça sai do estoque quando o pedido é pago e volta se
// ele for cancelado. Checkout aberto não reserva nada, então duas pessoas podem pagar a última peça
// quase juntas: nesse caso o estoque para em 0, o pedido fica marcado com o que faltou (stock_short)
// e a banda é avisada, em vez de travar um pagamento que já aconteceu.
import catalogPkg from './catalog.js';
import { mutateCatalog, logMovement } from './catalog-store.mjs';
import { movementFor } from './product-admin.mjs';
import { updateOrder } from './orders-store.mjs';
import { captureError } from './sentry.mjs';

const { SINGLE_VARIANT, stockCount, variantKeys } = catalogPkg;

const HOLDS_STOCK = new Set(['paid', 'shipped', 'delivered']);

// 'take' | 'return' | null, comparando o pedido antes e depois de uma mudança de status.
export function stockAction(before, after) {
  const holds = HOLDS_STOCK.has(after.status);
  if (after.stock_state === 'taken') return holds ? null : 'return';
  if (!holds) return null;
  // Pedido de antes do controle de estoque existir (sem stock_state) que já estava pago: as peças
  // dele nunca foram descontadas, e mexer no envio agora não pode descontar.
  if (after.stock_state === undefined && !after.stock_error && HOLDS_STOCK.has(before.status)) return null;
  return 'take';
}

// Vendas deste pedido registradas no histórico e ainda não devolvidas (mais recente primeiro).
function openSales(doc, orderId) {
  const mine = doc.movements.filter((m) => m.order_id === orderId);
  const lastReturn = mine.findIndex((m) => m.type === 'return');
  return lastReturn === -1 ? mine : mine.slice(0, lastReturn);
}

function summarize(sales) {
  const pick = (m, qty) => ({ id: m.product_id, name: m.product_name, size: m.size, qty });
  return {
    taken: sales.filter((m) => m.delta < 0).map((m) => pick(m, -m.delta)),
    short: sales.filter((m) => m.short > 0).map((m) => pick(m, m.short)),
  };
}

// Só desconta produto com estoque controlado. Idempotente: o registro da venda entra no histórico na
// mesma escrita que baixa o número, então notificação repetida do Mercado Pago encontra o registro e
// não desconta de novo.
async function takeStock(order) {
  const { value } = await mutateCatalog((doc) => {
    const already = openSales(doc, order.id);
    if (already.length) return { value: summarize(already), changed: false };

    const sales = [];
    for (const item of order.items || []) {
      const product = doc.products.find((p) => p.id === item.id);
      const key = item.size || SINGLE_VARIANT;
      if (!product || !product.stock || !variantKeys(product).includes(key)) continue;
      const taken = Math.min(stockCount(product, key), item.qty);
      product.stock[key] = stockCount(product, key) - taken;
      const sale = {
        ...movementFor(product, key, 'sale', -taken, product.stock[key]),
        order_id: order.id,
        short: item.qty - taken || undefined,
      };
      sales.push(sale);
      logMovement(doc, sale);
    }
    return { value: summarize(sales), changed: sales.length > 0 };
  });
  return value;
}

async function returnStock(order) {
  await mutateCatalog((doc) => {
    const mine = doc.movements.filter((m) => m.order_id === order.id);
    if (mine.length && mine[0].type === 'return') return { changed: false }; // já devolvido

    let changed = false;
    for (const item of order.stock_taken || []) {
      const product = doc.products.find((p) => p.id === item.id);
      const key = item.size || SINGLE_VARIANT;
      // Produto ou tamanho removido, ou controle desligado depois da venda: não tem pra onde voltar.
      if (!product || !product.stock || !variantKeys(product).includes(key)) continue;
      product.stock[key] = stockCount(product, key) + item.qty;
      logMovement(doc, { ...movementFor(product, key, 'return', item.qty, product.stock[key]), order_id: order.id });
      changed = true;
    }
    return { changed };
  });
}

// Chamar depois de qualquer mudança de status. Devolve { order, action }. Nunca lança: falha de
// estoque não pode derrubar a confirmação de pagamento nem o painel — vai pro Sentry e fica em
// stock_error no pedido, e a próxima notificação ou o próximo "Salvar" no painel tenta de novo.
export async function settleOrderStock(before, after) {
  const action = stockAction(before, after);
  if (!action) return { order: after, action: null };
  try {
    let patch;
    if (action === 'take') {
      const { taken, short } = await takeStock(after);
      patch = { stock_state: 'taken', stock_taken: taken, stock_short: short };
    } else {
      await returnStock(after);
      patch = { stock_state: 'returned', stock_short: [] };
    }
    return { order: await updateOrder(after.id, { ...patch, stock_error: null }), action };
  } catch (err) {
    console.error(`stock: falha (${action}) no pedido ${after.id}:`, err);
    await captureError(err, { functionName: 'stock', extra: { action, orderId: after.id } });
    const order = await updateOrder(after.id, { stock_error: action }).catch(() => after);
    return { order, action: null };
  }
}
