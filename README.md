# subhan-cold
Application for Subhan Cold Shop
# Subhan Cold, version 1

## Setup (Windows)
1. Install Node.js LTS (22 or newer) and PostgreSQL (note the password you choose for `postgres`).
2. In pgAdmin, create a database named `subhan_cold`.
3. Copy `.env.example` to `.env`; set the database password and `ADMIN_PASSWORD`.
4. In this folder run `npm install`, then `npm start`.

Tables are created automatically. On the first run, products from version 1 (`data.json`) are imported. Old orders are not.
The admin account is created on the first start from `.env`. Log in at http://localhost:3000/login

## Pages
- `/` shop (guest or logged in), `/my-orders` customer history
- `/counter`, `/admin`, `/backup` (admin only)

## Backups
They hold all users (hashed passwords), products and orders, so keep them private.
By default they go to `./backups` on the same computer, which is not a remote copy. Set `BACKUP_DIR` to a network share or
cloud-synced folder, or fill in the `S3_*` and `AWS_*` settings. Restore first saves a copy of the current data.

## Going online
Use HTTPS, set `NODE_ENV=production`, use a strong `ADMIN_PASSWORD`, and give the server a managed PostgreSQL database and S3 backups.
If it runs behind a proxy, configure Express `trust proxy` so login limits apply per visitor.
