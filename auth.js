const crypto = require('crypto');
const { pool } = require('./db');

const scrypt = (pw, salt) => crypto.scryptSync(pw, salt, 64);
const hash = pw => { const s = crypto.randomBytes(16).toString('hex'); return s + ':' + scrypt(pw, s).toString('hex'); };
const verify = (pw, stored) => { const [s, h] = stored.split(':'); return crypto.timingSafeEqual(scrypt(pw, s), Buffer.from(h, 'hex')); };
const digest = t => crypto.createHash('sha256').update(t).digest('hex');
const readToken = req => /(?:^|; )sid=([a-f0-9]{64})/.exec(req.headers.cookie || '')?.[1];
const cookie = { httpOnly: true, sameSite: 'lax', secure: process.env.NODE_ENV === 'production', maxAge: 7 * 864e5 };

async function start(res, userId) {
  const token = crypto.randomBytes(32).toString('hex');
  await pool.query("INSERT INTO sessions VALUES($1,$2,now()+interval '7 days')", [digest(token), userId]);
  res.cookie('sid', token, cookie);
}
async function end(req, res) {
  const t = readToken(req);
  if (t) await pool.query('DELETE FROM sessions WHERE token=$1', [digest(t)]);
  res.clearCookie('sid');
}
async function loadUser(req, res, next) {
  const t = readToken(req);
  if (t) req.user = (await pool.query(`SELECT u.id,u.name,u.email,u.role FROM sessions s JOIN users u ON u.id=s.user_id
    WHERE s.token=$1 AND s.expires>now()`, [digest(t)])).rows[0];
  next();
}
async function ensureAdmin() {
  const { ADMIN_EMAIL: email, ADMIN_PASSWORD: pw } = process.env;
  if ((await pool.query("SELECT 1 FROM users WHERE role='admin'")).rows.length) return;
  if (!email || !pw || pw.length < 8) throw new Error('Set ADMIN_EMAIL and ADMIN_PASSWORD (8+ characters) in .env');
  await pool.query("INSERT INTO users(name,email,password,role) VALUES('Admin',$1,$2,'admin')", [email.toLowerCase(), hash(pw)]);
}
// Slows password guessing: 10 attempts per 15 minutes per address
const hits = new Map();
setInterval(() => hits.clear(), 15 * 60e3).unref();
const limit = (req, res, next) => {
  const n = (hits.get(req.ip) || 0) + 1; hits.set(req.ip, n);
  return n > 10 ? res.status(429).json({ error: 'Too many attempts. Try again in 15 minutes.' }) : next();
};
module.exports = { hash, verify, start, end, loadUser, ensureAdmin, limit };
