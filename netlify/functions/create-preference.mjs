// Netlify Functions v2 (ESM) — ver nota em shipping-quote.mjs sobre por que v2 e não v1.
import { randomUUID } from 'node:crypto';
import catalogPkg from './lib/catalog.js';
import shippingPkg from './lib/shipping.js';
import mercadopagoPkg from './lib/mercadopago.js';
import { loadCatalog } from './lib/catalog-store.mjs';
import { createOrder } from './lib/orders-store.mjs';
import { parseBuyer } from './lib/checkout-input.mjs';
import { captureError, withErrorReporting } from './lib/sentry.mjs';
import { posthog, flushPostHog } from './lib/posthog.mjs';

const { priceCartItems, cartProblem, lineItemName } = catalogPkg;
const shipping = shippingPkg;
const mercadopago = mercadopagoPkg;

function json(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

function siteUrl() {
  return (process.env.SITE_URL || 'http://localhost:8888').replace(/\/+$/, '');
}

// Cada chamada cria um registro de pedido no Blobs e chama a API da Mercado Pago — mais caro que
// shipping-quote, então o limite é mais apertado. 10/min por IP ainda cobre alguém que erra o
// checkout e tenta de novo várias vezes.
export const config = {
  rateLimit: {
    action: 'block',
    windowLimit: 10,
    windowSize: 60,
    aggregateBy: ['ip'],
  },
};

export default withErrorReporting(async (req) => {
  if (req.method !== 'POST') return json({ error: 'Método não permitido' }, 405);

  let payload;
  try {
    payload = await req.json();
  } catch {
    return json({ error: 'JSON inválido' }, 400);
  }

  const cart = priceCartItems(payload.items, (await loadCatalog()).products);
  const problem = cartProblem(cart);
  if (problem) return json(problem.body, problem.status);
  const { lineItems, subtotalCents, totalWeightG } = cart;

  const rawDestinationCep = payload.shipping && payload.shipping.destinationCep;
  const optionId = payload.shipping && payload.shipping.optionId;
  if (!shipping.isValidCep(rawDestinationCep) || !optionId) {
    return json({ error: 'Frete não selecionado ou CEP inválido' }, 400);
  }
  const destinationCep = shipping.normalizeCep(rawDestinationCep);

  // Sem endereço completo a banda não tem como postar o pedido — e sem e-mail o cliente não recebe
  // confirmação nem rastreio. Valida antes de tocar em frete/Mercado Pago.
  const pickup = shipping.isPickup(optionId);
  const { buyer, address, errors: buyerErrors } = parseBuyer(payload.buyer, { requireAddress: !pickup });
  if (buyerErrors.length) {
    return json({ error: `Faltou preencher: ${buyerErrors.join(', ')}` }, 400);
  }

  let shippingOption;
  try {
    const options = await shipping.quote({
      originCep: process.env.ORIGIN_CEP,
      destinationCep,
      weightG: totalWeightG,
      items: lineItems,
    });
    shippingOption = options.find((o) => o.id === optionId);
  } catch (err) {
    console.error('create-preference: falha ao recotar frete:', err);
    await captureError(err, { functionName: 'create-preference', extra: { stage: 'shipping-requote' } });
    return json({ error: 'Falha ao validar frete' }, 502);
  }

  if (!shippingOption) {
    return json({ error: 'Opção de frete inválida ou expirada' }, 400);
  }

  const totalCents = subtotalCents + shippingOption.price_cents;

  // O preço pode ter mudado no painel (ou o frete na transportadora) com a página do cliente aberta.
  // Ninguém vai pro pagamento com um total maior do que o que viu na tela. Página antiga, de antes
  // desta checagem, não manda o campo e segue como sempre.
  const expectedTotal = Number(payload.expected_total_cents);
  if (Number.isFinite(expectedTotal) && expectedTotal > 0 && totalCents > expectedTotal) {
    return json({ error: 'O valor mudou desde que você abriu a página. Confere e calcula o frete de novo.', code: 'total_changed' }, 409);
  }

  const orderId = randomUUID();

  const order = {
    id: orderId,
    status: 'pending',
    payment_status: null,
    payment_id: null,
    items: lineItems.map(({ product, qty, size }) => ({
      id: product.id,
      name: lineItemName({ product, size }),
      size: size || undefined,
      qty,
      unit_price_cents: product.price_cents,
    })),
    subtotal_cents: subtotalCents,
    shipping: {
      destination_cep: destinationCep,
      option_id: shippingOption.id,
      label: shippingOption.label,
      price_cents: shippingOption.price_cents,
      service_fee_cents: shippingOption.service_fee_cents || undefined,
      eta_business_days: shippingOption.eta_business_days,
      pickup: pickup || undefined,
      note: shippingOption.note || undefined,
      pickup_whatsapp: shippingOption.whatsapp || undefined,
      address: pickup ? null : address,
    },
    total_cents: totalCents,
    buyer,
    tracking_code: null,
    shipping_status: null,
    stock_state: null, // lib/stock.mjs: 'taken' quando pago, 'returned' se cancelado
    created_at: new Date().toISOString(),
  };

  await createOrder(order);

  const base = siteUrl();
  const preference = {
    items: [
      ...lineItems.map(({ product, qty, size }) => ({
        id: size ? `${product.id}-${size}` : product.id,
        title: lineItemName({ product, size }),
        quantity: qty,
        unit_price: product.price_cents / 100,
        currency_id: 'BRL',
      })),
      // A Mercado Pago não aceita item de R$ 0 — retirada grátis não vira linha na cobrança.
      ...(shippingOption.price_cents > 0
        ? [{
            id: `frete-${shippingOption.id}`,
            title: `${shippingOption.service_fee_cents ? 'Frete + taxa de serviço' : 'Frete'} - ${shippingOption.label}`,
            quantity: 1,
            unit_price: shippingOption.price_cents / 100,
            currency_id: 'BRL',
          }]
        : []),
    ],
    payer: { email: buyer.email, name: buyer.name },
    external_reference: orderId,
    back_urls: {
      success: `${base}/checkout-status.html?status=success&order=${orderId}`,
      failure: `${base}/checkout-status.html?status=failure&order=${orderId}`,
      pending: `${base}/checkout-status.html?status=pending&order=${orderId}`,
    },
    auto_return: 'approved',
    notification_url: `${base}/.netlify/functions/mp-webhook`,
    statement_descriptor: 'ISOTOPXS',
  };

  try {
    const pref = await mercadopago.createPreference(preference);

    // Track checkout initiation. Use the client-side distinct ID when forwarded
    // so server and browser events are correlated on the same person.
    const distinctId = req.headers.get('x-posthog-distinct-id') || orderId;
    if (posthog) {
      posthog.identify({
        distinctId,
        properties: {
          $set: { $email: buyer.email },
        },
      });
      posthog.capture({
        distinctId,
        event: 'checkout_started',
        properties: {
          order_id: orderId,
          item_count: lineItems.reduce((sum, { qty }) => sum + qty, 0),
          subtotal_cents: subtotalCents,
          shipping_option: shippingOption.label,
          shipping_cents: shippingOption.price_cents,
          total_cents: totalCents,
          destination_cep: destinationCep,
        },
      });
      await flushPostHog();
    }

    return json({
      order_id: orderId,
      init_point: pref.init_point || pref.sandbox_init_point,
      preference_id: pref.id,
    });
  } catch (err) {
    console.error('create-preference: Mercado Pago falhou:', err);
    await captureError(err, { functionName: 'create-preference', extra: { stage: 'mp-create-preference', orderId } });
    return json({ error: 'Falha ao criar preferência de pagamento' }, 502);
  }
});
