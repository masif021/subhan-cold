const express = require('express');
const path = require('path');
const { pool, tx, init } = require('./db');
const auth = require('./auth');
const backup = require('./backup');

const app = express();
const bad = msg => Object.assign(new Error(msg), { status: 400 });
const text = v => typeof v === 'string' && v.trim().length > 0 && v.length <= 200;
const page = f => (req, res) => res.sendFile(path.join(__dirname, 'private', f));

app.use(express.json({ limit: '20kb' }));
app.use((req, res, next) => (req.method === 'POST' && !req.is('application/json')) ? res.sendStatus(415) : next());
app.use(express.static(path.join(__dirname, 'public')));
app.use(auth.loadUser);

app.post('/api/register', auth.limit, async (req, res) => {
  const { name, email, password } = req.body;
  if (!text(name) || !text(email) || !email.includes('@') || !text(password) || password.length < 8) throw bad('Enter name, email and a password of 8+ characters');
  const r = await pool.query('INSERT INTO users(name,email,password) VALUES($1,$2,$3) ON CONFLICT(email) DO NOTHING RETURNING id',
    [name.trim(), email.trim().toLowerCase(), auth.hash(password)]);
  if (!r.rows[0]) throw bad('That email is already registered');
  await auth.start(res, r.rows[0].id); res.json({ role: 'customer' });
});
app.post('/api/login', auth.limit, async (req, res) => {
  const { email, password } = req.body;
  const u = text(email) && (await pool.query('SELECT * FROM users WHERE email=$1', [email.trim().toLowerCase()])).rows[0];
  if (!u || !text(password) || !auth.verify(password, u.password)) throw bad('Wrong email or password');
  await auth.start(res, u.id); res.json({ role: u.role });
});
app.post('/api/logout', async (req, res) => { await auth.end(req, res); res.json({}); });
app.get('/api/me', (req, res) => res.json(req.user || null));
app.get('/api/deals', async (req, res) => res.json((await pool.query(DEALS + ' GROUP BY d.id ORDER BY d.id')).rows));
app.get('/api/products', async (req, res) => res.json((await pool.query('SELECT * FROM products ORDER BY id')).rows));

const ORDERS = `SELECT o.*, json_agg(json_build_object('name',i.name,'qty',i.qty,'price',i.price) ORDER BY i.id) AS lines
  FROM orders o JOIN order_items i ON i.order_id=o.id`;
app.get('/api/my-orders', async (req, res) => {
  if (!req.user) return res.status(401).json({ error: 'Please log in' });
  res.json((await pool.query(ORDERS + ' WHERE o.user_id=$1 GROUP BY o.id ORDER BY o.id DESC', [req.user.id])).rows);
});

const takeStock = async (c, id, qty) => {
  const r = await c.query('UPDATE products SET stock=stock-$2 WHERE id=$1 AND stock>=$2', [id, qty]);
  if (!r.rowCount) throw bad('Not enough stock');
};
const money = v => Math.round(v * 100) / 100;
const amount = v => { const n = Number(v || 0); if (!(n >= 0 && n <= 1e7)) throw bad('Enter a valid amount'); return money(n); };
const DEALS = `SELECT d.id, d.name, d.price, json_agg(json_build_object('id',p.id,'qty',di.qty,'name',p.name,'price',p.price,'cost_price',p.cost_price) ORDER BY di.id) AS items
  FROM deals d JOIN deal_items di ON di.deal_id=d.id JOIN products p ON p.id=di.product_id`;
// Prices always come from the database, never from the browser
const createOrder = (items, o, bill = {}) => tx(async c => {
  if (!Array.isArray(items) || !items.length || items.length > 100) throw bad('Cart is empty or invalid');
  const lines = [], need = new Map();
  for (const item of items) {
    const { id, deal, qty } = item || {};
    if (!Number.isInteger(deal ?? id) || !Number.isInteger(qty) || qty < 1 || qty > 10000) throw bad('Invalid item');
    if (deal) {
      const d = (await c.query(DEALS + ' WHERE d.id=$1 GROUP BY d.id', [deal])).rows[0];
      if (!d) throw bad('Deal no longer available');
      const components = d.items.map(i => ({ id: i.id, qty: i.qty * qty }));
      components.forEach(x => need.set(x.id, (need.get(x.id) || 0) + x.qty));
      const unitCost = d.items.reduce((s, i) => s + i.cost_price * i.qty, 0);
      lines.push({ product_id: null, name: 'Deal: ' + d.name, price: d.price, qty, components, cost: unitCost * qty });
    } else {
      const p = (await c.query('SELECT * FROM products WHERE id=$1', [id])).rows[0];
      if (!p) throw bad('Unknown product');
      need.set(id, (need.get(id) || 0) + qty);
      lines.push({ product_id: id, name: p.name, price: p.price, qty, components: null, cost: p.cost_price * qty });
    }
  }
  for (const [id, qty] of need) {
    const p = (await c.query('SELECT name,stock FROM products WHERE id=$1', [id])).rows[0];
    if (p.stock < qty) throw bad(`Only ${p.stock} of ${p.name} left`);
  }
  const subtotal = money(lines.reduce((s, l) => s + l.price * l.qty, 0));
  const tax = amount(bill.tax), delivery = amount(bill.delivery), value = amount(bill.discount);
  if (bill.discountType === 'percent' && value > 100) throw bad('Discount cannot exceed 100%');
  const discount = bill.discountType === 'percent' ? money(subtotal * value / 100) : value;
  const total = money(subtotal + tax + delivery - discount);
  if (total < 0) throw bad('Discount is more than the bill');
  let paid = 0;
  if (o.status === 'done') paid = bill.paid === '' || bill.paid == null ? total : Math.min(amount(bill.paid), total);
  if (o.status === 'done' && paid < total && !o.name) throw bad('Enter the customer name for an unpaid balance');
  const order = (await c.query(`INSERT INTO orders(user_id,type,status,name,phone,address,total,subtotal,tax,delivery,discount,paid)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING *`,
    [o.userId, o.type, o.status, o.name, o.phone, o.address, total, subtotal, tax, delivery, discount, paid])).rows[0];
  for (const l of lines)
    await c.query('INSERT INTO order_items(order_id,product_id,name,price,qty,components,cost) VALUES($1,$2,$3,$4,$5,$6,$7)',
      [order.id, l.product_id, l.name, l.price, l.qty, l.components && JSON.stringify(l.components), l.cost]);
  if (o.status === 'done') for (const [id, qty] of need) await takeStock(c, id, qty);
  return { ...order, lines };
});
// Guests and logged-in customers
app.post('/api/orders', async (req, res) => {
  const { name, phone, address, items } = req.body;
  if (![name, phone, address].every(text)) throw bad('Enter name, phone and address');
  res.json(await createOrder(items, { userId: req.user?.id ?? null, type: 'online', status: 'new', name, phone, address }));
});

app.get('/login', page('login.html'));
app.get('/my-orders', page('my-orders.html'));

// Admin only below
const admin = (req, res, next) => {
  if (req.user?.role === 'admin') return next();
  return req.path.startsWith('/api/') ? res.status(403).json({ error: 'Admin login required' }) : res.redirect('/login');
};
app.get('/admin', admin, page('admin.html'));
app.get('/counter', admin, page('counter.html'));
app.get('/backup', admin, page('backup.html'));
app.get('/report', admin, page('report.html'));
app.get('/stock', admin, page('stock.html'));
app.get('/orders', admin, page('orders.html'));
app.use('/api/admin', (req, res, next) => req.user?.role === 'admin' ? next() : res.status(403).json({ error: 'Admin login required' }));
app.post('/api/admin/sales', async (req, res) => res.json(await createOrder(req.body.items, { userId: null, type: 'counter', status: 'done', name: String(req.body.name || '').trim().slice(0, 200) || null, phone: String(req.body.phone || '').trim().slice(0, 50) || null }, req.body)));
app.get('/api/admin/orders', async (req, res) => res.json((await pool.query(ORDERS + ' GROUP BY o.id ORDER BY o.id DESC LIMIT 200')).rows));
app.post('/api/admin/orders/:id', async (req, res) => {
  const { status } = req.body;
  if (!['done', 'cancelled'].includes(status)) throw bad('Invalid status');
  await tx(async c => {
    const id = parseInt(req.params.id, 10) || 0;
    const r = await c.query("UPDATE orders SET status=$2, completed_at=now(), paid=CASE WHEN $2='done' THEN total ELSE 0 END WHERE id=$1 AND status='new'", [id, status]);
    if (!r.rowCount) throw bad('Order already closed');
    if (status === 'done') for (const i of (await c.query('SELECT product_id,qty,components FROM order_items WHERE order_id=$1', [id])).rows)
      for (const x of i.components || [{ id: i.product_id, qty: i.qty }]) await takeStock(c, x.id, x.qty);
  });
  res.json({});
});
app.post('/api/admin/products', async (req, res) => {
  const { id, name, price, stock, cost_price } = req.body;
  const cost = cost_price === '' || cost_price == null ? 0 : Number(cost_price);
  if (!text(name) || !(price > 0) || !Number.isInteger(stock) || stock < 0 || !(cost >= 0)) throw bad('Check name, price, cost price and stock');
  const extra = ['brand', 'category', 'barcode'].map(k => String(req.body[k] ?? '').trim().slice(0, 100));
  const values = [name.trim(), price, stock, cost, ...extra];
  if (id) await pool.query('UPDATE products SET name=$1,price=$2,stock=$3,cost_price=$4,brand=$5,category=$6,barcode=$7 WHERE id=$8', [...values, id]);
  else await pool.query('INSERT INTO products(name,price,stock,cost_price,brand,category,barcode) VALUES($1,$2,$3,$4,$5,$6,$7)', values);
  res.json({});
});
app.get('/api/admin/stock', async (req, res) => res.json((await pool.query('SELECT * FROM products ORDER BY id')).rows));
// Save every edited product row in one request
app.post('/api/admin/products/batch', async (req, res) => {
  const { products } = req.body;
  if (!Array.isArray(products) || !products.length || products.length > 500) throw bad('No changes to save');
  await tx(async c => {
    for (const p of products) {
      const cost = p.cost_price === '' || p.cost_price == null ? 0 : Number(p.cost_price);
      if (!Number.isInteger(p.id) || !text(p.name) || !(p.price > 0) || !Number.isInteger(p.stock) || p.stock < 0 || !(cost >= 0))
        throw bad(`Check "${p.name || 'a product'}": name, price, cost price and stock`);
      const extra = ['brand', 'category', 'barcode'].map(k => String(p[k] ?? '').trim().slice(0, 100));
      await c.query('UPDATE products SET name=$1,price=$2,stock=$3,cost_price=$4,brand=$5,category=$6,barcode=$7 WHERE id=$8',
        [p.name.trim(), p.price, p.stock, cost, ...extra, p.id]);
    }
  });
  res.json({});
});
// Sales = counter sales plus delivered online orders, by the date completed
app.get('/api/admin/report', async (req, res) => {
  const { from, to } = req.query;
  if (![from, to].every(d => /^\d{4}-\d{2}-\d{2}$/.test(d) && !isNaN(Date.parse(d)))) throw bad('Choose both dates');
  const args = [process.env.TIMEZONE || 'Asia/Karachi', from, to];
  const day = '(COALESCE(o.completed_at,o.created_at) AT TIME ZONE $1)::date';
  const where = `o.status='done' AND ${day} BETWEEN $2 AND $3`;
  const cost = 'LEFT JOIN (SELECT order_id, sum(cost) AS cost FROM order_items GROUP BY order_id) c ON c.order_id=o.id';
  const days = (await pool.query(`SELECT to_char(${day},'YYYY-MM-DD') AS day, count(*)::int AS sales, sum(o.total) AS amount,
    sum(COALESCE(o.subtotal,o.total)) AS subtotal, sum(COALESCE(o.tax,0)) AS tax, sum(COALESCE(o.delivery,0)) AS delivery,
    sum(COALESCE(o.discount,0)) AS discount, sum(COALESCE(o.paid,o.total)) AS paid, sum(o.total-COALESCE(o.paid,o.total)) AS remaining,
    sum(COALESCE(c.cost,0)) AS expense, sum(o.total-COALESCE(c.cost,0)) AS income
    FROM orders o ${cost} WHERE ${where} GROUP BY 1 ORDER BY 1`, args)).rows;
  const items = (await pool.query(`SELECT to_char(${day},'YYYY-MM-DD') AS day, i.name, p.brand, p.category, sum(i.qty)::int AS qty,
    sum(i.qty*i.price) AS amount FROM orders o JOIN order_items i ON i.order_id=o.id LEFT JOIN products p ON p.id=i.product_id
    WHERE ${where} GROUP BY 1,2,3,4 ORDER BY 1,2`, args)).rows;
  const orders = (await pool.query(`SELECT o.id, to_char(${day},'YYYY-MM-DD') AS day, o.name, COALESCE(o.subtotal,o.total) AS subtotal,
    COALESCE(o.tax,0) AS tax, COALESCE(o.delivery,0) AS delivery, COALESCE(o.discount,0) AS discount, o.total AS amount,
    COALESCE(o.paid,o.total) AS paid, o.total-COALESCE(o.paid,o.total) AS remaining, COALESCE(c.cost,0) AS expense, o.total-COALESCE(c.cost,0) AS income
    FROM orders o ${cost} WHERE ${where} ORDER BY o.id`, args)).rows;
  res.json({ days, items, orders });
});
app.post('/api/admin/payments/:id', async (req, res) => {
  const value = amount(req.body.amount);
  const r = await pool.query("UPDATE orders SET paid=paid+$2 WHERE id=$1 AND status='done' AND $2>0 AND paid+$2<=total", [parseInt(req.params.id, 10) || 0, value]);
  if (!r.rowCount) throw bad('Amount must be above 0 and not more than the balance');
  res.json({});
});
app.post('/api/admin/deals', async (req, res) => {
  const { id, name, price, items } = req.body;
  if (!text(name) || !(price > 0) || !Array.isArray(items) || !items.length ||
    !items.every(i => Number.isInteger(i?.id) && Number.isInteger(i.qty) && i.qty > 0)) throw bad('Enter a name, deal price and at least one product');
  await tx(async c => {
    let dealId = id;
    if (id) { await c.query('UPDATE deals SET name=$2,price=$3 WHERE id=$1', [id, name.trim(), price]); await c.query('DELETE FROM deal_items WHERE deal_id=$1', [id]); }
    else dealId = (await c.query('INSERT INTO deals(name,price) VALUES($1,$2) RETURNING id', [name.trim(), price])).rows[0].id;
    for (const i of items) await c.query('INSERT INTO deal_items(deal_id,product_id,qty) VALUES($1,$2,$3)', [dealId, i.id, i.qty]);
  });
  res.json({});
});
app.post('/api/admin/deals/:id/delete', async (req, res) => { await pool.query('DELETE FROM deals WHERE id=$1', [parseInt(req.params.id, 10) || 0]); res.json({}); });
app.get('/api/admin/backups', async (req, res) => res.json({ where: backup.where, files: await backup.list() }));
app.post('/api/admin/backups', async (req, res) => res.json({ name: await backup.create() }));
app.post('/api/admin/restore', async (req, res) => {
  if (req.body.confirm !== 'RESTORE') throw bad('Type RESTORE to confirm');
  res.json({ safety: await backup.restore(String(req.body.name)) });
});

app.use((err, req, res, next) => {
  if (!err.status) console.error(err);
  res.status(err.status || 500).json({ error: err.status ? err.message : 'Server error. See the terminal.' });
});

init().then(auth.ensureAdmin).then(() => {
  const port = process.env.PORT || 3000;
  app.listen(port, () => console.log(`Shop: http://localhost:${port}`));
}).catch(e => { console.error('Could not start:', e.message || e); process.exit(1); });
