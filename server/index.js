import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';
import rateLimit from 'express-rate-limit';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import nodemailer from 'nodemailer';
import pg from 'pg';
import crypto from 'node:crypto';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import multer from 'multer';
import { fileURLToPath } from 'node:url';
import { AccessToken, RoomServiceClient, EgressClient, EncodedFileOutput, S3Upload, EncodedFileType, WebhookReceiver } from 'livekit-server-sdk';
import { S3Client, GetObjectCommand, DeleteObjectCommand } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';

const { Pool } = pg;
const app = express();
const port = Number(process.env.PORT || 4000);
const isProduction = process.env.NODE_ENV === 'production';
const clientOrigin = process.env.CLIENT_ORIGIN || 'http://localhost:5173';
function getClientOrigin(req) {
  const origin = req.get('origin');
  // Trust the browser's HTTPS origin when accessed through Cloudflare Tunnel.
  // The API is reached through Vite's /api proxy, so the browser origin is the public URL.
  if (origin) {
    try {
      const parsed = new URL(origin);
      if (parsed.protocol === 'https:' && (req.get('cf-visitor') || req.get('x-forwarded-proto') === 'https' || parsed.hostname.endsWith('.trycloudflare.com'))) return origin;
    } catch {}
  }
  if (!origin) return clientOrigin;
  if (process.env.NODE_ENV !== 'production') {
    try {
      const parsed = new URL(origin);
      if (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1') {
        const interfaces = os.networkInterfaces();
        const candidates = [];
        for (const [name, entries] of Object.entries(interfaces)) {
          if (/docker|veth|br-|virtual|vmware|vbox|loopback|tailscale|zerotier|vpn|wsl/i.test(name)) continue;
          for (const address of entries || []) {
            if (address.family === 'IPv4' && !address.internal && /^(10\.|192\.168\.|172\.(1[6-9]|2[0-9]|3[01])\.)/.test(address.address)) {
              const priority = address.address.startsWith('192.168.') ? 0 : address.address.startsWith('10.') ? 1 : 2;
              candidates.push({ address: address.address, priority });
            }
          }
        }
        candidates.sort((a, b) => a.priority - b.priority);
        if (candidates.length) return `${parsed.protocol}//${candidates[0].address}:${parsed.port || 5173}`;
      }
    } catch {}
  }
  const localDevOrigin = process.env.NODE_ENV !== 'production' && /^http:\/\/(localhost|127\.0\.0\.1|10(?:\.\d{1,3}){3}|192\.168(?:\.\d{1,3}){2}|172\.(?:1[6-9]|2\d|3[01])(?:\.\d{1,3}){2})(:\d+)?$/.test(origin);
  return origin === clientOrigin || localDevOrigin ? origin : clientOrigin;
}
const pool = new Pool({ connectionString: process.env.DATABASE_URL });
const livekitHost = String(process.env.LIVEKIT_URL || '').replace(/^wss:/, 'https:').replace(/^ws:/, 'http:').replace(/\/$/, '');
const roomService = process.env.LIVEKIT_API_KEY && process.env.LIVEKIT_API_SECRET && livekitHost ? new RoomServiceClient(livekitHost, process.env.LIVEKIT_API_KEY, process.env.LIVEKIT_API_SECRET) : null;
const egressClient = process.env.LIVEKIT_API_KEY && process.env.LIVEKIT_API_SECRET && livekitHost ? new EgressClient(livekitHost, process.env.LIVEKIT_API_KEY, process.env.LIVEKIT_API_SECRET) : null;
const webhookReceiver = process.env.LIVEKIT_API_KEY && process.env.LIVEKIT_API_SECRET ? new WebhookReceiver(process.env.LIVEKIT_API_KEY, process.env.LIVEKIT_API_SECRET) : null;
const s3Client = process.env.RECORDING_S3_BUCKET && process.env.RECORDING_S3_REGION && process.env.RECORDING_S3_ACCESS_KEY && process.env.RECORDING_S3_SECRET_KEY ? new S3Client({ region: process.env.RECORDING_S3_REGION, endpoint: process.env.RECORDING_S3_ENDPOINT || undefined, credentials: { accessKeyId: process.env.RECORDING_S3_ACCESS_KEY, secretAccessKey: process.env.RECORDING_S3_SECRET_KEY } }) : null;
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const uploadDir = path.join(__dirname, 'uploads', 'whiteboards');
fs.mkdirSync(uploadDir, { recursive: true });
const avatarDir = path.join(__dirname, 'uploads', 'avatars');
fs.mkdirSync(avatarDir, { recursive: true });
const avatarUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 2 * 1024 * 1024, files: 1 } });
const whiteboardUpload = multer({ storage: multer.diskStorage({ destination: (_req, _file, cb) => cb(null, uploadDir), filename: (req, _file, cb) => cb(null, `${String(req.params.code).replace(/[^a-zA-Z0-9_-]/g, '')}-${Date.now()}.pdf`) }), limits: { fileSize: 12 * 1024 * 1024 }, fileFilter: (_req, file, cb) => cb(null, file.mimetype === 'application/pdf') });

app.use(helmet());
app.use(cors({ origin: (origin, callback) => { if (!origin) return callback(null, true); const localDevOrigin = process.env.NODE_ENV !== 'production' && /^http:\/\/(localhost|127\.0\.0\.1|10(?:\.\d{1,3}){3}|192\.168(?:\.\d{1,3}){2}|172\.(?:1[6-9]|2\d|3[01])(?:\.\d{1,3}){2})(:\d+)?$/.test(origin); const trustedTunnelOrigin = (() => { try { const u = new URL(origin); return u.protocol === 'https:' && (u.hostname.endsWith('.trycloudflare.com') || u.hostname.endsWith('.cloudflare.com')); } catch { return false; } })(); callback(null, origin === clientOrigin || localDevOrigin || trustedTunnelOrigin); }, credentials: true }));
app.use(express.json({ limit: '20kb' }));
app.use(cookieParser());

// Everyone reaches this API through the same proxy / Cloudflare tunnel, so a plain per-IP limit made every user share ONE bucket.
// The old limiter also counted the session check (/auth/me) that runs on every page refresh, so a few refreshes plus a few
// logins locked everybody out with "Too many attempts". Now: only the credential endpoints are limited, only FAILED attempts
// count, and each account email gets its own bucket. /auth/me and /auth/logout are never limited.
app.set('trust proxy', 1);
const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, limit: 15, standardHeaders: 'draft-7', legacyHeaders: false,
  skipSuccessfulRequests: true,
  keyGenerator: (req) => `${req.ip}|${String(req.body?.email || '').trim().toLowerCase()}`,
  message: { message: 'Too many attempts. Please wait 15 minutes and try again.' },
});
for (const route of ['signup', 'verify-email', 'resend-code', 'login', 'forgot-password', 'reset-password']) app.use(`/api/auth/${route}`, authLimiter);

const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const passwordPattern = /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[^A-Za-z0-9]).{8,72}$/;
const cookieOptions = { httpOnly: true, secure: isProduction, sameSite: 'lax', path: '/', maxAge: 7 * 24 * 60 * 60 * 1000 };

function hashCode(code) {
  const secret = process.env.OTP_HASH_SECRET || process.env.JWT_SECRET || 'local-dev-only-change-this-secret';
  return crypto.createHmac('sha256', secret).update(code).digest('hex');
}
function issueSession(res, user) {
  const secret = process.env.JWT_SECRET;
  if (!secret || secret.length < 32) throw new Error('JWT_SECRET must be set to a random string of at least 32 characters.');
  const token = jwt.sign({ sub: String(user.id), email: user.email }, secret, { expiresIn: '7d' });
  res.cookie('yoom_session', token, cookieOptions);
}
function readSession(req) {
  try { return jwt.verify(req.cookies?.yoom_session || '', process.env.JWT_SECRET); }
  catch { return null; }
}
function requireFields(values) { return values.every((value) => typeof value === 'string' && value.trim()); }
function publicUser(row) {
  return { id: row.id, name: row.full_name, email: row.email, avatarVersion: row.avatar_updated_at ? new Date(row.avatar_updated_at).getTime() : null };
}

async function sendVerificationEmail(email, code) {
  const { SMTP_HOST, SMTP_PORT, SMTP_SECURE, SMTP_USER, SMTP_PASS, MAIL_FROM } = process.env;
  if (!SMTP_HOST || !SMTP_USER || !SMTP_PASS) {
    if (process.env.NODE_ENV === 'development' && process.env.DEV_SHOW_OTP === 'true') {
      console.log(`\n[MeetSpace LOCAL TEST] Verification code for ${email}: ${code}\n`);
      return;
    }
    throw new Error('Email service is not configured. Add your SMTP settings to server/.env.');
  }
  const transporter = nodemailer.createTransport({
    host: SMTP_HOST,
    port: Number(SMTP_PORT || 465),
    secure: String(SMTP_SECURE || 'true') === 'true',
    auth: { user: SMTP_USER, pass: SMTP_PASS },
  });
  await transporter.sendMail({
    from: { name: 'MeetSpace', address: MAIL_FROM || SMTP_USER },
    to: email,
    subject: 'Your MeetSpace verification code',
    text: `Your MeetSpace verification code is ${code}. It expires in 10 minutes. If you did not create an account, ignore this email.`,
    html: `<div style="font-family:Arial,sans-serif;max-width:520px;margin:auto;color:#20283a"><h2>Verify your MeetSpace account</h2><p>Use this code to finish creating your account:</p><div style="font-size:32px;font-weight:700;letter-spacing:8px;background:#f2f5fb;padding:18px;border-radius:12px;text-align:center">${code}</div><p>This code expires in 10 minutes. If you did not request it, you can ignore this email.</p></div>`,
  });
}

// Password reset: one active code per email. Created here too so existing databases keep working.
pool.query(`CREATE TABLE IF NOT EXISTS password_resets (
  email VARCHAR(254) PRIMARY KEY,
  code_hash TEXT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
)`).catch((error) => console.error('Could not prepare password_resets table:', error.message));

// Older databases stored lower-case statuses behind a CHECK constraint. This moves them to PENDING / ADMITTED / REJECTED.
// It drops ANY check constraint on the status column (whatever its name), so it is safe to run again at any time.
const waitingStatusMigration = [
  `DO $$ DECLARE c record; BEGIN
     FOR c IN SELECT conname FROM pg_constraint WHERE conrelid='meeting_join_requests'::regclass AND contype='c' AND pg_get_constraintdef(oid) ILIKE '%status%' LOOP
       EXECUTE format('ALTER TABLE meeting_join_requests DROP CONSTRAINT %I', c.conname);
     END LOOP;
   END $$`,
  'UPDATE meeting_join_requests SET status=UPPER(status) WHERE status <> UPPER(status)',
  "ALTER TABLE meeting_join_requests ALTER COLUMN status SET DEFAULT 'PENDING'",
  "ALTER TABLE meeting_join_requests ADD CONSTRAINT meeting_join_requests_status_check CHECK (status IN ('PENDING','ADMITTED','REJECTED'))",
];
async function repairWaitingStatusColumn() {
  for (const statement of waitingStatusMigration) {
    try { await pool.query(statement); } catch (error) { console.error('Waiting-room status migration step failed:', error.message); }
  }
}

// Waiting room + live quiz/poll tables. Created here too so existing databases keep working.
(async () => {
  const statements = [
    'ALTER TABLE users ADD COLUMN IF NOT EXISTS avatar_path TEXT',
    'ALTER TABLE users ADD COLUMN IF NOT EXISTS avatar_updated_at TIMESTAMPTZ',
    'ALTER TABLE meetings ADD COLUMN IF NOT EXISTS room_locked BOOLEAN NOT NULL DEFAULT FALSE',
    `CREATE TABLE IF NOT EXISTS meeting_join_requests (
      id BIGSERIAL PRIMARY KEY,
      meeting_code VARCHAR(32) NOT NULL,
      user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      user_name VARCHAR(100) NOT NULL,
      status VARCHAR(12) NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','ADMITTED','REJECTED')),
      requested_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      decided_at TIMESTAMPTZ,
      UNIQUE (meeting_code, user_id)
    )`,
    'ALTER TABLE meeting_join_requests ADD COLUMN IF NOT EXISTS requested_at TIMESTAMPTZ NOT NULL DEFAULT NOW()',
    'ALTER TABLE meeting_join_requests ADD COLUMN IF NOT EXISTS last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW()',
    'ALTER TABLE meeting_join_requests ADD COLUMN IF NOT EXISTS decided_at TIMESTAMPTZ',
    ...waitingStatusMigration,
    `CREATE TABLE IF NOT EXISTS meeting_activities (
      id BIGSERIAL PRIMARY KEY,
      meeting_code VARCHAR(32) NOT NULL,
      kind VARCHAR(8) NOT NULL CHECK (kind IN ('poll','quiz')),
      question TEXT NOT NULL CHECK (char_length(question) <= 500),
      options JSONB NOT NULL,
      correct_index INTEGER,
      status VARCHAR(8) NOT NULL DEFAULT 'open' CHECK (status IN ('open','closed')),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      closed_at TIMESTAMPTZ
    )`,
    'CREATE INDEX IF NOT EXISTS meeting_activities_code_idx ON meeting_activities(meeting_code, created_at)',
    `CREATE TABLE IF NOT EXISTS meeting_activity_responses (
      id BIGSERIAL PRIMARY KEY,
      activity_id BIGINT NOT NULL REFERENCES meeting_activities(id) ON DELETE CASCADE,
      user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      user_name VARCHAR(100) NOT NULL,
      choice INTEGER NOT NULL,
      edited BOOLEAN NOT NULL DEFAULT FALSE,
      answered_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE (activity_id, user_id)
    )`,
  ];
  for (const statement of statements) {
    try { await pool.query(statement); }
    catch (error) { console.error('Could not prepare waiting-room/activity tables:', error.message); }
  }
})();

async function sendPasswordResetEmail(email, code) {
  const { SMTP_HOST, SMTP_PORT, SMTP_SECURE, SMTP_USER, SMTP_PASS, MAIL_FROM } = process.env;
  if (!SMTP_HOST || !SMTP_USER || !SMTP_PASS) {
    if (process.env.NODE_ENV === 'development' && process.env.DEV_SHOW_OTP === 'true') {
      console.log(`\n[MeetSpace LOCAL TEST] Password reset code for ${email}: ${code}\n`);
      return;
    }
    throw new Error('Email service is not configured. Add your SMTP settings to server/.env.');
  }
  const transporter = nodemailer.createTransport({
    host: SMTP_HOST,
    port: Number(SMTP_PORT || 465),
    secure: String(SMTP_SECURE || 'true') === 'true',
    auth: { user: SMTP_USER, pass: SMTP_PASS },
  });
  const info = await transporter.sendMail({
    from: { name: 'MeetSpace', address: MAIL_FROM || SMTP_USER },
    to: email,
    subject: 'Your MeetSpace password reset code',
    text: `Your MeetSpace password reset code is ${code}. It expires in 10 minutes. If you did not request a reset, your password will stay the same.`,
    html: `<div style="font-family:Arial,sans-serif;max-width:520px;margin:auto;color:#20283a"><h2>Reset your MeetSpace password</h2><p>Use this code to choose a new password:</p><div style="font-size:32px;font-weight:700;letter-spacing:8px;background:#f2f5fb;padding:18px;border-radius:12px;text-align:center">${code}</div><p>This code expires in 10 minutes. If you did not request a reset, you can ignore this email and your password will stay the same.</p></div>`,
  });
  if (!info.accepted.some((recipient) => recipient.toLowerCase() === email.toLowerCase())) {
    throw new Error('The email provider did not accept this reset-code recipient. Check the recipient address and mail-provider restrictions.');
  }
}

app.get('/api/health', (_req, res) => res.json({ status: 'ok', service: 'MeetSpace authentication API' }));

// LiveKit Egress callbacks update the recording library when MP4 upload completes.
app.post('/api/livekit/webhook', express.raw({ type: 'application/webhook+json' }), async (req, res) => {
  try {
    if (!webhookReceiver) return res.status(503).json({ message: 'LiveKit webhook is not configured.' });
    const event = await webhookReceiver.receive(req.body, req.get('Authorization'));
    if (event.event === 'participant_joined' && event.room?.name && event.participant?.identity) {
      await pool.query('INSERT INTO meeting_participant_attendance (meeting_code, participant_identity) VALUES ($1,$2) ON CONFLICT (meeting_code, participant_identity) DO NOTHING', [event.room.name, event.participant.identity]);
    }
    if (event.event === 'participant_left' && event.room?.name && roomService) {
      try {
        const remaining = await roomService.listParticipants(event.room.name);
        if (remaining.length === 0) {
          const meeting = await pool.query("SELECT owner_id FROM meetings WHERE join_code=$1 AND status='live' LIMIT 1", [event.room.name]);
          if (meeting.rowCount) {
            const rec = await pool.query("SELECT id, egress_id FROM meeting_recordings WHERE meeting_code=$1 AND owner_id=$2 AND status='recording' ORDER BY id DESC LIMIT 1", [event.room.name, meeting.rows[0].owner_id]);
            if (rec.rowCount && rec.rows[0].egress_id) {
              await pool.query("UPDATE meeting_recordings SET status='processing' WHERE id=$1", [rec.rows[0].id]);
              await egressClient?.stopEgress(rec.rows[0].egress_id).catch(() => {});
            }
            await roomService.deleteRoom(event.room.name).catch(() => {});
            await pool.query("UPDATE meetings SET status='ended', ended_at=COALESCE(ended_at,NOW()) WHERE join_code=$1 AND status='live'", [event.room.name]);
          }
        }
      } catch (emptyRoomError) { console.warn('Could not verify whether the room is empty:', emptyRoomError.message); }
    }
    if (event.event === 'room_finished' && event.room?.name) {
      await pool.query("UPDATE meetings SET status='ended', ended_at=COALESCE(ended_at,NOW()) WHERE join_code=$1 AND status='live'", [event.room.name]);
    }
    if (event.event === 'egress_ended' && event.egressInfo?.egressId) {
      const status = String(event.egressInfo.status).toUpperCase();
      const finalStatus = status.includes('COMPLETE') || status === '3' ? 'ready' : 'failed';
      await pool.query('UPDATE meeting_recordings SET status=$1 WHERE egress_id=$2', [finalStatus, event.egressInfo.egressId]);
    }
    return res.json({ received: true });
  } catch (error) { console.error('LiveKit webhook error:', error); return res.status(400).json({ message: 'Invalid LiveKit webhook.' }); }
});

app.post('/api/auth/signup', async (req, res) => {
  const name = String(req.body?.name || '').trim();
  const email = String(req.body?.email || '').trim().toLowerCase();
  const password = String(req.body?.password || '');
  if (!requireFields([name, email, password]) || name.length < 2 || name.length > 100 || !emailPattern.test(email)) {
    return res.status(400).json({ message: 'Enter a valid name and email address.' });
  }
  if (!passwordPattern.test(password)) {
    return res.status(400).json({ message: 'Password must be 8–72 characters and include uppercase, lowercase, a digit and a special character.' });
  }
  try {
    const existing = await pool.query('SELECT id FROM users WHERE email = $1', [email]);
    if (existing.rowCount) return res.status(409).json({ message: 'An account with this email already exists. Please log in.' });
    const passwordHash = await bcrypt.hash(password, 12);
    const code = String(crypto.randomInt(100000, 1000000));
    const codeHash = hashCode(code);
    await pool.query(
      `INSERT INTO pending_signups (email, full_name, password_hash, code_hash, expires_at, attempts)
       VALUES ($1, $2, $3, $4, NOW() + INTERVAL '10 minutes', 0)
       ON CONFLICT (email) DO UPDATE SET full_name=EXCLUDED.full_name, password_hash=EXCLUDED.password_hash,
       code_hash=EXCLUDED.code_hash, expires_at=EXCLUDED.expires_at, attempts=0, created_at=NOW()`,
      [email, name, passwordHash, codeHash]
    );
    try { await sendVerificationEmail(email, code); }
    catch (mailError) {
      await pool.query('DELETE FROM pending_signups WHERE email = $1', [email]);
      console.error('Email delivery error:', mailError.message);
      return res.status(503).json({ message: mailError.message || 'Could not send verification email.' });
    }
    return res.status(200).json({ message: 'Verification code sent. It expires in 10 minutes.' });
  } catch (error) {
    console.error('Signup error:', error);
    return res.status(500).json({ message: 'Could not create signup request. Check that PostgreSQL is running and the database is configured.' });
  }
});

app.post('/api/auth/verify-email', async (req, res) => {
  const email = String(req.body?.email || '').trim().toLowerCase();
  const code = String(req.body?.code || '').trim();
  if (!emailPattern.test(email) || !/^\d{6}$/.test(code)) return res.status(400).json({ message: 'Enter the 6-digit code sent to your email.' });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const pending = await client.query('SELECT * FROM pending_signups WHERE email=$1 FOR UPDATE', [email]);
    if (!pending.rowCount) { await client.query('ROLLBACK'); return res.status(400).json({ message: 'No pending signup found. Please sign up again.' }); }
    const record = pending.rows[0];
    if (new Date(record.expires_at) < new Date()) { await client.query('DELETE FROM pending_signups WHERE email=$1', [email]); await client.query('COMMIT'); return res.status(400).json({ message: 'This code has expired. Please request a new one.' }); }
    if (record.attempts >= 5) { await client.query('DELETE FROM pending_signups WHERE email=$1', [email]); await client.query('COMMIT'); return res.status(429).json({ message: 'Too many incorrect codes. Please sign up again.' }); }
    const submittedHash = hashCode(code);
    const valid = crypto.timingSafeEqual(Buffer.from(submittedHash), Buffer.from(record.code_hash));
    if (!valid) { await client.query('UPDATE pending_signups SET attempts=attempts+1 WHERE email=$1', [email]); await client.query('COMMIT'); return res.status(400).json({ message: 'That verification code is incorrect. Please try again.' }); }
    const inserted = await client.query('INSERT INTO users (full_name,email,password_hash,email_verified) VALUES ($1,$2,$3,TRUE) RETURNING id,full_name,email', [record.full_name, email, record.password_hash]);
    await client.query('DELETE FROM pending_signups WHERE email=$1', [email]);
    await client.query('COMMIT');
    return res.json({ message: 'Email verified and account created. Please log in.', user: { id: inserted.rows[0].id, name: inserted.rows[0].full_name, email: inserted.rows[0].email } });
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('Verification error:', error);
    return res.status(500).json({ message: 'Could not verify the email. Please try again.' });
  } finally { client.release(); }
});

app.post('/api/auth/resend-code', async (req, res) => {
  const email = String(req.body?.email || '').trim().toLowerCase();
  if (!emailPattern.test(email)) return res.status(400).json({ message: 'Enter a valid email address.' });
  try {
    const pending = await pool.query('SELECT email FROM pending_signups WHERE email=$1', [email]);
    if (!pending.rowCount) return res.status(400).json({ message: 'No pending signup found. Please sign up again.' });
    const code = String(crypto.randomInt(100000, 1000000));
    await pool.query('UPDATE pending_signups SET code_hash=$2, expires_at=NOW()+INTERVAL \'10 minutes\', attempts=0 WHERE email=$1', [email, hashCode(code)]);
    try { await sendVerificationEmail(email, code); }
    catch (mailError) { console.error('Resend email error:', mailError.message); return res.status(503).json({ message: mailError.message }); }
    return res.json({ message: 'A new verification code has been sent.' });
  } catch (error) { console.error(error); return res.status(500).json({ message: 'Could not resend the code.' }); }
});

app.post('/api/auth/login', async (req, res) => {
  const email = String(req.body?.email || '').trim().toLowerCase();
  const password = String(req.body?.password || '');
  if (!emailPattern.test(email) || !password) return res.status(400).json({ message: 'Enter your email and password.' });
  try {
    const result = await pool.query('SELECT id,full_name,email,password_hash,email_verified,avatar_updated_at FROM users WHERE email=$1', [email]);
    if (!result.rowCount) return res.status(404).json({ message: 'No account exists for this email. Please sign up first.' });
    const user = result.rows[0];
    const passwordMatches = await bcrypt.compare(password, user.password_hash);
    if (!passwordMatches) return res.status(401).json({ message: 'Email or password is incorrect.' });
    if (!user.email_verified) return res.status(403).json({ message: 'Please verify your email before logging in.' });
    issueSession(res, user);
    return res.json({ message: 'Logged in successfully.', user: publicUser(user) });
  } catch (error) { console.error('Login error:', error); return res.status(500).json({ message: 'Could not log in. Check the database connection.' }); }
});

// Step 1 of password reset: email a 6-digit code to an existing account.
app.post('/api/auth/forgot-password', async (req, res) => {
  const email = String(req.body?.email || '').trim().toLowerCase();
  if (!emailPattern.test(email)) return res.status(400).json({ message: 'Enter a valid email address.' });
  try {
    const user = await pool.query('SELECT id FROM users WHERE email=$1', [email]);
    if (!user.rowCount) return res.status(404).json({ message: 'No account exists for this email. Please sign up first.' });
    const code = String(crypto.randomInt(100000, 1000000));
    await pool.query(
      `INSERT INTO password_resets (email, code_hash, expires_at, attempts)
       VALUES ($1, $2, NOW() + INTERVAL '10 minutes', 0)
       ON CONFLICT (email) DO UPDATE SET code_hash=EXCLUDED.code_hash, expires_at=EXCLUDED.expires_at, attempts=0, created_at=NOW()`,
      [email, hashCode(code)]
    );
    try { await sendPasswordResetEmail(email, code); }
    catch (mailError) {
      await pool.query('DELETE FROM password_resets WHERE email=$1', [email]);
      console.error('Password reset email error:', mailError.message);
      return res.status(503).json({ message: mailError.message || 'Could not send the reset email.' });
    }
    return res.json({ message: 'A 6-digit reset code has been sent. It expires in 10 minutes.' });
  } catch (error) {
    console.error('Forgot password error:', error);
    return res.status(500).json({ message: 'Could not start the password reset. Please try again.' });
  }
});

// Step 2: check the code and save the new password.
app.post('/api/auth/reset-password', async (req, res) => {
  const email = String(req.body?.email || '').trim().toLowerCase();
  const code = String(req.body?.code || '').trim();
  const password = String(req.body?.password || '');
  if (!emailPattern.test(email)) return res.status(400).json({ message: 'Enter a valid email address.' });
  try {
    const account = await pool.query('SELECT id FROM users WHERE email=$1', [email]);
    if (!account.rowCount) return res.status(404).json({ message: 'No account exists for this email. Please sign up first.' });
  } catch (error) {
    console.error('Reset password account lookup error:', error);
    return res.status(500).json({ message: 'Could not verify the account. Please try again.' });
  }
  if (!/^\d{6}$/.test(code)) return res.status(400).json({ message: 'Enter the 6-digit code sent to your email.' });
  if (!passwordPattern.test(password)) return res.status(400).json({ message: 'Password must be 8–72 characters and include uppercase, lowercase, a digit and a special character.' });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const found = await client.query(
      `SELECT r.* FROM password_resets r
       JOIN users u ON u.email=r.email
       WHERE r.email=$1
       FOR UPDATE OF r, u`,
      [email]
    );
    if (!found.rowCount) { await client.query('ROLLBACK'); return res.status(400).json({ message: 'No reset request found. Please request a new code.' }); }
    const record = found.rows[0];
    if (new Date(record.expires_at) < new Date()) { await client.query('DELETE FROM password_resets WHERE email=$1', [email]); await client.query('COMMIT'); return res.status(400).json({ message: 'This code has expired. Please request a new one.' }); }
    if (record.attempts >= 5) { await client.query('DELETE FROM password_resets WHERE email=$1', [email]); await client.query('COMMIT'); return res.status(429).json({ message: 'Too many incorrect codes. Please request a new code.' }); }
    const valid = crypto.timingSafeEqual(Buffer.from(hashCode(code)), Buffer.from(record.code_hash));
    if (!valid) { await client.query('UPDATE password_resets SET attempts=attempts+1 WHERE email=$1', [email]); await client.query('COMMIT'); return res.status(400).json({ message: 'That reset code is incorrect. Please try again.' }); }
    const passwordHash = await bcrypt.hash(password, 12);
    const updatedUser = await client.query('UPDATE users SET password_hash=$2 WHERE email=$1 RETURNING email_verified', [email, passwordHash]);
    if (!updatedUser.rowCount) throw new Error('The account no longer exists. Please request a new reset code.');
    await client.query('DELETE FROM password_resets WHERE email=$1', [email]);
    await client.query('COMMIT');
    const message = updatedUser.rows[0].email_verified
      ? 'Password updated. Please log in with your new password.'
      : 'Password updated. Verify your email before logging in.';
    return res.json({ message });
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('Reset password error:', error);
    return res.status(500).json({ message: 'Could not reset the password. Please try again.' });
  } finally { client.release(); }
});

app.get('/api/auth/me', async (req, res) => {
  const session = readSession(req);
  if (!session) return res.status(401).json({ message: 'Not logged in.' });
  try {
    const result = await pool.query('SELECT id,full_name,email,avatar_updated_at FROM users WHERE id=$1', [session.sub]);
    if (!result.rowCount) return res.status(401).json({ message: 'Account not found.' });
    const user = result.rows[0];
    return res.json({ user: publicUser(user) });
  } catch (error) { console.error(error); return res.status(500).json({ message: 'Could not read session.' }); }
});

app.post('/api/auth/logout', (_req, res) => { res.clearCookie('yoom_session', { httpOnly: true, secure: isProduction, sameSite: 'lax', path: '/' }); res.json({ message: 'Logged out.' }); });


// Meeting APIs: authenticated teacher creates and lists their own meetings.
async function getAuthenticatedUser(req) {
  const session = readSession(req);
  if (!session?.sub) return null;
  const result = await pool.query('SELECT id, full_name, email FROM users WHERE id=$1', [session.sub]);
  return result.rowCount ? result.rows[0] : null;
}

function requireLiveKit(res) {
  if (!roomService || !egressClient) { res.status(503).json({ message: 'LiveKit is not configured. Add LIVEKIT_URL, LIVEKIT_API_KEY and LIVEKIT_API_SECRET to server/.env.' }); return false; }
  return true;
}
function recordingStorageReady() {
  return Boolean(process.env.RECORDING_S3_BUCKET && process.env.RECORDING_S3_ACCESS_KEY && process.env.RECORDING_S3_SECRET_KEY && process.env.RECORDING_S3_REGION);
}
async function issueLiveKitToken(user, meetingCode, canPublish = true) {
  const at = new AccessToken(process.env.LIVEKIT_API_KEY, process.env.LIVEKIT_API_SECRET, { identity: `user-${user.id}`, name: user.full_name });
  at.addGrant({ roomJoin: true, room: meetingCode, canPublish, canSubscribe: true, canPublishData: true });
  return await at.toJwt();
}
// A scheduled class can be started from any time before its start until 11 minutes after it
// (10 minutes of grace, plus one minute). After that it is "missed" and must be rescheduled or deleted.
const MISSED_AFTER_MS = 11 * 60 * 1000;
function isMissedMeeting(meeting) {
  return meeting.status === 'scheduled' && Date.now() >= new Date(meeting.scheduled_at).getTime() + MISSED_AFTER_MS;
}
async function recordAttendance(meetingCode, userId) {
  try {
    await pool.query('INSERT INTO meeting_participant_attendance (meeting_code, participant_identity) VALUES ($1,$2) ON CONFLICT (meeting_code, participant_identity) DO NOTHING', [meetingCode, `user-${userId}`]);
  } catch (error) { console.warn('Could not record attendance:', error.message); }
}
async function ownedMeeting(code, userId) {
  const q = await pool.query('SELECT id, owner_id, title, join_code, status, scheduled_at, room_locked FROM meetings WHERE join_code=$1', [code]);
  if (!q.rowCount) return null;
  const m = q.rows[0];
  return { ...m, isOwner: String(m.owner_id) === String(userId) };
}

// ---- Real-time push for Lock / Unlock and the Waiting Room (Server-Sent Events, no extra package) ----
// The host and every waiting student keep one small GET /events stream open. The server pushes:
//   lock     { locked }                 -> everybody listening (host tabs + waiting students)
//   waiting  { locked, requests[] }     -> the host only (pending join requests, newest state)
//   decision { status }                 -> the one student the decision is about
// The old 2-second polling stays in the browser as a fallback, so nothing breaks if a proxy drops the stream.
const meetingStreams = new Map(); // meeting code -> Set<{ res, userId, isOwner }>
function sseSend(client, event, data) {
  try { client.res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`); } catch {}
}
function broadcastMeeting(code, event, data, filter = () => true) {
  const clients = meetingStreams.get(code);
  if (!clients) return;
  for (const client of clients) if (filter(client)) sseSend(client, event, data);
}
setInterval(() => {
  for (const clients of meetingStreams.values()) for (const client of clients) { try { client.res.write(': ping\n\n'); } catch {} }
}, 20000).unref();
async function loadWaitingList(code, title) {
  const result = await pool.query(
    "SELECT user_id, user_name, requested_at FROM meeting_join_requests WHERE meeting_code=$1 AND UPPER(status)='PENDING' ORDER BY requested_at ASC",
    [code]
  );
  return result.rows.map(r => ({ userId: String(r.user_id), name: r.user_name, requestedAt: r.requested_at, meetingCode: code, meetingTitle: title || '' }));
}
async function pushWaitingList(meeting) {
  try {
    const requests = await loadWaitingList(meeting.join_code, meeting.title);
    broadcastMeeting(meeting.join_code, 'waiting', { locked: !!meeting.room_locked, requests }, (c) => c.isOwner);
  } catch (error) { console.warn('Could not push waiting list:', error.message); }
}
// What a student should currently see: PENDING, ADMITTED, REJECTED, NONE (no request yet), OPEN (class is not locked) or ENDED.
async function waitingDecision(meeting, userId) {
  if (meeting.status === 'ended') return 'ENDED';
  const found = await pool.query('SELECT status FROM meeting_join_requests WHERE meeting_code=$1 AND user_id=$2', [meeting.join_code, userId]);
  if (!found.rowCount) return meeting.room_locked ? 'NONE' : 'OPEN';
  const status = String(found.rows[0].status).toUpperCase();
  if (status === 'PENDING' && !meeting.room_locked) return 'OPEN';
  return status;
}
app.get('/api/meetings/:code/events', async (req, res) => {
  try {
    const user = await getAuthenticatedUser(req);
    if (!user) return res.status(401).json({ message: 'Please log in.' });
    const meeting = await ownedMeeting(req.params.code, user.id);
    if (!meeting) return res.status(404).json({ message: 'Meeting not found.' });
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
    res.write('retry: 2000\n\n');
    const client = { res, userId: String(user.id), isOwner: meeting.isOwner };
    if (!meetingStreams.has(meeting.join_code)) meetingStreams.set(meeting.join_code, new Set());
    meetingStreams.get(meeting.join_code).add(client);
    req.on('close', () => {
      const set = meetingStreams.get(meeting.join_code);
      if (set) { set.delete(client); if (!set.size) meetingStreams.delete(meeting.join_code); }
    });
    // Snapshot so a (re)connecting tab is correct immediately.
    sseSend(client, 'lock', { locked: !!meeting.room_locked });
    if (meeting.isOwner) sseSend(client, 'waiting', { locked: !!meeting.room_locked, requests: await loadWaitingList(meeting.join_code, meeting.title) });
    else sseSend(client, 'decision', { status: await waitingDecision(meeting, user.id) });
  } catch (error) {
    console.error('Meeting events error:', error);
    if (!res.headersSent) res.status(500).json({ message: 'Could not open the live updates stream.' }); else res.end();
  }
});

// Host starts the LiveKit room and the composite audio+video recording before receiving the host token.
app.post('/api/meetings/:code/start', async (req, res) => {
  try {
    const user = await getAuthenticatedUser(req);
    if (!user) return res.status(401).json({ message: 'Please log in to start this class.' });
    const meeting = await ownedMeeting(req.params.code, user.id);
    if (!meeting) return res.status(404).json({ message: 'Meeting not found.' });
    if (!meeting.isOwner) return res.status(403).json({ message: 'Only the teacher who created this class can start it.' });
    if (!requireLiveKit(res)) return;
    const recordingReady = recordingStorageReady();
    const allowUnrecordedTest = process.env.NODE_ENV === 'development' && process.env.ALLOW_UNRECORDED_TEST === 'true';
    if (!recordingReady && !allowUnrecordedTest) return res.status(503).json({ message: 'Automatic recording is not configured. Add RECORDING_S3_BUCKET, RECORDING_S3_REGION, RECORDING_S3_ACCESS_KEY and RECORDING_S3_SECRET_KEY to server/.env. For local camera/microphone testing only, set ALLOW_UNRECORDED_TEST=true in development; this test mode does not record.' });
    if (meeting.status === 'ended') return res.status(410).json({ message: 'This class has ended and its room has been closed.' });
    if (isMissedMeeting(meeting)) return res.status(409).json({ message: 'This class was missed. Reschedule it or delete it from Upcoming.' });
    let egressId = null;
    if (meeting.status !== 'live') {
      await roomService.createRoom({ name: meeting.join_code, emptyTimeout: 60, maxParticipants: 100 }).catch((e) => { if (!String(e.message).toLowerCase().includes('already exists')) throw e; });
      if (recordingReady) {
        const key = `yoom-recordings/${meeting.join_code}/${Date.now()}.mp4`;
        const output = new EncodedFileOutput({ filepath: key, fileType: EncodedFileType.MP4, output: { case: 's3', value: new S3Upload({ accessKey: process.env.RECORDING_S3_ACCESS_KEY, secret: process.env.RECORDING_S3_SECRET_KEY, bucket: process.env.RECORDING_S3_BUCKET, region: process.env.RECORDING_S3_REGION, endpoint: process.env.RECORDING_S3_ENDPOINT || undefined }) } });
        const egress = await egressClient.startRoomCompositeEgress(meeting.join_code, { file: output });
        egressId = egress.egressId;
        const publicUrl = process.env.RECORDING_S3_PUBLIC_BASE_URL ? `${process.env.RECORDING_S3_PUBLIC_BASE_URL.replace(/\/$/, '')}/${key}` : null;
        await pool.query("INSERT INTO meeting_recordings (meeting_code, owner_id, egress_id, object_key, public_url, status) VALUES ($1,$2,$3,$4,$5,'recording')", [meeting.join_code, user.id, egressId, key, publicUrl]);
      }
      await pool.query("UPDATE meetings SET status='live', started_at=COALESCE(started_at,NOW()) WHERE join_code=$1", [meeting.join_code]);
    }
    await recordAttendance(meeting.join_code, user.id);
    const token = await issueLiveKitToken(user, meeting.join_code, true);
    return res.json({ token, livekitUrl: process.env.LIVEKIT_URL, isHost: true, recording: recordingReady, meeting: { code: meeting.join_code, title: meeting.title, joinUrl: `${getClientOrigin(req)}/meet/${meeting.join_code}` } });
  } catch (error) { console.error('Start class error:', error); return res.status(500).json({ message: 'Could not start the class and recording. Check LiveKit Egress and S3 settings.' }); }
});

// Students (and returning teachers) can join only while the room is live. Leaving does not close it.
app.post('/api/meetings/:code/token', async (req, res) => {
  try {
    const user = await getAuthenticatedUser(req);
    if (!user) return res.status(401).json({ message: 'Please log in to join this class.' });
    const meeting = await ownedMeeting(req.params.code, user.id);
    if (!meeting) return res.status(404).json({ message: 'Meeting not found.' });
    if (meeting.status !== 'live') return res.status(409).json({ message: meeting.status === 'ended' ? 'This class has ended.' : 'The teacher has not started this class yet.' });
    // A locked class only lets in the teacher, people the teacher admitted, and people who are still connected
    // to the room right now (for example after a page refresh). Everybody else waits for the teacher.
    if (meeting.room_locked && !meeting.isOwner) {
      let alreadyInRoom = false;
      try { alreadyInRoom = (await roomService.listParticipants(meeting.join_code)).some((p) => p.identity === `user-${user.id}`); } catch {}
      if (!alreadyInRoom) {
        const request = await pool.query('SELECT status FROM meeting_join_requests WHERE meeting_code=$1 AND user_id=$2', [meeting.join_code, user.id]);
        const decision = request.rowCount ? String(request.rows[0].status).toUpperCase() : null;
        if (decision === 'ADMITTED') {
          // One admission = one entry. If they leave and come back to a locked class they wait again.
          await pool.query('DELETE FROM meeting_join_requests WHERE meeting_code=$1 AND user_id=$2', [meeting.join_code, user.id]);
        } else if (decision === 'REJECTED') {
          // No LiveKit token for a rejected student; refreshing or reconnecting cannot undo the rejection.
          return res.status(202).json({ waiting: true, rejected: true, meeting: { code: meeting.join_code, title: meeting.title }, message: 'The host has declined your request to join this class.' });
        } else {
          // First request (or a refresh while waiting). One row per user + meeting, so duplicates are impossible.
          const saveRequest = () => pool.query(
            `INSERT INTO meeting_join_requests (meeting_code, user_id, user_name, status) VALUES ($1,$2,$3,'PENDING')
             ON CONFLICT (meeting_code, user_id) DO UPDATE SET user_name=EXCLUDED.user_name, status='PENDING', last_seen_at=NOW()`,
            [meeting.join_code, user.id, user.full_name]
          );
          // If an old database still has the lower-case status constraint (23514), repair it once and retry.
          try { await saveRequest(); }
          catch (error) { if (error.code !== '23514') throw error; await repairWaitingStatusColumn(); await saveRequest(); }
          await pushWaitingList(meeting);
          return res.status(202).json({ waiting: true, meeting: { code: meeting.join_code, title: meeting.title }, message: 'Waiting for the host to admit you...' });
        }
      }
    }
    if (!requireLiveKit(res)) return;
    await recordAttendance(meeting.join_code, user.id);
    const token = await issueLiveKitToken(user, meeting.join_code, true);
    const recording = await pool.query("SELECT status FROM meeting_recordings WHERE meeting_code=$1 AND owner_id=$2 ORDER BY created_at DESC LIMIT 1", [meeting.join_code, meeting.owner_id]);
    const hasRecording = recording.rowCount > 0;
    return res.json({ token, livekitUrl: process.env.LIVEKIT_URL, isHost: meeting.isOwner, recording: hasRecording, meeting: { code: meeting.join_code, title: meeting.title, joinUrl: `${getClientOrigin(req)}/meet/${meeting.join_code}` } });
  } catch (error) { console.error('Join class error:', error); return res.status(500).json({ message: 'Could not join the live class.' }); }
});

// ---- Waiting room (locked class) ----
// Fallback for the push stream: the waiting person can also poll this to learn whether the host admitted or rejected them.
app.get('/api/meetings/:code/waiting-status', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  try {
    const user = await getAuthenticatedUser(req);
    if (!user) return res.status(401).json({ message: 'Please log in.' });
    const meeting = await ownedMeeting(req.params.code, user.id);
    if (!meeting) return res.status(404).json({ message: 'Meeting not found.' });
    const status = await waitingDecision(meeting, user.id);
    if (status === 'PENDING') await pool.query("UPDATE meeting_join_requests SET last_seen_at=NOW() WHERE meeting_code=$1 AND user_id=$2 AND UPPER(status)='PENDING'", [meeting.join_code, user.id]);
    return res.json({ status });
  } catch (error) { console.error('Waiting status error:', error); return res.status(500).json({ message: 'Could not check your waiting status.' }); }
});

app.post('/api/meetings/:code/waiting/cancel', async (req, res) => {
  try {
    const user = await getAuthenticatedUser(req);
    if (!user) return res.status(401).json({ message: 'Please log in.' });
    const meeting = await ownedMeeting(req.params.code, user.id);
    const result = await pool.query("DELETE FROM meeting_join_requests WHERE meeting_code=$1 AND user_id=$2 AND UPPER(status)='PENDING'", [req.params.code, user.id]);
    if (meeting && result.rowCount) await pushWaitingList(meeting);
    return res.json({ message: 'Request cancelled.' });
  } catch (error) { console.error('Cancel waiting error:', error); return res.status(500).json({ message: 'Could not cancel the request.' }); }
});

// A rejected student may knock again. That creates a brand-new PENDING request that needs a new host decision.
app.post('/api/meetings/:code/waiting/request-again', async (req, res) => {
  try {
    const user = await getAuthenticatedUser(req);
    if (!user) return res.status(401).json({ message: 'Please log in.' });
    const meeting = await ownedMeeting(req.params.code, user.id);
    if (!meeting) return res.status(404).json({ message: 'Meeting not found.' });
    if (meeting.status === 'ended') return res.json({ status: 'ENDED' });
    if (meeting.isOwner || !meeting.room_locked) return res.json({ status: 'OPEN' });
    const result = await pool.query(
      `INSERT INTO meeting_join_requests (meeting_code, user_id, user_name, status) VALUES ($1,$2,$3,'PENDING')
       ON CONFLICT (meeting_code, user_id) DO UPDATE SET
         user_name=EXCLUDED.user_name, last_seen_at=NOW(),
         status=CASE WHEN UPPER(meeting_join_requests.status)='REJECTED' THEN 'PENDING' ELSE UPPER(meeting_join_requests.status) END,
         requested_at=CASE WHEN UPPER(meeting_join_requests.status)='REJECTED' THEN NOW() ELSE meeting_join_requests.requested_at END,
         decided_at=CASE WHEN UPPER(meeting_join_requests.status)='REJECTED' THEN NULL ELSE meeting_join_requests.decided_at END
       RETURNING status`,
      [meeting.join_code, user.id, user.full_name]
    );
    await pushWaitingList(meeting);
    return res.json({ status: result.rows[0].status });
  } catch (error) { console.error('Request again error:', error); return res.status(500).json({ message: 'Could not send your request.' }); }
});

app.post('/api/meetings/:code/lock', async (req, res) => {
  try {
    const user = await getAuthenticatedUser(req);
    if (!user) return res.status(401).json({ message: 'Please log in.' });
    const meeting = await ownedMeeting(req.params.code, user.id);
    if (!meeting) return res.status(404).json({ message: 'Meeting not found.' });
    if (!meeting.isOwner) return res.status(403).json({ message: 'Only the teacher can lock the class.' });
    if (meeting.status !== 'live') return res.status(409).json({ message: 'Only a live class can be locked.' });
    const locked = req.body?.locked === true;
    await pool.query('UPDATE meetings SET room_locked=$1 WHERE join_code=$2', [locked, meeting.join_code]);
    // Locking never touches people who are already in the room (their LiveKit connection is not affected).
    // A fresh lock starts with an empty waiting room (earlier admissions / rejections no longer apply).
    if (locked && !meeting.room_locked) await pool.query('DELETE FROM meeting_join_requests WHERE meeting_code=$1', [meeting.join_code]);
    // Unlocking: the class is open, so the waiting list is cleared. Nobody is marked ADMITTED by an unlock; students who were
    // still waiting are told the class is open and enter like any other newcomer. Earlier rejections end with the lock.
    if (!locked) await pool.query('DELETE FROM meeting_join_requests WHERE meeting_code=$1', [meeting.join_code]);
    const updated = { ...meeting, room_locked: locked };
    broadcastMeeting(meeting.join_code, 'lock', { locked });
    await pushWaitingList(updated);
    return res.json({ locked, message: locked ? 'Class locked. New people must wait for you to admit them.' : 'Class unlocked. New people can join directly.' });
  } catch (error) { console.error('Lock class error:', error); return res.status(500).json({ message: 'Could not change the lock.' }); }
});

app.get('/api/meetings/:code/waiting', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  try {
    const user = await getAuthenticatedUser(req);
    if (!user) return res.status(401).json({ message: 'Please log in.' });
    const meeting = await ownedMeeting(req.params.code, user.id);
    if (!meeting) return res.status(404).json({ message: 'Meeting not found.' });
    if (!meeting.isOwner) return res.status(403).json({ message: 'Only the teacher can see the waiting room.' });
    return res.json({ locked: !!meeting.room_locked, requests: await loadWaitingList(meeting.join_code, meeting.title) });
  } catch (error) { console.error('Waiting list error:', error); return res.status(500).json({ message: 'Could not load the waiting room.' }); }
});

app.post('/api/meetings/:code/waiting/:userId/:action', async (req, res) => {
  try {
    const user = await getAuthenticatedUser(req);
    if (!user) return res.status(401).json({ message: 'Please log in.' });
    const meeting = await ownedMeeting(req.params.code, user.id);
    if (!meeting) return res.status(404).json({ message: 'Meeting not found.' });
    if (!meeting.isOwner) return res.status(403).json({ message: 'Only the teacher can admit or reject people.' });
    const action = req.params.action;
    if (action !== 'admit' && action !== 'reject') return res.status(400).json({ message: 'Unsupported action.' });
    if (!/^\d+$/.test(req.params.userId)) return res.status(400).json({ message: 'Invalid request.' });
    const status = action === 'admit' ? 'ADMITTED' : 'REJECTED';
    const result = await pool.query(
      "UPDATE meeting_join_requests SET status=$1, decided_at=NOW() WHERE meeting_code=$2 AND user_id=$3 AND UPPER(status)='PENDING' RETURNING user_name",
      [status, meeting.join_code, req.params.userId]
    );
    if (!result.rowCount) return res.status(404).json({ message: 'That request is no longer waiting.' });
    // Tell the student right away (they then ask /token, which only issues a LiveKit token for ADMITTED), and refresh the host list.
    broadcastMeeting(meeting.join_code, 'decision', { status }, (c) => c.userId === String(req.params.userId));
    await pushWaitingList(meeting);
    return res.json({ status, message: action === 'admit' ? `${result.rows[0].user_name} was admitted.` : `${result.rows[0].user_name} was declined.` });
  } catch (error) { console.error('Waiting decision error:', error); return res.status(500).json({ message: 'Could not update the request.' }); }
});

// ---- Live quiz & poll ----
// Only the teacher or someone who joined the class can use these.
async function activityAccess(req, res) {
  const user = await getAuthenticatedUser(req);
  if (!user) { res.status(401).json({ message: 'Please log in.' }); return null; }
  const meeting = await ownedMeeting(req.params.code, user.id);
  if (!meeting) { res.status(404).json({ message: 'Meeting not found.' }); return null; }
  if (!meeting.isOwner) {
    const joined = await pool.query('SELECT 1 FROM meeting_participant_attendance WHERE meeting_code=$1 AND participant_identity=$2', [meeting.join_code, `user-${user.id}`]);
    if (!joined.rowCount) { res.status(403).json({ message: 'Join the class to see its quizzes and polls.' }); return null; }
  }
  return { user, meeting };
}

app.get('/api/meetings/:code/activities', async (req, res) => {
  try {
    const access = await activityAccess(req, res); if (!access) return;
    const { user, meeting } = access;
    const acts = await pool.query('SELECT id, kind, question, options, correct_index, status, created_at, closed_at FROM meeting_activities WHERE meeting_code=$1 ORDER BY created_at DESC, id DESC', [meeting.join_code]);
    const ids = acts.rows.map(a => a.id);
    const resp = ids.length ? await pool.query('SELECT activity_id, user_id, user_name, choice, edited, answered_at FROM meeting_activity_responses WHERE activity_id = ANY($1::bigint[]) ORDER BY answered_at ASC', [ids]) : { rows: [] };
    return res.json({
      isOwner: meeting.isOwner,
      activities: acts.rows.map(a => {
        const responses = resp.rows.filter(r => String(r.activity_id) === String(a.id)).map(r => ({ userId: String(r.user_id), name: r.user_name, choice: r.choice, edited: r.edited }));
        const mine = responses.find(r => r.userId === String(user.id));
        return {
          id: String(a.id), kind: a.kind, question: a.question, options: a.options, status: a.status,
          createdAt: a.created_at, closedAt: a.closed_at,
          // The right answer is hidden from students until the teacher closes the quiz.
          correctIndex: a.kind === 'quiz' && (meeting.isOwner || a.status === 'closed') ? a.correct_index : null,
          myChoice: mine ? mine.choice : null, myEdited: mine ? mine.edited : false,
          responses
        };
      })
    });
  } catch (error) { console.error('Activities list error:', error); return res.status(500).json({ message: 'Could not load quizzes and polls.' }); }
});

app.post('/api/meetings/:code/activities', async (req, res) => {
  try {
    const access = await activityAccess(req, res); if (!access) return;
    const { meeting } = access;
    if (!meeting.isOwner) return res.status(403).json({ message: 'Only the teacher can create a quiz or poll.' });
    if (meeting.status !== 'live') return res.status(409).json({ message: 'Start the class before creating a quiz or poll.' });
    const kind = req.body?.kind === 'quiz' ? 'quiz' : req.body?.kind === 'poll' ? 'poll' : null;
    const question = String(req.body?.question || '').trim();
    const options = Array.isArray(req.body?.options) ? req.body.options.map(o => String(o || '').trim()) : [];
    if (!kind) return res.status(400).json({ message: 'Choose quiz or poll.' });
    if (!question || question.length > 500) return res.status(400).json({ message: 'Enter a question (up to 500 characters).' });
    if (options.length < 2 || options.length > 6 || options.some(o => !o || o.length > 200)) return res.status(400).json({ message: 'Give 2 to 6 answer options (up to 200 characters each).' });
    let correctIndex = null;
    if (kind === 'quiz') {
      correctIndex = Number(req.body?.correctIndex);
      if (!Number.isInteger(correctIndex) || correctIndex < 0 || correctIndex >= options.length) return res.status(400).json({ message: 'Select the correct answer for the quiz.' });
    }
    const inserted = await pool.query('INSERT INTO meeting_activities (meeting_code, kind, question, options, correct_index) VALUES ($1,$2,$3,$4::jsonb,$5) RETURNING id', [meeting.join_code, kind, question, JSON.stringify(options), correctIndex]);
    return res.status(201).json({ id: String(inserted.rows[0].id), message: kind === 'quiz' ? 'Quiz started.' : 'Poll started.' });
  } catch (error) { console.error('Create activity error:', error); return res.status(500).json({ message: 'Could not create the quiz or poll.' }); }
});

app.post('/api/meetings/:code/activities/:id/respond', async (req, res) => {
  try {
    const access = await activityAccess(req, res); if (!access) return;
    const { user, meeting } = access;
    if (meeting.isOwner) return res.status(403).json({ message: 'The teacher cannot answer their own quiz or poll.' });
    if (meeting.status !== 'live') return res.status(409).json({ message: 'This class is not live.' });
    if (!/^\d+$/.test(String(req.params.id))) return res.status(404).json({ message: 'Not found.' });
    const act = await pool.query('SELECT id, options, status FROM meeting_activities WHERE id=$1 AND meeting_code=$2', [req.params.id, meeting.join_code]);
    if (!act.rowCount) return res.status(404).json({ message: 'Quiz or poll not found.' });
    if (act.rows[0].status !== 'open') return res.status(409).json({ message: 'This quiz or poll is closed.' });
    const choice = Number(req.body?.choice);
    if (!Number.isInteger(choice) || choice < 0 || choice >= act.rows[0].options.length) return res.status(400).json({ message: 'Choose one of the answers.' });
    // First answer is saved plainly; any later change keeps the new answer and marks it as edited.
    await pool.query(
      `INSERT INTO meeting_activity_responses (activity_id, user_id, user_name, choice) VALUES ($1,$2,$3,$4)
       ON CONFLICT (activity_id, user_id) DO UPDATE SET
         edited = CASE WHEN meeting_activity_responses.choice <> EXCLUDED.choice THEN TRUE ELSE meeting_activity_responses.edited END,
         updated_at = CASE WHEN meeting_activity_responses.choice <> EXCLUDED.choice THEN NOW() ELSE meeting_activity_responses.updated_at END,
         choice = EXCLUDED.choice, user_name = EXCLUDED.user_name`,
      [req.params.id, user.id, user.full_name, choice]
    );
    return res.json({ message: 'Answer saved.' });
  } catch (error) { console.error('Respond activity error:', error); return res.status(500).json({ message: 'Could not save your answer.' }); }
});

app.post('/api/meetings/:code/activities/:id/close', async (req, res) => {
  try {
    const access = await activityAccess(req, res); if (!access) return;
    const { meeting } = access;
    if (!meeting.isOwner) return res.status(403).json({ message: 'Only the teacher can close a quiz or poll.' });
    if (!/^\d+$/.test(String(req.params.id))) return res.status(404).json({ message: 'Not found.' });
    const result = await pool.query("UPDATE meeting_activities SET status='closed', closed_at=NOW() WHERE id=$1 AND meeting_code=$2 AND status='open'", [req.params.id, meeting.join_code]);
    if (!result.rowCount) return res.status(404).json({ message: 'That quiz or poll is not open.' });
    return res.json({ message: 'Closed.' });
  } catch (error) { console.error('Close activity error:', error); return res.status(500).json({ message: 'Could not close it.' }); }
});

// Only the teacher can end a class. This stops recording and deletes the LiveKit room.
app.post('/api/meetings/:code/end', async (req, res) => {
  try {
    const user = await getAuthenticatedUser(req);
    if (!user) return res.status(401).json({ message: 'Please log in.' });
    if (!requireLiveKit(res)) return;
    const meeting = await ownedMeeting(req.params.code, user.id);
    if (!meeting) return res.status(404).json({ message: 'Meeting not found.' });
    if (!meeting.isOwner) return res.status(403).json({ message: 'Only the teacher can end the class.' });
    const rec = await pool.query("SELECT id, egress_id FROM meeting_recordings WHERE meeting_code=$1 AND owner_id=$2 AND status='recording' ORDER BY id DESC LIMIT 1", [meeting.join_code, user.id]);
    if (rec.rowCount && rec.rows[0].egress_id) {
      // Set processing before stopping so a fast completion webhook cannot be overwritten.
      await pool.query("UPDATE meeting_recordings SET status='processing' WHERE id=$1", [rec.rows[0].id]);
      await egressClient.stopEgress(rec.rows[0].egress_id).catch((e) => console.warn('Egress stop:', e.message));
    }
    await roomService.deleteRoom(meeting.join_code).catch((e) => console.warn('Room delete:', e.message));
    await pool.query("UPDATE meetings SET status='ended', ended_at=COALESCE(ended_at,NOW()) WHERE join_code=$1", [meeting.join_code]);
    return res.json({ message: 'Class ended. The room is closed and the recording has been finalized by LiveKit.' });
  } catch (error) { console.error('End class error:', error); return res.status(500).json({ message: 'Could not end the class cleanly.' }); }
});

app.post('/api/meetings/:code/participants/:identity/:action', async (req, res) => {
  try {
    const user = await getAuthenticatedUser(req);
    if (!user) return res.status(401).json({ message: 'Please log in.' });
    if (!requireLiveKit(res)) return;
    const meeting = await ownedMeeting(req.params.code, user.id);
    if (!meeting) return res.status(404).json({ message: 'Meeting not found.' });
    if (!meeting.isOwner) return res.status(403).json({ message: 'Only the teacher can manage participants.' });
    const identity = String(req.params.identity || '');
    if (!identity || identity === `user-${user.id}`) return res.status(400).json({ message: 'Invalid participant.' });
    if (req.params.action === 'remove') await roomService.removeParticipant(meeting.join_code, identity);
    else if (req.params.action === 'mute' || req.params.action === 'unmute') {
      const participant = await roomService.getParticipant(meeting.join_code, identity);
      const micTracks = (participant.tracks || []).filter(t => t.type === 0 || String(t.type).toUpperCase().includes('AUDIO') || t.source === 2 || String(t.source).toUpperCase().includes('MICROPHONE'));
      for (const track of micTracks) await roomService.mutePublishedTrack(meeting.join_code, identity, track.sid, req.params.action === 'mute');
    } else return res.status(400).json({ message: 'Unsupported participant action.' });
    return res.json({ message: 'Participant updated.' });
  } catch (error) { console.error('Moderation error:', error); return res.status(500).json({ message: 'Could not update that participant.' }); }
});


app.get('/api/meetings/:code/chat', async (req, res) => {
  try {
    const user = await getAuthenticatedUser(req);
    if (!user) return res.status(401).json({ message: 'Please log in.' });
    const meeting = await ownedMeeting(req.params.code, user.id);
    if (!meeting) {
      const exists = await pool.query("SELECT 1 FROM meetings WHERE join_code=$1", [req.params.code]);
      if (!exists.rowCount) return res.status(404).json({ message: 'Meeting not found.' });
    }
    const result = await pool.query(
      'SELECT id, sender_name AS name, message, sent_at AS timestamp FROM meeting_chat_messages WHERE meeting_code=$1 ORDER BY sent_at ASC, id ASC',
      [req.params.code]
    );
    return res.json({ messages: result.rows });
  } catch (error) { console.error('Chat history error:', error); return res.status(500).json({ message: 'Could not load chat history.' }); }
});

app.post('/api/meetings/:code/chat', async (req, res) => {
  try {
    const user = await getAuthenticatedUser(req);
    if (!user) return res.status(401).json({ message: 'Please log in.' });
    const meeting = await pool.query("SELECT status FROM meetings WHERE join_code=$1", [req.params.code]);
    if (!meeting.rowCount || meeting.rows[0].status !== 'live') return res.status(409).json({ message: 'This class is not live.' });
    const message = String(req.body?.message || '').trim();
    if (!message || message.length > 2000) return res.status(400).json({ message: 'Enter a message up to 2000 characters.' });
    const result = await pool.query(
      'INSERT INTO meeting_chat_messages (meeting_code, sender_id, sender_name, message) VALUES ($1,$2,$3,$4) RETURNING id, sender_name AS name, message, sent_at AS timestamp',
      [req.params.code, user.id, user.full_name, message]
    );
    return res.status(201).json({ message: result.rows[0] });
  } catch (error) { console.error('Chat send error:', error); return res.status(500).json({ message: 'Could not save chat message.' }); }
});

app.get('/api/recordings', async (req, res) => {
  try {
    const user = await getAuthenticatedUser(req);
    if (!user) return res.status(401).json({ message: 'Please log in.' });
    const result = await pool.query(`SELECT id, meeting_code, object_key, public_url, status, created_at FROM meeting_recordings WHERE owner_id=$1 OR (meeting_code IN (SELECT meeting_code FROM meeting_participant_attendance WHERE participant_identity=$2) AND meeting_code IN (SELECT join_code FROM meetings WHERE status='ended')) ORDER BY created_at DESC`, [user.id, `user-${user.id}`]);
    return res.json({ recordings: result.rows });
  } catch (error) { console.error('Recordings list error:', error); return res.status(500).json({ message: 'Could not load recordings.' }); }
});

app.get('/api/recordings/:id/play', async (req, res) => {
  try {
    const user = await getAuthenticatedUser(req);
    if (!user) return res.status(401).send('Please log in to play this recording.');
    const result = await pool.query(`SELECT object_key, public_url, status FROM meeting_recordings WHERE id=$1 AND (owner_id=$2 OR (meeting_code IN (SELECT meeting_code FROM meeting_participant_attendance WHERE participant_identity=$3) AND meeting_code IN (SELECT join_code FROM meetings WHERE status='ended')))`, [req.params.id, user.id, `user-${user.id}`]);
    if (!result.rowCount) return res.status(404).send('Recording not found.');
    const recording = result.rows[0];
    if (recording.status !== 'ready') return res.status(409).send(`Recording is ${recording.status}. Please try again later.`);
    if (recording.public_url) return res.redirect(recording.public_url);
    if (!s3Client) return res.status(503).send('Recording storage is not configured.');
    const signedUrl = await getSignedUrl(s3Client, new GetObjectCommand({ Bucket: process.env.RECORDING_S3_BUCKET, Key: recording.object_key }), { expiresIn: 900 });
    return res.redirect(signedUrl);
  } catch (error) { console.error('Recording playback error:', error); return res.status(500).send('Could not open this recording.'); }
});

app.get('/api/whiteboards', async (req, res) => {
  try {
    const user = await getAuthenticatedUser(req);
    if (!user) return res.status(401).json({ message: 'Please log in.' });
    const result = await pool.query(`SELECT id, meeting_code, created_at FROM whiteboard_exports WHERE owner_id=$1 OR (meeting_code IN (SELECT meeting_code FROM meeting_participant_attendance WHERE participant_identity=$2) AND meeting_code IN (SELECT join_code FROM meetings WHERE status='ended')) ORDER BY created_at DESC`, [user.id, `user-${user.id}`]);
    return res.json({ whiteboards: result.rows });
  } catch (error) { console.error('Whiteboard list error:', error); return res.status(500).json({ message: 'Could not load whiteboard PDFs.' }); }
});
app.get('/api/whiteboards/:id', async (req, res) => {
  try {
    const user = await getAuthenticatedUser(req);
    if (!user) return res.status(401).json({ message: 'Please log in.' });
    const result = await pool.query(`SELECT file_path FROM whiteboard_exports WHERE id=$1 AND (owner_id=$2 OR (meeting_code IN (SELECT meeting_code FROM meeting_participant_attendance WHERE participant_identity=$3) AND meeting_code IN (SELECT join_code FROM meetings WHERE status='ended')))`, [req.params.id, user.id, `user-${user.id}`]);
    if (!result.rowCount || !fs.existsSync(result.rows[0].file_path)) return res.status(404).json({ message: 'Whiteboard PDF not found.' });
    return res.download(result.rows[0].file_path, `MeetSpace-whiteboard-${req.params.id}.pdf`);
  } catch (error) { console.error('Whiteboard download error:', error); return res.status(500).json({ message: 'Could not download the PDF.' }); }
});

app.post('/api/meetings/:code/whiteboard.pdf', (req, res, next) => {
  whiteboardUpload.single('file')(req, res, (err) => { if (err) return res.status(400).json({ message: 'Upload a PDF smaller than 12 MB.' }); next(); });
}, async (req, res) => {
  try {
    const user = await getAuthenticatedUser(req);
    if (!user) { if (req.file) fs.unlinkSync(req.file.path); return res.status(401).json({ message: 'Please log in.' }); }
    const meeting = await ownedMeeting(req.params.code, user.id);
    if (!meeting || !meeting.isOwner) { if (req.file) fs.unlinkSync(req.file.path); return res.status(403).json({ message: 'Only the teacher can save the class whiteboard.' }); }
    if (!req.file) return res.status(400).json({ message: 'Whiteboard PDF is missing.' });
    await pool.query('INSERT INTO whiteboard_exports (meeting_code, owner_id, file_path) VALUES ($1,$2,$3)', [meeting.join_code, user.id, req.file.path]);
    return res.status(201).json({ message: 'Whiteboard PDF saved.', fileName: path.basename(req.file.path) });
  } catch (error) { console.error('Whiteboard save error:', error); return res.status(500).json({ message: 'Could not save the whiteboard PDF.' }); }
});

app.post('/api/meetings', async (req, res) => {
  try {
    const user = await getAuthenticatedUser(req);
    if (!user) return res.status(401).json({ message: 'Please log in to create a meeting.' });

    const title = String(req.body?.title || '').trim();
    const scheduledAtRaw = req.body?.scheduledAt;
    const durationMinutes = Number(req.body?.durationMinutes || 45);
    const expectedStudents = Number(req.body?.expectedStudents || 30);

    if (!title || title.length > 150) return res.status(400).json({ message: 'Enter a class title (up to 150 characters).' });
    const scheduledAt = new Date(scheduledAtRaw);
    if (!scheduledAtRaw || Number.isNaN(scheduledAt.getTime())) return res.status(400).json({ message: 'Choose a valid meeting date and time.' });
    if (scheduledAt.getTime() <= Date.now()) return res.status(400).json({ message: 'Meeting date and time must be in the future.' });
    if (!Number.isInteger(durationMinutes) || durationMinutes < 5 || durationMinutes > 360) return res.status(400).json({ message: 'Duration must be between 5 and 360 minutes.' });
    if (!Number.isInteger(expectedStudents) || expectedStudents < 1 || expectedStudents > 1000) return res.status(400).json({ message: 'Expected students must be between 1 and 1000.' });

    const joinCode = crypto.randomBytes(12).toString('hex');
    const result = await pool.query(
      `INSERT INTO meetings (owner_id, title, join_code, scheduled_at, duration_minutes, expected_students, status)
       VALUES ($1,$2,$3,$4,$5,$6,'scheduled')
       RETURNING id, title, join_code, scheduled_at, duration_minutes, expected_students, status, created_at`,
      [user.id, title, joinCode, scheduledAt.toISOString(), durationMinutes, expectedStudents]
    );
    const m = result.rows[0];
    return res.status(201).json({ meeting: {
      id: m.id, title: m.title, code: m.join_code, scheduledAt: m.scheduled_at,
      durationMinutes: m.duration_minutes, expectedStudents: m.expected_students,
      status: m.status, joinUrl: `${getClientOrigin(req)}/meet/${m.join_code}`
    }});
  } catch (error) {
    console.error('Create meeting error:', error);
    return res.status(500).json({ message: 'Could not create the meeting. Check that the meetings table exists and its columns match server/schema.sql.' });
  }
});

app.get('/api/meetings', async (req, res) => {
  try {
    const user = await getAuthenticatedUser(req);
    if (!user) return res.status(401).json({ message: 'Please log in to view your meetings.' });
    const result = await pool.query(
      `SELECT id, title, join_code, scheduled_at, duration_minutes, expected_students, status, created_at
       FROM meetings WHERE (owner_id=$1 OR join_code IN (SELECT meeting_code FROM meeting_participant_attendance WHERE participant_identity=$2)) AND status <> 'ended' ORDER BY scheduled_at ASC`, [user.id, `user-${user.id}`]
    );
    const meetings = await Promise.all(result.rows.map(async (m) => {
      let participants = 0;
      if (m.status === 'live' && roomService) {
        try { participants = (await roomService.listParticipants(m.join_code)).length; } catch {}
      }
      return {
        id: m.id, title: m.title, code: m.join_code, scheduledAt: m.scheduled_at,
        durationMinutes: m.duration_minutes, expectedStudents: m.expected_students, participants,
        status: m.status, joinUrl: `${getClientOrigin(req)}/meet/${m.join_code}`
      };
    }));
    return res.json({ meetings });
  } catch (error) {
    console.error('List meetings error:', error);
    return res.status(500).json({ message: 'Could not load meetings.' });
  }
});

// Completed class history, including the recording/PDF identifiers and actual session timestamps.
app.get('/api/meetings/previous', async (req, res) => {
  try {
    const user = await getAuthenticatedUser(req);
    if (!user) return res.status(401).json({ message: 'Please log in to view previous classes.' });
    const result = await pool.query(`
      SELECT m.join_code, m.title, m.expected_students, m.started_at, m.ended_at,
        CASE WHEN m.started_at IS NOT NULL AND m.ended_at IS NOT NULL
          THEN GREATEST(1, ROUND(EXTRACT(EPOCH FROM (m.ended_at - m.started_at)) / 60))::int
          ELSE NULL END AS duration_minutes,
        (SELECT COUNT(*)::int FROM meeting_participant_attendance a WHERE a.meeting_code=m.join_code) AS participants_joined,
        (SELECT id FROM meeting_recordings r WHERE r.meeting_code=m.join_code AND r.owner_id=m.owner_id ORDER BY r.created_at DESC LIMIT 1) AS recording_id,
        (SELECT status FROM meeting_recordings r WHERE r.meeting_code=m.join_code AND r.owner_id=m.owner_id ORDER BY r.created_at DESC LIMIT 1) AS recording_status,
        (SELECT id FROM whiteboard_exports w WHERE w.meeting_code=m.join_code AND w.owner_id=m.owner_id ORDER BY w.created_at DESC LIMIT 1) AS whiteboard_id
      FROM meetings m WHERE (m.owner_id=$1 OR m.join_code IN (SELECT meeting_code FROM meeting_participant_attendance WHERE participant_identity=$2)) AND m.status='ended' ORDER BY m.ended_at DESC NULLS LAST, m.created_at DESC`, [user.id, `user-${user.id}`]);
    return res.json({ meetings: result.rows.map(m => ({
      id: m.join_code, code: m.join_code, title: m.title, students: m.participants_joined, status: 'Ended',
      startedAt: m.started_at, endedAt: m.ended_at,
      duration: m.duration_minutes ? `${m.duration_minutes} min` : null,
      recordingId: m.recording_id, recordingStatus: m.recording_status, whiteboardId: m.whiteboard_id
    })) });
  } catch (error) { console.error('Previous meetings error:', error); return res.status(500).json({ message: 'Could not load previous classes.' }); }
});

// Teachers may move a scheduled class to a new time: any time before it starts, or after it was missed.
// During the 10-minute start window the class has to be started (or deleted) instead.
app.patch('/api/meetings/:code/reschedule', async (req, res) => {
  try {
    const user = await getAuthenticatedUser(req);
    if (!user) return res.status(401).json({ message: 'Please log in to reschedule a meeting.' });
    const meeting = await ownedMeeting(req.params.code, user.id);
    if (!meeting) return res.status(404).json({ message: 'Meeting not found.' });
    if (!meeting.isOwner) return res.status(403).json({ message: 'Only the teacher who created this meeting can reschedule it.' });
    if (meeting.status !== 'scheduled') return res.status(409).json({ message: 'Only scheduled classes can be rescheduled.' });
    const scheduledTime = new Date(meeting.scheduled_at).getTime();
    if (Date.now() >= scheduledTime && !isMissedMeeting(meeting)) return res.status(409).json({ message: 'The start time has arrived. Start the class now, or delete it. Missed classes can be rescheduled.' });
    const scheduledAt = new Date(req.body?.scheduledAt);
    if (!req.body?.scheduledAt || Number.isNaN(scheduledAt.getTime())) return res.status(400).json({ message: 'Choose a valid date and time.' });
    if (scheduledAt.getTime() <= Date.now()) return res.status(400).json({ message: 'The new date and time must be in the future.' });
    const result = await pool.query(
      "UPDATE meetings SET scheduled_at=$1 WHERE join_code=$2 AND owner_id=$3 AND status='scheduled' RETURNING title, join_code, scheduled_at, duration_minutes, expected_students, status",
      [scheduledAt.toISOString(), meeting.join_code, user.id]
    );
    if (!result.rowCount) return res.status(409).json({ message: 'This class can no longer be rescheduled.' });
    const m = result.rows[0];
    return res.json({ message: 'Class rescheduled.', meeting: {
      title: m.title, code: m.join_code, scheduledAt: m.scheduled_at,
      durationMinutes: m.duration_minutes, expectedStudents: m.expected_students,
      status: m.status, joinUrl: `${getClientOrigin(req)}/meet/${m.join_code}`
    }});
  } catch (error) {
    console.error('Reschedule meeting error:', error);
    return res.status(500).json({ message: 'Could not reschedule the meeting.' });
  }
});

// Teachers may delete only meetings that have not started yet.
app.delete('/api/meetings/:code', async (req, res) => {
  try {
    const user = await getAuthenticatedUser(req);
    if (!user) return res.status(401).json({ message: 'Please log in to delete a meeting.' });
    const meeting = await ownedMeeting(req.params.code, user.id);
    if (!meeting) return res.status(404).json({ message: 'Meeting not found.' });
    if (!meeting.isOwner) return res.status(403).json({ message: 'Only the teacher who created this meeting can delete it.' });
    if (meeting.status !== 'scheduled') return res.status(409).json({ message: 'Only scheduled meetings can be deleted. End a live class instead.' });
    await pool.query("DELETE FROM meetings WHERE join_code=$1 AND owner_id=$2 AND status='scheduled'", [meeting.join_code, user.id]);
    return res.json({ message: 'Scheduled meeting deleted.' });
  } catch (error) {
    console.error('Delete meeting error:', error);
    return res.status(500).json({ message: 'Could not delete the scheduled meeting.' });
  }
});

// The meeting details can be opened from a shared invite URL.
app.get('/api/meetings/:code', async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT title, join_code, scheduled_at, duration_minutes, expected_students, status
       FROM meetings WHERE join_code=$1 AND status <> 'ended'`, [String(req.params.code || '')]
    );
    if (!result.rowCount) return res.status(404).json({ message: 'Meeting link is invalid or the meeting no longer exists.' });
    const m = result.rows[0];
    return res.json({ meeting: {
      title: m.title, code: m.join_code, scheduledAt: m.scheduled_at,
      durationMinutes: m.duration_minutes, expectedStudents: m.expected_students,
      status: m.status, joinUrl: `${getClientOrigin(req)}/meet/${m.join_code}`
    }});
  } catch (error) {
    console.error('Get meeting error:', error);
    return res.status(500).json({ message: 'Could not open this meeting.' });
  }
});

// ---- Account settings: profile name, profile picture, password, delete account ----
const sensitiveAccountLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 15, standardHeaders: 'draft-7', legacyHeaders: false, skipSuccessfulRequests: true, keyGenerator: (req) => `${req.ip}|${readSession(req)?.sub || ''}`, message: { message: 'Too many attempts. Please wait 15 minutes and try again.' } });
async function requireAccountUser(req, res, next) {
  try {
    const user = await getAuthenticatedUser(req);
    if (!user) return res.status(401).json({ message: 'Please log in.' });
    req.accountUser = user;
    next();
  } catch (error) { console.error('Account auth error:', error); return res.status(500).json({ message: 'Could not check your session.' }); }
}
function removeAvatarFiles(userId) {
  try {
    for (const file of fs.readdirSync(avatarDir)) if (file.startsWith(`user-${userId}.`)) fs.unlinkSync(path.join(avatarDir, file));
  } catch {}
}
function detectImageExtension(buffer) {
  if (buffer.length > 12 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return 'jpg';
  if (buffer.length > 12 && buffer[0] === 0x89 && buffer.toString('ascii', 1, 4) === 'PNG') return 'png';
  if (buffer.length > 12 && buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WEBP') return 'webp';
  return null;
}

// A logged-in person can view profile pictures (their own and, later, other participants').
app.get('/api/account/avatar/:id', async (req, res) => {
  try {
    const viewer = await getAuthenticatedUser(req);
    if (!viewer) return res.status(401).send('Please log in.');
    if (!/^\d+$/.test(String(req.params.id))) return res.status(404).send('Not found.');
    const found = await pool.query('SELECT avatar_path FROM users WHERE id=$1', [req.params.id]);
    const file = found.rowCount ? found.rows[0].avatar_path : null;
    if (!file || !fs.existsSync(file)) return res.status(404).send('No profile picture.');
    res.set('Cross-Origin-Resource-Policy', 'cross-origin');
    res.set('Cache-Control', 'private, max-age=86400');
    return res.sendFile(file);
  } catch (error) { console.error('Avatar read error:', error); return res.status(500).send('Could not load the picture.'); }
});

app.post('/api/account/avatar', requireAccountUser, (req, res, next) => {
  avatarUpload.single('file')(req, res, (err) => { if (err) return res.status(400).json({ message: 'Choose an image smaller than 2 MB.' }); next(); });
}, async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ message: 'Choose a picture to upload.' });
    const extension = detectImageExtension(req.file.buffer);
    if (!extension) return res.status(400).json({ message: 'Use a JPG, PNG or WebP picture.' });
    removeAvatarFiles(req.accountUser.id);
    const target = path.join(avatarDir, `user-${req.accountUser.id}.${extension}`);
    fs.writeFileSync(target, req.file.buffer);
    const updated = await pool.query('UPDATE users SET avatar_path=$2, avatar_updated_at=NOW() WHERE id=$1 RETURNING id,full_name,email,avatar_updated_at', [req.accountUser.id, target]);
    return res.json({ message: 'Profile picture updated.', user: publicUser(updated.rows[0]) });
  } catch (error) { console.error('Avatar save error:', error); return res.status(500).json({ message: 'Could not save the profile picture.' }); }
});

app.delete('/api/account/avatar', requireAccountUser, async (req, res) => {
  try {
    removeAvatarFiles(req.accountUser.id);
    const updated = await pool.query('UPDATE users SET avatar_path=NULL, avatar_updated_at=NULL WHERE id=$1 RETURNING id,full_name,email,avatar_updated_at', [req.accountUser.id]);
    return res.json({ message: 'Profile picture removed.', user: publicUser(updated.rows[0]) });
  } catch (error) { console.error('Avatar remove error:', error); return res.status(500).json({ message: 'Could not remove the profile picture.' }); }
});

app.patch('/api/account/profile', requireAccountUser, async (req, res) => {
  try {
    const name = String(req.body?.name || '').replace(/\s+/g, ' ').trim();
    if (name.length < 2 || name.length > 100) return res.status(400).json({ message: 'Enter a name between 2 and 100 characters.' });
    const updated = await pool.query('UPDATE users SET full_name=$2 WHERE id=$1 RETURNING id,full_name,email,avatar_updated_at', [req.accountUser.id, name]);
    return res.json({ message: 'Your name was updated.', user: publicUser(updated.rows[0]) });
  } catch (error) { console.error('Profile update error:', error); return res.status(500).json({ message: 'Could not update your name.' }); }
});

app.post('/api/account/password', sensitiveAccountLimiter, requireAccountUser, async (req, res) => {
  try {
    const currentPassword = String(req.body?.currentPassword || '');
    const newPassword = String(req.body?.newPassword || '');
    if (!currentPassword) return res.status(400).json({ message: 'Enter your current password.' });
    if (!passwordPattern.test(newPassword)) return res.status(400).json({ message: 'Password must be 8–72 characters and include uppercase, lowercase, a digit and a special character.' });
    const row = await pool.query('SELECT password_hash FROM users WHERE id=$1', [req.accountUser.id]);
    if (!row.rowCount || !(await bcrypt.compare(currentPassword, row.rows[0].password_hash))) return res.status(401).json({ message: 'Your current password is incorrect.' });
    if (await bcrypt.compare(newPassword, row.rows[0].password_hash)) return res.status(400).json({ message: 'Choose a password different from your current one.' });
    await pool.query('UPDATE users SET password_hash=$2 WHERE id=$1', [req.accountUser.id, await bcrypt.hash(newPassword, 12)]);
    return res.json({ message: 'Password changed.' });
  } catch (error) { console.error('Change password error:', error); return res.status(500).json({ message: 'Could not change the password.' }); }
});

// Permanently removes the account, its classes, chats, recordings and files. Needs the account password.
app.delete('/api/account', sensitiveAccountLimiter, requireAccountUser, async (req, res) => {
  try {
    const password = String(req.body?.password || '');
    if (!password) return res.status(400).json({ message: 'Enter your password to delete your account.' });
    const row = await pool.query('SELECT password_hash FROM users WHERE id=$1', [req.accountUser.id]);
    if (!row.rowCount || !(await bcrypt.compare(password, row.rows[0].password_hash))) return res.status(401).json({ message: 'That password is incorrect.' });
    const userId = req.accountUser.id;
    // Close any class this person is hosting, then collect the files that belong to the account.
    const owned = await pool.query("SELECT join_code, status FROM meetings WHERE owner_id=$1", [userId]);
    if (roomService) for (const m of owned.rows) if (m.status === 'live') await roomService.deleteRoom(m.join_code).catch(() => {});
    const recordings = await pool.query('SELECT object_key FROM meeting_recordings WHERE owner_id=$1', [userId]);
    const boards = await pool.query('SELECT file_path FROM whiteboard_exports WHERE owner_id=$1', [userId]);
    await pool.query('DELETE FROM meeting_participant_attendance WHERE participant_identity=$1', [`user-${userId}`]);
    await pool.query('DELETE FROM users WHERE id=$1', [userId]);
    removeAvatarFiles(userId);
    for (const b of boards.rows) { try { if (b.file_path) fs.unlinkSync(b.file_path); } catch {} }
    if (s3Client) for (const r of recordings.rows) { if (r.object_key) await s3Client.send(new DeleteObjectCommand({ Bucket: process.env.RECORDING_S3_BUCKET, Key: r.object_key })).catch(() => {}); }
    res.clearCookie('yoom_session', { httpOnly: true, secure: isProduction, sameSite: 'lax', path: '/' });
    return res.json({ message: 'Your account has been deleted.' });
  } catch (error) { console.error('Delete account error:', error); return res.status(500).json({ message: 'Could not delete your account.' }); }
});

app.listen(port, '0.0.0.0', () => console.log(`MeetSpace API listening on port ${port}`));
