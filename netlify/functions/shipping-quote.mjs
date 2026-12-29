// Netlify Functions v2 (ESM, `export default`) — necessário para o Netlify Blobs receber
// contexto automaticamente tanto em produção quanto no `netlify dev` local (v1/CommonJS não
// recebe esse contexto injetado, nem em produção).
import catalogPkg from './lib/catalog.js';
import shippingPkg from './lib/shipping.js';
import { loadCatalog } from './lib/catalog-store.mjs';
import { captureError, withErrorReporting } from './lib/sentry.mjs';
import { posthog, flushPostHog } from './lib/posthog.mjs';

const { priceCartItems, cartProblem } = catalogPkg;
const shipping = shippingPkg;

function json(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

// Limite de requisições por IP — protege contra script batendo essa rota sem parar (cada chamada
// aciona uma function invocation, que conta no seu uso da Netlify). 20/min é folgado pra alguém
// testando CEPs diferentes de verdade, apertado pra um script.
export const config = {
  rateLimit: {
    action: 'block',
    windowLimit: 20,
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

  if (!shipping.isValidCep(payload.destinationCep)) {
    return json({ error: 'CEP de destino inválido (esperado 8 dígitos)' }, 400);
  }
  const destinationCep = shipping.normalizeCep(payload.destinationCep);

  try {
    const options = await shipping.quote({
      originCep: process.env.ORIGIN_CEP,
      destinationCep,
      weightG: totalWeightG,
      items: lineItems,
    });

    const distinctId = req.headers.get('x-posthog-distinct-id') || 'anonymous';
    if (posthog) {
      posthog.capture({
        distinctId,
        event: 'shipping_quoted',
        properties: {
          destination_cep: destinationCep,
          subtotal_cents: subtotalCents,
          weight_g: totalWeightG,
          option_count: options.length,
          item_count: lineItems.reduce((sum, { qty }) => sum + qty, 0),
        },
      });
      await flushPostHog();
    }

    return json({
      subtotal_cents: subtotalCents,
      weight_g: totalWeightG,
      destination_cep: destinationCep,
      options,
    });
  } catch (err) {
    console.error('shipping-quote falhou:', err);
    await captureError(err, { functionName: 'shipping-quote' });
    return json({ error: 'Falha ao cotar frete' }, 502);
  }
});
