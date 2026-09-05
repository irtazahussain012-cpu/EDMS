const express = require('express');
const cors = require('cors');
const multer = require('multer');
const mysql = require('mysql2/promise');
require('dotenv').config();
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

// Prevent crashes from uncaught errors or unhandled promise rejections (e.g. Tesseract worker errors)
process.on('uncaughtException', (err) => {
  console.error('[CRITICAL] Uncaught Exception:', err);
});
process.on('unhandledRejection', (reason, promise) => {
  console.error('[CRITICAL] Unhandled Rejection at:', promise, 'reason:', reason);
});


// Real PDF text extraction (v2 PDFParse class)
let PDFParse = null;
try {
  const pdfParsePkg = require('pdf-parse');
  PDFParse = pdfParsePkg.PDFParse || pdfParsePkg;
} catch(e) {
  console.warn('pdf-parse not available:', e.message);
}

// Real image OCR via Tesseract.js v7 (createWorker API)
let createOcrWorker = null;
try {
  const tesseract = require('tesseract.js');
  createOcrWorker = tesseract.createWorker || (tesseract.default && tesseract.default.createWorker) || null;
} catch(e) {
  console.warn('tesseract.js not available:', e.message);
}

// Optional image preprocessing (grayscale + contrast + upscale) before OCR.
// Raw mobile-camera photos (shadows, low contrast, small text) are the
// single biggest cause of poor OCR accuracy — cleaning the image up first
// makes a much bigger difference than any OCR engine tuning. Falls back to
// the original buffer untouched if Jimp isn't installed or preprocessing
// fails for any reason, so this never blocks OCR from running.
let Jimp = null;
try {
  Jimp = require('jimp');
} catch (e) {
  console.warn('jimp not available — OCR will run on unprocessed images:', e.message);
}

async function preprocessImageForOcr(buffer) {
  if (!Jimp) return buffer;
  try {
    const JimpImpl = Jimp.Jimp || Jimp; // support both v0.x default export and v1.x named export
    const image = await JimpImpl.read(buffer);

    // Upscale small photos — Tesseract reads small/dense text much better
    // above roughly 1500px on the longer side.
    const longSide = Math.max(image.bitmap.width, image.bitmap.height);
    if (longSide < 1500) {
      const scale = 1500 / longSide;
      image.scale(scale);
    }

    image.greyscale();   // remove color noise, OCR only cares about shapes
    image.contrast(0.35); // punch up text-vs-background separation
    image.normalize();    // stretch the histogram so faint text isn't lost

    return await image.getBuffer('image/png');
  } catch (e) {
    console.warn('[extract] Image preprocessing failed, using original image:', e.message);
    return buffer;
  }
}

// Reuse a single OCR worker across requests instead of creating/tearing one
// down every time — spinning up a fresh worker (loading the language model,
// etc.) on every single upload is the main reason OCR was slow enough to
// occasionally time out on mobile. Created lazily on first use, then kept warm.
let ocrWorkerPromise = null;
async function getOcrWorker() {
  if (!createOcrWorker) return null;
  if (!ocrWorkerPromise) {
    ocrWorkerPromise = createOcrWorker('eng', 1, {
      logger: () => {},
      // Serverless filesystems (Vercel) are read-only except /tmp — point
      // Tesseract's cache there instead of the default (project directory).
      cachePath: '/tmp',
      // Use the eng.traineddata bundled in the repo instead of fetching it
      // from a CDN on every cold start.
      langPath: __dirname,
    }).catch((err) => {
      ocrWorkerPromise = null; // allow retry on next call if init failed
      throw err;
    });
  }
  return ocrWorkerPromise;
}


const app = express();

// Auto-wrap every app.get/post/put/delete/patch handler so that if an async
// route throws (e.g. a MySQL query error), Express actually catches it and
// responds instead of the request just hanging forever with no response.
['get', 'post', 'put', 'delete', 'patch'].forEach((method) => {
  const original = app[method].bind(app);
  app[method] = (routePath, ...handlers) => {
    const wrapped = handlers.map((h) => {
      if (typeof h !== 'function') return h;
      return (req, res, next) => {
        Promise.resolve(h(req, res, next)).catch(next);
      };
    });
    return original(routePath, ...wrapped);
  };
});
const PORT = process.env.PORT || 3000;

// Setup directories (used for local dev fallback storage only)
const UPLOADS_DIR = path.join(__dirname, 'uploads');
const QUARANTINE_DIR = path.join(__dirname, 'quarantine');
const BACKUPS_DIR = path.join(__dirname, 'backups');

// On Vercel (and other read-only-filesystem hosts) __dirname is not writable,
// so only create these directories when we're actually going to use them
// (i.e. no Blob storage token configured — see storage helpers below).
const USE_BLOB_STORAGE = !!process.env.BLOB_READ_WRITE_TOKEN;
if (!USE_BLOB_STORAGE) {
  [UPLOADS_DIR, QUARANTINE_DIR, BACKUPS_DIR].forEach(dir => {
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  });
}

// --- Document storage abstraction -----------------------------------------
// Local dev: files live on disk under UPLOADS_DIR/QUARANTINE_DIR, and the
// DB's storage_key column holds the bare filename.
// Production (Vercel): filesystem is ephemeral, so files go to Vercel Blob
// instead. The DB's storage_key column then holds the full Blob URL — the
// column is unchanged, we just put a different kind of string in it. Files
// are already AES-256 encrypted before they ever reach this layer, so
// public Blob URLs are safe (the bytes are unreadable without the app's key).
let blobPut = null, blobDel = null;
if (USE_BLOB_STORAGE) {
  const blobLib = require('@vercel/blob');
  blobPut = blobLib.put;
  blobDel = blobLib.del;
}

async function storagePut(folder, key, buffer) {
  if (USE_BLOB_STORAGE) {
    const blob = await blobPut(`${folder}/${key}`, buffer, { access: 'public', addRandomSuffix: false });
    return blob.url;
  }
  const dir = folder === 'quarantine' ? QUARANTINE_DIR : UPLOADS_DIR;
  fs.writeFileSync(path.join(dir, key), buffer);
  return key;
}

async function storageGet(ref) {
  if (USE_BLOB_STORAGE && /^https?:\/\//.test(ref)) {
    const resp = await fetch(ref);
    if (!resp.ok) return null;
    return Buffer.from(await resp.arrayBuffer());
  }
  const filePath = path.join(UPLOADS_DIR, ref);
  if (!fs.existsSync(filePath)) return null;
  return fs.readFileSync(filePath);
}

async function storageExists(ref) {
  if (USE_BLOB_STORAGE && /^https?:\/\//.test(ref)) {
    try {
      const r = await fetch(ref, { method: 'HEAD' });
      return r.ok;
    } catch {
      return false;
    }
  }
  return fs.existsSync(path.join(UPLOADS_DIR, ref));
}

async function storageOverwrite(ref, buffer) {
  if (USE_BLOB_STORAGE && /^https?:\/\//.test(ref)) {
    const pathname = new URL(ref).pathname.replace(/^\//, '');
    const blob = await blobPut(pathname, buffer, { access: 'public', addRandomSuffix: false });
    return blob.url;
  }
  fs.writeFileSync(path.join(UPLOADS_DIR, ref), buffer);
  return ref;
}

async function storageDelete(ref) {
  if (USE_BLOB_STORAGE && /^https?:\/\//.test(ref)) {
    try {
      await blobDel(ref);
    } catch (e) {
      console.error('[blob] delete failed:', e.message);
    }
    return;
  }
  const filePath = path.join(UPLOADS_DIR, ref);
  if (fs.existsSync(filePath)) {
    try {
      fs.unlinkSync(filePath);
    } catch (e) {
      console.error(e);
    }
  }
}

// Initialize database (MySQL via mysql2 connection pool)
const pool = mysql.createPool({
  host: process.env.DB_HOST || 'localhost',
  port: process.env.DB_PORT || 3306,
  user: process.env.DB_USER || 'root',
  password: process.env.DB_PASSWORD || '',
  database: process.env.DB_NAME || 'edmrs',
  waitForConnections: true,
  connectionLimit: 10,
  queueLimit: 0
});

// Helper to run query without returning rows (INSERT/UPDATE/DELETE/DDL)
async function dbRun(sql, params = []) {
  const [result] = await pool.execute(sql, params);
  return result;
}

// Helper to query all rows
async function dbAll(sql, params = []) {
  const [rows] = await pool.execute(sql, params);
  return rows;
}

// Helper to query one row
async function dbGet(sql, params = []) {
  const rows = await dbAll(sql, params);
  return rows.length > 0 ? rows[0] : null;
}

// Initialize tables + seed data. Called once at startup before the server
// starts accepting requests (see bottom of file).
async function initializeDatabase() {
  await dbRun(`
    CREATE TABLE IF NOT EXISTS users (
      id INT PRIMARY KEY AUTO_INCREMENT,
      username VARCHAR(191) UNIQUE,
      email VARCHAR(191) UNIQUE,
      password_hash VARCHAR(255),
      role VARCHAR(50),
      department VARCHAR(100),
      status VARCHAR(50),
      mfa_enabled TINYINT DEFAULT 0,
      mfa_secret VARCHAR(255),
      failed_attempts INT DEFAULT 0,
      lockout_until VARCHAR(50),
      auditor_start VARCHAR(50),
      auditor_end VARCHAR(50),
      auditor_departments TEXT
    )
  `);

  await dbRun(`
    CREATE TABLE IF NOT EXISTS documents (
      id INT PRIMARY KEY AUTO_INCREMENT,
      ref_number VARCHAR(191) UNIQUE,
      title TEXT,
      category VARCHAR(100),
      owner VARCHAR(255),
      department VARCHAR(100),
      upload_date VARCHAR(50),
      effective_date VARCHAR(50),
      expiry_date VARCHAR(50),
      tags TEXT,
      uploaded_by VARCHAR(255),
      status VARCHAR(50),
      parent_document_id INT
    )
  `);

  // Migration: add rejection_reason column for review workflow (safe no-op if it already exists)
  try {
    await dbRun(`ALTER TABLE documents ADD COLUMN rejection_reason TEXT`);
  } catch (e) {
    // Column already exists — ignore (MySQL error code ER_DUP_FIELDNAME)
  }

  await dbRun(`
    CREATE TABLE IF NOT EXISTS document_versions (
      id INT PRIMARY KEY AUTO_INCREMENT,
      document_id INT,
      version_number INT,
      storage_key VARCHAR(255),
      original_filename VARCHAR(255),
      file_size INT,
      mime_type VARCHAR(100),
      checksum VARCHAR(255),
      uploaded_by VARCHAR(255),
      upload_date VARCHAR(50),
      status VARCHAR(50)
    )
  `);

  await dbRun(`
    CREATE TABLE IF NOT EXISTS audit_logs (
      id INT PRIMARY KEY AUTO_INCREMENT,
      timestamp VARCHAR(50),
      acting_user VARCHAR(255),
      action_type VARCHAR(100),
      affected_document_id INT,
      source_ip VARCHAR(100),
      details TEXT
    )
  `);

  await dbRun(`
    CREATE TABLE IF NOT EXISTS system_config (
      \`key\` VARCHAR(191) PRIMARY KEY,
      value TEXT
    )
  `);

  // Cross-department access requests: a Staff user viewing/browsing a
  // document outside their own department can request access; a Reviewer
  // or Administrator then approves/rejects it. Once approved, the
  // requester gains view/download access to that specific document.
  await dbRun(`
    CREATE TABLE IF NOT EXISTS access_requests (
      id INT PRIMARY KEY AUTO_INCREMENT,
      document_id INT NOT NULL,
      requested_by VARCHAR(255) NOT NULL,
      department VARCHAR(100),
      status VARCHAR(50) DEFAULT 'Pending',
      reason TEXT,
      request_date VARCHAR(50),
      reviewed_by VARCHAR(255),
      review_date VARCHAR(50)
    )
  `);

  // Login sessions live in the DB (not in-memory) because on serverless
  // hosts like Vercel each request can be handled by a different, isolated
  // instance of this process — an in-memory Map would "forget" every
  // session as soon as a different instance served the next request.
  await dbRun(`
    CREATE TABLE IF NOT EXISTS sessions (
      session_id VARCHAR(64) PRIMARY KEY,
      user_id INT NOT NULL,
      username VARCHAR(255),
      email VARCHAR(255),
      role VARCHAR(50),
      department VARCHAR(100),
      auditor_departments TEXT,
      expires_at DATETIME NOT NULL
    )
  `);

  // Setup system config
  const defaultConfig = {
    max_upload_size: '26214400', // 25MB
    retention_period: '90', // 90 days
    categories: 'Contract,ID Copy,Form,Certificate,Correspondence',
    departments: 'HR,Legal,Registrar,Billing',
    encryption_key: crypto.randomBytes(32).toString('hex')
  };

  for (const [key, val] of Object.entries(defaultConfig)) {
    const existing = await dbGet('SELECT value FROM system_config WHERE `key` = ?', [key]);
    if (!existing) {
      await dbRun('INSERT INTO system_config (`key`, value) VALUES (?, ?)', [key, val]);
    }
  }

  // Seed mock users
  const seedUsers = [
    { username: 'admin', email: 'admin@edmrs.com', pwd: 'admin123', role: 'Administrator', dept: 'IT', status: 'Active', mfa: 1 },
    { username: 'reviewer', email: 'reviewer@edmrs.com', pwd: 'reviewer123', role: 'Reviewer', dept: 'Legal', status: 'Active', mfa: 0 },
    { username: 'staff', email: 'staff@edmrs.com', pwd: 'staff123', role: 'Staff', dept: 'Legal', status: 'Active', mfa: 0 },
    { username: 'auditor', email: 'auditor@edmrs.com', pwd: 'auditor123', role: 'Auditor', dept: 'Legal', status: 'Active', mfa: 0, aud_start: '2026-07-01', aud_end: '2026-08-31', aud_depts: 'Legal,HR' }
  ];

  for (const u of seedUsers) {
    const hash = crypto.createHash('sha256').update(u.pwd).digest('hex'); // For simplicity, SHA-256 hash
    const existing = await dbGet('SELECT id FROM users WHERE username = ?', [u.username]);
    if (!existing) {
      await dbRun(`
        INSERT INTO users (username, email, password_hash, role, department, status, mfa_enabled, mfa_secret, auditor_start, auditor_end, auditor_departments)
        VALUES (?, ?, ?, ?, ?, ?, ?, 'MOCK_SECRET_123', ?, ?, ?)
      `, [u.username, u.email, hash, u.role, u.dept, u.status, u.mfa, u.aud_start || null, u.aud_end || null, u.aud_depts || null]);
    }
  }

  // Seed mock documents if empty
  const docCount = await dbGet('SELECT COUNT(*) as count FROM documents');
  if (docCount.count === 0) {
    const sampleDocs = [
      { ref: 'DOC-1001', title: 'Employment Contract - John Doe', cat: 'Contract', owner: 'John Doe', dept: 'HR', tags: 'employment,contract,hr', status: 'Approved', eff: '2026-01-15', exp: '2027-01-15' },
      { ref: 'DOC-1002', title: 'NDA - Acme Corp', cat: 'Contract', owner: 'Acme Corp', dept: 'Legal', tags: 'nda,legal,acme', status: 'Approved', eff: '2026-03-01', exp: '' },
      { ref: 'DOC-1003', title: 'Passport Copy - Jane Smith', cat: 'ID Copy', owner: 'Jane Smith', dept: 'HR', tags: 'id,passport,jane', status: 'Pending Review', eff: '2025-06-15', exp: '2035-06-15' },
      { ref: 'DOC-1004', title: 'Registrar Form 101', cat: 'Form', owner: 'Alice Brown', dept: 'Registrar', tags: 'form,registrar,alice', status: 'Approved', eff: '2026-05-20', exp: '' }
    ];

    for (const d of sampleDocs) {
      await dbRun(`
        INSERT INTO documents (ref_number, title, category, owner, department, upload_date, effective_date, expiry_date, tags, uploaded_by, status, parent_document_id)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'staff', ?, NULL)
      `, [d.ref, d.title, d.cat, d.owner, d.dept, new Date().toISOString(), d.eff, d.exp, d.tags, d.status]);

      const docId = (await dbGet('SELECT id FROM documents WHERE ref_number = ?', [d.ref])).id;
      const fileContent = `Sample PDF content for ${d.title}. Dynamic reference ID: ${d.ref}`;
      const fileBuf = Buffer.from(fileContent);

      // Encrypt simulated file bytes
      const dbKey = (await dbGet("SELECT value FROM system_config WHERE `key` = 'encryption_key'")).value;
      const encKey = Buffer.from(dbKey, 'hex');
      const iv = crypto.randomBytes(16);
      const cipher = crypto.createCipheriv('aes-256-cbc', encKey, iv);
      const encrypted = Buffer.concat([cipher.update(fileBuf), cipher.final()]);
      const finalFileBuf = Buffer.concat([iv, encrypted]);

      const checksum = crypto.createHash('sha256').update(fileBuf).digest('hex');
      const rawKey = crypto.randomUUID() + '.pdf';
      const storageKey = await storagePut('uploads', rawKey, finalFileBuf);

      await dbRun(`
        INSERT INTO document_versions (document_id, version_number, storage_key, original_filename, file_size, mime_type, checksum, uploaded_by, upload_date, status)
        VALUES (?, 1, ?, ?, ?, 'application/pdf', ?, 'staff', ?, 'Current')
      `, [docId, storageKey, `${d.title.toLowerCase().replace(/\s+/g, '_')}.pdf`, fileBuf.length, checksum, new Date().toISOString()]);
    }
  }
}

// Cryptography Helpers
async function getEncryptionKey() {
  const keyHex = (await dbGet("SELECT value FROM system_config WHERE `key` = 'encryption_key'")).value;
  return Buffer.from(keyHex, 'hex');
}

async function encryptFile(buffer) {
  const encKey = await getEncryptionKey();
  const iv = crypto.randomBytes(16);
  const cipher = crypto.createCipheriv('aes-256-cbc', encKey, iv);
  const encrypted = Buffer.concat([cipher.update(buffer), cipher.final()]);
  return Buffer.concat([iv, encrypted]);
}

async function decryptFile(buffer) {
  const encKey = await getEncryptionKey();
  const iv = buffer.subarray(0, 16);
  const encryptedPayload = buffer.subarray(16);
  const decipher = crypto.createDecipheriv('aes-256-cbc', encKey, iv);
  return Buffer.concat([decipher.update(encryptedPayload), decipher.final()]);
}

// Log audit event helper
async function logAudit(acting_user, action_type, doc_id, ip, details) {
  await dbRun(`
    INSERT INTO audit_logs (timestamp, acting_user, action_type, affected_document_id, source_ip, details)
    VALUES (?, ?, ?, ?, ?, ?)
  `, [new Date().toISOString(), acting_user || 'SYSTEM', action_type, doc_id || null, ip || '127.0.0.1', details]);
}

// Middleware
app.use(cors());
app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(express.static(path.join(__dirname, 'public')));

// Ensure DB tables/seed data exist before handling any API request. Runs
// once per warm serverless instance (or once at startup for local dev,
// where it's also awaited directly before app.listen — see bottom of file).
let dbReadyPromise = null;
function ensureDbReady() {
  if (!dbReadyPromise) {
    dbReadyPromise = initializeDatabase().catch((err) => {
      dbReadyPromise = null; // allow retry on next request if init failed
      throw err;
    });
  }
  return dbReadyPromise;
}
app.use(async (req, res, next) => {
  try {
    await ensureDbReady();
    next();
  } catch (err) {
    console.error('[FATAL] Database not ready:', err.message);
    res.status(500).json({ error: 'Database not available: ' + err.message });
  }
});

// Real Per-Browser Session Store & RBAC Middleware
// ---------------------------------------------------------------------------
// NOTE (bugfix): the original implementation kept a single global
// `currentSession` variable shared by EVERY connected browser. That meant
// only one person could ever be "logged in" at a time system-wide — if a
// Reviewer logged in (or used the role switcher) after a Staff member,
// the Staff member's session was silently overwritten/invalidated, which is
// why documents uploaded by Staff often appeared to never reach a Reviewer.
// This has been replaced with a real per-browser session store keyed by a
// random session id stored in an HttpOnly cookie.
const SESSION_COOKIE = 'edmrs_sid';
const SESSION_TTL_MS = 20 * 60 * 1000; // 20 minutes (FR-6.8)

function parseCookies(req) {
  const header = req.headers.cookie;
  const out = {};
  if (!header) return out;
  header.split(';').forEach(pair => {
    const idx = pair.indexOf('=');
    if (idx === -1) return;
    const key = pair.slice(0, idx).trim();
    const val = pair.slice(idx + 1).trim();
    if (key) out[key] = decodeURIComponent(val);
  });
  return out;
}

async function createSession(res, user) {
  const sessionId = crypto.randomUUID();
  const session = {
    id: user.id,
    username: user.username,
    email: user.email,
    role: user.role,
    department: user.department,
    auditor_departments: user.auditor_departments
  };
  const expiresAt = new Date(Date.now() + SESSION_TTL_MS);
  await dbRun(
    `INSERT INTO sessions (session_id, user_id, username, email, role, department, auditor_departments, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [sessionId, session.id, session.username, session.email, session.role, session.department,
      session.auditor_departments ? JSON.stringify(session.auditor_departments) : null, expiresAt]
  );
  res.setHeader('Set-Cookie', `${SESSION_COOKIE}=${sessionId}; HttpOnly; Path=/; SameSite=Lax; Secure; Max-Age=${SESSION_TTL_MS / 1000}`);
  return session;
}

async function destroySession(res, sessionId) {
  if (sessionId) {
    const row = await dbGet('SELECT username FROM sessions WHERE session_id = ?', [sessionId]);
    if (row) {
      logAudit(row.username, 'LOGOUT', null, '127.0.0.1', 'Logged out successfully');
      await dbRun('DELETE FROM sessions WHERE session_id = ?', [sessionId]);
    }
  }
  res.setHeader('Set-Cookie', `${SESSION_COOKIE}=; HttpOnly; Path=/; SameSite=Lax; Secure; Max-Age=0`);
}

async function getSession(sessionId) {
  if (!sessionId) return null;
  const row = await dbGet('SELECT * FROM sessions WHERE session_id = ?', [sessionId]);
  if (!row) return null;
  if (new Date(row.expires_at).getTime() < Date.now()) {
    logAudit(row.username, 'SESSION_TIMEOUT', null, '127.0.0.1', 'User session terminated automatically due to 20 minutes of inactivity');
    await dbRun('DELETE FROM sessions WHERE session_id = ?', [sessionId]);
    return null;
  }
  return {
    id: row.user_id,
    username: row.username,
    email: row.email,
    role: row.role,
    department: row.department,
    auditor_departments: row.auditor_departments ? JSON.parse(row.auditor_departments) : null
  };
}

async function touchSession(sessionId) {
  const expiresAt = new Date(Date.now() + SESSION_TTL_MS);
  await dbRun('UPDATE sessions SET expires_at = ? WHERE session_id = ?', [expiresAt, sessionId]);
}

app.use((req, res, next) => {
  const cookies = parseCookies(req);
  req.sessionId = cookies[SESSION_COOKIE] || null;
  next();
});

// Middleware to require auth
async function requireAuth(req, res, next) {
  const session = await getSession(req.sessionId);
  if (!session) {
    return res.status(401).json({ error: 'Authentication required. Please log in.' });
  }
  await touchSession(req.sessionId);

  // Check account lockout or status
  const user = await dbGet('SELECT status FROM users WHERE id = ?', [session.id]);
  if (!user || user.status === 'Suspended') {
    await destroySession(res, req.sessionId);
    return res.status(403).json({ error: 'Your account is suspended. Contact Administrator.' });
  }

  // Scoped auditor check
  if (session.role === 'Auditor') {
    const dbAuditor = await dbGet('SELECT auditor_start, auditor_end FROM users WHERE id = ?', [session.id]);
    if (dbAuditor.auditor_start && dbAuditor.auditor_end) {
      const now = new Date().toISOString().split('T')[0];
      if (now < dbAuditor.auditor_start || now > dbAuditor.auditor_end) {
        logAudit(session.username, 'ACCESS_DENIED_EXPIRED_AUDITOR', null, req.ip, 'Auditor time-window expired or not yet active');
        await destroySession(res, req.sessionId);
        return res.status(403).json({ error: 'Auditor access window has expired or is not active yet.' });
      }
    }
  }

  req.user = session;
  next();
}

// Middleware to restrict roles
function requireRoles(...allowedRoles) {
  return (req, res, next) => {
    if (!req.user) return res.status(401).json({ error: 'Unauthorized' });
    if (!allowedRoles.includes(req.user.role)) {
      logAudit(req.user.username, 'ACCESS_DENIED_RBAC', null, req.ip, `Blocked access to ${req.originalUrl}. Role ${req.user.role} lacks permission.`);
      return res.status(403).json({ error: `Forbidden: Role ${req.user.role} is not permitted to perform this action.` });
    }
    next();
  };
}

// File storage config with multer (in-memory parsing to inspect magic bytes first)
const upload = multer({
  storage: multer.memoryStorage()
});

// --- API ROUTES ---

// AUTH & MFA ROUTES

// Self-service account registration. New accounts start with status
// 'Suspended' (pending approval) — an Administrator must switch them to
// 'Active' from the Security & Access page before they can log in. This
// stops anyone from self-signing-up as Administrator and getting instant
// access to the whole system.
app.post('/api/auth/signup', async (req, res) => {
  const { username, email, password, confirmPassword, department, role } = req.body;
  const ip = req.ip;

  if (!username || !email || !password || !department || !role) {
    return res.status(400).json({ error: 'All fields are required.' });
  }
  if (password !== confirmPassword) {
    return res.status(400).json({ error: 'Passwords do not match.' });
  }
  if (password.length < 6) {
    return res.status(400).json({ error: 'Password must be at least 6 characters.' });
  }
  if (!['Staff', 'Reviewer', 'Administrator'].includes(role)) {
    return res.status(400).json({ error: 'Invalid role selected.' });
  }

  const existingUsername = await dbGet('SELECT id FROM users WHERE username = ?', [username]);
  if (existingUsername) {
    return res.status(400).json({ error: 'That username is already taken.' });
  }
  const existingEmail = await dbGet('SELECT id FROM users WHERE email = ?', [email]);
  if (existingEmail) {
    return res.status(400).json({ error: 'That email is already registered.' });
  }

  const hash = crypto.createHash('sha256').update(password).digest('hex');

  await dbRun(`
    INSERT INTO users (username, email, password_hash, role, department, status, mfa_enabled, mfa_secret)
    VALUES (?, ?, ?, ?, ?, 'Suspended', 0, NULL)
  `, [username, email, hash, role, department]);

  logAudit(username, 'USER_SIGNUP', null, ip, `New self-service signup — role requested: ${role}, department: ${department}. Awaiting admin activation.`);

  res.json({
    success: true,
    message: 'Account created successfully. An administrator must activate your account before you can log in.'
  });
});

app.post('/api/auth/login', async (req, res) => {
  const { username, password } = req.body;
  const ip = req.ip;

  const user = await dbGet('SELECT * FROM users WHERE username = ? OR email = ?', [username, username]);
  if (!user) {
    return res.status(401).json({ error: 'Invalid username or password' });
  }

  // Check lockout
  if (user.lockout_until) {
    const lockoutTime = new Date(user.lockout_until);
    if (new Date() < lockoutTime) {
      logAudit(username, 'LOGIN_LOCKED', null, ip, `Failed login attempt on locked account`);
      return res.status(403).json({ error: `Account is locked due to multiple failed login attempts. Try again after ${lockoutTime.toLocaleTimeString()}` });
    } else {
      // Lockout expired, reset attempts
      await dbRun('UPDATE users SET failed_attempts = 0, lockout_until = NULL WHERE id = ?', [user.id]);
    }
  }

  if (user.status === 'Suspended') {
    logAudit(username, 'LOGIN_SUSPENDED', null, ip, `Attempted login to suspended account`);
    return res.status(403).json({ error: 'This account has been suspended. Please contact your administrator.' });
  }

  const hash = crypto.createHash('sha256').update(password).digest('hex');
  if (user.password_hash !== hash) {
    const attempts = user.failed_attempts + 1;
    let lockout_until = null;
    let msg = 'Invalid username or password';

    if (attempts >= 5) {
      const lockoutDate = new Date();
      lockoutDate.setMinutes(lockoutDate.getMinutes() + 15); // Lockout for 15 minutes (FR-6.3)
      lockout_until = lockoutDate.toISOString();
      msg = 'Account locked for 15 minutes due to 5 consecutive failed login attempts.';
      await dbRun('UPDATE users SET failed_attempts = ?, lockout_until = ? WHERE id = ?', [attempts, lockout_until, user.id]);
      logAudit(username, 'LOCKOUT_TRIGGERED', null, ip, 'Account locked due to 5 failed login attempts');
    } else {
      await dbRun('UPDATE users SET failed_attempts = ? WHERE id = ?', [attempts, user.id]);
      logAudit(username, 'LOGIN_FAILURE', null, ip, `Failed login attempt (${attempts}/5)`);
    }
    return res.status(401).json({ error: msg });
  }

  // MFA check for Admin (FR-6.2)
  if (user.role === 'Administrator' && user.mfa_enabled) {
    return res.json({ mfaRequired: true, userId: user.id });
  }

  // Successful Login
  await dbRun('UPDATE users SET failed_attempts = 0, lockout_until = NULL WHERE id = ?', [user.id]);
  const session = await createSession(res, user);
  logAudit(user.username, 'LOGIN_SUCCESS', null, ip, `Logged in successfully with role: ${user.role}`);
  res.json({ user: session });
});

app.post('/api/auth/verify-mfa', async (req, res) => {
  const { userId, code } = req.body;
  const ip = req.ip;

  const user = await dbGet('SELECT * FROM users WHERE id = ?', [userId]);
  if (!user) return res.status(404).json({ error: 'User not found' });

  // Verification simulation: accept standard code '123456' for testing
  if (code !== '123456') {
    logAudit(user.username, 'MFA_FAILURE', null, ip, 'Failed MFA verification code');
    return res.status(401).json({ error: 'Invalid MFA verification code' });
  }

  await dbRun('UPDATE users SET failed_attempts = 0, lockout_until = NULL WHERE id = ?', [user.id]);
  const session = await createSession(res, user);
  logAudit(user.username, 'LOGIN_SUCCESS_MFA', null, ip, 'Admin authenticated via MFA');
  res.json({ user: session });
});

app.post('/api/auth/logout', async (req, res) => {
  await destroySession(res, req.sessionId);
  res.json({ success: true });
});

app.get('/api/auth/me', async (req, res) => {
  const session = await getSession(req.sessionId);
  if (!session) return res.json({ user: null });
  res.json({ user: session });
});

// DEV SHORTCUT: Instant role swap for evaluation
// (Only replaces THIS browser's own session — it no longer clobbers every
// other logged-in user on the server, which was the root cause of Staff
// uploads seeming to vanish before a Reviewer ever saw them.)
app.post('/api/auth/switch-role', async (req, res) => {
  const { role } = req.body;
  const user = await dbGet('SELECT * FROM users WHERE role = ? LIMIT 1', [role]);
  if (!user) return res.status(404).json({ error: 'No seeded user found for that role' });

  if (req.sessionId) await destroySession(res, req.sessionId);
  const session = await createSession(res, user);
  logAudit(user.username, 'DEVELOPER_ROLE_SWITCH', null, req.ip, `Session switched to user ${user.username} with role ${role}`);
  res.json({ user: session });
});

// SYSTEM CONFIG & CONFIG MANAGEMENT

app.get('/api/config', async (req, res) => {
  const categories = (await dbGet("SELECT value FROM system_config WHERE `key` = 'categories'")).value.split(',');
  const departments = (await dbGet("SELECT value FROM system_config WHERE `key` = 'departments'")).value.split(',');
  const maxSize = parseInt((await dbGet("SELECT value FROM system_config WHERE `key` = 'max_upload_size'")).value);
  const retention = parseInt((await dbGet("SELECT value FROM system_config WHERE `key` = 'retention_period'")).value);
  res.json({ categories, departments, maxSize, retention });
});

app.post('/api/admin/config', requireAuth, requireRoles('Administrator'), async (req, res) => {
  const { categories, departments, maxSize, retention } = req.body;

  if (categories) await dbRun("UPDATE system_config SET value = ? WHERE `key` = 'categories'", [categories.join(',')]);
  if (departments) await dbRun("UPDATE system_config SET value = ? WHERE `key` = 'departments'", [departments.join(',')]);
  if (maxSize) await dbRun("UPDATE system_config SET value = ? WHERE `key` = 'max_upload_size'", [maxSize.toString()]);
  if (retention) await dbRun("UPDATE system_config SET value = ? WHERE `key` = 'retention_period'", [retention.toString()]);

  logAudit(req.user.username, 'UPDATE_SYSTEM_CONFIG', null, req.ip, 'System configuration updated by administrator');
  res.json({ success: true });
});

// USER MANAGEMENT (ADMIN ONLY)

app.get('/api/admin/users', requireAuth, requireRoles('Administrator'), async (req, res) => {
  const users = await dbAll('SELECT id, username, email, role, department, status, auditor_start, auditor_end, auditor_departments FROM users');
  res.json(users);
});

// Admin-triggered password reset — lets an Administrator set a new password
// for any user directly, without needing direct database access.
app.post('/api/admin/users/:id/reset-password', requireAuth, requireRoles('Administrator'), async (req, res) => {
  const userId = req.params.id;
  const { newPassword } = req.body;

  if (!newPassword || newPassword.length < 6) {
    return res.status(400).json({ error: 'New password must be at least 6 characters.' });
  }

  const targetUser = await dbGet('SELECT username FROM users WHERE id = ?', [userId]);
  if (!targetUser) {
    return res.status(404).json({ error: 'User not found.' });
  }

  const hash = crypto.createHash('sha256').update(newPassword).digest('hex');
  await dbRun('UPDATE users SET password_hash = ?, failed_attempts = 0, lockout_until = NULL WHERE id = ?', [hash, userId]);

  logAudit(req.user.username, 'ADMIN_RESET_PASSWORD', null, req.ip, `Administrator reset the password for user ${targetUser.username}`);
  res.json({ success: true, message: `Password reset for ${targetUser.username}.` });
});

app.post('/api/admin/users/:id', requireAuth, requireRoles('Administrator'), async (req, res) => {
  const userId = req.params.id;
  const { role, department, status, auditor_start, auditor_end, auditor_departments } = req.body;

  await dbRun(`
    UPDATE users
    SET role = ?, department = ?, status = ?, auditor_start = ?, auditor_end = ?, auditor_departments = ?
    WHERE id = ?
  `, [role, department, status, auditor_start || null, auditor_end || null, auditor_departments || null, userId]);

  const updatedUser = await dbGet('SELECT username FROM users WHERE id = ?', [userId]);
  logAudit(req.user.username, 'UPDATE_USER_PERMISSIONS', null, req.ip, `Modified permissions/role/status of user ${updatedUser.username}`);
  res.json({ success: true });
});

// CAPTURE & UPLOAD (MULTIPLE FILE HANDLING)

// Malware & Magic Bytes verification functions
function detectMalware(buffer, filename) {
  // Simulator: flag as malware if filename contains 'eicar' or buffer matches eicar test string
  const fileStr = buffer.toString('utf8');
  const hasEicarName = filename.toLowerCase().includes('eicar');
  const hasEicarContent = fileStr.includes('X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*');
  return hasEicarName || hasEicarContent;
}

function getMimeTypeBySignature(buffer) {
  if (buffer.length < 4) return null;

  // Inspect first 4-8 bytes
  const hex = buffer.subarray(0, 8).toString('hex').toUpperCase();

  if (hex.startsWith('25504446')) return 'application/pdf'; // %PDF
  if (hex.startsWith('FFD8FF')) return 'image/jpeg'; // JPEG
  if (hex.startsWith('89504E470D0A1A0A')) return 'image/png'; // PNG
  if (hex.startsWith('49492A00') || hex.startsWith('4D4D002A')) return 'image/tiff'; // TIFF

  return null;
}

app.post('/api/documents/upload', requireAuth, requireRoles('Staff', 'Reviewer', 'Administrator'), upload.single('file'), async (req, res) => {
  const ip = req.ip;
  const uploader = req.user.username;

  if (!req.file) {
    return res.status(400).json({ error: 'No file uploaded.' });
  }

  const { title, category, owner, department, effectiveDate, expiryDate, tags } = req.body;

  // Validate required metadata
  if (!title || !category || !owner || !department) {
    return res.status(400).json({ error: 'Missing required metadata fields (Title, Category, Owner, Department).' });
  }

  // Retrieve current config limit
  const maxLimit = parseInt((await dbGet("SELECT value FROM system_config WHERE `key` = 'max_upload_size'")).value);
  if (req.file.size > maxLimit) {
    return res.status(400).json({ error: `File exceeds maximum allowed size of ${(maxLimit / (1024 * 1024)).toFixed(1)} MB.` });
  }

  const buffer = req.file.buffer;

  // Server-side magic bytes / signature check (FR-2.5)
  const fileMime = getMimeTypeBySignature(buffer);
  if (!fileMime) {
    return res.status(400).json({ error: 'Invalid file signature. Only PDF, JPG, PNG, and TIFF formats are accepted.' });
  }

  // Malware Scanner Simulation (FR-2.6)
  if (detectMalware(buffer, req.file.originalname)) {
    const qStorageKey = crypto.randomUUID() + '_quarantine_' + req.file.originalname;
    await storagePut('quarantine', qStorageKey, buffer);
    logAudit(uploader, 'MALWARE_DETECTED', null, ip, `File ${req.file.originalname} failed malware scan. Moved to quarantine.`);
    return res.status(400).json({ error: 'Security alert: File failed malware scan and has been quarantined.' });
  }

  // Encrypt file bytes (AES-256)
  const encryptedBuf = await encryptFile(buffer);
  const checksum = crypto.createHash('sha256').update(buffer).digest('hex');
  const rawKey = crypto.randomUUID() + path.extname(req.file.originalname);

  // Write file to storage (Vercel Blob in production, local disk in dev)
  const storageKey = await storagePut('uploads', rawKey, encryptedBuf);

  // Generate Reference Number
  const docRef = 'DOC-' + crypto.randomBytes(3).toString('hex').toUpperCase();

  // Create document in database
  // Initial status is 'Pending Review' for Staff, Reviewers/Admins can upload directly as 'Approved'
  const initialStatus = req.user.role === 'Staff' ? 'Pending Review' : 'Approved';

  await dbRun(`
    INSERT INTO documents (ref_number, title, category, owner, department, upload_date, effective_date, expiry_date, tags, uploaded_by, status, parent_document_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)
  `, [docRef, title, category, owner, department, new Date().toISOString(), effectiveDate || null, expiryDate || null, tags || '', uploader, initialStatus]);

  const docId = (await dbGet('SELECT id FROM documents WHERE ref_number = ?', [docRef])).id;

  // Insert first version record
  await dbRun(`
    INSERT INTO document_versions (document_id, version_number, storage_key, original_filename, file_size, mime_type, checksum, uploaded_by, upload_date, status)
    VALUES (?, 1, ?, ?, ?, ?, ?, ?, ?, 'Current')
  `, [docId, storageKey, req.file.originalname, buffer.length, fileMime, checksum, uploader, new Date().toISOString()]);

  logAudit(uploader, 'UPLOAD_DOCUMENT', docId, ip, `Uploaded document ${title} (Ref: ${docRef}, version 1)`);
  res.json({ success: true, refNumber: docRef, docId });
});

// Document template definitions — rich metadata embedded in simulated scan content
const SCAN_TEMPLATES = {
  contract: {
    title: 'Employment Contract - John Doe',
    category: 'Contract',
    owner: 'John Doe',
    department: 'HR',
    tags: 'employment,contract,hr',
    effectiveDate: '2026-05-10',
    expiryDate:   '2029-05-10',
    body: [
      'EMPLOYMENT AGREEMENT',
      'Title: Employment Contract - John Doe',
      'Document Type: Contract',
      'Owner: John Doe',
      'Department: HR',
      'Tags: employment, contract, hr',
      'Effective Date: 2026-05-10',
      'Expiry Date: 2029-05-10',
      '',
      'This agreement is entered into between Acme Corp (Employer) and John Doe (Employee).',
      'The Employee agrees to the terms laid out in this employment contract.',
    ].join('\n')
  },
  license: {
    title: "Driver's License - Jane Smith",
    category: 'ID Copy',
    owner: 'Jane Smith',
    department: 'Legal',
    tags: 'id,license,legal',
    effectiveDate: '2025-03-12',
    expiryDate:   '2035-03-12',
    body: [
      "DRIVER'S LICENSE COPY",
      "Title: Driver's License - Jane Smith",
      'Document Type: ID Copy',
      'Owner: Jane Smith',
      'Department: Legal',
      'Tags: id, license, legal',
      'Issue Date: 2025-03-12',
      'Expiration Date: 2035-03-12',
      '',
      'This is a certified copy of a government-issued identification document.',
    ].join('\n')
  },
  certificate: {
    title: 'Professional Certificate - Alice Brown',
    category: 'Certificate',
    owner: 'Alice Brown',
    department: 'HR',
    tags: 'certificate,training,hr',
    effectiveDate: '2026-01-20',
    expiryDate:   '2028-01-20',
    body: [
      'PROFESSIONAL TRAINING CERTIFICATE',
      'Title: Professional Certificate - Alice Brown',
      'Document Type: Certificate',
      'Owner: Alice Brown',
      'Department: HR',
      'Tags: certificate, training, hr',
      'Effective Date: 2026-01-20',
      'Expiry Date: 2028-01-20',
      '',
      'This certificate is awarded upon successful completion of the training programme.',
    ].join('\n')
  },
  form: {
    title: 'Registrar Enrollment Form',
    category: 'Form',
    owner: 'Bob Wilson',
    department: 'Registrar',
    tags: 'form,registrar,enrollment',
    effectiveDate: '2026-07-01',
    expiryDate:   '2027-07-01',
    body: [
      'ENROLLMENT FORM',
      'Title: Registrar Enrollment Form',
      'Document Type: Form',
      'Owner: Bob Wilson',
      'Department: Registrar',
      'Tags: form, registrar, enrollment',
      'Release Date: 2026-07-01',
      'Expiry Date: 2027-07-01',
      '',
      'Please fill in all required fields and submit to the registrar office.',
    ].join('\n')
  },
  nodates: {
    title: '',
    category: 'Correspondence',
    owner: '',
    department: '',
    tags: '',
    effectiveDate: null,
    expiryDate:   null,
    body: [
      'INTERNAL CORRESPONDENCE',
      'Document Type: Correspondence',
      '',
      'Generic internal department document. No dates or owner specified.',
    ].join('\n')
  }
};

// SIMULATE SCANNER INGESTION (FR-2.4)
app.post('/api/scanner/simulate', requireAuth, async (req, res) => {
  const { fileType, template } = req.body;
  const tmpl = SCAN_TEMPLATES[template] || SCAN_TEMPLATES.nodates;

  let filename = '';
  let magicHeader = null;

  if (fileType === 'pdf') {
    filename = 'scan_' + Date.now() + '.pdf';
  } else if (fileType === 'png') {
    magicHeader = Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]);
    filename = 'scan_' + Date.now() + '.png';
  } else if (fileType === 'tiff') {
    magicHeader = Buffer.from([0x49, 0x49, 0x2A, 0x00]);
    filename = 'scan_' + Date.now() + '.tiff';
  } else {
    magicHeader = Buffer.from([0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10, 0x4A, 0x46, 0x49, 0x46]);
    filename = 'scan_' + Date.now() + '.jpg';
  }

  let finalBuf;
  if (magicHeader) {
    const txtBuf = Buffer.from(tmpl.body);
    finalBuf = Buffer.concat([magicHeader, txtBuf]);
  } else {
    finalBuf = Buffer.from('%PDF-1.5\n% Simulated Scanned Page\n' + tmpl.body);
  }

  const todayStr = new Date().toISOString().split('T')[0];

  res.json({
    filename,
    size: finalBuf.length,
    base64: finalBuf.toString('base64'),
    mimeType: getMimeTypeBySignature(finalBuf) || 'application/octet-stream'
  });
});

// MULTIPAGE PDF COMBINE TOOL (FR-2.7)
app.post('/api/documents/combine', requireAuth, async (req, res) => {
  const { files } = req.body;

  if (!files || files.length === 0) {
    return res.status(400).json({ error: 'No files provided to combine.' });
  }

  let mergedText = '%PDF-1.5\n%Compiled Scanned Pages\n';
  files.forEach((f, idx) => {
    mergedText += `\n--- PAGE ${idx + 1} (Orig: ${f.filename}) ---\n`;
    const buf = Buffer.from(f.base64, 'base64');
    mergedText += buf.toString('utf8');
    mergedText += `\n[Bytes: ${buf.length}]`;
  });
  mergedText += '\n%%EOF';

  const mergedBuf = Buffer.from(mergedText);
  res.json({
    filename: 'combined_scan_' + Date.now() + '.pdf',
    size: mergedBuf.length,
    base64: mergedBuf.toString('base64'),
    mimeType: 'application/pdf'
  });
});

// REAL METADATA EXTRACTOR  (FR-3.x, FR-7.4)
// Supports: text-PDF (pdf-parse), images/scans (Tesseract OCR), plain text
// Effective Date  → falls back to today if not found
// Expiry Date     → LEFT BLANK if not found in the document (no fallback)
// ─────────────────────────────────────────────────────────────────────────────

/** Extract raw text from a file buffer based on its mime type */
async function extractTextFromBuffer(buffer, mimetype) {
  const mime = (mimetype || '').toLowerCase();

  // Convert buffer to text to check for simulated scan templates
  const rawTextStr = buffer.toString('utf8');
  const isSimulated = rawTextStr.includes('EMPLOYMENT AGREEMENT') ||
                      rawTextStr.includes("DRIVER'S LICENSE") ||
                      rawTextStr.includes('TRAINING CERTIFICATE') ||
                      rawTextStr.includes('ENROLLMENT FORM') ||
                      rawTextStr.includes('INTERNAL CORRESPONDENCE') ||
                      rawTextStr.includes('Simulated Scanned Page');

  if (isSimulated) {
    console.log('[extract] Simulated scanner document detected. Bypassing real OCR/PDF parser.');
    // Return clean ASCII lines directly from the simulated buffer
    return rawTextStr.replace(/[^\x09\x0A\x0D\x20-\x7E]/g, ' ');
  }

  // ── PDF: use pdf-parse (v2 class) to pull embedded text ───────────────────
  const isPdf = mime === 'application/pdf' ||
                mime === 'application/x-pdf' ||
                buffer.slice(0, 4).toString('ascii') === '%PDF';
  if (isPdf) {
    if (PDFParse) {
      try {
        console.log('[extract] Parsing PDF using PDFParse class...');
        const uint8 = new Uint8Array(buffer);
        const parser = new PDFParse(uint8);
        await parser.load();
        const res = await parser.getText();
        const text = res ? res.text : '';
        if (text && text.trim()) {
          console.log(`[extract] PDF parsed successfully — ${text.length} chars`);
          return text;
        }
      } catch (e) {
        console.warn('[extract] PDFParse class failed, trying fallback:', e.message);
      }
    }
    return rawTextStr.replace(/[^\x09\x0A\x0D\x20-\x7E]/g, ' ');
  }


  // ── Images: run Tesseract OCR (v7 createWorker API) ─────────────────────
  const isImage = mime.startsWith('image/') ||
                  [0x89, 0xFF, 0x49, 0x4D].includes(buffer[0]); // PNG, JPEG, TIFF magic
  if (isImage && createOcrWorker) {
    try {
      console.log('[extract] Preprocessing image for OCR...');
      const processedBuffer = await preprocessImageForOcr(buffer);
      console.log('[extract] Running OCR (shared worker)...');
      const worker = await getOcrWorker();
      const { data: { text } } = await worker.recognize(processedBuffer);
      console.log(`[extract] OCR complete — ${(text || '').length} chars`);
      return text || '';
    } catch (e) {
      console.warn('[extract] Tesseract OCR error:', e.message);
    }
  }

  // ── Fallback: treat as plain text ────────────────────────────────────────
  return rawTextStr.replace(/[^\x09\x0A\x0D\x20-\x7E]/g, ' ');
}

/** Parse all metadata fields from extracted document text */
function parseMetadata(rawText) {
  // Normalise whitespace for regex matching
  const text = rawText.replace(/[\r\n]+/g, '\n').replace(/[ \t]+/g, ' ');
  const flat = text.replace(/\n/g, ' ');  // single-line version for date patterns

  const todayStr = new Date().toISOString().split('T')[0];

  function firstMatch(src, patterns) {
    for (const p of patterns) {
      const m = src.match(p);
      if (m && m[1] && m[1].trim()) return m[1].trim();
    }
    return null;
  }

  // ── Title Extraction & Fallback ───────────────────────────────────────────
  let title = firstMatch(text, [
    /title\s*[:\-]\s*([^\n\.]{3,80})/i,
    /subject\s*[:\-]\s*([^\n\.]{3,80})/i,
    /document\s*(?:name|title)\s*[:\-]\s*([^\n\.]{3,80})/i
  ]);

  if (!title) {
    // If no explicit title keyword, fall back to the most "substantial"
    // line among the first several — the literal first line is often OCR
    // noise from a header/logo/stamp, so prefer a longer, word-rich line
    // over a short garbled fragment.
    const candidateLines = text.split('\n')
      .map(l => l.trim())
      .filter(l => l.length > 2 && !l.startsWith('%PDF') && /[A-Za-z0-9]/.test(l))
      .slice(0, 8); // only look near the top of the document

    if (candidateLines.length > 0) {
      const wordCount = (l) => (l.match(/[A-Za-z]{2,}/g) || []).length;
      const best = candidateLines.reduce((a, b) => (wordCount(b) > wordCount(a) ? b : a));
      title = best.replace(/[;:\-\*]+$/, '').trim().substring(0, 60);
    }
  }

  // ── Category / Type Extraction & Heuristic Heuristics ───────────────────────
  let category = firstMatch(text, [
    /document\s*type\s*[:\-]\s*([^\n\.]{3,40})/i,
    /category\s*[:\-]\s*([^\n\.]{3,40})/i,
    /type\s*[:\-]\s*([^\n\.]{3,40})/i
  ]);

  // If no explicit category label, scan the whole text for keywords
  if (!category) {
    const textLower = text.toLowerCase();
    if (textLower.includes('contract') || textLower.includes('agreement') || textLower.includes('nda')) {
      category = 'Contract';
    } else if (textLower.includes('license') || textLower.includes('passport') || textLower.includes('id card') || textLower.includes('admit card') || textLower.includes('visa') || textLower.includes('cnic')) {
      category = 'ID Copy';
    } else if (textLower.includes('certificate') || textLower.includes('degree') || textLower.includes('diploma') || textLower.includes('certified')) {
      category = 'Certificate';
    } else if (textLower.includes('form') || textLower.includes('enrollment') || textLower.includes('application') || textLower.includes('intake')) {
      category = 'Form';
    } else if (textLower.includes('letter') || textLower.includes('memo') || textLower.includes('email') || textLower.includes('correspondence')) {
      category = 'Correspondence';
    }
  } else {
    // Normalise explicit category match to our standard dropdown categories
    const catMap = [
      { re: /contract|agreement/i,              val: 'Contract' },
      { re: /id|license|passport|admit|card/i,  val: 'ID Copy' },
      { re: /form|enrollment|application/i,     val: 'Form' },
      { re: /certif/i,                          val: 'Certificate' },
      { re: /correspondence|letter|memo|email/i,val: 'Correspondence' }
    ];
    for (const c of catMap) { if (c.re.test(category)) { category = c.val; break; } }
  }

  // ── Owner Extraction & Fallback ───────────────────────────────────────────
  let owner = firstMatch(text, [
    /owner\s*[:\-]\s*([^\n\.]{2,60})/i,
    /issued\s+to\s*[:\-]?\s*([^\n\.]{2,60})/i,
    /employee\s*(?:name)?\s*[:\-]\s*([^\n\.]{2,60})/i,
    /client\s*[:\-]\s*([^\n\.]{2,60})/i,
    /student\s*(?:name)?\s*[:\-]\s*([^\n\.]{2,60})/i,
    /name\s*[:\-]\s*([^\n\.]{2,60})/i
  ]);

  // ── Department Extraction & Heuristics ────────────────────────────────────
  let department = firstMatch(text, [
    /department\s*[:\-]\s*([^\n\.]{2,40})/i,
    /dept\.?\s*[:\-]\s*([^\n\.]{2,40})/i,
    /division\s*[:\-]\s*([^\n\.]{2,40})/i
  ]);

  if (!department) {
    // Scan text for keywords to suggest the department
    const textLower = text.toLowerCase();
    if (textLower.includes('hr') || textLower.includes('human resource') || textLower.includes('employment') || textLower.includes('employee') || textLower.includes('recruit')) {
      department = 'HR';
    } else if (textLower.includes('legal') || textLower.includes('law') || textLower.includes('agreement') || textLower.includes('contract') || textLower.includes('court')) {
      department = 'Legal';
    } else if (textLower.includes('registrar') || textLower.includes('student') || textLower.includes('enroll') || textLower.includes('admit') || textLower.includes('admission') || textLower.includes('class')) {
      department = 'Registrar';
    } else if (textLower.includes('billing') || textLower.includes('invoice') || textLower.includes('payment') || textLower.includes('finance') || textLower.includes('fee') || textLower.includes('salary')) {
      department = 'Billing';
    }
  } else {
    // Normalise explicit department to our dropdown options
    const deptMap = [
      { re: /hr|human\s*resource/i, val: 'HR' },
      { re: /legal/i,               val: 'Legal' },
      { re: /registrar/i,           val: 'Registrar' },
      { re: /billing|finance/i,     val: 'Billing' }
    ];
    for (const d of deptMap) { if (d.re.test(department)) { department = d.val; break; } }
  }

  // ── Tags Extraction ───────────────────────────────────────────────────────
  const tags = firstMatch(text, [
    /tags?\s*[:\-]\s*([^\n\.]{2,120})/i,
    /keywords?\s*[:\-]\s*([^\n\.]{2,120})/i
  ]);


  // ── Date helpers — supports YYYY-MM-DD, DD/MM/YYYY, DD-MM-YYYY, Month DD YYYY ──

  function findDateNear(keyword) {
    const re = new RegExp(
      keyword + '\\s*[:\\-]?\\s*' +
      '(\\d{4}[\\-\\/]\\d{2}[\\-\\/]\\d{2}' +       // YYYY-MM-DD
      '|\\d{1,2}[\\-\\/]\\d{1,2}[\\-\\/]\\d{4}' +    // DD/MM/YYYY
      '|[A-Za-z]+\\s+\\d{1,2},?\\s+\\d{4}' +         // Month DD, YYYY
      '|\\d{1,2}\\s+[A-Za-z]+\\s+\\d{4})',            // DD Month YYYY
      'i'
    );
    const m = flat.match(re);
    return m ? normaliseDate(m[1]) : null;
  }



  function normaliseDate(raw) {
    if (!raw) return null;
    raw = raw.trim();

    // YYYY-MM-DD or YYYY/MM/DD
    let m = raw.match(/^(\d{4})[\-\/](\d{2})[\-\/](\d{2})$/);
    if (m) return `${m[1]}-${m[2].padStart(2,'0')}-${m[3].padStart(2,'0')}`;

    // DD/MM/YYYY or DD-MM-YYYY
    m = raw.match(/^(\d{1,2})[\-\/](\d{1,2})[\-\/](\d{4})$/);
    if (m) return `${m[3]}-${m[2].padStart(2,'0')}-${m[1].padStart(2,'0')}`;

    // Written date: try JS Date parse
    const d = new Date(raw);
    if (!isNaN(d.getTime())) return d.toISOString().split('T')[0];

    return null;
  }

  // ── Effective / Issue / Release Date ──────────────────────────────────────
  let effectiveDate =
    findDateNear('effective\\s*(?:date)?') ||
    findDateNear('issue\\s*(?:date)?')     ||
    findDateNear('release\\s*(?:date)?')   ||
    findDateNear('start\\s*(?:date)?')     ||
    findDateNear('date\\s*of\\s*issue')     ||
    findDateNear('date\\s*issued');

  // Fallback: use today ONLY if effective date not found in document
  if (!effectiveDate) effectiveDate = todayStr;

  // ── Expiry Date ───────────────────────────────────────────────────────────
  // RULE: Only set if explicitly mentioned in the document — NO fallback to today!
  const expiryDate =
    findDateNear('expir\\w*\\s*(?:date)?')               ||
    findDateNear('valid\\s*(?:until|through|to|upto)')  ||
    findDateNear('validity\\s*(?:date)?')               ||
    findDateNear('end\\s*date')                         ||
    findDateNear('renewal\\s*date')                     ||
    null;  // stays null — frontend leaves field empty if not in document


  return {
    title:         title      || '',
    category:      category   || '',
    owner:         owner      || '',
    department:    department || '',
    tags:          tags       || '',
    effectiveDate,
    expiryDate    // null means 'not found'
  };
}

// AUTO EXTRACT ALL METADATA FROM SCANNED/UPLOADED FILE
app.post('/api/documents/extract-metadata', requireAuth, upload.single('file'), async (req, res) => {
  if (!req.file) {
    return res.status(400).json({ error: 'No file provided for metadata extraction.' });
  }

  try {
    const rawText = await extractTextFromBuffer(req.file.buffer, req.file.mimetype);
    const metadata = parseMetadata(rawText);

    // Include a short snippet of extracted text for debugging (max 500 chars)
    metadata.extractedTextSnippet = rawText.slice(0, 500).replace(/\s+/g, ' ');

    res.json(metadata);
  } catch (err) {
    console.error('Metadata extraction error:', err);
    res.status(500).json({ error: 'Failed to extract metadata: ' + err.message });
  }
});

// SEARCH & RETRIEVAL (FR-5.1 - FR-5.3, FR-5.7)

app.get('/api/documents/search', requireAuth, async (req, res) => {
  const user = req.user;
  const { query, category, department, tags, uploadStart, uploadEnd, effStart, effEnd, sortBy, sortOrder, status } = req.query;

  // Enforce department access scope (FR-5.3)
  // Administrators & Reviewers can view all departments.
  // Staff can now BROWSE documents from every department (so they can find
  // and request access to ones outside their own) — actual viewing of a
  // cross-department document is still gated separately via hasAccess /
  // the access_requests approval flow below.
  // Auditors remain restricted to their explicitly scoped departments list.
  let allowedDepts = [];
  if (user.role === 'Auditor') {
    const auditorDepts = user.auditor_departments ? user.auditor_departments.split(',') : [];
    allowedDepts = auditorDepts;
  }

  let sql = `
    SELECT d.*, u.username as uploader_name,
    (SELECT COUNT(*) FROM document_versions v WHERE v.document_id = d.id) as version_count
    FROM documents d
    LEFT JOIN users u ON d.uploaded_by = u.username
    WHERE 1=1
  `;
  const params = [];

  // Filter department scopes
  if (allowedDepts.length > 0) {
    sql += ` AND d.department IN (${allowedDepts.map(() => '?').join(',')})`;
    allowedDepts.forEach(d => params.push(d));
  }

  // Role visibility of Archived/Pending documents (FR-7.4)
  // Staff can only see their own pending uploads, and cannot see Archived (deleted) documents.
  // Reviewers & Admins can see Archived and Pending Review documents in their department.
  // Auditors can see what is in their scope, excluding Pending Review or Archived, unless allowed. Let's make Archived visible only to Reviewer/Admin.
  if (user.role === 'Staff') {
    sql += ` AND (d.status != 'Archived') AND (d.status != 'Pending Review' OR d.uploaded_by = ?)`;
    params.push(user.username);
  } else if (user.role === 'Auditor') {
    sql += ` AND d.status NOT IN ('Archived', 'Pending Review')`;
  } else {
    // Reviewer & Admin: can see all statuses (Pending, Approved, Superseded, Archived)
  }

  // Text search box matching Title, Owner, and Tags simultaneously (FR-5.2, FR-5.7)
  if (query) {
    sql += ` AND (d.title LIKE ? OR d.owner LIKE ? OR d.tags LIKE ?)`;
    const textPattern = `%${query}%`;
    params.push(textPattern, textPattern, textPattern);
  }

  // Dropdown / specific filters
  if (category) {
    sql += ` AND d.category = ?`;
    params.push(category);
  }
  if (department && user.role !== 'Auditor') { // Auditors are locked to their scoped departments
    sql += ` AND d.department = ?`;
    params.push(department);
  }
  if (tags) {
    sql += ` AND d.tags LIKE ?`;
    params.push(`%${tags}%`);
  }
  if (status) {
    sql += ` AND d.status = ?`;
    params.push(status);
  }
  if (uploadStart) {
    sql += ` AND d.upload_date >= ?`;
    params.push(uploadStart);
  }
  if (uploadEnd) {
    sql += ` AND d.upload_date <= ?`;
    params.push(uploadEnd);
  }
  if (effStart) {
    sql += ` AND d.effective_date >= ?`;
    params.push(effStart);
  }
  if (effEnd) {
    sql += ` AND d.effective_date <= ?`;
    params.push(effEnd);
  }

  // Sorting: Upload Date, Effective Date, Title (FR-5.6)
  const allowedSortFields = ['upload_date', 'effective_date', 'title'];
  const sortField = allowedSortFields.includes(sortBy) ? sortBy : 'upload_date';
  const sortDirection = sortOrder === 'ASC' ? 'ASC' : 'DESC';

  sql += ` ORDER BY d.${sortField} ${sortDirection}`;

  const docs = await dbAll(sql, params);

  // For Staff, mark which documents they can actually open: their own
  // department, or a document they've been granted access to via an
  // approved cross-department access request.
  if (user.role === 'Staff') {
    const approvedRows = await dbAll(
      `SELECT document_id FROM access_requests WHERE requested_by = ? AND status = 'Approved'`,
      [user.username]
    );
    const approvedIds = new Set(approvedRows.map(r => r.document_id));
    docs.forEach(d => {
      d.hasAccess = (d.department === user.department) || approvedIds.has(d.id);
    });
  } else {
    docs.forEach(d => { d.hasAccess = true; });
  }

  res.json(docs);
});

// GET DOC VERSION HISTORY (FR-7.2)
// Reusable access check for a Staff/Auditor/Reviewer/Administrator user
// against a given document — used anywhere we serve document content or
// metadata that shouldn't leak across departments without permission.
async function userCanAccessDocument(user, doc) {
  if (['Administrator', 'Reviewer'].includes(user.role)) return true;

  if (user.role === 'Auditor') {
    const auditorDepts = user.auditor_departments ? user.auditor_departments.split(',') : [];
    return auditorDepts.includes(doc.department);
  }

  // Staff: own department is always allowed...
  if (doc.department === user.department) return true;

  // ...otherwise only if they have an approved cross-department access request.
  const approved = await dbGet(
    `SELECT id FROM access_requests WHERE document_id = ? AND requested_by = ? AND status = 'Approved'`,
    [doc.id, user.username]
  );
  return !!approved;
}

// ── Cross-department access requests ────────────────────────────────────

// Staff requests access to a document outside their own department.
app.post('/api/documents/:id/request-access', requireAuth, requireRoles('Staff'), async (req, res) => {
  const docId = req.params.id;
  const { reason } = req.body;

  if (!reason || !reason.trim()) {
    return res.status(400).json({ error: 'A reason is required to request access to a document outside your department.' });
  }

  const doc = await dbGet('SELECT id, department, title FROM documents WHERE id = ?', [docId]);
  if (!doc) return res.status(404).json({ error: 'Document not found.' });

  if (doc.department === req.user.department) {
    return res.status(400).json({ error: 'This document is already in your department — no request needed.' });
  }

  const existing = await dbGet(
    `SELECT id, status FROM access_requests WHERE document_id = ? AND requested_by = ? ORDER BY id DESC LIMIT 1`,
    [docId, req.user.username]
  );
  if (existing && existing.status === 'Pending') {
    return res.status(400).json({ error: 'You already have a pending request for this document.' });
  }
  if (existing && existing.status === 'Approved') {
    return res.status(400).json({ error: 'You already have access to this document.' });
  }

  await dbRun(
    `INSERT INTO access_requests (document_id, requested_by, department, status, reason, request_date) VALUES (?, ?, ?, 'Pending', ?, ?)`,
    [docId, req.user.username, doc.department, reason.trim(), new Date().toISOString()]
  );

  logAudit(req.user.username, 'ACCESS_REQUEST_CREATED', docId, req.ip, `Requested access to "${doc.title}" (Dept: ${doc.department})`);
  res.json({ success: true, message: 'Access request sent. A reviewer or administrator will review it shortly.' });
});

// Reviewer/Administrator: list access requests (defaults to Pending only).
app.get('/api/access-requests', requireAuth, requireRoles('Reviewer', 'Administrator'), async (req, res) => {
  const statusFilter = req.query.status || 'Pending';
  let sql = `
    SELECT ar.*, d.title as document_title, d.ref_number, d.category
    FROM access_requests ar
    LEFT JOIN documents d ON ar.document_id = d.id
    WHERE 1=1
  `;
  const params = [];
  if (statusFilter !== 'All') {
    sql += ' AND ar.status = ?';
    params.push(statusFilter);
  }
  sql += ' ORDER BY ar.id DESC';
  const requests = await dbAll(sql, params);
  res.json(requests);
});

app.post('/api/access-requests/:id/approve', requireAuth, requireRoles('Reviewer', 'Administrator'), async (req, res) => {
  const reqId = req.params.id;
  const request = await dbGet('SELECT * FROM access_requests WHERE id = ?', [reqId]);
  if (!request) return res.status(404).json({ error: 'Request not found.' });

  await dbRun(
    `UPDATE access_requests SET status = 'Approved', reviewed_by = ?, review_date = ? WHERE id = ?`,
    [req.user.username, new Date().toISOString(), reqId]
  );

  logAudit(req.user.username, 'ACCESS_REQUEST_APPROVED', request.document_id, req.ip, `Approved access for ${request.requested_by} to document #${request.document_id}`);
  res.json({ success: true });
});

app.post('/api/access-requests/:id/reject', requireAuth, requireRoles('Reviewer', 'Administrator'), async (req, res) => {
  const reqId = req.params.id;
  const request = await dbGet('SELECT * FROM access_requests WHERE id = ?', [reqId]);
  if (!request) return res.status(404).json({ error: 'Request not found.' });

  await dbRun(
    `UPDATE access_requests SET status = 'Rejected', reviewed_by = ?, review_date = ? WHERE id = ?`,
    [req.user.username, new Date().toISOString(), reqId]
  );

  logAudit(req.user.username, 'ACCESS_REQUEST_REJECTED', request.document_id, req.ip, `Rejected access for ${request.requested_by} to document #${request.document_id}`);
  res.json({ success: true });
});

app.get('/api/documents/:id/versions', requireAuth, async (req, res) => {
  const docId = req.params.id;

  // Access check
  const doc = await dbGet('SELECT id, department, uploaded_by FROM documents WHERE id = ?', [docId]);
  if (!doc) return res.status(404).json({ error: 'Document not found' });

  if (!(await userCanAccessDocument(req.user, doc))) {
    return res.status(403).json({ error: 'Access denied. This document belongs to a different department — request access from the document list.' });
  }

  const versions = await dbAll('SELECT id, version_number, original_filename, file_size, mime_type, checksum, uploaded_by, upload_date, status FROM document_versions WHERE document_id = ? ORDER BY version_number DESC', [docId]);
  res.json(versions);
});

// DOWNLOAD & PREVIEW (FR-4.3, FR-5.5)

app.get('/api/documents/:docId/versions/:verId/view', requireAuth, async (req, res) => {
  const { docId, verId } = req.params;
  const download = req.query.download === 'true';

  const doc = await dbGet('SELECT id, department, status FROM documents WHERE id = ?', [docId]);
  if (!doc) return res.status(404).json({ error: 'Document not found' });

  // RBAC checks for file previews
  if (!(await userCanAccessDocument(req.user, doc))) {
    return res.status(403).json({ error: 'Access denied. This document belongs to a different department — request access from the document list.' });
  }
  if (req.user.role === 'Auditor' && (doc.status === 'Archived' || doc.status === 'Pending Review')) {
    return res.status(403).json({ error: 'Read-only access restricted for this document state.' });
  }
  if (req.user.role === 'Staff' && doc.status === 'Archived') {
    return res.status(403).json({ error: 'Staff are not permitted to view archived records.' });
  }

  const version = await dbGet('SELECT * FROM document_versions WHERE id = ? AND document_id = ?', [verId, docId]);
  if (!version) return res.status(404).json({ error: 'Document version not found.' });

  const storedBuf = await storageGet(version.storage_key);
  if (!storedBuf) {
    return res.status(404).json({ error: 'Physical file not found.' });
  }

  let decryptedBuf;
  try {
    decryptedBuf = await decryptFile(storedBuf);
  } catch (err) {
    logAudit(req.user.username, 'INTEGRITY_ALERT', docId, req.ip, `FILE DECRYPTION FAILED! Physical file may be tampered or corrupted. Details: ${err.message}`);
    return res.status(500).json({ error: 'System Integrity Error: File decryption failed. The document has been compromised.' });
  }

  // Checksum verification on retrieval (FR-4.3)
  const checksum = crypto.createHash('sha256').update(decryptedBuf).digest('hex');
  if (checksum !== version.checksum) {
    logAudit(req.user.username, 'INTEGRITY_ALERT', docId, req.ip, `FILE TAMPERING DETECTED! Stored SHA256: ${version.checksum}, Calculated SHA256: ${checksum}`);
    return res.status(500).json({ error: 'System Integrity Error: Document checksum mismatch. Immediate audit logged.' });
  }

  logAudit(req.user.username, download ? 'DOWNLOAD_DOCUMENT' : 'PREVIEW_DOCUMENT', docId, req.ip, `Viewed document version ${version.version_number}`);

  res.setHeader('Content-Type', version.mime_type);
  if (download) {
    res.setHeader('Content-Disposition', `attachment; filename="${version.original_filename}"`);
  } else {
    res.setHeader('Content-Disposition', `inline; filename="${version.original_filename}"`);
  }
  res.send(decryptedBuf);
});

// DEV INTERFACE TO SIMULATE FILE CORRUPTION (TAMPERING TEST)
app.post('/api/documents/:id/tamper', requireAuth, requireRoles('Administrator'), async (req, res) => {
  const docId = req.params.id;
  const version = await dbGet('SELECT storage_key FROM document_versions WHERE document_id = ? ORDER BY version_number DESC LIMIT 1', [docId]);
  if (!version) return res.status(404).json({ error: 'No version found' });

  if (await storageExists(version.storage_key)) {
    // Write random corrupted bytes
    await storageOverwrite(version.storage_key, Buffer.from('TAMPERED_CONTENT_CORRUPT_BYTES_9999'));
    logAudit(req.user.username, 'DEV_TAMPER_FILE', docId, req.ip, `Simulated database file tempering on key ${version.storage_key}`);
    return res.json({ success: true, message: 'File tampered successfully. Try opening the document to verify checksum detection.' });
  }
  res.status(404).json({ error: 'File path not found' });
});

// APPROVAL & REJECTION (REVIEWER / ADMIN ONLY)

app.post('/api/documents/:id/approve', requireAuth, requireRoles('Reviewer', 'Administrator'), async (req, res) => {
  const docId = req.params.id;
  const doc = await dbGet('SELECT * FROM documents WHERE id = ?', [docId]);
  if (!doc) return res.status(404).json({ error: 'Document not found' });
  await dbRun("UPDATE documents SET status = 'Approved', rejection_reason = NULL WHERE id = ?", [docId]);
  logAudit(req.user.username, 'APPROVE_DOCUMENT', docId, req.ip, `Document "${doc.title}" (${doc.ref_number}) approved by ${req.user.username}`);
  res.json({ success: true });
});

app.post('/api/documents/:id/reject', requireAuth, requireRoles('Reviewer', 'Administrator'), async (req, res) => {
  const docId = req.params.id;
  const { reason } = req.body || {};
  const doc = await dbGet('SELECT * FROM documents WHERE id = ?', [docId]);
  if (!doc) return res.status(404).json({ error: 'Document not found' });
  await dbRun("UPDATE documents SET status = 'Rejected', rejection_reason = ? WHERE id = ?", [reason || null, docId]);
  logAudit(req.user.username, 'REJECT_DOCUMENT', docId, req.ip, `Document "${doc.title}" (${doc.ref_number}) rejected by ${req.user.username}${reason ? '. Reason: ' + reason : ''}`);
  res.json({ success: true });
});

// METADATA CORRECTION (FR-3.5)
app.post('/api/documents/:id/metadata', requireAuth, requireRoles('Reviewer', 'Administrator', 'Staff'), async (req, res) => {
  const docId = req.params.id;
  const { title, category, owner, department, effectiveDate, expiryDate, tags } = req.body;

  const doc = await dbGet('SELECT uploaded_by, department FROM documents WHERE id = ?', [docId]);
  if (!doc) return res.status(404).json({ error: 'Document not found' });

  // Staff can only edit metadata on documents they own/uploaded
  if (req.user.role === 'Staff' && doc.uploaded_by !== req.user.username) {
    return res.status(403).json({ error: 'Staff can only edit metadata for documents they uploaded themselves.' });
  }
  // Standard department checks (Reviewers act department-wide, same as Administrators)
  if (!['Administrator', 'Reviewer'].includes(req.user.role) && doc.department !== req.user.department) {
    return res.status(403).json({ error: 'Cannot edit documents outside your department.' });
  }

  await dbRun(`
    UPDATE documents
    SET title = ?, category = ?, owner = ?, department = ?, effective_date = ?, expiry_date = ?, tags = ?
    WHERE id = ?
  `, [title, category, owner, department, effectiveDate, expiryDate, tags, docId]);

  logAudit(req.user.username, 'EDIT_METADATA', docId, req.ip, `Metadata updated: Title=${title}, Category=${category}`);
  res.json({ success: true });
});

// VERSIONING / REPLACEMENT UPLOAD (FR-7.1 - FR-7.3)
app.post('/api/documents/:id/version', requireAuth, requireRoles('Staff', 'Reviewer', 'Administrator'), upload.single('file'), async (req, res) => {
  const docId = req.params.id;
  const ip = req.ip;
  const uploader = req.user.username;

  if (!req.file) return res.status(400).json({ error: 'No file uploaded.' });

  const doc = await dbGet('SELECT * FROM documents WHERE id = ?', [docId]);
  if (!doc) return res.status(404).json({ error: 'Document not found' });

  // Role permissions checks
  if (req.user.role === 'Staff' && doc.uploaded_by !== req.user.username) {
    return res.status(403).json({ error: 'Staff can only upload new versions of documents they uploaded.' });
  }
  if (!['Administrator', 'Reviewer'].includes(req.user.role) && doc.department !== req.user.department) {
    return res.status(403).json({ error: 'Department mismatch.' });
  }

  // Size limit check
  const maxLimit = parseInt((await dbGet("SELECT value FROM system_config WHERE `key` = 'max_upload_size'")).value);
  if (req.file.size > maxLimit) {
    return res.status(400).json({ error: `File size exceeds ${(maxLimit / (1024 * 1024)).toFixed(1)} MB.` });
  }

  const buffer = req.file.buffer;

  // File signature verification
  const fileMime = getMimeTypeBySignature(buffer);
  if (!fileMime) {
    return res.status(400).json({ error: 'Invalid file signature.' });
  }

  // Malware scan simulation
  if (detectMalware(buffer, req.file.originalname)) {
    const qStorageKey = crypto.randomUUID() + '_quarantine_' + req.file.originalname;
    await storagePut('quarantine', qStorageKey, buffer);
    logAudit(uploader, 'MALWARE_DETECTED', docId, ip, `New version upload of ${req.file.originalname} failed malware scan.`);
    return res.status(400).json({ error: 'Security alert: File failed malware scan and has been quarantined.' });
  }

  // Get current version count
  const maxVer = (await dbGet('SELECT MAX(version_number) as max_val FROM document_versions WHERE document_id = ?', [docId])).max_val || 1;
  const newVerNumber = maxVer + 1;

  // Encrypt file bytes (AES-256)
  const encryptedBuf = await encryptFile(buffer);
  const checksum = crypto.createHash('sha256').update(buffer).digest('hex');
  const rawKey = crypto.randomUUID() + path.extname(req.file.originalname);

  // Save new file
  const storageKey = await storagePut('uploads', rawKey, encryptedBuf);

  // Set previous active versions to 'Superseded' status (FR-7.3)
  await dbRun("UPDATE document_versions SET status = 'Superseded' WHERE document_id = ?", [docId]);

  // Insert version record
  await dbRun(`
    INSERT INTO document_versions (document_id, version_number, storage_key, original_filename, file_size, mime_type, checksum, uploaded_by, upload_date, status)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'Current')
  `, [docId, newVerNumber, storageKey, req.file.originalname, buffer.length, fileMime, checksum, uploader, new Date().toISOString()]);

  // If review is needed (e.g. uploaded by staff), set document back to Pending Review
  const nextStatus = req.user.role === 'Staff' ? 'Pending Review' : 'Approved';
  await dbRun("UPDATE documents SET status = ? WHERE id = ?", [nextStatus, docId]);

  logAudit(uploader, 'NEW_VERSION_DOCUMENT', docId, ip, `Uploaded version ${newVerNumber} for document ${doc.title}`);
  res.json({ success: true, version: newVerNumber });
});

// DELETION OPERATIONS (FR-7.4 - FR-7.6)

// Soft Delete (Archive)
app.post('/api/documents/:id/archive', requireAuth, requireRoles('Reviewer', 'Administrator', 'Staff'), async (req, res) => {
  const docId = req.params.id;
  const doc = await dbGet('SELECT uploaded_by, department FROM documents WHERE id = ?', [docId]);
  if (!doc) return res.status(404).json({ error: 'Document not found' });

  // Staff can only archive their own uploads
  if (req.user.role === 'Staff' && doc.uploaded_by !== req.user.username) {
    return res.status(403).json({ error: 'Staff can only request archive for their own documents.' });
  }
  if (!['Administrator', 'Reviewer'].includes(req.user.role) && doc.department !== req.user.department) {
    return res.status(403).json({ error: 'Access denied' });
  }

  await dbRun("UPDATE documents SET status = 'Archived' WHERE id = ?", [docId]);
  logAudit(req.user.username, 'ARCHIVE_DOCUMENT', docId, req.ip, 'Soft deleted (Archived) document');
  res.json({ success: true });
});

// Restore from Soft Delete
app.post('/api/documents/:id/restore', requireAuth, requireRoles('Reviewer', 'Administrator'), async (req, res) => {
  const docId = req.params.id;
  const doc = await dbGet('SELECT department FROM documents WHERE id = ?', [docId]);
  if (!doc) return res.status(404).json({ error: 'Document not found' });

  if (!['Administrator', 'Reviewer'].includes(req.user.role) && doc.department !== req.user.department) {
    return res.status(403).json({ error: 'Access denied' });
  }

  // Restore status to Approved or Pending Review depending on version status
  await dbRun("UPDATE documents SET status = 'Approved' WHERE id = ?", [docId]);
  logAudit(req.user.username, 'RESTORE_DOCUMENT', docId, req.ip, 'Restored soft-deleted document back to Active status');
  res.json({ success: true });
});

// Hard Delete (Admin Only, Confirmation + Audit Reason)
app.post('/api/documents/:id/purge', requireAuth, requireRoles('Administrator'), async (req, res) => {
  const docId = req.params.id;
  const { reason } = req.body;

  if (!reason) {
    return res.status(400).json({ error: 'A documented compliance reason is required to permanently purge a record.' });
  }

  const doc = await dbGet('SELECT * FROM documents WHERE id = ?', [docId]);
  if (!doc) return res.status(404).json({ error: 'Document not found' });

  // Delete physical files
  const versions = await dbAll('SELECT storage_key FROM document_versions WHERE document_id = ?', [docId]);
  for (const v of versions) {
    await storageDelete(v.storage_key);
  }

  // Remove DB entries
  await dbRun('DELETE FROM document_versions WHERE document_id = ?', [docId]);
  await dbRun('DELETE FROM documents WHERE id = ?', [docId]);

  logAudit(req.user.username, 'PURGE_DOCUMENT', null, req.ip, `Permanently deleted document (Ref: ${doc.ref_number}, Title: ${doc.title}). Reason: ${reason}`);
  res.json({ success: true });
});

// AUDIT LOGS (ADMIN ONLY)

app.get('/api/admin/audit-logs', requireAuth, requireRoles('Administrator'), async (req, res) => {
  const logs = await dbAll('SELECT * FROM audit_logs ORDER BY timestamp DESC LIMIT 500');
  res.json(logs);
});

// EXPIRY ALERTS / NOTIFICATIONS (FR-3.4)

app.get('/api/notifications/expiry', requireAuth, async (req, res) => {
  // Finds documents that are expiring within 30 days or on the current date itself
  const now = new Date();
  const t30 = new Date();
  t30.setDate(t30.getDate() + 30);

  const nowStr = now.toISOString().split('T')[0];
  const t30Str = t30.toISOString().split('T')[0];

  let sql = `
    SELECT d.id, d.title, d.expiry_date, d.department, d.owner, d.ref_number
    FROM documents d
    WHERE d.expiry_date IS NOT NULL AND d.expiry_date != ''
    AND d.status = 'Approved'
    AND (d.expiry_date <= ? OR (d.expiry_date >= ? AND d.expiry_date <= ?))
  `;
  const params = [nowStr, nowStr, t30Str];

  // Reviewers/Administrators see expiry notifications department-wide
  if (!['Administrator', 'Reviewer'].includes(req.user.role)) {
    sql += ` AND d.department = ?`;
    params.push(req.user.department);
  }

  const notifications = await dbAll(sql, params);

  // Return mapped notification messages
  const mapped = notifications.map(n => {
    const expDate = new Date(n.expiry_date);
    const diffTime = expDate - now;
    const diffDays = Math.ceil(diffTime / (1000 * 60 * 60 * 24));
    let msg = '';
    let type = 'warning';

    if (diffDays <= 0) {
      msg = `CRITICAL ALERT: Document "${n.title}" (${n.ref_number}) has EXPIRED today (${n.expiry_date})!`;
      type = 'danger';
    } else {
      msg = `Alert: Document "${n.title}" (${n.ref_number}) is expiring in ${diffDays} days on ${n.expiry_date}.`;
    }

    return {
      docId: n.id,
      refNumber: n.ref_number,
      title: n.title,
      expiryDate: n.expiry_date,
      owner: n.owner,
      department: n.department,
      message: msg,
      type
    };
  });

  res.json(mapped);
});

// NEW-SUBMISSION NOTIFICATIONS (alerts Reviewers/Admins that a Staff upload is awaiting their review)
// This closes the gap where Staff uploads set status to 'Pending Review' correctly,
// but Reviewers had no proactive signal (only the passive Pending Approvals table).

app.get('/api/notifications/pending-review', requireAuth, async (req, res) => {
  if (!['Reviewer', 'Administrator'].includes(req.user.role)) {
    return res.json([]);
  }

  let sql = `
    SELECT id, ref_number, title, department, uploaded_by, upload_date
    FROM documents
    WHERE status = 'Pending Review'
  `;
  const params = [];
  // Reviewers act as a single department-wide pool, so they see pending documents
  // from every department, not just their own.
  sql += ' ORDER BY upload_date DESC LIMIT 15';

  const rows = await dbAll(sql, params);
  const mapped = rows.map(r => ({
    docId: r.id,
    refNumber: r.ref_number,
    title: r.title,
    message: `"${r.title}" (${r.ref_number}) was uploaded by ${r.uploaded_by} and is awaiting your review.`,
    type: 'warning'
  }));

  res.json(mapped);
});

// REVIEW OUTCOME NOTIFICATIONS (approvals/rejections on documents the user uploaded)

app.get('/api/notifications/review-status', requireAuth, async (req, res) => {
  const sql = `
    SELECT al.id as logId, al.timestamp, al.action_type, al.acting_user, al.details,
           d.id as docId, d.ref_number, d.title, d.status, d.rejection_reason
    FROM audit_logs al
    JOIN documents d ON d.id = al.affected_document_id
    WHERE al.action_type IN ('APPROVE_DOCUMENT', 'REJECT_DOCUMENT')
    AND d.uploaded_by = ?
    ORDER BY al.timestamp DESC
    LIMIT 15
  `;
  const rows = await dbAll(sql, [req.user.username]);

  const mapped = rows.map(r => {
    const isApproved = r.action_type === 'APPROVE_DOCUMENT';
    const when = new Date(r.timestamp).toLocaleString();
    let message;
    if (isApproved) {
      message = `Your document "${r.title}" (${r.ref_number}) was approved by ${r.acting_user} on ${when}.`;
    } else {
      message = `Your document "${r.title}" (${r.ref_number}) was rejected by ${r.acting_user} on ${when}.` +
        (r.rejection_reason ? ` Reason: ${r.rejection_reason}` : '');
    }
    return {
      docId: r.docId,
      refNumber: r.ref_number,
      title: r.title,
      message,
      type: isApproved ? 'success' : 'danger'
    };
  });

  res.json(mapped);
});

// DASHBOARD STATISTICS (status breakdown + monthly upload trend)
app.get('/api/dashboard/stats', requireAuth, async (req, res) => {
  const user = req.user;

  // Reuse the same department-scoping rules as document search
  let allowedDepts = [];
  if (!['Administrator', 'Reviewer'].includes(user.role)) {
    if (user.role === 'Auditor') {
      allowedDepts = user.auditor_departments ? user.auditor_departments.split(',') : [];
    } else {
      allowedDepts = [user.department];
    }
  }

  let scopeSql = ' WHERE 1=1';
  const scopeParams = [];
  if (allowedDepts.length > 0) {
    scopeSql += ` AND department IN (${allowedDepts.map(() => '?').join(',')})`;
    allowedDepts.forEach(d => scopeParams.push(d));
  }

  // Staff only see their own Pending Review docs; Auditors cannot see Pending Review at all.
  // Everyone excludes hard-deleted (there is none, purge removes rows). Archived is included in totals.
  if (user.role === 'Staff') {
    scopeSql += ` AND (status != 'Pending Review' OR uploaded_by = ?)`;
    scopeParams.push(user.username);
  } else if (user.role === 'Auditor') {
    scopeSql += ` AND status != 'Pending Review'`;
  }

  const statusRows = await dbAll(`SELECT status, COUNT(*) as count FROM documents${scopeSql} GROUP BY status`, scopeParams);

  const totals = { total: 0, pending: 0, approved: 0, rejected: 0, archived: 0, superseded: 0 };
  statusRows.forEach(r => {
    totals.total += r.count;
    if (r.status === 'Pending Review') totals.pending = r.count;
    else if (r.status === 'Approved') totals.approved = r.count;
    else if (r.status === 'Rejected') totals.rejected = r.count;
    else if (r.status === 'Archived') totals.archived = r.count;
    else if (r.status === 'Superseded') totals.superseded = r.count;
  });

  // Monthly upload trend for the last 6 months, broken down by status
  const monthly = [];
  const now = new Date();
  for (let i = 5; i >= 0; i--) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    const monthKey = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
    const monthLabel = d.toLocaleString('en-US', { month: 'short', year: 'numeric' });

    const rows = await dbAll(
      `SELECT status, COUNT(*) as count FROM documents${scopeSql} AND LEFT(upload_date, 7) = ? GROUP BY status`,
      [...scopeParams, monthKey]
    );

    const entry = { month: monthLabel, pending: 0, approved: 0, rejected: 0, other: 0 };
    rows.forEach(r => {
      if (r.status === 'Pending Review') entry.pending = r.count;
      else if (r.status === 'Approved') entry.approved = r.count;
      else if (r.status === 'Rejected') entry.rejected = r.count;
      else entry.other += r.count;
    });
    monthly.push(entry);
  }

  // Breakdown by department and category, for the Analytics & Reports charts
  const byDepartment = await dbAll(`SELECT department, COUNT(*) as count FROM documents${scopeSql} GROUP BY department ORDER BY count DESC`, scopeParams);
  const byCategory = await dbAll(`SELECT category, COUNT(*) as count FROM documents${scopeSql} GROUP BY category ORDER BY count DESC`, scopeParams);

  // Pending approvals queue is only meaningful for Reviewer/Administrator
  let pendingQueueCount = 0;
  if (['Reviewer', 'Administrator'].includes(user.role)) {
    pendingQueueCount = totals.pending;
  }

  res.json({ totals, monthly, byDepartment, byCategory, pendingQueueCount });
});

// Catch-all error handler — must be registered after all routes.
// Any error passed to next(err) (including ones caught by the wrapper above)
// lands here instead of the request hanging with no response.
app.use((err, req, res, next) => {
  console.error('[REQUEST ERROR]', req.method, req.originalUrl, '\n', err);
  if (res.headersSent) return next(err);
  res.status(500).json({ error: err.message || 'Internal server error' });
});

// Only run app.listen() when this file is executed directly (local dev /
// traditional hosting, e.g. `node server.js`). On Vercel this file is
// required by api/index.js instead — there's no persistent process to
// "listen" on, each request is its own serverless invocation, so DB
// readiness is instead guaranteed lazily by the ensureDbReady middleware
// registered above.
if (require.main === module) {
  (async () => {
    try {
      await ensureDbReady();

      // Pre-warm the OCR worker in the background so the first real upload
      // isn't the one paying for language-model load time.
      if (createOcrWorker) {
        getOcrWorker()
          .then(() => console.log('[OCR] Worker pre-warmed and ready.'))
          .catch((err) => console.warn('[OCR] Pre-warm failed (will retry on first use):', err.message));
      }
      app.listen(PORT, () => {
        console.log(`EDMRS Server running on http://localhost:${PORT}`);
        console.log(`Connected to MySQL database "${process.env.DB_NAME || 'edmrs'}" on ${process.env.DB_HOST || 'localhost'}`);
      });
    } catch (err) {
      console.error('[FATAL] Could not connect to / initialize MySQL database:', err.message);
      console.error('Check your .env file (DB_HOST, DB_PORT, DB_USER, DB_PASSWORD, DB_NAME) and that MySQL is running.');
      process.exit(1);
    }
  })();
}

module.exports = app;