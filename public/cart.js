let products = [], deals = [], cart = {};
// Cart keys: p<id> for a product, d<id> for a deal
const entry = key => (key[0] === 'd' ? deals : products).find(x => x.id === Number(key.slice(1)));
const items = () => Object.entries(cart).map(([key, qty]) => key[0] === 'd' ? { deal: Number(key.slice(1)), qty } : { id: Number(key.slice(1)), qty });
const subtotal = () => Object.entries(cart).reduce((s, [key, qty]) => s + entry(key).price * qty, 0);
function enoughStock() {
  const need = {};
  for (const [key, qty] of Object.entries(cart))
    for (const i of key[0] === 'd' ? entry(key).items : [{ id: Number(key.slice(1)), qty: 1 }]) need[i.id] = (need[i.id] || 0) + i.qty * qty;
  return Object.entries(need).every(([id, n]) => n <= products.find(p => p.id === Number(id)).stock);
}
function change(key, by) {
  const before = cart[key] || 0;
  cart[key] = before + by;
  if (by > 0 && !enoughStock()) { cart[key] = before; say('Not enough stock'); }
  if (cart[key] <= 0) delete cart[key];
  draw();
}
function productCard(p) {
  const b = button('', () => change('p' + p.id, 1));
  b.className = 'product'; b.disabled = !p.stock;
  b.append(el('span', p.name), el('b', 'Rs ' + p.price));
  if (!p.stock) b.append(el('small', 'Sold out'));
  return b;
}
function dealCard(d) {
  const regular = d.items.reduce((s, i) => s + i.price * i.qty, 0);
  const b = button('', () => change('d' + d.id, 1));
  b.className = 'deal';
  const name = Object.assign(el('b', d.name), { className: 'name' });
  const items = Object.assign(el('div', ...d.items.map(i => el('div', `${i.qty} × ${i.name}`))), { className: 'items' });
  const now = Object.assign(el('span', 'Rs ' + d.price), { className: 'now' });
  b.append(name, items, el('span', el('s', 'Rs ' + regular), ' ', now));
  return b;
}
function draw() {
  const q = $('search').value.toLowerCase();
  $('products').replaceChildren(...products.filter(p => [p.name, p.brand, p.category, p.barcode].join(' ').toLowerCase().includes(q)).map(productCard));
  $('deals').replaceChildren(...(deals.length ? deals.map(dealCard) : [el('p', 'No deals today.')]));
  $('cart').replaceChildren(...Object.entries(cart).map(([key, qty]) => {
    const name = (key[0] === 'd' ? 'Deal: ' : '') + entry(key).name;
    const line = el('div', el('span', name), button('−', () => change(key, -1)), el('b', qty), button('+', () => change(key, 1)));
    line.className = 'row'; return line;
  }));
  $('total').textContent = 'Subtotal: Rs ' + subtotal();
  window.updateBill?.();
}
async function load() { [products, deals] = await Promise.all([api('/api/products'), api('/api/deals')]); draw(); }
async function submit(url, extra, message) {
  const order = await api(url, { ...extra, items: items() });
  cart = {}; say(message(order)); await load();
}
$('search').oninput = draw;
load();
