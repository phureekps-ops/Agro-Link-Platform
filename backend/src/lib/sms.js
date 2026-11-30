/**
 * ส่ง SMS (ใช้ส่งรหัส OTP) — เลือกผู้ให้บริการด้วย SMS_PROVIDER โดยไม่ต้องแก้โค้ด
 *
 *   SMS_PROVIDER=thaibulksms  THAIBULKSMS_API_KEY, THAIBULKSMS_API_SECRET, THAIBULKSMS_SENDER (ชื่อผู้ส่งที่อนุมัติแล้ว)
 *   SMS_PROVIDER=twilio       TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN และ TWILIO_FROM (เบอร์) หรือ TWILIO_MESSAGING_SERVICE_SID
 *   SMS_PROVIDER=log          พิมพ์ข้อความลง log เท่านั้น — ใช้ได้เฉพาะตอนพัฒนา (NODE_ENV ไม่ใช่ production)
 *   ไม่ตั้งค่า                 = ปิดการเข้าสู่ระบบด้วย OTP (ใช้ LINE / รหัสเดิมได้ตามปกติ)
 *
 * ค่าความลับทั้งหมดตั้งใน Render → Environment เท่านั้น ไม่เก็บในโค้ดหรือฐานข้อมูล
 * ต้องการผู้ให้บริการอื่น: เพิ่ม driver ใน DRIVERS ด้วยรูปแบบเดียวกัน (configured + send)
 */
const SEND_TIMEOUT_MS = 10000;

function basic(user, pass) {
  return `Basic ${Buffer.from(`${user}:${pass}`).toString('base64')}`;
}

async function post(fetchImpl, url, headers, form) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), SEND_TIMEOUT_MS);
  try {
    const res = await fetchImpl(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json', ...headers },
      body: new URLSearchParams(form).toString(),
      signal: ctrl.signal,
    });
    const text = await res.text();
    if (!res.ok) {
      const e = new Error(`sms_provider_http_${res.status}`);
      e.detail = text.slice(0, 300);
      throw e;
    }
    return text;
  } finally {
    clearTimeout(timer);
  }
}

const DRIVERS = {
  thaibulksms: {
    configured: (env) => Boolean(env.THAIBULKSMS_API_KEY && env.THAIBULKSMS_API_SECRET && env.THAIBULKSMS_SENDER),
    async send(env, fetchImpl, to, message) {
      // ThaiBulkSMS API v2: msisdn รับแบบ 66xxxxxxxxx หรือ 0xxxxxxxxx
      await post(fetchImpl, env.THAIBULKSMS_API_URL || 'https://api-v2.thaibulksms.com/sms',
        { Authorization: basic(env.THAIBULKSMS_API_KEY, env.THAIBULKSMS_API_SECRET) },
        { msisdn: to.replace(/^\+/, ''), message, sender: env.THAIBULKSMS_SENDER });
    },
  },
  twilio: {
    configured: (env) => Boolean(env.TWILIO_ACCOUNT_SID && env.TWILIO_AUTH_TOKEN && (env.TWILIO_FROM || env.TWILIO_MESSAGING_SERVICE_SID)),
    async send(env, fetchImpl, to, message) {
      const form = { To: to, Body: message };
      if (env.TWILIO_MESSAGING_SERVICE_SID) form.MessagingServiceSid = env.TWILIO_MESSAGING_SERVICE_SID;
      else form.From = env.TWILIO_FROM;
      await post(fetchImpl, `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(env.TWILIO_ACCOUNT_SID)}/Messages.json`,
        { Authorization: basic(env.TWILIO_ACCOUNT_SID, env.TWILIO_AUTH_TOKEN) }, form);
    },
  },
  log: {
    configured: (env) => env.NODE_ENV !== 'production',
    async send(_env, _fetch, to, message) {
      console.log(`[sms:log] to=${to} ${message}`);
    },
  },
};

function providerName(env = process.env) {
  return String(env.SMS_PROVIDER || '').trim().toLowerCase();
}
function configured(env = process.env) {
  const d = DRIVERS[providerName(env)];
  return Boolean(d && d.configured(env));
}
async function send(to, message, { env = process.env, fetchImpl = fetch } = {}) {
  const name = providerName(env);
  const d = DRIVERS[name];
  if (!d || !d.configured(env)) throw new Error('sms_not_configured');
  await d.send(env, fetchImpl, to, message);
  return { provider: name };
}

module.exports = { configured, send, providerName, DRIVERS };
