const express = require('express');

const { withServiceRole } = require('../db/pool');
const PV = require('../lib/provincial');
const CEO = require('../lib/provincialCeo');

/**
 * หน้าเว็บสาธารณะรายจังหวัด (Provincial Portal ระยะ 1 · db/grant_provincial_agent_p1.sql) · mount ที่ /public/provinces · ไม่ต้องเข้าสู่ระบบ
 *   GET /public/provinces          77 จังหวัด + เปิดแล้วหรือยัง (มีตัวแทนนำร่อง/ใช้งาน)
 *   GET /public/provinces/:slug    ตัวแทน เนื้อหาที่ส่วนกลางอนุมัติแล้ว ตัวเลขรวม สหกรณ์ที่ผ่าน KYB (ล่าสุด 30 แห่ง + จำนวน) และรหัสลิงก์สมัครของหน้าเว็บ
 *   GET /public/provinces/:slug/cover  ภาพปกของหน้าเว็บที่อนุมัติแล้ว (ระยะ 3 ส่วนที่ 2)
 *   แสดงเฉพาะตัวเลขรวมและชื่อองค์กร — ไม่มีข้อมูลรายบุคคล
 */
const Web = require('../lib/ceoWebsite');
const router = express.Router();
/** ข้อมูลที่แสดงสาธารณะของสมาชิกที่ยินยอม (ไม่มีรหัสภายใน) */
const pub = (r) => ({ org_name: r.org_name, org_type_th: r.org_type_th, district_code: r.district_code, tagline: r.tagline || null });
const send = (res, next, err) => (err && err.body && Number.isInteger(err.status) ? res.status(err.status).json(err.body) : next(err));

router.get('/', async (req, res, next) => {
  try {
    res.set('Cache-Control', 'public, max-age=300');
    res.json(await withServiceRole(async (c) => {
      const sub = await PV.subdomains(c);
      const rows = (await c.query(
        `SELECT p.province_code, p.slug, p.province_name_th, p.region_th, (t.agent_name IS NOT NULL) AS open, t.agent_name
           FROM registry.province p
           LEFT JOIN LATERAL (SELECT string_agg(a.org_name, ', ' ORDER BY x.created_at) AS agent_name FROM provincial.territory x JOIN identity.organization a ON a.org_id = x.agent_org_id
                               WHERE x.province_code = p.province_code AND x.status IN ('pilot', 'active')) t ON true
          ORDER BY p.region_th, p.province_name_th`,
      )).rows;
      return { provinces: rows.map(({ province_code: code, ...r }) => ({ ...r, subdomain_url: r.open && sub.has(code) ? PV.subdomainUrl(r.slug) : null })) };
    }));
  } catch (err) { send(res, next, err); }
});

router.get('/:slug', async (req, res, next) => {
  const slug = PV.str(req.params.slug).toLowerCase();
  if (!/^[a-z-]{2,40}$/.test(slug)) return res.status(404).json({ error: 'province_not_found' });
  try {
    const site = req.query.view === 'site';
    res.set('Cache-Control', site || req.query.ceo !== undefined ? 'no-store' : 'public, max-age=120');
    return res.json(await withServiceRole(async (c) => {
      const p = await PV.provinceBySlug(c, slug);
      if (!p) throw PV.httpErr(404, 'province_not_found');
      const t = (await c.query(
        `SELECT t.agent_org_id, a.org_name FROM provincial.territory t JOIN identity.organization a ON a.org_id = t.agent_org_id
          WHERE t.province_code = $1 AND t.status IN ('pilot', 'active') ORDER BY t.created_at LIMIT 1`, [p.province_code],
      )).rows[0] || null;
      const many = (await CEO.ceos(c, p.province_code)).filter((x) => x.shared && PV.LIVE.includes(x.status)); // จังหวัดหลาย CEO: ไม่ระบุรายใดรายหนึ่ง และไม่ใช้ลิงก์ชวนของรายใด
      const person = req.query.ceo !== undefined ? Web.choose(many, PV.str(req.query.ceo).toUpperCase()) : null;
      const {table,key,id} = Web.target(person || p);
      const page = t ? (await c.query(`SELECT published, published_at FROM ${table} WHERE ${key} = $1`, [id])).rows[0] : null;
      const invite = t && (person || !many.length) ? (await c.query(
        'SELECT code FROM provincial.invite WHERE agent_org_id = $1 AND province_code = $2 AND is_default AND active', [(person || t).agent_org_id, p.province_code],
      )).rows[0] : null;
      const visible = {
        province: { slug: p.slug, name_th: p.province_name_th, region_th: p.region_th },
        // ระยะ 4: โดเมนย่อยของจังหวัด (เปิดโดยส่วนกลาง + มีตัวแทน) — null = ใช้หน้าแบบ path
        subdomain_url: t && (await PV.subdomains(c)).has(p.province_code) ? PV.subdomainUrl(p.slug) : null,
        open: Boolean(t),
        site_code: person ? person.ceo_code : null,
        agent: person ? { org_name: person.agent_name, scope: person.scope_label } : t && !many.length ? { org_name: t.org_name } : null,
        ceos: person ? [] : many.map((x) => ({ code: x.ceo_code, org_name: x.agent_name, scope: x.scope_label })),
        page: page && page.published ? (({ cover_file_id: cf, logo_file_id: lf, featured: _f, ...rest }) => ({ ...rest, has_cover: Boolean(cf), has_logo: Boolean(lf), published_at: page.published_at }))(page.published) : null,
        // ระยะ 4: สมาชิกเด่น (ตัวแทนเลือก ส่วนกลางอนุมัติ) + รายชื่อองค์กรที่ยินยอมแสดงชื่อ — ตรวจความยินยอม ณ เวลาที่เปิดดู
        featured: t && page && page.published && Array.isArray(page.published.featured) && page.published.featured.length
          ? (await PV.consenting(c, p.iso_code, { ids: page.published.featured, territoryId: person?.territory_id })).map(pub) : [],
      };
      // The provincial website does not need membership totals, directories or sales.
      if (site || person) {
        if (visible.page) visible.page.news = PV.visiblePosts(visible.page.news);
        return { ...visible, invite_code: invite ? invite.code : null };
      }
      const s = await PV.stats(c, p);
      // ชื่อสหกรณ์ที่ใช้ AgroLink — แสดงล่าสุด 30 แห่ง + จำนวนทั้งหมด
      const coops = (await c.query(
        `SELECT org_name FROM identity.organization WHERE region_code = $1 AND org_type = 'Cooperative' AND kyb_status = 'Verified'
          ORDER BY created_at DESC, org_name LIMIT 30`, [p.iso_code],
      )).rows.map((r) => r.org_name);
      const coopRow = s.organizations.by_type.find((r) => r.org_type === 'Cooperative');
      return {
        ...visible,
        directory: (await PV.consenting(c, p.iso_code)).map(pub),
        stats: {
          organizations: s.organizations.verified,
          by_type: s.organizations.by_type.filter((r) => r.verified > 0).map((r) => ({ label: r.label, count: r.verified })),
          farmers: s.farmers.total,
          coops_official: s.coops.official, coops_joined: s.coops.joined,
          orders: s.marketplace.orders,
        },
        coops,
        coops_total: coopRow ? coopRow.verified : 0,
        invite_code: invite ? invite.code : null,
      };
    }));
  } catch (err) { return send(res, next, err); }
});

router.get('/:slug/cover', async (req, res, next) => {
  const slug = PV.str(req.params.slug).toLowerCase();
  if (!/^[a-z-]{2,40}$/.test(slug)) return res.status(404).json({ error: 'province_not_found' });
  try {
    const buf = await withServiceRole(async (c) => {
      const p = await PV.provinceBySlug(c, slug);
      if (!p) throw PV.httpErr(404, 'province_not_found');
      if (req.query.ceo !== undefined) {
        const person = Web.choose(await CEO.ceos(c, p.province_code), PV.str(req.query.ceo).toUpperCase());
        const r = (await c.query('SELECT published FROM provincial.ceo_page WHERE territory_id=$1', [person.territory_id])).rows[0];
        return PV.sendImage(c, res, r?.published?.[req.query.asset === 'logo' ? 'logo_file_id' : 'cover_file_id'], 'no-store');
      }
      const pg = (await c.query(
        `SELECT pg.published FROM provincial.page pg WHERE pg.province_code = $1 AND EXISTS (SELECT 1 FROM provincial.territory t WHERE t.province_code = pg.province_code AND t.status IN ('pilot', 'active'))`, [p.province_code],
      )).rows[0];
      return PV.sendImage(c, res, pg && pg.published && pg.published[req.query.asset === 'logo' ? 'logo_file_id' : 'cover_file_id'], 'public, max-age=600');
    });
    return res.send(buf);
  } catch (err) { return send(res, next, err); }
});

module.exports = router;
