/**
 * AgroLink — เข้าสู่ระบบจริง: OTP ทางมือถือ + LINE Login + Google (backend/src/routes/authn.js)
 *
 * ใส่ไฟล์นี้ในหน้าเข้าสู่ระบบของพอร์ทัล (หน้าที่มี form#loginForm + #claimInput) ก่อนสคริปต์ login เดิม:
 *   <script src="../js/agrolink-auth.js" data-session-key="agrolink_coop_session"
 *           data-subject-types="organization,organization_member" data-next="dashboard.html"></script>
 *
 *   data-session-key   localStorage key ที่ api.js ของพอร์ทัลนั้นใช้เก็บ session (รูปแบบเดียวกับ /auth/login เดิม)
 *   data-subject-types บัญชีประเภทไหนเข้าพอร์ทัลนี้ได้ (ไม่ใส่ = ทุกประเภท) — ใช้เลือกบัญชีให้อัตโนมัติ
 *   data-next          หน้าที่ไปหลังเข้าสำเร็จ (ถ้าหน้ามีฟังก์ชัน nextPage() จะใช้ฟังก์ชันนั้นแทน)
 *   data-layout="page"  ช่องเบอร์และปุ่มขนาดใหญ่ของ login.html / signup.html (css/auth-page.css)
 *   หน้า login.html กำหนด window.AgroLinkAuthAdopt(session) เพื่อรับ session ไปจัดการเอง
 *
 * เมื่อ backend ยังไม่เปิดช่องทางใด (ยังไม่ตั้ง SMS_PROVIDER / LINE_LOGIN_*) สคริปต์นี้ไม่ทำอะไรเลย หน้าเดิมทำงานตามปกติ
 * เมื่อเปิดแล้ว: รหัสยืนยันตัวตนเดิม (oidc|…) ใช้ได้ครั้งเดียวเพื่อผูกเบอร์/LINE · รหัสกู้บัญชี (RC-…) กรอกช่องเดียวกัน
 * ไม่เก็บ token ใน URL — LINE ส่งกลับมาพร้อม #al_code ที่ใช้ได้ครั้งเดียว 2 นาที
 */
(function () {
  'use strict';

  var script = document.currentScript;
  var ds = (script && script.dataset) || {};
  var cfg = {
    sessionKey: ds.sessionKey || '',
    types: ds.subjectTypes || '',
    next: ds.next || 'dashboard.html',
    manage: ds.mode === 'manage',
    page: ds.layout === 'page',
  };
  var API_BASE = (['localhost', '127.0.0.1'].indexOf(window.location.hostname) >= 0)
    ? 'http://localhost:4000'
    : 'https://agrolink-backend-vhv6.onrender.com';
  var ROOT = script ? new URL('..', script.src).toString() : '/';

  var MSG = {
    invalid_phone: 'เบอร์มือถือไม่ถูกต้อง',
    otp_wait: 'กรุณารอ {retry_after} วินาทีก่อนขอรหัสใหม่',
    otp_too_many: 'ขอรหัสบ่อยเกินไป กรุณาลองใหม่ภายหลัง',
    signup_busy: 'มีผู้สมัครพร้อมกันจำนวนมาก กรุณาลองใหม่อีกครั้งภายหลัง',
    agent_login_required: 'เซสชัน CEO จังหวัดหมดอายุ เข้าสู่ระบบพอร์ทัลพันธมิตรแล้วลองใหม่',
    otp_wrong_code: 'รหัสไม่ถูกต้อง (ลองได้อีก {attempts_left} ครั้ง)',
    otp_expired: 'รหัสหมดอายุ กรุณาขอรหัสใหม่',
    otp_locked: 'ใส่รหัสผิดหลายครั้ง กรุณาขอรหัสใหม่',
    otp_invalid: 'รหัสไม่ถูกต้องหรือถูกใช้ไปแล้ว กรุณาขอรหัสใหม่',
    otp_not_enabled: 'ยังไม่เปิดการเข้าสู่ระบบด้วย OTP',
    sms_send_failed: 'ส่ง SMS ไม่สำเร็จ กรุณาลองใหม่ หรือเข้าสู่ระบบด้วย LINE',
    account_not_found: 'ไม่พบบัญชีที่ผูกกับเบอร์นี้ — ถ้ามีรหัสยืนยันตัวตนเดิม (oidc|…) ให้กดลิงก์ด้านล่างแล้วกรอกรหัสนั้นเพื่อผูกเบอร์ครั้งแรก',
    no_account_for_portal: 'เบอร์/LINE นี้ไม่มีบัญชีสำหรับพอร์ทัลนี้ — ลองเข้าที่หน้า "เข้าสู่ระบบ" รวมของ AgroLink',
    line_not_linked: 'LINE นี้ยังไม่ได้ผูกกับบัญชีใด ถ้ายังไม่มีบัญชีให้กดสมัครสมาชิก ถ้ามีแล้วเข้าด้วยเบอร์มือถือหรือรหัสเดิมก่อน แล้วผูก LINE ในหน้า "จัดการช่องทางเข้าสู่ระบบ"',
    line_cancelled: 'ยกเลิกการเข้าสู่ระบบด้วย LINE',
    line_failed: 'เชื่อมต่อ LINE ไม่สำเร็จ กรุณาลองใหม่',
    line_not_enabled: 'ยังไม่เปิดการเข้าสู่ระบบด้วย LINE',
    google_not_linked: 'Google นี้ยังไม่ได้ผูกกับบัญชีใด ถ้ายังไม่มีบัญชีให้กดสมัครสมาชิก ถ้ามีแล้วเข้าด้วยเบอร์มือถือก่อน แล้วผูก Google ในหน้า "จัดการช่องทางเข้าสู่ระบบ"',
    google_cancelled: 'ยกเลิกการเชื่อมต่อกับ Google',
    google_failed: 'เชื่อมต่อ Google ไม่สำเร็จ กรุณาลองใหม่',
    google_not_enabled: 'ยังไม่เปิดการเข้าสู่ระบบด้วย Google',
    exchange_other_browser: 'กรุณาเริ่มใหม่จากหน้านี้ในเบราว์เซอร์เดียวกัน',
    link_expired: 'หมดเวลาผูกบัญชี ผูกใหม่ได้ในหน้า "จัดการช่องทางเข้าสู่ระบบ"',
    return_to_not_allowed: 'หน้านี้ยังไม่ได้รับอนุญาตให้เข้าสู่ระบบด้วย LINE (ผู้ดูแลต้องเพิ่มโดเมนใน CORS_ALLOWED_ORIGINS)',
    exchange_invalid: 'ลิงก์เข้าสู่ระบบหมดอายุหรือถูกใช้แล้ว กรุณาลองใหม่',
    legacy_claim_retired: 'รหัสนี้ใช้ผูกบัญชีไปแล้ว ใช้ไม่ได้อีก — เข้าด้วยเบอร์มือถือหรือ LINE ที่ผูกไว้ ถ้าทำเครื่องหายให้ติดต่อผู้ดูแล AgroLink เพื่อขอรหัสกู้บัญชี',
    unrecognized_subject_claim: 'ไม่พบบัญชีที่ตรงกับรหัสยืนยันตัวตนนี้ในระบบ',
    external_subject_claim_required: 'กรุณากรอกรหัสยืนยันตัวตน',
    recovery_code_invalid: 'รหัสกู้บัญชีไม่ถูกต้อง หมดอายุ หรือถูกใช้แล้ว',
    bind_token_expired: 'หมดเวลาผูกบัญชี กรุณากรอกรหัสเดิมอีกครั้ง',
    bind_auth_required: 'หมดเวลาผูกบัญชี กรุณากรอกรหัสเดิมอีกครั้ง',
    select_expired: 'หมดเวลาเลือกบัญชี กรุณาเข้าสู่ระบบใหม่',
    last_identity: 'ต้องเหลือช่องทางเข้าสู่ระบบอย่างน้อย 1 ช่องทาง',
    network: 'เชื่อมต่อระบบไม่ได้ กรุณาลองใหม่อีกครั้ง',
  };
  function msg(body) {
    var code = (body && body.error) || 'network';
    var t = MSG[code] || ('เข้าสู่ระบบไม่สำเร็จ (' + code + ')');
    return t.replace(/\{(\w+)\}/g, function (_, k) { return body && body[k] != null ? body[k] : ''; });
  }
  function esc(v) {
    return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; });
  }

  async function api(method, path, body, token) {
    var headers = { 'Content-Type': 'application/json' };
    if (token) headers.Authorization = 'Bearer ' + token;
    var res;
    try {
      res = await fetch(API_BASE + path, { method: method, headers: headers, body: body === undefined ? undefined : JSON.stringify(body) });
    } catch (e) {
      var ne = new Error('network'); ne.body = { error: 'network' }; throw ne;
    }
    var data = await res.json().catch(function () { return {}; });
    if (!res.ok) { var err = new Error(data.error || ('http_' + res.status)); err.status = res.status; err.body = data; throw err; }
    return data;
  }

  // ---------------------------------------------------------------------------
  var STYLE = [
    '.al-auth{margin:4px 0 14px}',
    '.al-auth .al-title{font-weight:700;font-size:15px;margin:0 0 10px}',
    '.al-auth .al-row{display:flex;gap:8px;align-items:stretch}',
    '.al-auth .al-row input{flex:1;min-width:0}',
    '.al-auth input.al-in{width:100%;box-sizing:border-box;padding:11px 12px;border:1px solid #cfd8d3;border-radius:10px;font:inherit;font-size:16px}',
    '.al-auth input.al-code{letter-spacing:6px;text-align:center;font-size:20px}',
    '.al-auth .al-btn{border:0;border-radius:10px;padding:11px 14px;font:inherit;font-weight:600;cursor:pointer;background:#1f7a4d;color:#fff;white-space:nowrap}',
    '.al-auth .al-btn[disabled]{opacity:.6;cursor:default}',
    '.al-auth .al-btn.al-ghost{background:#eef4f0;color:#1f5f3f}',
    '.al-auth .al-line{display:flex;align-items:center;justify-content:center;gap:8px;width:100%;background:#06C755;color:#fff;margin-top:10px}',
    '.al-auth .al-line b{font-size:13px;background:#fff;color:#06C755;border-radius:5px;padding:1px 5px}',
    '.al-auth .al-google{display:flex;align-items:center;justify-content:center;gap:8px;width:100%;background:#fff;color:#1f2a22;border:1px solid #cfd8d3;margin-top:10px}',
    '.al-auth .al-google b{color:#3b78e7;font-size:19px;line-height:1}',
    '.al-auth .al-note{font-size:13px;color:#5b6b63;margin:8px 0 0}',
    '.al-auth .al-ok{font-size:14px;color:#1f5f3f;background:#e9f6ee;border-radius:10px;padding:9px 12px;margin:8px 0}',
    '.al-auth .al-err{font-size:14px;color:#9b1c1c;background:#fdecec;border-radius:10px;padding:9px 12px;margin:8px 0;display:none}',
    '.al-auth .al-or{display:flex;align-items:center;gap:10px;color:#7b8a82;font-size:13px;margin:12px 0 2px}',
    '.al-auth .al-or:before,.al-auth .al-or:after{content:"";flex:1;height:1px;background:#dfe7e2}',
    '.al-auth .al-acc{display:block;width:100%;text-align:left;margin:6px 0;padding:11px 12px;border:1px solid #cfd8d3;border-radius:10px;background:#fff;font:inherit;cursor:pointer}',
    '.al-auth .al-acc:hover{border-color:#1f7a4d}',
    '.al-auth .al-acc small{display:block;color:#5b6b63}',
    '.al-auth a.al-link{display:block;text-align:center;font-size:13px;margin-top:10px;color:#1f5f3f;cursor:pointer}',
    '.al-legacy-hint{font-size:12.5px;color:#7a5a00;background:#fff7e0;border-radius:8px;padding:8px 10px;margin:-2px 0 10px}',
  ].join('');
  function injectStyle() {
    if (document.getElementById('al-auth-style')) return;
    var s = document.createElement('style');
    s.id = 'al-auth-style';
    s.textContent = STYLE;
    document.head.appendChild(s);
  }
  function el(html) {
    var d = document.createElement('div');
    d.innerHTML = html.trim();
    return d.firstChild;
  }

  // ---------------------------------------------------------------------------
  // องค์ประกอบที่ใช้ซ้ำ: ขอ OTP/ยืนยัน · ปุ่ม LINE · เลือกบัญชี
  // ---------------------------------------------------------------------------
  /**
   * opts: { purpose: 'login'|'bind'|'signup', sendLabel?, assisted? (พันธมิตรช่วยสมัคร), bindToken?, accessToken?, types?, onResult(data), onError(text) }
   */
  function phoneFlow(box, opts) {
    var node = el(
      '<div' + (cfg.page ? ' class="al-big"' : '') + '>' +
      '<div class="al-step1">' + (cfg.page ? '' : '<label class="al-note" style="margin:0 0 4px;display:block">เบอร์มือถือ</label>') +
      '<div class="al-row">' + (cfg.page ? '<span class="al-cc" aria-hidden="true">+66</span>' : '') +
      '<input class="al-in al-phone" type="tel" inputmode="tel" autocomplete="tel" aria-label="เบอร์มือถือ" placeholder="' + (cfg.page ? 'เบอร์มือถือ' : 'เช่น 081-234-5678') + '" maxlength="20">' +
      '<button type="button" class="al-btn al-send">' + esc(opts.sendLabel || 'ขอรหัส OTP') + '</button></div></div>' +
      '<div class="al-step2" style="display:none"><div class="al-ok al-sent"></div>' +
      '<div class="al-row"><input class="al-in al-code" type="text" inputmode="numeric" autocomplete="one-time-code" aria-label="รหัส 6 หลัก" maxlength="6" placeholder="••••••">' +
      '<button type="button" class="al-btn al-verify">ยืนยัน</button></div>' +
      '<div class="al-row" style="margin-top:8px"><button type="button" class="al-btn al-ghost al-resend" disabled>ส่งรหัสอีกครั้ง</button>' +
      '<button type="button" class="al-btn al-ghost al-change">เปลี่ยนเบอร์</button></div></div>' +
      '</div>'
    );
    box.appendChild(node);
    var q = function (c) { return node.querySelector(c); };
    var challenge = null; var timer = null;
    function countdown(sec) {
      clearInterval(timer);
      var b = q('.al-resend'); var left = sec;
      b.disabled = true;
      var tick = function () { b.textContent = left > 0 ? ('ส่งรหัสอีกครั้ง (' + left + ')') : 'ส่งรหัสอีกครั้ง'; b.disabled = left > 0; left -= 1; if (left < -1) clearInterval(timer); };
      tick(); timer = setInterval(tick, 1000);
    }
    async function send() {
      var phone = q('.al-phone').value.trim();
      if (!phone) { opts.onError(MSG.invalid_phone); return; }
      if (/^[689]\d{8}$/.test(phone.replace(/[\s-]/g, ''))) phone = '0' + phone; // พิมพ์ต่อจาก +66 โดยไม่ใส่ 0
      q('.al-send').disabled = true; q('.al-resend').disabled = true;
      try {
        var r = await api('POST', '/auth/otp/request', { phone: phone, purpose: opts.purpose, bind_token: opts.bindToken || undefined, assisted: opts.assisted || undefined }, opts.accessToken);
        challenge = r.challenge_id;
        q('.al-sent').textContent = 'ส่งรหัส 6 หลักไปที่ ' + r.phone_masked + ' แล้ว (ใช้ได้ 5 นาที)';
        q('.al-step1').style.display = 'none'; q('.al-step2').style.display = '';
        q('.al-code').value = ''; q('.al-code').focus();
        countdown(r.resend_after || 60);
        opts.onError('');
      } catch (e) {
        opts.onError(msg(e.body));
        if (e.body && e.body.retry_after) countdown(e.body.retry_after);
      } finally {
        q('.al-send').disabled = false;
      }
    }
    async function verify() {
      var code = q('.al-code').value.replace(/\D/g, '');
      if (code.length !== 6) { opts.onError('กรุณากรอกรหัส 6 หลัก'); return; }
      q('.al-verify').disabled = true;
      try {
        var r = await api('POST', '/auth/otp/verify', {
          challenge_id: challenge, code: code, subject_types: opts.types || undefined, bind_token: opts.bindToken || undefined,
        }, opts.accessToken);
        clearInterval(timer);
        opts.onError('');
        opts.onResult(r);
      } catch (e) {
        opts.onError(msg(e.body));
      } finally {
        q('.al-verify').disabled = false;
      }
    }
    q('.al-send').addEventListener('click', send);
    q('.al-resend').addEventListener('click', send);
    q('.al-verify').addEventListener('click', verify);
    q('.al-change').addEventListener('click', function () { clearInterval(timer); q('.al-step2').style.display = 'none'; q('.al-step1').style.display = ''; });
    q('.al-phone').addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); send(); } });
    q('.al-code').addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); verify(); } });
    q('.al-code').addEventListener('input', function () { if (this.value.replace(/\D/g, '').length === 6) verify(); });
    return node;
  }

  // ค่าสุ่มของเบราว์เซอร์นี้ ส่งตอนเริ่มและตอนแลกผล — ลิงก์ที่คนอื่นเริ่มไว้จึงใช้ผูกบัญชีที่นี่ไม่ได้ (localStorage เพราะแอป LINE อาจพากลับมาแท็บใหม่)
  var FLOW_KEY = 'agrolink_auth_flow';
  function newFlow() {
    var a = new Uint8Array(24); window.crypto.getRandomValues(a);
    var v = Array.prototype.map.call(a, function (x) { return ('0' + x.toString(16)).slice(-2); }).join('');
    try { localStorage.setItem(FLOW_KEY, v); } catch (e) { /* แลกผลไม่ได้ ระบบแจ้งให้เริ่มใหม่ */ }
    return v;
  }
  function takeFlow() {
    try { var v = localStorage.getItem(FLOW_KEY); localStorage.removeItem(FLOW_KEY); return v || undefined; } catch (e) { return undefined; }
  }
  async function socialStart(kind, opts) {
    var r = await api('POST', '/auth/' + kind + '/start', {
      flow: newFlow(), mode: opts.mode, return_to: window.location.href.split('#')[0], subject_types: opts.types || undefined, bind_token: opts.bindToken || undefined,
    }, opts.accessToken);
    window.location.href = r.url;
  }
  function socialButton(kind, box, opts, label) {
    var name = kind === 'google' ? 'Google' : 'LINE';
    var b = el('<button type="button" class="al-btn al-' + kind + '"><b aria-hidden="true">' + (kind === 'google' ? 'G' : 'LINE') + '</b><span>' + esc(label || 'เข้าสู่ระบบด้วย ' + name) + '</span></button>');
    b.addEventListener('click', async function () {
      b.disabled = true;
      try { await socialStart(kind, opts); } catch (e) { b.disabled = false; opts.onError(msg(e.body)); }
    });
    box.appendChild(b);
    return b;
  }

  function lineButton(box, opts, label) { return socialButton('line', box, opts, label); }
  function googleButton(box, opts, label) { return socialButton('google', box, opts, label); }

  /** ผลกลับจาก LINE/Google (#al_code / #al_error) — เรียกครั้งเดียวตอนโหลดหน้า */
  async function handleReturn(onResult, onError) {
    var h = new URLSearchParams(window.location.hash.slice(1));
    var code = h.get('al_code'); var err = h.get('al_error');
    if (!code && !err) return false;
    history.replaceState(null, '', window.location.href.split('#')[0]);
    var flow = takeFlow();
    if (err) { onError(msg({ error: err })); return true; }
    try { onResult(await api('POST', '/auth/exchange', { code: code, flow: flow })); } catch (e) { onError(msg(e.body)); }
    return true;
  }

  // ---------------------------------------------------------------------------
  // หน้าเข้าสู่ระบบของพอร์ทัล
  // ---------------------------------------------------------------------------
  function deliver(session) {
    if (typeof window.AgroLinkAuthAdopt === 'function') { window.AgroLinkAuthAdopt(session); return; }
    if (cfg.sessionKey) localStorage.setItem(cfg.sessionKey, JSON.stringify(session));
    var next = typeof window.nextPage === 'function' ? window.nextPage() : cfg.next;
    window.location.href = next;
  }

  function mountLogin(methods) {
    var form = document.getElementById('loginForm');
    var claimInput = document.getElementById('claimInput');
    if (!form || !claimInput) return;
    injectStyle();
    var pageErr = document.getElementById('errorBox');
    var box = el('<div class="al-auth"></div>');
    var errBox = el('<div class="al-err"></div>');
    function showErr(t) {
      if (pageErr) { pageErr.textContent = t; pageErr.classList.toggle('show', Boolean(t)); errBox.style.display = 'none'; return; }
      errBox.textContent = t; errBox.style.display = t ? 'block' : 'none';
    }
    form.parentNode.insertBefore(box, form);

    var legacyHint = el('<div class="al-legacy-hint">รหัสยืนยันตัวตนเดิม (oidc|…) ใช้ได้ครั้งเดียวเพื่อผูกเบอร์มือถือหรือ LINE ' +
      'หลังผูกแล้วให้เข้าด้วยเบอร์/LINE เท่านั้น · ช่องนี้ใช้กรอก<b>รหัสกู้บัญชี (RC-…)</b> ที่ได้จากผู้ดูแลได้ด้วย</div>');
    form.insertBefore(legacyHint, form.firstChild);
    var toggle = el('<a class="al-link">มีรหัสยืนยันตัวตนเดิม (oidc|…) หรือรหัสกู้บัญชี (RC-…)?</a>');
    var manageLink = el('<span><a class="al-link" href="' + ROOT + 'account-security.html">จัดการช่องทางเข้าสู่ระบบ</a>' +
      '<a class="al-link" href="' + ROOT + 'account-province.html">จังหวัดของบัญชี / ขอเปลี่ยนจังหวัด</a>' +
      '<a class="al-link" href="' + ROOT + 'member.html">เลขสมาชิกและการเชื่อมบัญชี</a></span>');
    if (methods.binding_required) {
      form.style.display = 'none';
      toggle.addEventListener('click', function () { form.style.display = ''; toggle.style.display = 'none'; claimInput.focus(); });
    } else {
      toggle.style.display = 'none';
    }

    function showMain() {
      box.innerHTML = '';
      if (!cfg.page) box.appendChild(el('<div class="al-title">เข้าสู่ระบบ</div>'));
      box.appendChild(errBox);
      if (methods.phone_otp) phoneFlow(box, { purpose: 'login', types: cfg.types, sendLabel: cfg.page ? 'รับรหัสทาง SMS' : '', onResult: onLogin, onError: showErr });
      if (methods.phone_otp && (methods.line || methods.google)) box.appendChild(el('<div class="al-or">หรือ</div>'));
      if (methods.line) lineButton(box, { mode: 'login', types: cfg.types, onError: showErr });
      if (methods.google) googleButton(box, { mode: 'login', types: cfg.types, onError: showErr });
      var more = cfg.page ? el('<details class="al-more"><summary>เข้าไม่ได้ หรือจัดการบัญชี</summary></details>') : box;
      more.appendChild(toggle);
      more.appendChild(manageLink);
      if (more !== box) box.appendChild(more);
    }

    function showBind(bindToken, name, isRecovery) {
      form.style.display = 'none';
      box.innerHTML = '';
      box.appendChild(el('<div class="al-title">' + (isRecovery ? 'กู้บัญชี' : 'ผูกช่องทางเข้าสู่ระบบ') + (name ? ' — ' + esc(name) : '') + '</div>'));
      box.appendChild(el('<p class="al-note" style="margin:0 0 10px">' + (isRecovery
        ? 'ช่องทางเดิมของบัญชีนี้ถูกยกเลิกแล้ว ผูกเบอร์มือถือหรือ LINE ใหม่เพื่อเข้าใช้งานต่อ (ภายใน 30 นาที)'
        : 'ครั้งแรกเท่านั้น: ผูกเบอร์มือถือหรือ LINE กับบัญชีนี้ ครั้งต่อไปเข้าด้วยช่องทางนี้ได้เลย และรหัสเดิมจะใช้ไม่ได้อีก (ภายใน 30 นาที)') + '</p>'));
      box.appendChild(errBox);
      if (methods.phone_otp) phoneFlow(box, { purpose: 'bind', bindToken: bindToken, onResult: onLogin, onError: showErr });
      if (methods.phone_otp && (methods.line || methods.google)) box.appendChild(el('<div class="al-or">หรือ</div>'));
      if (methods.line) lineButton(box, { mode: 'bind', bindToken: bindToken, onError: showErr }, 'ผูกกับ LINE');
      if (methods.google) googleButton(box, { mode: 'bind', bindToken: bindToken, onError: showErr }, 'ผูกกับ Google');
      var back = el('<a class="al-link">ยกเลิก</a>');
      back.addEventListener('click', function () { showErr(''); showMain(); });
      box.appendChild(back);
    }

    function showSelect(r) {
      form.style.display = 'none';
      box.innerHTML = '';
      box.appendChild(el('<div class="al-title">เลือกบัญชีที่ต้องการใช้</div>'));
      box.appendChild(errBox);
      r.accounts.forEach(function (a) {
        var b = el('<button type="button" class="al-acc"><b>' + esc(a.display_name) + '</b><small>' + esc(a.detail) + '</small></button>');
        b.addEventListener('click', async function () {
          try { deliver(await api('POST', '/auth/select', { select_token: r.select_token, subject_type: a.subject_type, subject_id: a.subject_id })); } catch (e) { showErr(msg(e.body)); }
        });
        box.appendChild(b);
      });
    }

    function onLogin(r) {
      if (r.select_required) { showSelect(r); return; }
      if (r.access_token) { deliver(r); return; }
      if (r.bound) { showErr(''); showMain(); }
    }

    // รหัสเดิม / รหัสกู้บัญชี — ดักก่อนสคริปต์ login เดิมของหน้า (capture phase)
    async function legacy(claim) {
      showErr('');
      try {
        if (/^rc[-\s]?[a-z0-9]{4}/i.test(claim)) {
          var rc = await api('POST', '/auth/recovery', { code: claim });
          showBind(rc.bind_token, rc.display_name, true);
          return;
        }
        deliver(await api('POST', '/auth/login', { external_subject_claim: claim }));
      } catch (e) {
        if (e.body && e.body.error === 'binding_required') { showBind(e.body.bind_token, e.body.display_name, false); return; }
        showErr(msg(e.body));
      }
    }
    showMain();
    handleReturn(onLogin, showErr);
    return { legacy: legacy };
  }

  // ถามช่องทางที่เปิดทันทีที่โหลดสคริปต์ (backend บน Render อาจตื่นช้า) แล้วดักฟอร์มรหัสเดิมตั้งแต่ตอนนี้
  // ถ้าสุดท้ายไม่ได้เปิดช่องทางใด ส่งฟอร์มต่อให้สคริปต์ login เดิมของหน้าทำงานตามปกติ
  var methodsP = cfg.manage ? Promise.resolve(null) : api('GET', '/auth/methods').then(inApp).catch(function () { return null; });
  var ui = null;
  var bypass = false;
  function active(m) { return Boolean(m && (m.phone_otp || m.line)); }
  async function routeLegacy(claim, replay) {
    var m = await methodsP;
    if (!active(m)) { bypass = true; try { replay(); } finally { bypass = false; } return; }
    if (!ui) ui = mountLogin(m);
    if (ui) ui.legacy(claim);
  }
  if (!cfg.manage) {
    document.addEventListener('submit', function (e) {
      var form = document.getElementById('loginForm');
      var claimInput = document.getElementById('claimInput');
      if (bypass || e.target !== form || !claimInput) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      var claim = claimInput.value.trim();
      if (claim) routeLegacy(claim, function () { form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
    }, true);
    // ปุ่มบัญชีทดลอง (farmer-login.html) เรียก login เดิมตรง ๆ — ส่งผ่านเส้นทางเดียวกัน
    document.addEventListener('click', function (e) {
      var b = !bypass && e.target.closest && e.target.closest('[data-claim]');
      var claimInput = document.getElementById('claimInput');
      if (!b || !claimInput) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      claimInput.value = b.getAttribute('data-claim');
      routeLegacy(b.getAttribute('data-claim'), function () { b.click(); });
    }, true);
  }

  /** ในแอปมือถือใช้เบอร์โทรอย่างเดียว (Google ไม่ให้เข้าสู่ระบบในแอปแบบนี้ และ App Store ข้อ 4.8) */
  function inApp(m) { if (m && window.AgroLinkInApp) { m.line = false; m.google = false; } return m; }
  async function init() {
    var m = await methodsP;
    if (active(m) && !ui) ui = mountLogin(m);
  }

  window.AgroLinkAuth = {
    api: api, apiBase: API_BASE, msg: msg, esc: esc, el: el, injectStyle: injectStyle,
    phoneFlow: phoneFlow, lineButton: lineButton, googleButton: googleButton, handleReturn: handleReturn,
    methods: function () { return api('GET', '/auth/methods').then(inApp); },
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
