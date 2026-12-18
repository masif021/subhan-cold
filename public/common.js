// Apply the saved theme straight away, before the rest of the page is built
document.documentElement.dataset.theme = localStorage.getItem('theme') || 'classic';
const THEMES = [['classic', 'Classic'], ['pepsi', 'Pepsi'], ['fizz', 'Cold Fizz'], ['night', 'Night'], ['compact', 'Compact']];

const $ = id => document.getElementById(id);
const el = (tag, ...kids) => { const e = document.createElement(tag); e.append(...kids); return e; };
const button = (text, onclick) => { const b = el('button', text); b.type = 'button'; b.onclick = onclick; return b; };
// Colour-coded status pill, e.g. badge('Delivered', 'done')
const badge = (text, kind) => { const b = el('span', text); b.className = 'badge badge-' + kind; return b; };
const row = (...cells) => el('tr', ...cells.map(c => el('td', ...[c].flat())));
const say = m => { $('message').textContent = m; };
async function api(url, body) {
  const r = await fetch(url, body && { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const data = await r.json();
  if (!r.ok) { say(data.error); throw new Error(data.error); }
  return data;
}
const linesText = o => o.lines.map(l => `${l.qty} × ${l.name}`).join(', ');
// Header links depend on who is logged in
const me = api('/api/me').then(u => {
  const link = (text, href) => Object.assign(el('a', text), { href });
  const links = !u ? [link('Login or register', '/login')]
    : u.role === 'admin' ? [link('Counter', '/counter'), link('Products & deals', '/admin'), link('Orders & sales', '/orders'),
        link('Sales report', '/report'), link('Stock report', '/stock'), link('Backup', '/backup')]
    : [link('My orders', '/my-orders')];
  if (u) links.push(Object.assign(link('Log out', '#'), { onclick: async e => { e.preventDefault(); await api('/api/logout', {}); location = '/'; } }));
  const theme = Object.assign(document.createElement('select'), { id: 'theme', ariaLabel: 'Colour theme' });
  theme.replaceChildren(...THEMES.map(([value, label]) => new Option(label, value, false, value === document.documentElement.dataset.theme)));
  theme.onchange = () => { localStorage.setItem('theme', theme.value); document.documentElement.dataset.theme = theme.value; };
  document.querySelector('header').append(link('Shop', '/'), ...links, theme);
  return u;
});
// Sale slip for an 80 mm receipt printer (also prints on normal paper)
function printSlip(o) {
  document.getElementById('slip')?.remove();
  const line = (a, b) => el('p', el('span', a), el('span', b));
  const slip = el('div', el('h2', 'Subhan Cold'), line('Slip #' + o.id, new Date(o.created_at).toLocaleString()), el('hr'),
    ...o.lines.map(l => line(`${l.qty} × ${l.name} @ ${l.price}`, String(l.qty * l.price))), el('hr'),
    line('Subtotal', String(o.subtotal ?? o.total)), line('Tax', String(o.tax ?? 0)), line('Delivery', String(o.delivery ?? 0)),
    line('Discount', String(o.discount ?? 0)), el('h3', 'Total: Rs ' + o.total),
    line('Paid', String(o.paid ?? o.total)), line('Remaining', String(o.total - (o.paid ?? o.total))));
  if (o.type === 'online') slip.append(el('div', `${o.name}, ${o.phone}, ${o.address}`), el('div', o.status === 'done' ? 'Delivered' : o.status === 'new' ? 'Cash on delivery' : 'CANCELLED'));
  slip.append(el('p', 'Thank you!'));
  slip.id = 'slip';
  document.body.append(slip);
  window.print();
}
// Calculator, available on every screen
function calculate(text) {
  const t = text.match(/\d*\.?\d+|[-+*/()%]/g) || [];
  if (t.join('') !== text.replace(/\s/g, '')) return NaN;
  let i = 0;
  const value = () => {
    if (t[i] === '-') { i++; return -value(); }
    let v;
    if (t[i] === '(') { i++; v = sum(); if (t[i++] !== ')') return NaN; } else v = Number(t[i++]);
    while (t[i] === '%') { i++; v /= 100; }
    return v;
  };
  const product = () => { let v = value(); while (t[i] === '*' || t[i] === '/') v = t[i++] === '*' ? v * value() : v / value(); return v; };
  const sum = () => { let v = product(); while (t[i] === '+' || t[i] === '-') v = t[i++] === '+' ? v + product() : v - product(); return v; };
  const result = sum();
  return i === t.length ? Math.round(result * 1e6) / 1e6 : NaN;
}
{
  const screen = Object.assign(el('input'), { placeholder: '0', ariaLabel: 'Calculation' });
  const solve = () => { const r = calculate(screen.value); screen.value = Number.isFinite(r) ? r : 'Error'; };
  const press = k => () => { if (k === 'C') screen.value = ''; else if (k === '=') solve(); else screen.value = screen.value.replace('Error', '') + k; };
  const keys = el('div', ...['C','(',')','/','7','8','9','*','4','5','6','-','1','2','3','+','0','.','%','='].map(k => button(k, press(k))));
  keys.className = 'keys';
  screen.onkeydown = e => { if (e.key === 'Enter') solve(); };
  const panel = el('div', screen, keys); panel.id = 'calc'; panel.hidden = true;
  const toggle = button('Calculator', () => { panel.hidden = !panel.hidden; }); toggle.id = 'calc-toggle';
  document.body.append(panel, toggle);
}
