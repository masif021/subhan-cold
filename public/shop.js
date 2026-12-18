// Shared by the customer website and the counter screen
const $ = id => document.getElementById(id);
const el = (tag, text, onclick) => { const e = document.createElement(tag); e.textContent = text; if (onclick) e.onclick = onclick; return e; };
let products = [], cart = {};
async function api(url, body) {
  const r = await fetch(url, body && { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const data = await r.json();
  if (!r.ok) throw new Error(data.error);
  return data;
}
function change(id, by) {
  const p = products.find(x => x.id === id);
  cart[id] = Math.min(p.stock, (cart[id] || 0) + by);
  if (cart[id] <= 0) delete cart[id];
  draw();
}
const items = () => Object.entries(cart).map(([id, qty]) => ({ id: Number(id), qty }));
function draw() {
  const q = $('search').value.toLowerCase();
  $('products').replaceChildren(...products.filter(p => p.name.toLowerCase().includes(q)).map(p => {
    const b = el('button', `${p.name}, Rs ${p.price}${p.stock ? '' : ' (sold out)'}`, () => change(p.id, 1));
    b.disabled = !p.stock; return b;
  }));
  let total = 0;
  $('cart').replaceChildren(...items().map(({ id, qty }) => {
    const p = products.find(x => x.id === id); total += p.price * qty;
    const row = el('div', ''); row.className = 'row';
    row.append(el('span', p.name), el('button', '−', () => change(id, -1)), el('b', qty), el('button', '+', () => change(id, 1)));
    return row;
  }));
  $('total').textContent = 'Total: Rs ' + total;
}
async function load() { products = await api('/api/products'); draw(); }
async function submit(url, extra, message) {
  try {
    const order = await api(url, { ...extra, items: items() });
    cart = {}; $('message').textContent = message(order); await load(); return true;
  } catch (e) { $('message').textContent = e.message; }
}
$('search').oninput = draw;
load();
