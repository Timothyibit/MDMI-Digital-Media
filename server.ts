import express from 'express';
import { createServer as createViteServer } from 'vite';
import { GoogleGenAI } from '@google/genai';
import path from 'path';
import fs from 'fs';
import dotenv from 'dotenv';
import { fileURLToPath } from 'url';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Helper to convert 24kHz 16-bit Mono Linear PCM into standard RIFF WAV Buffer
function pcmToWav(
  pcmBuffer: Buffer,
  sampleRate = 24000,
  numChannels = 1,
  bitsPerSample = 16
): Buffer {
  const dataLength = pcmBuffer.length;
  const header = Buffer.alloc(44);

  // RIFF identifier
  header.write('RIFF', 0);
  // Overall file length minus 8 bytes
  header.writeUInt32LE(36 + dataLength, 4);
  // WAVE identifier
  header.write('WAVE', 8);
  // fmt subchunk identifier
  header.write('fmt ', 12);
  // subchunk1 size (16 for PCM)
  header.writeUInt32LE(16, 16);
  // audio format (1 = PCM)
  header.writeUInt16LE(1, 20);
  // number of channels
  header.writeUInt16LE(numChannels, 22);
  // sample rate
  header.writeUInt32LE(sampleRate, 24);
  // byte rate (sampleRate * numChannels * bitsPerSample / 8)
  header.writeUInt32LE(sampleRate * numChannels * (bitsPerSample / 8), 28);
  // block align (numChannels * bitsPerSample / 8)
  header.writeUInt16LE(numChannels * (bitsPerSample / 8), 32);
  // bits per sample
  header.writeUInt16LE(bitsPerSample, 34);
  // data subchunk identifier
  header.write('data', 36);
  // data chunk length
  header.writeUInt32LE(dataLength, 40);

  return Buffer.concat([header, pcmBuffer]);
}

// In-memory server-side cache for synthesized audio WAV buffers
const serverTtsCache = new Map<string, Buffer>();

function getTargetPort(): number {
  const portArgIndex = process.argv.indexOf('--port');
  if (portArgIndex !== -1 && process.argv[portArgIndex + 1]) {
    const val = parseInt(process.argv[portArgIndex + 1], 10);
    if (!isNaN(val) && val > 0) return val;
  }
  // AI Studio environment constraint: dev server must always run on port 3000 (nginx listens on 8080)
  return 3000;
}

async function startServer() {
  const app = express();
  const port = getTargetPort();
  const isProduction = process.env.NODE_ENV === 'production';

  app.use(express.json({ limit: '10mb' }));

  // Allow cross-origin API calls from native Capacitor Android/iOS WebViews (https://localhost / capacitor://localhost)
  app.use('/api', (req, res, next) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, PUT, DELETE, HEAD, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, Range, X-Requested-With');
    if (req.method === 'OPTIONS') {
      return res.status(204).end();
    }
    return next();
  });

  // AI Auto Text-to-Speech Endpoint using @google/genai gemini-3.1-flash-tts-preview
  app.post('/api/tts', async (req, res) => {
    try {
      const { text, voice = 'Kore', id } = req.body;
      if (!text || typeof text !== 'string') {
        return res.status(400).json({ error: 'Text content is required' });
      }

      // Check server cache first for instant millisecond response
      const cacheKey = id ? `${id}_${voice}` : `${voice}_${text.trim()}`;
      if (serverTtsCache.has(cacheKey)) {
        const cachedWav = serverTtsCache.get(cacheKey)!;
        res.setHeader('Content-Type', 'audio/wav');
        res.setHeader('Content-Length', cachedWav.length);
        res.setHeader('Cache-Control', 'public, max-age=86400');
        res.setHeader('X-Cache', 'HIT');
        return res.send(cachedWav);
      }

      // Trim text to a generous limit for audio narration
      const trimmedText = text.slice(0, 2500);

      const ai = new GoogleGenAI();
      const response = await ai.models.generateContent({
        model: 'gemini-3.1-flash-tts-preview',
        contents: [{ parts: [{ text: trimmedText }] }],
        config: {
          responseModalities: ['AUDIO'],
          speechConfig: {
            voiceConfig: {
              prebuiltVoiceConfig: { voiceName: voice }, // 'Kore', 'Puck', 'Charon', 'Fenrir', 'Zephyr'
            },
          },
        },
      });

      const base64Audio = response.candidates?.[0]?.content?.parts?.[0]?.inlineData?.data;
      if (!base64Audio) {
        return res.status(500).json({ error: 'No audio returned from Gemini TTS' });
      }

      const pcmBuffer = Buffer.from(base64Audio, 'base64');
      const wavBuffer = pcmToWav(pcmBuffer, 24000, 1, 16);

      // Store in server memory cache
      if (serverTtsCache.size > 200) {
        // Evict oldest entries if cache grows large
        const firstKey = serverTtsCache.keys().next().value;
        if (firstKey) serverTtsCache.delete(firstKey);
      }
      serverTtsCache.set(cacheKey, wavBuffer);

      res.setHeader('Content-Type', 'audio/wav');
      res.setHeader('Content-Length', wavBuffer.length);
      res.setHeader('Cache-Control', 'public, max-age=86400');
      res.setHeader('X-Cache', 'MISS');
      res.send(wavBuffer);
    } catch (err: any) {
      const isQuotaError =
        err?.status === 429 ||
        err?.code === 429 ||
        err?.message?.includes('429') ||
        err?.message?.includes('RESOURCE_EXHAUSTED') ||
        err?.message?.includes('quota');

      if (isQuotaError) {
        console.warn('Notice: Gemini TTS free-tier daily quota limit reached (10/day). Client will use native device speech synthesis.');
        return res.status(429).json({
          error: 'QUOTA_EXCEEDED',
          message: 'Gemini TTS daily quota reached (10 requests/day on free tier). Seamlessly falling back to native voice.',
          retryAfter: 30,
        });
      }

      console.warn('Notice: TTS generation error:', err?.message || err);
      res.status(500).json({ error: err.message || 'Error generating AI TTS audio' });
    }
  });

  // Dedicated Privacy Policy Route for Google Play Store Compliance
  app.get('/privacy', (_req, res) => {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.send(`<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Privacy Policy - MDMI Devotionals</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif; line-height: 1.6; color: #1f2937; max-width: 800px; margin: 0 auto; padding: 2rem 1rem; background-color: #f9fafb; }
    .card { background: #ffffff; border-radius: 12px; padding: 2rem; box-shadow: 0 4px 6px -1px rgba(0,0,0,0.05), 0 2px 4px -2px rgba(0,0,0,0.05); border: 1px solid #e5e7eb; }
    h1 { color: #111827; font-size: 1.75rem; margin-top: 0; }
    h2 { color: #374151; font-size: 1.25rem; margin-top: 1.75rem; border-bottom: 1px solid #f3f4f6; padding-bottom: 0.5rem; }
    p, li { color: #4b5563; font-size: 0.95rem; }
    ul { padding-left: 1.5rem; }
    .footer { margin-top: 2rem; font-size: 0.85rem; color: #6b7280; text-align: center; }
    .badge { display: inline-block; background-color: #ecfdf5; color: #047857; padding: 0.25rem 0.5rem; border-radius: 6px; font-size: 0.8rem; font-weight: 600; margin-bottom: 1rem; }
  </style>
</head>
<body>
  <div class="card">
    <span class="badge">Official Policy</span>
    <h1>Privacy Policy for MDMI Devotionals</h1>
    <p><strong>Effective Date:</strong> November 9, 2026</p>
    <p>The Master's Discipleship Ministries Inc. ("MDMI", "we", "us", or "our") is dedicated to protecting your privacy and spiritual journey. This Privacy Policy explains how information is collected, used, and safeguarded when using the <strong>MDMI Devotionals</strong> mobile application and web services.</p>
    
    <h2>1. Information We Collect</h2>
    <p>MDMI Devotionals is built with privacy-first principles. We collect only what is essential for application functionality:</p>
    <ul>
      <li><strong>Account Information:</strong> If you choose to sign in via Google Authentication or email, we receive your name, email address, and profile photo provided by Google Identity Services to sync your personal bookmarks, journal entries, and devotional reflections.</li>
      <li><strong>Spiritual Journal & Bookmarks:</strong> Your personal prayer points, notes, and reading reflections are stored privately in your personal account partition in Google Cloud Firestore.</li>
      <li><strong>Device Push Tokens:</strong> With your explicit consent, we register an anonymous Firebase Cloud Messaging (FCM) push token to deliver scheduled prayer watches, morning devotional alerts, and ministry announcements.</li>
    </ul>

    <h2>2. Information We Do NOT Collect</h2>
    <ul>
      <li>We do <strong>not</strong> sell, rent, or monetize your personal data.</li>
      <li>We do <strong>not</strong> serve third-party commercial advertisements.</li>
      <li>We do <strong>not</strong> track your physical location (GPS coordinates).</li>
      <li>We do <strong>not</strong> collect financial, health, or sensitive demographic information.</li>
    </ul>

    <h2>3. Audio Narration & AI Services</h2>
    <p>Our audio narration feature uses Google Gemini API to synthesize spoken devotionals. No personal user data or listening habits are shared with external AI training systems.</p>

    <h2>4. Data Storage and Security</h2>
    <p>All data is transmitted securely using Industry-standard Transport Layer Security (HTTPS/TLS) encryption. User profiles and private notes are protected by Google Firebase Firestore security rules, ensuring only authenticated users can access their own private journal entries.</p>

    <h2>5. Data Deletion and User Rights</h2>
    <p>You have full ownership of your data. You may delete individual journal entries, reading logs, and saved bookmarks at any time from within the app. To request permanent deletion of your account and all associated cloud records, contact our ministry administration at <strong>themastersmdmi.dev@gmail.com</strong>.</p>

    <h2>6. Children's Privacy</h2>
    <p>MDMI Devotionals is designed for general audiences and does not knowingly collect personal information from children under 13.</p>

    <h2>7. Contact Us & Developer Information</h2>
    <p>For questions, support, or privacy inquiries regarding MDMI Devotionals, please contact:</p>
    <p><strong>The Master's Discipleship Ministries Inc. (MDMI)</strong><br>
    Email: <a href="mailto:themastersmdmi.dev@gmail.com">themastersmdmi.dev@gmail.com</a></p>
    <p><strong>Application Engineering & Technology Partner:</strong><br>
    Built by <strong>T-J Tech</strong><br>
    LinkedIn: <a href="https://www.linkedin.com/company/t-j-tech" target="_blank" rel="noopener noreferrer">https://www.linkedin.com/company/t-j-tech</a></p>
  </div>
  <div class="footer">
    &copy; 2026 The Master's Discipleship Ministries Inc. Built by <a href="https://www.linkedin.com/company/t-j-tech" target="_blank" rel="noopener noreferrer" style="color: #4b5563; font-weight: 600;">T-J Tech</a>. All rights reserved.
  </div>
</body>
</html>`);
  });

  // Audio Streaming Proxy Endpoint for external audio links (e.g., Google Drive, Dropbox, external CDNs)
  app.get('/api/proxy-audio', async (req, res) => {
    try {
      const rawUrl = req.query.url as string;
      if (!rawUrl || typeof rawUrl !== 'string') {
        return res.status(400).json({ error: 'Audio URL parameter is required' });
      }

      let targetUrl = rawUrl.trim();
      if (!/^https?:\/\//i.test(targetUrl)) {
        targetUrl = 'https://' + targetUrl;
      }

      // Handle Google Drive links specifically
      const gdriveMatch = targetUrl.match(/drive\.google\.com\/(?:file\/d\/|open\?id=|uc\?id=)([a-zA-Z0-9_-]+)/i);
      if (gdriveMatch && gdriveMatch[1]) {
        targetUrl = `https://drive.usercontent.google.com/download?id=${gdriveMatch[1]}&export=download&confirm=t`;
      }

      const clientHeaders: Record<string, string> = {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
        Accept: 'audio/*, */*',
      };

      if (req.headers.range) {
        clientHeaders['Range'] = req.headers.range;
      }

      const remoteRes = await fetch(targetUrl, {
        headers: clientHeaders,
        redirect: 'follow',
      });

      if (!remoteRes.ok && remoteRes.status !== 206) {
        // If google drive usercontent failed, try docs.google.com uc export
        if (gdriveMatch && gdriveMatch[1]) {
          const fallbackUrl = `https://docs.google.com/uc?export=download&id=${gdriveMatch[1]}`;
          const fallbackRes = await fetch(fallbackUrl, {
            headers: clientHeaders,
            redirect: 'follow',
          });
          if (fallbackRes.ok || fallbackRes.status === 206) {
            const ct = fallbackRes.headers.get('content-type') || 'audio/mpeg';
            const cl = fallbackRes.headers.get('content-length');
            const cr = fallbackRes.headers.get('content-range');
            res.status(fallbackRes.status);
            res.setHeader('Content-Type', ct.startsWith('text/html') ? 'audio/mpeg' : ct);
            res.setHeader('Accept-Ranges', 'bytes');
            res.setHeader('Access-Control-Allow-Origin', '*');
            res.setHeader('Cache-Control', 'public, max-age=86400');
            if (cl) res.setHeader('Content-Length', cl);
            if (cr) res.setHeader('Content-Range', cr);
            if (!fallbackRes.body) return res.end();
            const buffer = Buffer.from(await fallbackRes.arrayBuffer());
            return res.send(buffer);
          }
        }

        return res.status(remoteRes.status).json({
          error: `Remote audio host responded with status ${remoteRes.status}`,
        });
      }

      const contentType = remoteRes.headers.get('content-type') || 'audio/mpeg';
      const contentLength = remoteRes.headers.get('content-length');
      const contentRange = remoteRes.headers.get('content-range');
      const acceptRanges = remoteRes.headers.get('accept-ranges') || 'bytes';

      res.status(remoteRes.status);
      res.setHeader('Content-Type', contentType.startsWith('text/html') ? 'audio/mpeg' : contentType);
      res.setHeader('Accept-Ranges', acceptRanges);
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Range');
      res.setHeader('Cache-Control', 'public, max-age=86400');

      if (contentLength) res.setHeader('Content-Length', contentLength);
      if (contentRange) res.setHeader('Content-Range', contentRange);

      if (!remoteRes.body) {
        return res.end();
      }

      const reader = remoteRes.body.getReader();
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          res.write(value);
        }
      } catch (streamErr) {
        // Client disconnect or stream end
      } finally {
        res.end();
      }
    } catch (err: any) {
      console.warn('Proxy audio error:', err?.message || err);
      if (!res.headersSent) {
        res.status(500).json({ error: 'Failed to proxy audio file' });
      }
    }
  });

  // -------------------------------------------------------------
  // Backend Notification & Push Registry (Web, Android, iOS)
  // -------------------------------------------------------------
  const appletConfigPath = path.join(__dirname, 'firebase-applet-config.json');
  let appletProjectId = 'gen-lang-client-0398777759';
  let appletDatabaseId = '(default)';
  try {
    if (fs.existsSync(appletConfigPath)) {
      const parsedCfg = JSON.parse(fs.readFileSync(appletConfigPath, 'utf8'));
      if (parsedCfg.projectId) appletProjectId = parsedCfg.projectId;
      if (parsedCfg.firestoreDatabaseId) appletDatabaseId = parsedCfg.firestoreDatabaseId;
    }
  } catch {
    // fallback to defaults
  }

  interface RegisteredDevice {
    id: string;
    platform: 'web' | 'android' | 'ios';
    permission: 'granted' | 'denied' | 'default';
    token?: string;
    userId?: string;
    userGroup?: string;
    emailVerified?: boolean;
    isAdmin?: boolean;
    userAgent?: string;
    registeredAt: string;
    lastActiveAt: string;
  }

  const registeredDevices = new Map<string, RegisteredDevice>();
  const dispatchedNotifIds = new Set<string>();
  const firingScheduleLock = new Set<string>();

  function rememberDispatchedId(id: string) {
    if (!id) return;
    dispatchedNotifIds.add(id);
    if (dispatchedNotifIds.size > 1000) {
      const first = dispatchedNotifIds.values().next().value;
      if (first) dispatchedNotifIds.delete(first);
    }
  }

  // Register device permissions and push tokens from client
  app.post('/api/notifications/register', (req, res) => {
    try {
      const {
        platform = 'web',
        permission = 'default',
        token,
        userId,
        userGroup,
        emailVerified,
        isAdmin,
        userAgent,
        deviceId,
      } = req.body;

      const id =
        deviceId ||
        (token
          ? `tok_${token.slice(-12)}`
          : `dev_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`);

      const existing = registeredDevices.get(id);
      const deviceData: RegisteredDevice = {
        id,
        platform: ['web', 'android', 'ios'].includes(platform) ? platform : 'web',
        permission: ['granted', 'denied', 'default'].includes(permission) ? permission : 'default',
        token: token || existing?.token || undefined,
        userId: userId || existing?.userId || undefined,
        userGroup: userGroup || existing?.userGroup || 'all',
        emailVerified: typeof emailVerified === 'boolean' ? emailVerified : existing?.emailVerified,
        isAdmin: typeof isAdmin === 'boolean' ? isAdmin : existing?.isAdmin,
        userAgent: userAgent || req.headers['user-agent'] || 'Unknown client',
        registeredAt: existing?.registeredAt || new Date().toISOString(),
        lastActiveAt: new Date().toISOString(),
      };

      registeredDevices.set(id, deviceData);

      return res.json({
        success: true,
        deviceId: id,
        platform: deviceData.platform,
        permission: deviceData.permission,
        totalActiveDevices: registeredDevices.size,
        message: `Notification permissions acknowledged for ${deviceData.platform.toUpperCase()} client.`,
      });
    } catch (err: any) {
      console.warn('Notification registration error:', err?.message);
      return res.status(500).json({ error: 'Failed to register notification client' });
    }
  });

  // -------------------------------------------------------------
  // Google Auth & Firestore REST Helpers
  // -------------------------------------------------------------
  let cachedFcmAuth: { accessToken: string; projectId: string; expiresAt: number } | null = null;

  async function getFcmAuth(): Promise<{ accessToken: string; projectId: string } | null> {
    try {
      if (cachedFcmAuth && cachedFcmAuth.expiresAt > Date.now() + 60000) {
        return { accessToken: cachedFcmAuth.accessToken, projectId: cachedFcmAuth.projectId };
      }

      const { GoogleAuth } = await import('google-auth-library');
      let credentials: any = null;

      const saPath = path.join(__dirname, 'service-account.json');
      if (fs.existsSync(saPath)) {
        try {
          credentials = JSON.parse(fs.readFileSync(saPath, 'utf8'));
        } catch (e) {
          console.warn('Failed parsing service-account.json:', e);
        }
      }

      if (!credentials) {
        const envKey =
          process.env.FIREBASE_SERVICE_ACCOUNT_KEY || process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
        if (envKey) {
          try {
            credentials =
              typeof envKey === 'string' && envKey.trim().startsWith('{')
                ? JSON.parse(envKey)
                : null;
          } catch {}
        }
      }

      const projectId = credentials?.project_id || appletProjectId;

      const googleAuth = new GoogleAuth({
        credentials: credentials
          ? {
              client_email: credentials.client_email,
              private_key: credentials.private_key,
            }
          : undefined,
        projectId,
        scopes: [
          'https://www.googleapis.com/auth/firebase.messaging',
          'https://www.googleapis.com/auth/datastore',
        ],
      });

      const client = await googleAuth.getClient();
      const tokenObj = await client.getAccessToken();
      const accessToken = typeof tokenObj === 'string' ? tokenObj : tokenObj?.token;
      if (!accessToken) return null;

      cachedFcmAuth = {
        accessToken,
        projectId,
        expiresAt: Date.now() + 45 * 60 * 1000,
      };
      return { accessToken, projectId };
    } catch (err: any) {
      console.info('FCM Auth check note:', err?.message || err);
      return null;
    }
  }

  function toFirestoreValue(val: any): any {
    if (val === null || val === undefined) return { nullValue: null };
    if (val instanceof Date) return { timestampValue: val.toISOString() };
    if (typeof val === 'string') return { stringValue: val };
    if (typeof val === 'boolean') return { booleanValue: val };
    if (typeof val === 'number') {
      return Number.isInteger(val) ? { integerValue: String(val) } : { doubleValue: val };
    }
    if (Array.isArray(val)) {
      return { arrayValue: { values: val.map((item) => toFirestoreValue(item)) } };
    }
    if (typeof val === 'object') {
      const fields: Record<string, any> = {};
      for (const [k, v] of Object.entries(val)) {
        if (v !== undefined) fields[k] = toFirestoreValue(v);
      }
      return { mapValue: { fields } };
    }
    return { stringValue: String(val) };
  }

  function fromFirestoreValue(val: any): any {
    if (!val || typeof val !== 'object') return undefined;
    if ('nullValue' in val) return null;
    if ('stringValue' in val) return val.stringValue;
    if ('booleanValue' in val) return val.booleanValue;
    if ('integerValue' in val) return parseInt(val.integerValue, 10);
    if ('doubleValue' in val) return val.doubleValue;
    if ('timestampValue' in val) return val.timestampValue;
    if ('arrayValue' in val) {
      return Array.isArray(val.arrayValue?.values)
        ? val.arrayValue.values.map((v: any) => fromFirestoreValue(v))
        : [];
    }
    if ('mapValue' in val) {
      const out: Record<string, any> = {};
      const fields = val.mapValue?.fields || {};
      for (const [k, v] of Object.entries(fields)) {
        out[k] = fromFirestoreValue(v);
      }
      return out;
    }
    return undefined;
  }

  function fromFirestoreDoc(docItem: any): Record<string, any> {
    const out: Record<string, any> = {};
    const fields = docItem?.fields || {};
    for (const [k, v] of Object.entries(fields)) {
      out[k] = fromFirestoreValue(v);
    }
    if (docItem?.name) {
      out.id = docItem.name.split('/').pop();
    }
    if (!out.createdAt && docItem?.createTime) {
      out.createdAt = docItem.createTime;
    }
    return out;
  }

  function firestoreDocBaseUrl(projectId: string) {
    return `https://firestore.googleapis.com/v1/projects/${projectId}/databases/${appletDatabaseId}/documents`;
  }

  async function firestoreListDocs(collectionId: string, pageSize = 100): Promise<any[]> {
    const authData = await getFcmAuth();
    if (!authData) return [];
    try {
      const url = `${firestoreDocBaseUrl(authData.projectId)}/${collectionId}?pageSize=${pageSize}`;
      const res = await fetch(url, {
        headers: { Authorization: `Bearer ${authData.accessToken}` },
        signal: AbortSignal.timeout(8000),
      });
      if (!res.ok) return [];
      const data = await res.json();
      return Array.isArray(data.documents) ? data.documents : [];
    } catch {
      return [];
    }
  }

  async function firestoreRunQuery(structuredQuery: Record<string, any>): Promise<any[]> {
    const authData = await getFcmAuth();
    if (!authData) return [];
    try {
      const url = `${firestoreDocBaseUrl(authData.projectId)}:runQuery`;
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${authData.accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ structuredQuery }),
        signal: AbortSignal.timeout(8000),
      });
      if (!res.ok) return [];
      const rows = await res.json();
      if (!Array.isArray(rows)) return [];
      return rows.map((r: any) => r.document).filter(Boolean);
    } catch {
      return [];
    }
  }

  async function firestoreSetDoc(
    collectionId: string,
    docId: string,
    fieldsObj: Record<string, any>,
    overwrite = true
  ): Promise<boolean> {
    const authData = await getFcmAuth();
    if (!authData) return false;
    try {
      const cleanFields: Record<string, any> = {};
      for (const [k, v] of Object.entries(fieldsObj)) {
        if (v !== undefined) cleanFields[k] = toFirestoreValue(v);
      }
      const querySuffix = overwrite ? '' : '?currentDocument.exists=false';
      const url = `${firestoreDocBaseUrl(authData.projectId)}/${collectionId}/${encodeURIComponent(
        docId
      )}${querySuffix}`;
      const res = await fetch(url, {
        method: 'PATCH',
        headers: {
          Authorization: `Bearer ${authData.accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ fields: cleanFields }),
        signal: AbortSignal.timeout(8000),
      });
      return res.ok;
    } catch {
      return false;
    }
  }

  async function firestorePatchDoc(
    collectionId: string,
    docId: string,
    fieldsObj: Record<string, any>
  ): Promise<boolean> {
    const authData = await getFcmAuth();
    if (!authData) return false;
    try {
      const cleanFields: Record<string, any> = {};
      const fieldPaths: string[] = [];
      for (const [k, v] of Object.entries(fieldsObj)) {
        if (v !== undefined) {
          cleanFields[k] = toFirestoreValue(v);
          fieldPaths.push(`updateMask.fieldPaths=${encodeURIComponent(k)}`);
        }
      }
      if (fieldPaths.length === 0) return true;
      const url = `${firestoreDocBaseUrl(authData.projectId)}/${collectionId}/${encodeURIComponent(
        docId
      )}?${fieldPaths.join('&')}`;
      const res = await fetch(url, {
        method: 'PATCH',
        headers: {
          Authorization: `Bearer ${authData.accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ fields: cleanFields }),
        signal: AbortSignal.timeout(8000),
      });
      return res.ok;
    } catch {
      return false;
    }
  }

  async function firestoreDeleteDoc(collectionId: string, docId: string): Promise<boolean> {
    const authData = await getFcmAuth();
    if (!authData) return false;
    try {
      const url = `${firestoreDocBaseUrl(authData.projectId)}/${collectionId}/${encodeURIComponent(docId)}`;
      const res = await fetch(url, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${authData.accessToken}` },
        signal: AbortSignal.timeout(8000),
      });
      return res.ok;
    } catch {
      return false;
    }
  }

  // -------------------------------------------------------------
  // Production FCM v1 Push Messaging Engine (Targeted + Pruned)
  // -------------------------------------------------------------
  interface FcmTargetFilter {
    targetGroup?: string;
    targetUserId?: string;
    targetUserIds?: string[];
  }

  interface TokenCandidate {
    token: string;
    docId?: string;
    userId?: string;
    userGroup?: string;
    emailVerified?: boolean;
    isAdmin?: boolean;
  }

  function matchesTargetFilter(candidate: TokenCandidate, filter?: FcmTargetFilter): boolean {
    if (!filter) return true;
    if (filter.targetUserId) {
      return Boolean(candidate.userId && candidate.userId === filter.targetUserId);
    }
    if (filter.targetUserIds && filter.targetUserIds.length > 0) {
      return Boolean(candidate.userId && filter.targetUserIds.includes(candidate.userId));
    }
    const grp = filter.targetGroup;
    if (!grp || grp === 'all') return true;
    if (grp === 'verified') return candidate.emailVerified === true;
    if (grp === 'unverified') return candidate.emailVerified === false;
    if (grp === 'admins') return candidate.isAdmin === true;
    return candidate.userGroup === grp;
  }

  async function collectTargetFcmTokens(filter?: FcmTargetFilter): Promise<TokenCandidate[]> {
    const byToken = new Map<string, TokenCandidate>();

    for (const dev of registeredDevices.values()) {
      if (dev.token && dev.permission !== 'denied') {
        byToken.set(dev.token, {
          token: dev.token,
          docId: dev.id,
          userId: dev.userId,
          userGroup: dev.userGroup,
          emailVerified: dev.emailVerified,
          isAdmin: dev.isAdmin,
        });
      }
    }

    const docs = await firestoreListDocs('device_tokens', 500);
    for (const docItem of docs) {
      const parsed = fromFirestoreDoc(docItem);
      const tok = parsed.token;
      if (!tok || parsed.permission === 'denied') continue;
      byToken.set(tok, {
        token: tok,
        docId: parsed.deviceId || parsed.id,
        userId: parsed.userId || undefined,
        userGroup: parsed.userGroup || undefined,
        emailVerified: typeof parsed.emailVerified === 'boolean' ? parsed.emailVerified : undefined,
        isAdmin: typeof parsed.isAdmin === 'boolean' ? parsed.isAdmin : undefined,
      });
    }

    return Array.from(byToken.values()).filter((c) => matchesTargetFilter(c, filter));
  }

  // Dispatch High-Priority FCM v1 Push in bounded parallel batches + prune dead tokens
  async function dispatchFcmToAllDevices(
    title: string,
    body: string,
    dataPayload: Record<string, any> = {},
    targetFilter?: FcmTargetFilter
  ) {
    const candidates = await collectTargetFcmTokens(targetFilter);

    if (candidates.length === 0) {
      console.info(
        '[FCM] No matching registered device tokens for target. Notification persisted in Firestore.'
      );
      return { totalTokens: 0, delivered: 0, pruned: 0, fcmActive: true };
    }

    const authData = await getFcmAuth();
    if (!authData) {
      console.warn('[FCM] Service Account not authenticated. Cannot dispatch remote push.');
      return { totalTokens: candidates.length, delivered: 0, pruned: 0, fcmActive: false };
    }

    const stringData: Record<string, string> = {
      title: String(title || ''),
      body: String(body || ''),
    };
    for (const [k, v] of Object.entries(dataPayload)) {
      if (v !== undefined && v !== null) {
        stringData[k] = typeof v === 'string' ? v : JSON.stringify(v);
      }
    }

    let delivered = 0;
    let pruned = 0;
    const batchSize = 10;

    for (let i = 0; i < candidates.length; i += batchSize) {
      const chunk = candidates.slice(i, i + batchSize);
      await Promise.allSettled(
        chunk.map(async (candidate) => {
          try {
            const res = await fetch(
              `https://fcm.googleapis.com/v1/projects/${authData.projectId}/messages:send`,
              {
                method: 'POST',
                headers: {
                  Authorization: `Bearer ${authData.accessToken}`,
                  'Content-Type': 'application/json',
                },
                body: JSON.stringify({
                  message: {
                    token: candidate.token,
                    notification: { title, body },
                    android: {
                      priority: 'high',
                      notification: {
                        channelId: 'mdmi_channel',
                        sound: 'default',
                        icon: 'ic_stat_mdmi_logo',
                        color: '#5E72E4',
                        priority: 'high',
                        visibility: 'public',
                        defaultSound: true,
                        defaultVibrateTimings: true,
                      },
                    },
                    data: stringData,
                  },
                }),
                signal: AbortSignal.timeout(8000),
              }
            );

            if (res.ok) {
              delivered++;
            } else {
              const errText = await res.text();
              if (
                res.status === 404 ||
                errText.includes('UNREGISTERED') ||
                errText.includes('NOT_FOUND')
              ) {
                pruned++;
                if (candidate.docId) {
                  registeredDevices.delete(candidate.docId);
                  firestoreDeleteDoc('device_tokens', candidate.docId).catch(() => {});
                }
              } else {
                console.info(`[FCM] Token response (${res.status}):`, errText.slice(0, 140));
              }
            }
          } catch (e: any) {
            console.info('[FCM] Send error:', e?.message);
          }
        })
      );
    }

    console.log(
      `[FCM Push Result] Delivered ${delivered}/${candidates.length} (pruned ${pruned} stale tokens).`
    );
    return { totalTokens: candidates.length, delivered, pruned, fcmActive: true };
  }

  // Query notification status and device counts (merges in-memory and Firestore device_tokens)
  app.get('/api/notifications/status', async (_req, res) => {
    const mergedMap = new Map<string, { platform: string; permission: string; hasToken: boolean }>();
    for (const d of registeredDevices.values()) {
      mergedMap.set(d.id, {
        platform: d.platform,
        permission: d.permission,
        hasToken: Boolean(d.token),
      });
    }
    const firestoreDevices = await firestoreListDocs('device_tokens', 500).catch(() => []);
    for (const docItem of firestoreDevices) {
      const parsed = fromFirestoreDoc(docItem);
      const id = parsed.deviceId || parsed.id;
      if (!id) continue;
      mergedMap.set(id, {
        platform: parsed.platform || 'android',
        permission: parsed.permission || 'default',
        hasToken: Boolean(parsed.token),
      });
    }

    const devices = Array.from(mergedMap.values());
    const counts = {
      total: devices.length,
      web: devices.filter((d) => d.platform === 'web').length,
      android: devices.filter((d) => d.platform === 'android').length,
      ios: devices.filter((d) => d.platform === 'ios').length,
      granted: devices.filter((d) => d.permission === 'granted').length,
      withFcmToken: devices.filter((d) => d.hasToken).length,
    };

    const fcmAuth = await getFcmAuth();
    const hasServiceAccount =
      Boolean(fcmAuth) ||
      fs.existsSync(path.join(__dirname, 'service-account.json')) ||
      Boolean(process.env.FIREBASE_SERVICE_ACCOUNT_KEY) ||
      Boolean(process.env.FIREBASE_SERVICE_ACCOUNT_JSON);

    return res.json({
      status: 'online',
      counts,
      supportedPlatforms: ['web', 'android', 'ios'],
      fcm: {
        engine: 'FCM HTTP v1 High-Priority Push',
        serviceAccountConfigured: hasServiceAccount,
        status: hasServiceAccount
          ? 'ACTIVE (Ready to push to closed/killed apps)'
          : 'NEEDS_CREDENTIALS',
      },
      features: {
        webPush: true,
        localChimes: true,
        inAppHistory: true,
        backgroundSync: true,
        closedAppWakeup: hasServiceAccount,
      },
    });
  });

  // Test push notification endpoint - dispatches High-Priority payload via FCM
  app.post('/api/notifications/test-push', async (req, res) => {
    try {
      const {
        title = 'Daily Word Available',
        body = "Today's meditation from The Master's Discipleship Ministries is ready.",
        platform = 'android',
        devotionalId,
        targetUserId,
      } = req.body;

      const fcmResult = await dispatchFcmToAllDevices(
        title,
        body,
        {
          notificationId: `test_${Date.now()}`,
          devotionalId: devotionalId || 'daily-devotional',
          type: 'broadcast',
          platform,
        },
        targetUserId ? { targetUserId } : undefined
      );

      return res.json({
        success: true,
        message: `High-priority notification processed via FCM for ${platform.toUpperCase()}`,
        fcm: fcmResult,
      });
    } catch {
      return res.status(500).json({ error: 'Failed to dispatch test notification' });
    }
  });

  // Admin broadcast push endpoint - persists to Firestore if missing + dispatches targeted FCM
  app.post('/api/notifications/broadcast', async (req, res) => {
    try {
      const {
        id,
        title,
        body,
        type = 'broadcast',
        devotionalId,
        createdBy,
        targetGroup = 'all',
        targetUserIds,
        targetUserId,
        ttlHours,
        expiresAt,
      } = req.body;

      if (!title || !body) {
        return res.status(400).json({ error: 'Notification title and body are required' });
      }

      const broadcastId =
        id || `bcast_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      rememberDispatchedId(broadcastId);

      const nowDate = new Date();
      const nowIso = nowDate.toISOString();
      const computedExpiresAt =
        expiresAt ||
        (ttlHours && Number(ttlHours) > 0
          ? new Date(nowDate.getTime() + Number(ttlHours) * 3600 * 1000).toISOString()
          : null);

      // Ensure Firestore notifications collection has this doc if client wasn't able to write it directly
      if (targetUserId) {
        await firestoreSetDoc(
          `users/${encodeURIComponent(targetUserId)}/notifications`,
          broadcastId,
          {
            title,
            body,
            type: type || 'broadcast',
            devotionalId: devotionalId || null,
            createdBy: createdBy || 'Ministry Overseer',
            createdAt: nowDate,
            read: false,
            targetGroup: 'personal',
            targetUserId,
            expiresAt: computedExpiresAt,
            isPersonal: true,
          },
          true
        ).catch(() => false);
      } else {
        await firestoreSetDoc(
          'notifications',
          broadcastId,
          {
            title,
            body,
            type: type || 'broadcast',
            devotionalId: devotionalId || null,
            createdBy: createdBy || 'Ministry Overseer',
            createdAt: nowDate,
            targetGroup: targetGroup || 'all',
            targetUserIds: Array.isArray(targetUserIds) ? targetUserIds : null,
            expiresAt: computedExpiresAt,
            ttlHours: ttlHours ? Number(ttlHours) : null,
          },
          true
        ).catch(() => false);
      }

      const fcmResult = await dispatchFcmToAllDevices(
        title,
        body,
        {
          notificationId: broadcastId,
          devotionalId: devotionalId || '',
          type: type || 'broadcast',
          createdBy: createdBy || 'Ministry Overseer',
          targetGroup: targetGroup || 'all',
        },
        {
          targetGroup: targetGroup || 'all',
          targetUserId,
          targetUserIds: Array.isArray(targetUserIds) ? targetUserIds : undefined,
        }
      );

      console.log(
        `[Push Broadcast] Dispatched "${title}" [${targetGroup}] by ${createdBy || 'Admin'}. FCM:`,
        fcmResult
      );

      return res.json({
        success: true,
        broadcastId,
        activeDevicesCount: registeredDevices.size,
        fcm: fcmResult,
        timestamp: nowIso,
        message: 'Broadcast persisted and dispatched across matching devices',
      });
    } catch {
      return res.status(500).json({ error: 'Failed to synchronize broadcast' });
    }
  });

  // Watch newest Firestore notifications via time-windowed timestampValue query + string fallback
  // (avoids Firestore mixed Timestamp-vs-String sort hiding new serverTimestamp() docs below limit:25)
  let watcherInitialized = false;
  setInterval(async () => {
    try {
      const now = Date.now();
      const cutoffIso = new Date(now - 10 * 60 * 1000).toISOString();
      const [recentTimestampDocs, recentOrderDocs] = await Promise.all([
        firestoreRunQuery({
          from: [{ collectionId: 'notifications' }],
          where: {
            fieldFilter: {
              field: { fieldPath: 'createdAt' },
              op: 'GREATER_THAN_OR_EQUAL',
              value: { timestampValue: cutoffIso },
            },
          },
          limit: 25,
        }),
        firestoreRunQuery({
          from: [{ collectionId: 'notifications' }],
          orderBy: [{ field: { fieldPath: 'createdAt' }, direction: 'DESCENDING' }],
          limit: 15,
        }),
      ]);

      const mergedDocsMap = new Map<string, any>();
      for (const d of [...recentTimestampDocs, ...recentOrderDocs]) {
        if (d?.name) mergedDocsMap.set(d.name, d);
      }
      const docs = Array.from(mergedDocsMap.values());
      if (docs.length === 0) {
        watcherInitialized = true;
        return;
      }

      for (const docItem of docs) {
        const parsed = fromFirestoreDoc(docItem);
        const notifId = parsed.id || '';
        if (!notifId) continue;

        if (!watcherInitialized) {
          // On initial boot, mark pre-existing broadcasts as already handled so server restart never re-pushes old alerts
          rememberDispatchedId(notifId);
          continue;
        }

        if (dispatchedNotifIds.has(notifId)) continue;
        rememberDispatchedId(notifId);

        const createdMs = new Date(parsed.createdAt || docItem.createTime || 0).getTime();
        // Never push stale notifications older than 10 minutes detected via polling
        if (!createdMs || now - createdMs > 10 * 60 * 1000) continue;

        // Skip expired notifications
        if (parsed.expiresAt && new Date(parsed.expiresAt).getTime() <= now) continue;

        const title = parsed.title || 'New Devotional Update';
        const body = parsed.body || '';
        if (!body && !title) continue;

        console.log(`[Firestore Auto-Push] New broadcast "${title}" [${notifId}]. Dispatching FCM...`);
        await dispatchFcmToAllDevices(
          title,
          body,
          {
            notificationId: notifId,
            devotionalId: parsed.devotionalId || '',
            type: parsed.type || 'broadcast',
            createdBy: parsed.createdBy || 'Ministry Overseer',
          },
          {
            targetGroup: parsed.targetGroup || 'all',
            targetUserId: parsed.targetUserId,
            targetUserIds: Array.isArray(parsed.targetUserIds) ? parsed.targetUserIds : undefined,
          }
        );
      }

      watcherInitialized = true;
    } catch {
      // quiet on transient network hiccups
    }
  }, 8000);

  // -------------------------------------------------------------
  // Backend Notification Timer & Recurring Scheduler Engine
  // -------------------------------------------------------------
  interface ServerScheduleItem {
    id: string;
    title: string;
    body: string;
    type: string;
    triggerType: 'timer' | 'recurring' | 'auto_event';
    delayMinutes?: number;
    scheduledAt?: string;
    recurrence?: {
      frequency: 'daily' | 'weekly' | 'hourly' | 'custom_hours';
      timeOfDay?: string;
      daysOfWeek?: number[];
      intervalHours?: number;
    };
    autoEventType?: string;
    targetGroup?: string;
    targetUserIds?: string[];
    ttlHours?: number;
    status: 'active' | 'paused' | 'completed' | 'cancelled';
    enabled: boolean;
    devotionalId?: string;
    createdAt: string;
    lastTriggeredAt?: string;
    nextTriggerAt?: string;
    triggerCount: number;
    createdBy?: string;
  }

  const serverSchedules = new Map<string, ServerScheduleItem>();
  let schedulesHydrated = false;

  // Helper to calculate next recurrence on server
  function calculateServerNextRecurrence(rule: any, from = new Date()): Date {
    const res = new Date(from.getTime());
    if (rule.frequency === 'hourly') {
      res.setHours(res.getHours() + 1);
      return res;
    }
    if (rule.frequency === 'custom_hours') {
      const h = Math.max(1, Number(rule.intervalHours) || 4);
      res.setTime(res.getTime() + h * 3600 * 1000);
      return res;
    }
    const [thRaw, tmRaw] = (rule.timeOfDay || '07:00')
      .split(':')
      .map((s: string) => parseInt(s, 10));
    const th = isNaN(thRaw) ? 7 : thRaw;
    const tm = isNaN(tmRaw) ? 0 : tmRaw;

    if (rule.frequency === 'daily') {
      const cand = new Date(from);
      cand.setHours(th, tm, 0, 0);
      if (cand.getTime() <= from.getTime() + 5000) {
        cand.setDate(cand.getDate() + 1);
      }
      return cand;
    }
    if (rule.frequency === 'weekly') {
      const days = rule.daysOfWeek && rule.daysOfWeek.length > 0 ? rule.daysOfWeek : [0];
      for (let i = 0; i <= 7; i++) {
        const cand = new Date(from);
        cand.setDate(cand.getDate() + i);
        cand.setHours(th, tm, 0, 0);
        if (days.includes(cand.getDay()) && cand.getTime() > from.getTime() + 5000) {
          return cand;
        }
      }
    }
    res.setDate(res.getDate() + 1);
    return res;
  }

  async function hydrateSchedulesFromFirestore(force = false) {
    if (schedulesHydrated && !force) return;
    try {
      const docs = await firestoreListDocs('notificationSchedules', 200);
      for (const docItem of docs) {
        const parsed = fromFirestoreDoc(docItem);
        if (!parsed.id || !parsed.title) continue;
        const item: ServerScheduleItem = {
          id: parsed.id,
          title: parsed.title,
          body: parsed.body || '',
          type: parsed.type || 'broadcast',
          triggerType: parsed.triggerType || 'timer',
          delayMinutes: parsed.delayMinutes,
          scheduledAt: parsed.scheduledAt || undefined,
          recurrence: parsed.recurrence || undefined,
          autoEventType: parsed.autoEventType || undefined,
          targetGroup: parsed.targetGroup || 'all',
          targetUserIds: Array.isArray(parsed.targetUserIds) ? parsed.targetUserIds : undefined,
          ttlHours: parsed.ttlHours ? Number(parsed.ttlHours) : undefined,
          status: parsed.status || 'active',
          enabled: parsed.enabled !== false,
          devotionalId: parsed.devotionalId || undefined,
          createdAt: parsed.createdAt || new Date().toISOString(),
          lastTriggeredAt: parsed.lastTriggeredAt || undefined,
          nextTriggerAt: parsed.nextTriggerAt || undefined,
          triggerCount: Number(parsed.triggerCount) || 0,
          createdBy: parsed.createdBy || 'Ministry Overseer',
        };
        serverSchedules.set(item.id, item);
      }
      schedulesHydrated = true;
    } catch {
      // retry next tick
    }
  }

  async function executeServerScheduleTrigger(
    item: ServerScheduleItem,
    sourceTag: string
  ): Promise<ServerScheduleItem> {
    if (firingScheduleLock.has(item.id)) return item;
    firingScheduleLock.add(item.id);
    try {
      const now = new Date();
      const nowIso = now.toISOString();
      const minuteBucket = Math.floor(now.getTime() / 60000);
      const deterministicNotifId =
        sourceTag === 'Manual Trigger'
          ? `sched_${item.id}_manual_${Date.now()}`
          : `sched_${item.id}_${minuteBucket}`;

      rememberDispatchedId(deterministicNotifId);

      const ttlHours = item.ttlHours || 24;
      const expiresAt = new Date(now.getTime() + ttlHours * 3600 * 1000).toISOString();

      // 1. Write actual notification doc into Firestore (idempotent by deterministic ID)
      const created = await firestoreSetDoc(
        'notifications',
        deterministicNotifId,
        {
          title: item.title,
          body: item.body,
          type: item.type || 'broadcast',
          devotionalId: item.devotionalId || null,
          createdBy: `${item.createdBy || 'Ministry Overseer'} (${sourceTag})`,
          createdAt: now,
          targetGroup: item.targetGroup || 'all',
          targetUserIds: item.targetUserIds || null,
          expiresAt,
          ttlHours,
          sourceScheduleId: item.id,
        },
        sourceTag === 'Manual Trigger'
      );

      // 2. Dispatch real FCM push to matching registered devices
      if (created || sourceTag === 'Manual Trigger') {
        await dispatchFcmToAllDevices(
          item.title,
          item.body,
          {
            notificationId: deterministicNotifId,
            devotionalId: item.devotionalId || '',
            type: item.type || 'broadcast',
            createdBy: `${item.createdBy || 'Ministry Overseer'} (${sourceTag})`,
            targetGroup: item.targetGroup || 'all',
          },
          {
            targetGroup: item.targetGroup || 'all',
            targetUserIds: item.targetUserIds,
          }
        );
      }

      // 3. Advance schedule state in memory and Firestore
      const updated: ServerScheduleItem = {
        ...item,
        lastTriggeredAt: nowIso,
        triggerCount: (item.triggerCount || 0) + 1,
      };
      if (item.triggerType === 'timer') {
        updated.status = 'completed';
      } else if (item.recurrence) {
        updated.nextTriggerAt = calculateServerNextRecurrence(item.recurrence, now).toISOString();
      }
      serverSchedules.set(item.id, updated);

      await firestorePatchDoc('notificationSchedules', item.id, {
        status: updated.status,
        lastTriggeredAt: updated.lastTriggeredAt,
        nextTriggerAt: updated.nextTriggerAt || null,
        triggerCount: updated.triggerCount,
      });

      console.log(`[Server Scheduler] Executed "${item.title}" [${sourceTag}] -> ${deterministicNotifId}`);
      return updated;
    } finally {
      firingScheduleLock.delete(item.id);
    }
  }

  // Hydrate schedules on server startup
  hydrateSchedulesFromFirestore().catch(() => {});

  // List all server schedules
  app.get('/api/notifications/schedules', async (_req, res) => {
    await hydrateSchedulesFromFirestore(!schedulesHydrated);
    return res.json({
      success: true,
      schedules: Array.from(serverSchedules.values()),
    });
  });

  // Create or sync schedule (persists to Firestore + server memory)
  app.post('/api/notifications/schedules', async (req, res) => {
    try {
      const {
        title,
        body,
        type = 'broadcast',
        triggerType = 'timer',
        delayMinutes,
        scheduledAt,
        recurrence,
        autoEventType,
        devotionalId,
        targetGroup = 'all',
        targetUserIds,
        ttlHours,
        createdBy = 'Ministry Overseer',
        enabled = true,
        status = 'active',
      } = req.body;

      if (!title || !body) {
        return res.status(400).json({ error: 'Title and body are required' });
      }

      const id =
        req.body.id || `srv_sched_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      const now = new Date();

      let targetScheduledAt = scheduledAt;
      if (triggerType === 'timer' && !targetScheduledAt) {
        const mins = delayMinutes ? Math.max(1, Number(delayMinutes)) : 5;
        targetScheduledAt = new Date(now.getTime() + mins * 60 * 1000).toISOString();
      }

      let nextTriggerAt: string | undefined = req.body.nextTriggerAt;
      if ((triggerType === 'recurring' || triggerType === 'auto_event') && recurrence && !nextTriggerAt) {
        nextTriggerAt = calculateServerNextRecurrence(recurrence, now).toISOString();
      }

      const item: ServerScheduleItem = {
        id,
        title,
        body,
        type,
        triggerType,
        delayMinutes,
        scheduledAt: targetScheduledAt,
        recurrence,
        autoEventType,
        devotionalId,
        targetGroup: targetGroup || 'all',
        targetUserIds: Array.isArray(targetUserIds) ? targetUserIds : undefined,
        ttlHours: ttlHours ? Number(ttlHours) : undefined,
        status,
        enabled,
        createdAt: req.body.createdAt || now.toISOString(),
        nextTriggerAt,
        triggerCount: Number(req.body.triggerCount) || 0,
        createdBy,
      };

      serverSchedules.set(id, item);
      await firestoreSetDoc('notificationSchedules', id, item, true).catch(() => false);
      console.log(`[Server Scheduler] Synced ${triggerType.toUpperCase()} trigger: "${title}"`);

      return res.json({ success: true, schedule: item });
    } catch (err: any) {
      return res.status(500).json({ error: err.message || 'Failed to create schedule' });
    }
  });

  // Update schedule status / enabled
  app.patch('/api/notifications/schedules/:id', async (req, res) => {
    const { id } = req.params;
    await hydrateSchedulesFromFirestore(!schedulesHydrated);
    const item = serverSchedules.get(id);
    if (!item) {
      return res.status(404).json({ error: 'Schedule not found' });
    }

    const updates = req.body;
    const updated: ServerScheduleItem = { ...item, ...updates };
    if (updates.enabled === true && updated.recurrence) {
      updated.nextTriggerAt = calculateServerNextRecurrence(
        updated.recurrence,
        new Date()
      ).toISOString();
      updated.status = 'active';
    }
    serverSchedules.set(id, updated);
    await firestorePatchDoc('notificationSchedules', id, updates).catch(() => false);
    return res.json({ success: true, schedule: updated });
  });

  // Delete schedule
  app.delete('/api/notifications/schedules/:id', async (req, res) => {
    const { id } = req.params;
    serverSchedules.delete(id);
    await firestoreDeleteDoc('notificationSchedules', id).catch(() => false);
    return res.json({ success: true, message: 'Schedule removed' });
  });

  // Manual fire — actually writes Firestore notification + sends targeted FCM
  app.post('/api/notifications/schedules/:id/fire', async (req, res) => {
    const { id } = req.params;
    await hydrateSchedulesFromFirestore(!schedulesHydrated);
    let item = serverSchedules.get(id);

    if (!item && req.body?.title) {
      item = {
        id,
        title: req.body.title,
        body: req.body.body || '',
        type: req.body.type || 'broadcast',
        triggerType: req.body.triggerType || 'timer',
        recurrence: req.body.recurrence,
        targetGroup: req.body.targetGroup || 'all',
        targetUserIds: req.body.targetUserIds,
        status: 'active',
        enabled: true,
        devotionalId: req.body.devotionalId,
        createdAt: new Date().toISOString(),
        triggerCount: 0,
        createdBy: req.body.createdBy || 'Ministry Overseer',
      };
    }

    if (!item) {
      return res.status(404).json({ error: 'Schedule not found' });
    }

    const updated = await executeServerScheduleTrigger(item, 'Manual Trigger');
    return res.json({
      success: true,
      message: `Triggered notification "${updated.title}" across active devices`,
      schedule: updated,
    });
  });

  // Clear test notifications & test schedules on server (preserves automatic & real rules)
  app.post('/api/notifications/clear-tests', async (_req, res) => {
    let removedCount = 0;
    for (const [id, item] of serverSchedules.entries()) {
      const isTest =
        id.startsWith('test') ||
        id.startsWith('seed-') ||
        id.startsWith('local-') ||
        id.includes('test') ||
        item.title.toLowerCase().includes('test notification') ||
        item.title.toLowerCase().includes('faith alert') ||
        item.body.toLowerCase().includes('testing delivery verification');

      if (isTest && item.triggerType !== 'auto_event') {
        serverSchedules.delete(id);
        await firestoreDeleteDoc('notificationSchedules', id).catch(() => false);
        removedCount++;
      }
    }

    return res.json({
      success: true,
      removedCount,
      message: `Cleared ${removedCount} test triggers. Automatic ministry notification rules preserved.`,
    });
  });

  // Server background runner: runs every 20 seconds and actually dispatches Firestore + FCM alerts
  setInterval(async () => {
    await hydrateSchedulesFromFirestore(!schedulesHydrated);
    const now = Date.now();
    for (const item of Array.from(serverSchedules.values())) {
      if (!item.enabled || item.status !== 'active') continue;

      if (item.triggerType === 'timer' && item.scheduledAt) {
        if (new Date(item.scheduledAt).getTime() <= now) {
          await executeServerScheduleTrigger(item, 'Timer Trigger').catch(() => {});
        }
      } else if (
        (item.triggerType === 'recurring' || item.triggerType === 'auto_event') &&
        item.nextTriggerAt &&
        item.recurrence
      ) {
        if (new Date(item.nextTriggerAt).getTime() <= now) {
          await executeServerScheduleTrigger(item, 'Automated Schedule').catch(() => {});
        }
      }
    }
  }, 20000);

  if (!isProduction) {
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: false },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    app.use(express.static(path.resolve(__dirname, 'dist')));
    app.get('*', (_req, res) => {
      res.sendFile(path.resolve(__dirname, 'dist', 'index.html'));
    });
  }

  const server = app.listen(Number(port), '0.0.0.0', () => {
    console.log(`Server listening on http://0.0.0.0:${port}`);
  });

  server.on('error', (err: any) => {
    console.error(`Dev server encountered an error on port ${port}:`, err?.message || err);
  });
}

startServer();
