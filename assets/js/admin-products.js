/* ISOTOPXS — aba Produtos do painel: criar, editar, remover, ordenar e contar estoque. JS puro.
   Usa escapeHtml, formatBRL, formatDate e shortId do admin.js, que chama createProductsView() depois
   do login. Fala com admin-products e admin-image; toda resposta traz o catálogo inteiro. */

const CHART_LABELS = { A: 'Tórax (largura)', B: 'Comprimento do corpo', C: 'Comprimento da manga' };
const MOVEMENT_LABELS = {
  sale: 'Venda',
  return: 'Pedido cancelado, voltou',
  adjust: 'Ajuste no painel',
  size_removed: 'Tamanho removido',
  product_removed: 'Produto removido',
  untracked: 'Controle de estoque desligado',
};

// "70", "70,5", "R$ 1.234,56" e "70.50" → centavos. null se não for um valor.
function parsePrice(text) {
  let s = String(text || '').replace(/[R$\s]/g, '');
  if (s.includes(',')) s = s.replace(/\./g, '').replace(',', '.');
  else if (!/^\d+\.\d{1,2}$/.test(s)) s = s.replace(/\.(?=\d{3}(\D|$))/g, '');
  return /^\d+(\.\d{1,2})?$/.test(s) ? Math.round(Number(s) * 100) : null;
}

// Número com vírgula ou ponto. null se vazio; se não for número volta o texto, que o servidor recusa
// com mensagem (NaN viraria null no JSON e passaria por "vazio").
function parseDecimal(text) {
  const s = String(text ?? '').trim().replace(',', '.');
  if (s === '') return null;
  return Number.isNaN(Number(s)) ? s : Number(s);
}

function parseSizeList(text) {
  return [...new Set(String(text || '').split(/[,;\n]/).map((s) => s.trim().replace(/\s+/g, ' ').toUpperCase()).filter(Boolean))];
}

function decimalText(n) {
  return n === null || n === undefined ? '' : String(n).replace('.', ',');
}

function createProductsView({ api, view }) {
  let products = [];
  let movements = [];
  let ticket = 0; // descarta resposta de uma tela que a pessoa já deixou

  const $ = (id) => document.getElementById(id);
  const variants = (p) => p.sizes || ['unico'];

  async function send(method, body) {
    const data = await api('admin-products', {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    ({ products, movements } = data);
    return data;
  }

  function say(el, text, isError) {
    el.className = isError ? 'admin-msg admin-msg--error' : 'admin-msg';
    el.textContent = text;
  }

  function productBadge(p) {
    if (!p.active) return '<span class="badge badge--pending">Escondido</span>';
    if (p.stock && variants(p).every((key) => !p.stock[key])) return '<span class="badge badge--paid">Esgotado</span>';
    return '<span class="badge badge--delivered">À venda</span>';
  }

  function stockSummary(p) {
    if (!p.stock) return '<span class="stock-off">Sem controle de estoque</span>';
    return variants(p).map((key) => {
      const count = p.stock[key] || 0;
      return `<span class="stock-pill${count ? '' : ' stock-pill--zero'}">${p.sizes ? `${escapeHtml(key)} ` : ''}<strong>${count}</strong></span>`;
    }).join('');
  }

  function thumb(p) {
    return p.image
      ? `<img class="product-thumb" src="${escapeHtml(p.image)}" alt="" style="object-fit:${p.image_fit === 'contain' ? 'contain' : 'cover'}">`
      : `<span class="product-thumb product-thumb--empty">${escapeHtml(p.thumb_label || 'Sem foto')}</span>`;
  }

  function historyHtml(list) {
    if (!list.length) return '<p class="admin-hint">Nenhuma movimentação ainda.</p>';
    return `<ul class="stock-log">${list.map((m) => `
      <li>
        <span class="stock-log__date">${escapeHtml(formatDate(m.at))}</span>
        <span>${escapeHtml(MOVEMENT_LABELS[m.type] || m.type)}${m.order_id ? ` <a href="#pedido=${escapeHtml(m.order_id)}">#${escapeHtml(shortId(m.order_id))}</a>` : ''}: ${escapeHtml(m.product_name)}${m.size ? ` (${escapeHtml(m.size)})` : ''}${m.short ? ` <strong class="stock-log__short">faltaram ${Number(m.short)}</strong>` : ''}</span>
        <span class="stock-log__delta">${m.delta === undefined ? '' : `${m.delta > 0 ? '+' : ''}${Number(m.delta)} → ${Number(m.balance)}`}</span>
      </li>`).join('')}</ul>`;
  }

  // ---------- lista ----------
  function renderList(message = '') {
    view.innerHTML = `
      <div class="admin-toolbar">
        <a class="btn btn--dark" href="#produto-novo"><span>Novo produto</span></a>
        <p class="admin-hint">A ordem daqui é a ordem da loja. O cliente nunca vê a quantidade, só "Esgotado".</p>
      </div>
      <p class="admin-msg" id="list-msg" role="status">${escapeHtml(message)}</p>
      <div class="order-list">
        ${products.length ? products.map((p, i) => `
          <div class="product-row">
            <span class="product-row__move">
              <button type="button" data-move="up" data-id="${escapeHtml(p.id)}" aria-label="Subir ${escapeHtml(p.name)}"${i === 0 ? ' disabled' : ''}>▲</button>
              <button type="button" data-move="down" data-id="${escapeHtml(p.id)}" aria-label="Descer ${escapeHtml(p.name)}"${i === products.length - 1 ? ' disabled' : ''}>▼</button>
            </span>
            <a class="product-row__link" href="#produto=${escapeHtml(p.id)}">
              ${thumb(p)}
              <span class="product-row__name"><strong>${escapeHtml(p.name)}</strong><small>${formatBRL(p.price_cents)}</small></span>
              <span class="product-row__stock">${stockSummary(p)}</span>
              ${productBadge(p)}
            </a>
          </div>`).join('') : '<p class="admin-empty">Nenhum produto ainda.</p>'}
      </div>
      <details class="detail-edit"><summary>Últimas movimentações de estoque</summary>${historyHtml(movements.slice(0, 40))}</details>`;

    view.querySelectorAll('[data-move]').forEach((button) => button.addEventListener('click', async () => {
      const { id, move } = button.dataset;
      view.querySelectorAll('[data-move]').forEach((b) => { b.disabled = true; });
      try {
        await send('PATCH', { id, move });
        renderList();
        const again = view.querySelector(`[data-move="${move}"][data-id="${id}"]:not(:disabled)`);
        if (again) again.focus();
      } catch (err) {
        renderList();
        say($('list-msg'), `Não salvou: ${err.message}`, true);
      }
    }));
  }

  // ---------- estoque ----------
  function renderStock(product, message = '', isError = false) {
    const card = $('stock-card');
    const tracked = Boolean(product.stock);
    card.innerHTML = `
      <h3>Estoque</h3>
      <form id="stock-form" class="admin-form">
        <label class="admin-check"><input type="checkbox" name="track"${tracked ? ' checked' : ''}> Controlar estoque deste produto</label>
        <div class="stock-grid" id="stock-grid"${tracked ? '' : ' hidden'}>
          ${variants(product).map((key) => `
            <label>${product.sizes ? escapeHtml(key) : 'Quantidade'}
              <input type="number" name="count" data-key="${escapeHtml(key)}" min="0" max="9999" step="1" inputmode="numeric" value="${tracked ? product.stock[key] || 0 : ''}">
            </label>`).join('')}
        </div>
        <p class="admin-hint" id="stock-hint"></p>
        <button type="submit" class="btn btn--dark"><span>Salvar estoque</span></button>
        <p class="admin-msg" id="stock-msg" role="status"></p>
      </form>`;
    say($('stock-msg'), message, isError);

    const form = $('stock-form');
    const syncHint = () => {
      const on = form.track.checked;
      $('stock-grid').hidden = !on;
      $('stock-hint').textContent = on
        ? 'Conta só as peças livres: as de pedidos já pagos e ainda não enviados não entram. Cada venda paga desconta sozinha; pedido cancelado devolve.'
        : 'Sem controle, a loja vende sem limite.';
    };
    form.track.addEventListener('change', syncHint);
    syncHint();

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const msg = $('stock-msg');
      let stock = { track: false };
      if (form.track.checked) {
        const counts = {};
        for (const input of form.querySelectorAll('[data-key]')) {
          if (input.value.trim() === '') {
            say(msg, 'Preenche a quantidade de todos (0 se não tem).', true);
            input.focus();
            return;
          }
          const { key } = input.dataset;
          counts[key] = { from: tracked ? product.stock[key] || 0 : null, to: Number(input.value) };
        }
        stock = { track: true, counts };
      }
      say(msg, 'Salvando...');
      try {
        await send('PATCH', { id: product.id, stock });
        refreshStock(product.id, 'Estoque salvo.');
      } catch (err) {
        if (err.status === 409) {
          // Vendeu enquanto contava: mostra o número novo junto com o aviso.
          await reload();
          refreshStock(product.id, err.message, true);
        } else {
          say(msg, `Não salvou: ${err.message}`, true);
        }
      }
    });
  }

  // Redesenha só estoque, selo e histórico: o que estiver digitado no formulário do produto fica.
  function refreshStock(id, message, isError) {
    const product = products.find((p) => p.id === id);
    if (!product || !$('stock-card')) return;
    renderStock(product, message, isError);
    $('product-badge').innerHTML = productBadge(product);
    $('product-history').innerHTML = historyHtml(movements.filter((m) => m.product_id === id).slice(0, 40));
  }

  // ---------- formulário do produto ----------
  function renderChart(form, chart) {
    const sizes = parseSizeList(form.sizes.value);
    const box = $('chart-box');
    $('chart-toggle').hidden = !sizes.length;
    box.hidden = !sizes.length || !form.chart_on.checked;
    if (box.hidden) return;
    box.innerHTML = `
      <div class="chart-scroll"><table class="chart-table">
        <thead><tr><th scope="col">Medida (cm)</th>${sizes.map((s) => `<th scope="col">${escapeHtml(s)}</th>`).join('')}</tr></thead>
        <tbody>${Object.entries(CHART_LABELS).map(([key, label]) => {
          const row = (chart.rows || []).find((r) => r.key === key) || { values: {} };
          return `<tr><th scope="row">${key}. ${label}</th>${sizes.map((s) => `<td><input data-row="${key}" data-size="${escapeHtml(s)}" inputmode="decimal" maxlength="6" aria-label="${label}, tamanho ${escapeHtml(s)}" value="${escapeHtml(decimalText(row.values[s]))}"></td>`).join('')}</tr>`;
        }).join('')}</tbody>
      </table></div>
      <label>Observação da tabela<input name="chart_note" maxlength="200" value="${escapeHtml(chart.note || '')}"></label>`;
  }

  function readChart(form) {
    if (!form.chart_on.checked || $('chart-box').hidden) return null;
    return {
      note: form.chart_note.value,
      rows: Object.keys(CHART_LABELS).map((key) => ({
        key,
        values: Object.fromEntries([...form.querySelectorAll(`[data-row="${key}"]`)].map((i) => [i.dataset.size, parseDecimal(i.value)])),
      })),
    };
  }

  function readProduct(form) {
    const sizes = parseSizeList(form.sizes.value);
    return {
      name: form.name.value,
      price_cents: parsePrice(form.price.value),
      thumb_label: form.thumb_label.value,
      active: form.active.checked,
      service_fee: form.service_fee.checked,
      sizes: sizes.length ? sizes : null,
      size_chart: readChart(form),
      weight_g: parseDecimal(form.weight_g.value),
      dims_cm: { length: parseDecimal(form.dim_length.value), width: parseDecimal(form.dim_width.value), height: parseDecimal(form.dim_height.value) },
      image: form.image.value,
      image_alt: form.image_alt.value,
      image_fit: form.image_fit.value,
    };
  }

  // Reduz no navegador antes de mandar: foto de celular tem vários MB e a loja mostra pequeno.
  async function shrinkImage(file) {
    let bitmap;
    try {
      bitmap = await createImageBitmap(file);
    } catch {
      throw new Error('não consegui abrir essa imagem. Usa JPG, PNG ou WebP');
    }
    const scale = Math.min(1, 1400 / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.86));
    if (!blob) throw new Error('não consegui converter essa imagem');
    return blob;
  }

  function renderEditor(product, message = '') {
    const isNew = !product;
    const p = product || { name: '', active: false, service_fee: true, dims_cm: {}, image_fit: 'cover' };
    view.innerHTML = `
      <a class="admin-link" href="#produtos">Voltar pra lista</a>
      <div class="detail-head"><h2>${isNew ? 'Novo produto' : escapeHtml(p.name)}</h2><span id="product-badge">${isNew ? '' : productBadge(p)}</span></div>
      <div class="product-edit">
        ${isNew ? '' : '<div class="detail-card" id="stock-card"></div>'}
        <div class="detail-card">
          <h3>Produto</h3>
          <form id="product-form" class="admin-form" novalidate>
            <label>Nome<input name="name" maxlength="120" required value="${escapeHtml(p.name)}"></label>
            <div class="admin-form__row">
              <label>Preço (R$)<input name="price" inputmode="decimal" maxlength="12" required placeholder="70,00" value="${p.price_cents ? escapeHtml((p.price_cents / 100).toFixed(2).replace('.', ',')) : ''}"></label>
              <label>Tamanhos (separa por vírgula)<input name="sizes" maxlength="150" autocomplete="off" placeholder="P, M, G. Vazio = sem tamanho" value="${escapeHtml((p.sizes || []).join(', '))}"></label>
            </div>
            <label class="admin-check"><input type="checkbox" name="active"${p.active ? ' checked' : ''}> À venda na loja</label>
            <label class="admin-check"><input type="checkbox" name="service_fee"${p.service_fee ? ' checked' : ''}> Cobra a taxa de serviço de R$ 10 no envio (uma por pedido)</label>

            <div id="chart-toggle"><label class="admin-check"><input type="checkbox" name="chart_on"${p.size_chart ? ' checked' : ''}> Mostrar tabela de medidas</label></div>
            <div id="chart-box" class="admin-form" hidden></div>

            <fieldset class="admin-form">
              <legend>Foto</legend>
              <div class="photo-edit">
                <span id="photo-preview">${thumb(p)}</span>
                <div class="admin-form">
                  <input type="hidden" name="image" value="${escapeHtml(p.image || '')}">
                  <label>Trocar foto<input type="file" name="photo" accept="image/jpeg,image/png,image/webp"></label>
                  <p class="admin-msg" id="photo-msg" role="status"></p>
                </div>
              </div>
              <div class="admin-form__row">
                <label>Descrição da foto (pra quem não enxerga)<input name="image_alt" maxlength="200" value="${escapeHtml(p.image_alt || '')}"></label>
                <label>Enquadramento<select name="image_fit">
                  <option value="cover"${p.image_fit === 'contain' ? '' : ' selected'}>Preencher o quadro (corta a borda)</option>
                  <option value="contain"${p.image_fit === 'contain' ? ' selected' : ''}>Mostrar a foto inteira</option>
                </select></label>
              </div>
              <label>Texto no lugar da foto, se não tiver<input name="thumb_label" maxlength="20" value="${escapeHtml(p.thumb_label || '')}"></label>
            </fieldset>

            <fieldset class="admin-form">
              <legend>Pacote (o frete é calculado com isto)</legend>
              <div class="pack-grid">
                <label>Peso (g)<input name="weight_g" inputmode="numeric" maxlength="6" value="${escapeHtml(decimalText(p.weight_g))}"></label>
                <label>Comprimento (cm)<input name="dim_length" inputmode="decimal" maxlength="5" value="${escapeHtml(decimalText(p.dims_cm.length))}"></label>
                <label>Largura (cm)<input name="dim_width" inputmode="decimal" maxlength="5" value="${escapeHtml(decimalText(p.dims_cm.width))}"></label>
                <label>Altura (cm)<input name="dim_height" inputmode="decimal" maxlength="5" value="${escapeHtml(decimalText(p.dims_cm.height))}"></label>
              </div>
            </fieldset>

            <button type="submit" class="btn btn--dark"><span>${isNew ? 'Criar produto' : 'Salvar produto'}</span></button>
            <p class="admin-msg" id="product-msg" role="status">${escapeHtml(message)}</p>
          </form>
        </div>
        ${isNew ? '' : `
          <div class="detail-card"><h3>Histórico de estoque</h3><div id="product-history"></div></div>
          <div class="detail-card">
            <h3>Remover</h3>
            <p class="admin-hint">Some da loja e do painel, sem volta. Os pedidos antigos continuam iguais. Pra tirar só por um tempo, desmarca "À venda na loja".</p>
            <button type="button" class="admin-link" id="remove-btn">Remover produto</button>
            <span id="remove-confirm" hidden>
              <button type="button" class="admin-link admin-link--danger" id="remove-yes">Sim, remover de vez</button>
              <button type="button" class="admin-link" id="remove-no">Não, deixa</button>
            </span>
            <p class="admin-msg" id="remove-msg" role="status"></p>
          </div>`}
      </div>`;

    const form = $('product-form');
    let chart = p.size_chart || {};
    renderChart(form, chart);
    const redrawChart = () => {
      // Guarda o que já foi digitado antes de redesenhar com os tamanhos novos.
      const typed = readChart(form);
      if (typed) {
        chart = {
          note: typed.note,
          rows: typed.rows.map((row) => ({ key: row.key, values: { ...((chart.rows || []).find((r) => r.key === row.key) || {}).values, ...row.values } })),
        };
      }
      renderChart(form, chart);
    };
    form.sizes.addEventListener('change', redrawChart);
    form.chart_on.addEventListener('change', () => renderChart(form, chart));
    $('chart-box').addEventListener('change', () => { chart = readChart(form) || chart; });

    let uploading = null;
    form.photo.addEventListener('change', () => {
      const file = form.photo.files[0];
      if (!file) return;
      const msg = $('photo-msg');
      say(msg, 'Enviando foto...');
      uploading = shrinkImage(file)
        .then((blob) => api('admin-image', { method: 'POST', headers: { 'Content-Type': blob.type }, body: blob }))
        .then(({ url }) => {
          form.image.value = url;
          $('photo-preview').innerHTML = thumb({ image: url, image_fit: form.image_fit.value });
          say(msg, 'Foto pronta. Salva o produto pra valer.');
        })
        .catch((err) => say(msg, `Não deu: ${err.message}.`, true))
        .finally(() => { uploading = null; });
    });

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const button = form.querySelector('button[type="submit"]');
      const msg = $('product-msg');
      button.disabled = true;
      say(msg, 'Salvando...');
      try {
        if (uploading) await uploading;
        const fields = readProduct(form);
        if (isNew) {
          const { id } = await send('POST', { product: fields });
          createdMessage = 'Produto criado. Agora conta o estoque aqui em cima, se quiser controlar.';
          window.location.hash = `produto=${id}`;
          return;
        }
        await send('PATCH', { id: p.id, rev: p.rev, product: fields });
        renderEditor(products.find((x) => x.id === p.id), 'Salvo. A loja mostra em até 30 segundos.');
      } catch (err) {
        say(msg, `Não salvou: ${err.message}`, true);
        button.disabled = false;
      }
    });

    if (isNew) return;
    refreshStock(p.id);
    const toggleRemove = (asking) => { $('remove-btn').hidden = asking; $('remove-confirm').hidden = !asking; };
    $('remove-btn').addEventListener('click', () => { toggleRemove(true); $('remove-no').focus(); });
    $('remove-no').addEventListener('click', () => toggleRemove(false));
    $('remove-yes').addEventListener('click', async () => {
      try {
        await send('DELETE', { id: p.id });
        window.location.hash = 'produtos';
      } catch (err) {
        say($('remove-msg'), `Não removeu: ${err.message}`, true);
      }
    });
  }

  // ---------- navegação ----------
  let createdMessage = '';

  async function reload() {
    ({ products, movements } = await api('admin-products'));
  }

  async function show(hash) {
    ticket += 1;
    const mine = ticket;
    view.innerHTML = '<p class="admin-empty">Carregando produtos...</p>';
    try {
      await reload();
    } catch (err) {
      if (mine === ticket) view.innerHTML = `<p class="admin-empty">Não deu pra carregar os produtos: ${escapeHtml(err.message)}</p>`;
      return;
    }
    if (mine !== ticket) return;
    const match = /^#produto=([\w-]+)$/.exec(hash);
    const product = match && products.find((p) => p.id === match[1]);
    const message = createdMessage;
    createdMessage = '';
    if (hash === '#produto-novo') renderEditor(null);
    else if (product) renderEditor(product, message);
    else renderList(match ? 'Esse produto não existe mais.' : '');
    window.scrollTo(0, 0);
  }

  return { show };
}
