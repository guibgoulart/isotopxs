/* ISOTOPXS — "Merch oficial" da home: os dois primeiros produtos à venda do catálogo do painel, na
   ordem da loja. Só busca quando a seção está chegando na tela. Se falhar, ficam os cards escritos
   no index.html. */
(function () {
  const grid = document.getElementById('home-merch');
  if (!grid || !window.isotopxsLoadCatalog || !('IntersectionObserver' in window)) return;

  function card(product) {
    const el = document.createElement('div');
    el.className = 'card';
    const thumb = document.createElement('div');
    thumb.className = 'thumb';
    if (product.image) {
      thumb.classList.add('thumb--photo');
      const img = document.createElement('img');
      img.src = product.image;
      img.alt = product.image_alt || product.name;
      img.loading = 'lazy';
      img.style.objectFit = product.image_fit === 'contain' ? 'contain' : 'cover';
      thumb.append(img);
    } else {
      thumb.textContent = product.thumb_label;
    }
    const title = document.createElement('h3');
    title.textContent = product.name;
    const price = document.createElement('div');
    price.className = 'price';
    price.textContent = (product.price_cents / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
    el.append(thumb, title, price);
    return el;
  }

  const observer = new IntersectionObserver((entries) => {
    if (!entries.some((e) => e.isIntersecting)) return;
    observer.disconnect();
    window.isotopxsLoadCatalog()
      .then((products) => {
        grid.replaceChildren(...products.filter((p) => !p.sold_out).slice(0, 2).map(card));
      })
      .catch(() => {}); // ficam os cards do HTML
  }, { rootMargin: '800px 0px' });
  observer.observe(grid);
})();
