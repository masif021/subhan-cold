const fs = require('fs/promises');
const path = require('path');
const zlib = require('zlib');
const { S3Client, PutObjectCommand, GetObjectCommand, ListObjectsV2Command } = require('@aws-sdk/client-s3');
const { tx } = require('./db');

// Order matters: parents before children
const TABLES = ['users', 'products', 'deals', 'deal_items', 'orders', 'order_items'];
const NAME = /^backup-[0-9TZ-]+\.json\.gz$/;
const bucket = process.env.S3_BUCKET;
const dir = path.resolve(__dirname, process.env.BACKUP_DIR || 'backups');
const s3 = bucket && new S3Client({ region: process.env.S3_REGION || 'auto', endpoint: process.env.S3_ENDPOINT || undefined });

const store = bucket ? {
  where: 'S3 bucket ' + bucket,
  put: (name, body) => s3.send(new PutObjectCommand({ Bucket: bucket, Key: name, Body: body })),
  get: async name => Buffer.from(await (await s3.send(new GetObjectCommand({ Bucket: bucket, Key: name }))).Body.transformToByteArray()),
  list: async () => ((await s3.send(new ListObjectsV2Command({ Bucket: bucket, Prefix: 'backup-' }))).Contents || []).map(o => o.Key),
} : {
  where: 'folder ' + dir,
  put: async (name, body) => { await fs.mkdir(dir, { recursive: true }); await fs.writeFile(path.join(dir, name), body); },
  get: name => fs.readFile(path.join(dir, name)),
  list: () => fs.readdir(dir).catch(e => { if (e.code === 'ENOENT') return []; throw e; }),
};

async function create() {
  const data = await tx(async c => {
    await c.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');
    const out = {};
    for (const t of TABLES) out[t] = (await c.query(`SELECT * FROM ${t} ORDER BY id`)).rows;
    return out;
  });
  const name = `backup-${new Date().toISOString().replace(/[:.]/g, '-')}.json.gz`;
  await store.put(name, zlib.gzipSync(JSON.stringify({ version: 1, data })));
  return name;
}

async function restore(name) {
  if (!NAME.test(name)) throw new Error('Invalid backup name');
  const { version, data } = JSON.parse(zlib.gunzipSync(await store.get(name)));
  data.deals ||= []; data.deal_items ||= []; // backups made before deals existed
  if (version !== 1 || !TABLES.every(t => Array.isArray(data[t]))) throw new Error('Not a valid backup');
  const safety = await create(); // copy of current data first
  await tx(async c => {
    await c.query('TRUNCATE sessions, order_items, orders, deal_items, deals, products, users');
    for (const t of TABLES) {
      await c.query(`INSERT INTO ${t} SELECT * FROM json_populate_recordset(NULL::${t}, $1)`, [JSON.stringify(data[t])]);
      await c.query(`SELECT setval(pg_get_serial_sequence('${t}','id'), COALESCE(MAX(id),0)+1, false) FROM ${t}`);
    }
  });
  return safety;
}
const list = async () => (await store.list()).filter(n => NAME.test(n)).sort().reverse();
module.exports = { create, restore, list, where: store.where };
