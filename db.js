const fs = require('fs');
const path = require('path');
const { Pool, types } = require('pg');
types.setTypeParser(1700, Number);
const pool = new Pool({ connectionString: process.env.DATABASE_URL });

async function tx(fn) {
  const c = await pool.connect();
  try { await c.query('BEGIN'); const out = await fn(c); await c.query('COMMIT'); return out; }
  catch (e) { await c.query('ROLLBACK'); throw e; }
  finally { c.release(); }
}

async function init() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS users(id SERIAL PRIMARY KEY, name TEXT NOT NULL, email TEXT NOT NULL UNIQUE,
      password TEXT NOT NULL, role TEXT NOT NULL DEFAULT 'customer');
    CREATE TABLE IF NOT EXISTS products(id SERIAL PRIMARY KEY, name TEXT NOT NULL,
      price NUMERIC(10,2) NOT NULL CHECK(price>0), stock INTEGER NOT NULL CHECK(stock>=0));
    CREATE TABLE IF NOT EXISTS orders(id SERIAL PRIMARY KEY, user_id INTEGER REFERENCES users(id),
      type TEXT NOT NULL, status TEXT NOT NULL, name TEXT, phone TEXT, address TEXT,
      total NUMERIC(12,2) NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now());
    CREATE TABLE IF NOT EXISTS order_items(id SERIAL PRIMARY KEY, order_id INTEGER NOT NULL REFERENCES orders(id),
      product_id INTEGER NOT NULL REFERENCES products(id), name TEXT NOT NULL, price NUMERIC(10,2) NOT NULL, qty INTEGER NOT NULL CHECK(qty>0));
    CREATE TABLE IF NOT EXISTS sessions(token TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      expires TIMESTAMPTZ NOT NULL);
    ALTER TABLE products ADD COLUMN IF NOT EXISTS brand TEXT, ADD COLUMN IF NOT EXISTS category TEXT, ADD COLUMN IF NOT EXISTS barcode TEXT;
    ALTER TABLE orders ADD COLUMN IF NOT EXISTS completed_at TIMESTAMPTZ;
    ALTER TABLE orders ADD COLUMN IF NOT EXISTS subtotal NUMERIC(12,2), ADD COLUMN IF NOT EXISTS tax NUMERIC(12,2),
      ADD COLUMN IF NOT EXISTS delivery NUMERIC(12,2), ADD COLUMN IF NOT EXISTS discount NUMERIC(12,2), ADD COLUMN IF NOT EXISTS paid NUMERIC(12,2);
    CREATE TABLE IF NOT EXISTS deals(id SERIAL PRIMARY KEY, name TEXT NOT NULL, price NUMERIC(10,2) NOT NULL CHECK(price>0));
    CREATE TABLE IF NOT EXISTS deal_items(id SERIAL PRIMARY KEY, deal_id INTEGER NOT NULL REFERENCES deals(id) ON DELETE CASCADE,
      product_id INTEGER NOT NULL REFERENCES products(id), qty INTEGER NOT NULL CHECK(qty>0));
    ALTER TABLE order_items ADD COLUMN IF NOT EXISTS components JSONB;
    ALTER TABLE products ADD COLUMN IF NOT EXISTS cost_price NUMERIC(10,2) NOT NULL DEFAULT 0;
    ALTER TABLE order_items ADD COLUMN IF NOT EXISTS cost NUMERIC(12,2) NOT NULL DEFAULT 0;
    ALTER TABLE order_items ALTER COLUMN product_id DROP NOT NULL;`);
  const { rows } = await pool.query('SELECT 1 FROM products LIMIT 1');
  if (rows.length) return;
  // First run: keep products from version 1 (data.json) if present
  const old = path.join(__dirname, 'data.json');
  const list = fs.existsSync(old) ? JSON.parse(fs.readFileSync(old, 'utf8')).products
    : [['Pepsi 345 ml',60,48],['Pepsi 1.5 L',180,24],['7Up 1.5 L',180,18],['Nestlé Pure Life 1.5 L',110,36],['Nestlé MilkPak 1 L',340,12],
       ['Nestlé Fruita Vitals 200 ml',70,8],['Pakola Ice Cream Soda 300 ml',70,30],['Pakola Flavoured Milk 235 ml',100,6]].map(([name,price,stock]) => ({ name, price, stock }));
  for (const p of list) await pool.query('INSERT INTO products(name,price,stock) VALUES($1,$2,$3)', [p.name, p.price, p.stock]);
}
module.exports = { pool, tx, init };
