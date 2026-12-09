/**
 * ทดสอบ: เติมข้อมูลตั้งตลาดให้ครบ (grant_market_terms.sql) — มาตรฐานสินค้า · เงื่อนไขเพิ่มเติมของผู้ซื้อ · ภาพสินค้า · สเปค
 * แล้วทีมงานอนุมัติพร้อมรายชื่อผู้ขายที่เชิญ · call = (token, method, path, body, expect) ของไฟล์ทดสอบ
 */
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

async function readyTerms(call, token, requestId) {
  const v = await call(token, 'GET', `/market-terms/${requestId}`);
  const body = {};
  if (!v.checklist.conditions) body.conditions = [{ topic: 'payment', text: 'ชำระเงินภายใน 30 วันหลังตรวจรับ' }];
  if (!v.checklist.standards) {
    const lib = await call(token, 'GET', `/market-terms/standards?request_id=${requestId}`);
    body.standard_ids = [(lib.find((x) => x.suggested) || lib[0]).standard_id];
  }
  if (!v.checklist.spec) body.spec = { ...v.spec, name: (v.spec && v.spec.name) || 'สินค้า', description: 'ตามประกาศ' };
  if (Object.keys(body).length) await call(token, 'PUT', `/market-terms/${requestId}`, body);
  if (!v.checklist.product_image) {
    await call(token, 'POST', `/market-terms/${requestId}/files`, { filename: 'product.png', content_type: 'image/png', file_base64: PNG, label: 'ภาพสินค้า' }, 201);
  }
}

async function approveReady(call, admin, requestId, inviteIds, extra = {}) {
  await readyTerms(call, admin, requestId);
  return call(admin, 'POST', `/admin/market-open-requests/${requestId}/approve`, { invite_org_ids: inviteIds, ...extra });
}

module.exports = { PNG, readyTerms, approveReady };
