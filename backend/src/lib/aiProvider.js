/**
 * ตัวต่อผู้ให้บริการ AI ภาษา ใช้ร่วมกันทั้งระบบ (ช่วง 11 · grant_market_ai_mk11.sql) — ตอนนี้มีค่ายเดียวคือ Gemini
 *   generate({ system, contents, tools, final }) → { text, calls: [{ id, name, args }], turn, usage: { in, out }, model }
 *   turn = ข้อความของโมเดลตามที่ได้รับ ต้องส่งกลับทั้งก้อนในรอบถัดไป (มีลายเซ็นความคิดติดมากับการเรียกเครื่องมือ)
 *   ข้อผิดพลาดแปลงเป็น AiError เสมอ: ai_not_configured · ai_key_rejected · ai_no_credit · ai_busy · ai_timeout · ai_refused · ai_bad_reply · ai_failed
 * ตัวแปร Render: GEMINI_API_KEY (จำเป็น) · GEMINI_MODEL (ค่าเริ่มต้น gemini-3.5-flash-lite) · กุญแจไม่ถูกบันทึกลง log หรือส่งออกทาง API
 */
class AiError extends Error { constructor(code, usage) { super(code); this.code = code; this.usage = usage || { in: 0, out: 0 }; } }
const DEFAULT_MODEL = 'gemini-3.5-flash-lite';
const key = () => String(process.env.GEMINI_API_KEY || '').trim();
const model = () => { const m = String(process.env.GEMINI_MODEL || '').trim(); return /^gemini-[a-z0-9.-]{2,60}$/.test(m) ? m : DEFAULT_MODEL; };
/** ที่อยู่ปลายทางเปลี่ยนได้เฉพาะตอนทดสอบ กุญแจจริงจึงไม่ถูกส่งไปที่อื่น */
const base = () => (process.env.NODE_ENV === 'test' && process.env.GEMINI_TEST_BASE) || 'https://generativelanguage.googleapis.com';
const waitMs = () => (process.env.NODE_ENV === 'test' && Number(process.env.GEMINI_TEST_TIMEOUT)) || 40e3;
const configured = () => key().length >= 20;
const count = (u = {}) => ({ in: Number(u.promptTokenCount) || 0, out: (Number(u.candidatesTokenCount) || 0) + (Number(u.thoughtsTokenCount) || 0) });
const REFUSED = new Set(['SAFETY', 'BLOCKLIST', 'PROHIBITED_CONTENT', 'SPII', 'RECITATION']);

async function once(body, limit) {
  const stop = new AbortController(); const timer = setTimeout(() => stop.abort(), Math.min(waitMs(), limit)); let r; let b;
  try { r = await fetch(`${base()}/v1beta/models/${model()}:generateContent`, { method: 'POST', signal: stop.signal, redirect: 'error', headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key() }, body: JSON.stringify(body) }); b = await r.json().catch(() => null); } catch (e) { throw new AiError(stop.signal.aborted ? 'ai_timeout' : 'ai_failed'); } finally { clearTimeout(timer); }
  if (r.ok && b) return b; const status = b && b.error && b.error.status;
  if (!r.ok) console.error('[ai] provider replied', r.status, status || ''); // ไม่บันทึกข้อความหรือกุญแจ
  throw new AiError(r.status === 402 ? 'ai_no_credit' : r.status === 401 || r.status === 403 || (r.status === 400 && /API[_ ]?key/i.test(JSON.stringify(b))) ? 'ai_key_rejected' : r.status === 429 || r.status === 503 ? 'ai_busy' : 'ai_failed');
}
async function generate({ system, contents, tools = [], final = false, maxTokens = 2048, until = Date.now() + 60e3 }) {
  const left = () => { const ms = until - Date.now(); if (ms < 500) throw new AiError('ai_timeout'); return ms; };
  if (!configured()) throw new AiError('ai_not_configured');
  const body = { systemInstruction: { parts: [{ text: system }] }, contents, generationConfig: { maxOutputTokens: maxTokens, thinkingConfig: { thinkingLevel: 'low' } }, ...(tools.length ? { tools: [{ functionDeclarations: tools }], toolConfig: { functionCallingConfig: { mode: final ? 'NONE' : 'AUTO' } } } : {}) };
  let b; try { b = await once(body, left()); } catch (e) { if (e.code !== 'ai_busy') throw e; await new Promise((ok) => { setTimeout(ok, 1500); }); b = await once(body, left()); } // ค่ายไม่ว่างลองซ้ำครั้งเดียว
  const usage = count(b.usageMetadata); const c = (b.candidates || [])[0]; if ((b.promptFeedback && b.promptFeedback.blockReason) || (c && REFUSED.has(c.finishReason))) throw new AiError('ai_refused', usage);
  const parts = (c && c.content && Array.isArray(c.content.parts) && c.content.parts) || []; const calls = parts.filter((p) => p.functionCall && p.functionCall.name).map((p) => ({ id: p.functionCall.id, name: String(p.functionCall.name), args: p.functionCall.args && typeof p.functionCall.args === 'object' ? p.functionCall.args : {} }));
  const text = parts.filter((p) => typeof p.text === 'string' && !p.thought).map((p) => p.text).join('').trim(); if (!text && !calls.length) throw new AiError('ai_bad_reply', usage);
  return { text, calls, turn: { role: 'model', parts }, usage, model: model() };
}
/** ผลของเครื่องมือทั้งรอบส่งกลับในข้อความเดียว ตามลำดับที่ถูกเรียก */
const toolTurn = (list) => ({ role: 'user', parts: list.map(({ call, result }) => ({ functionResponse: { ...(call.id ? { id: call.id } : {}), name: call.name, response: result } })) });
const say = (role, text) => ({ role, parts: [{ text }] });
module.exports = { AiError, configured, model, generate, toolTurn, say };
