#!/usr/bin/env python3
"""Replace the AgroLink shared site header AND footer in every public page with the 2026-12 versions
(header: หน้าหลัก / เกี่ยวกับเรา / แพลตฟอร์ม / บริการ / สำหรับคุณ / พันธมิตร / ข่าวสาร + search + TH|EN + contact;
 footer: one band with logo, 6 links, copyright and legal links).

Usage: python3 build_header.py <frontend-dir> [--check]
Each page keeps its own login button (login.html, farmer-login.html, coop/index.html, ...).
Line endings of each file are preserved.
"""
import glob, os, re, sys

MARK = '<!-- ===== AgroLink shared site header'
FMARK = '<!-- ===== AgroLink shared site footer'


def item(href, icon, key, text, dkey=None, dtext=None, ext=False, sub=False):
    attrs = ' target="_blank" rel="noopener"' if ext else ''
    d = f'<span class="sh-d" data-i18n="{dkey}">{dtext}</span>' if dkey else ''
    cls = ' class="sh-sub"' if sub else ''
    return (f'<li{cls}><a href="{href}"{attrs}><span class="sh-mi"><i class="fa-solid {icon}" aria-hidden="true"></i></span>'
            f'<span><b data-i18n="{key}">{text}</b>{d}</span></a></li>')


def plain(href, key, text):
    return f'<li><a class="sh-plain" href="{href}"><span data-i18n="{key}">{text}</span></a></li>'


def col(hkey, htext, items):
    return f'<div class="sh-col"><h3 data-i18n="{hkey}">{htext}</h3><ul>{"".join(items)}</ul></div>'


def feature(tkey, ttext, dkey, dtext, href, lkey, ltext):
    return (f'<div class="sh-feature"><small>AgroLink</small><b data-i18n="{tkey}">{ttext}</b><p data-i18n="{dkey}">{dtext}</p>'
            f'<a href="{href}"><span data-i18n="{lkey}">{ltext}</span> <i class="fa-solid fa-arrow-right" aria-hidden="true"></i></a></div>')


def mega(mid, key, text, body):
    return (f'<li class="sh-has-mega"><button type="button" class="sh-link sh-trigger" aria-expanded="false" aria-controls="sh-mega-{mid}">'
            f'<span data-i18n="{key}">{text}</span> <i class="fa-solid fa-chevron-down sh-chev" aria-hidden="true"></i></button>'
            f'<div class="sh-mega" id="sh-mega-{mid}"><div class="sh-container sh-mega-inner">{body}</div></div></li>')


MENUS = [
    mega('about', 'sh2_about', 'เกี่ยวกับเรา',
         col('sh_mh_about', 'บริษัท', [
             item('about.html', 'fa-building', 'sh_m_about', 'ข้อมูลบริษัท'),
             item('about-video.html', 'fa-circle-play', 'sh_m_about_video', 'เกี่ยวกับ AgroLink (วิดีโอ)'),
             item('business-model.html', 'fa-chart-line', 'sh_m_investor', 'นักลงทุน', 'sh_md_investor', 'โมเดลธุรกิจและแผนการเติบโต'),
             item('contact.html', 'fa-envelope', 'sh_m_contact', 'ติดต่อเรา'),
         ]) +
         col('sh_mh_eco_overview', 'ภาพรวม', [
             item('index.html#ecosystem', 'fa-circle-nodes', 'sh_m_eco', 'ภาพรวมระบบนิเวศ', 'sh_md_eco', 'AgroLink เชื่อมทุกฝ่ายด้วยข้อมูลเดียวกัน'),
             item('index.html#roadmap', 'fa-route', 'sh_fl_roadmap', 'แผนขยายสินค้า'),
         ]) +
         feature('sh_mf_eco_t', 'เกษตรกรและสหกรณ์คือศูนย์กลาง', 'sh_mf_eco_d', 'ทุกบริการทำงานบนโครงสร้างพื้นฐานข้อมูลเดียวกัน',
                 'about-video.html', 'sh2_mf_video_l', 'ชมวิดีโอแนะนำ')),
    mega('platform', 'sh2_platform', 'แพลตฟอร์ม',
         col('sh_mh_tech', 'เทคโนโลยีและข้อมูล', [
             item('production-cycle-template.html', 'fa-layer-group', 'sh_m_farmos', 'Farm OS', 'sh_md_farmos', 'แม่แบบวงจรการผลิตและการวางแผน'),
             item('ai-satellite-guide.html', 'fa-satellite', 'sh_m_ai', 'AI และดาวเทียม', 'sh_md_ai', 'ข้อมูลดาวเทียมและ AI ภาคสนาม'),
             item('carbon-module-guide.html', 'fa-clipboard-check', 'sh_m_verify', 'ข้อมูลการผลิตและการตรวจสอบ', 'sh_md_verify', 'กลไก MRV และการทวนสอบ'),
             item('traceability-article.html', 'fa-qrcode', 'sh_m_trace', 'การตรวจสอบย้อนกลับ (Traceability)', 'sh_md_trace', 'ติดตามสินค้าจากฟาร์มถึงผู้บริโภค'),
         ]) +
         col('sh_mh_portal', 'พอร์ทัลและการใช้งาน', [
             item('member-portals.html', 'fa-right-to-bracket', 'sh_m_portal', 'พอร์ทัลสมาชิก', 'sh_md_portal', 'พอร์ทัลของแต่ละกลุ่มและการเชื่อมโยง'),
             item('demo-preview.html', 'fa-route', 'sh_m_demo', 'ตัวอย่างการใช้งานทีละขั้นตอน', 'sh_md_demo', 'เดินเรื่องการใช้งานจริง 6 ขั้นตอน'),
             item('https://agrolink-dairy-platform.netlify.app/', 'fa-chart-line', 'sh_m_dairy_dash', 'Dashboard โคนมแห่งชาติ', 'sh_md_dairy_dash', 'ภาพรวมข้อมูลโคนมทั้งประเทศ · เปิดแท็บใหม่', ext=True),
             item('auction-intro.html', 'fa-gavel', 'sh_m_auction', 'Auction Place ระบบประมูล'),
         ]) +
         feature('sh_mf_tech_t', 'AI + Satellite + IoT', 'sh_mf_tech_d', 'เปลี่ยนกิจกรรมในแปลงให้เป็นข้อมูลที่ใช้งานได้จริง',
                 'ai-satellite-guide.html', 'sh_mf_tech_l', 'เรียนรู้เทคโนโลยี')),
    mega('services', 'sh2_services', 'บริการ',
         col('sh2_h_market', 'ตลาดและบริการเกษตร', [
             item('marketplace-partners.html', 'fa-store', 'sh_m_market', 'ตลาดกลาง / ผู้ซื้อ-โรงงาน'),
             item('logistics-portal.html', 'fa-truck', 'sh_m_logistics', 'ผู้ให้บริการขนส่ง'),
             item('machinery-portal.html', 'fa-tractor', 'sh_m_machinery', 'ผู้ให้บริการเครื่องจักรกลการเกษตร'),
             item('custom-fertilizer.html', 'fa-flask', 'sh_m_fert', 'ปุ๋ยสั่งตัด'),
         ]) +
         col('sh_mh_fin', 'การเงินและประกันภัย', [
             item('finance-partners.html', 'fa-building-columns', 'sh_m_finance', 'การเงิน', 'sh_md_finance', 'เชื่อมข้อมูลการผลิตกับผู้ให้บริการทางการเงิน'),
             item('agri-insurance-ecosystem.html', 'fa-shield-halved', 'sh_m_ins_eco', 'ภาพรวมระบบนิเวศประกันภัย'),
             item('insurance-marketplace.html', 'fa-umbrella', 'sh_m_ins_market', 'พอร์ทัลประกันภัยเกษตร'),
         ]) +
         col('sh_mh_green', 'ความยั่งยืน', [
             item('carbon-credit-article.html', 'fa-leaf', 'sh_m_carbon', 'คาร์บอนเครดิต', 'sh_md_carbon', 'นาเปียกสลับแห้ง (AWD) และการทวนสอบ'),
             item('biomass-economy.html', 'fa-recycle', 'sh_m_bio', 'เศรษฐกิจชีวมวล', 'sh_md_bio', 'เปลี่ยนวัสดุเหลือใช้เป็นรายได้'),
             item('straw-mushroom-cooperative.html', 'fa-seedling', 'sh_m_mushroom', 'เห็ดฟางครบวงจร', 'sh_md_mushroom', 'การผลิตเห็ดฟางแบบใหม่ แบบอานนท์ 2589'),
         ]) +
         feature('sh_mf_fin_t', 'AgroLink ไม่ใช่ผู้ให้สินเชื่อ', 'sh_mf_fin_d', 'การอนุมัติ วงเงิน และอัตราดอกเบี้ย เป็นการพิจารณาของผู้ให้บริการทางการเงินแต่ละราย',
                 'finance-partners.html', 'sh_mf_fin_l', 'ดูพันธมิตรการเงิน')),
    mega('foryou', 'sh2_foryou', 'สำหรับคุณ',
         col('sh2_h_users', 'สหกรณ์และเกษตรกร', [
             item('coop-portal.html', 'fa-people-roof', 'sh_m_coop', 'สำหรับสหกรณ์', 'sh_md_coop', 'Cooperative Digital Hub'),
             item('https://agrolink-coop-hub.netlify.app/#welcome', 'fa-flag', 'sh_m_coop_pilot', 'Pilot Project 10 สหกรณ์', 'sh_md_coop_pilot', 'โครงการนำร่องสหกรณ์ · เปิดแท็บใหม่', ext=True, sub=True),
             item('for-farmers.html', 'fa-seedling', 'sh_m_farmer', 'สำหรับเกษตรกร', 'sh_md_farmer', 'ข้อมูลแปลง การเงิน ตลาด ในที่เดียว'),
             item('for-farmers-crop.html', 'fa-wheat-awn', 'sh_m_f_crop', 'เกษตรกรผู้ปลูกพืช'),
             item('for-farmers-livestock.html', 'fa-cow', 'sh_m_f_live', 'เกษตรกรผู้เลี้ยงสัตว์บก'),
             item('for-farmers-aquaculture.html', 'fa-fish', 'sh_m_f_aqua', 'เกษตรกรผู้เลี้ยงสัตว์น้ำ'),
         ]) +
         col('sh_mh_sol_crops', 'พืชเศรษฐกิจครบวงจร', [
             plain('integrated-rice-business.html', 'sh_m_rice', 'ธุรกิจข้าวครบวงจร'),
             plain('integrated-cassava-business.html', 'sh_m_cassava', 'มันสำปะหลังครบวงจร'),
             plain('integrated-corn-business.html', 'sh_m_corn', 'ข้าวโพดครบวงจร'),
             plain('integrated-sugarcane-business.html', 'sh_m_sugarcane', 'อ้อยน้ำตาล'),
             plain('integrated-palmoil-business.html', 'sh_m_palm', 'ปาล์มน้ำมัน'),
             plain('integrated-durian-business.html', 'sh_m_durian', 'ทุเรียนครบวงจร'),
             # ซ่อนไว้ก่อน (2026-12): plain('integrated-longan-business.html', 'sh_m_longan', 'ลำไย'),
             # ซ่อนไว้ก่อน (2026-12): plain('integrated-coconut-business.html', 'sh_m_coconut', 'มะพร้าวน้ำหอมครบวงจร'),
             # ซ่อนไว้ก่อน (2026-12): plain('rap-t-coffee.html', 'sh_m_coffee', 'กาแฟ'),
         ]) +
         col('sh_mh_sol_animal', 'ปศุสัตว์และประมง', [
             plain('integrated-dairy-business.html', 'sh_m_dairy_full', 'โคนมครบวงจร'),
             plain('for-farmers-livestock.html', 'sh_m_livestock', 'ปศุสัตว์'),
             plain('integrated-shrimp-business.html', 'sh_m_shrimp', 'กุ้ง'),
             # ซ่อนไว้ก่อน (2026-12): plain('rap-t-tilapia.html', 'sh_m_tilapia', 'ปลานิล/ทับทิมกระชัง'),
             # ซ่อนไว้ก่อน (2026-12): plain('integrated-seabass-business.html', 'sh_m_seabass', 'ปลากระพง/เก๋ากระชัง'),
         ]) +
         feature('sh_mf_sol_t', 'โครงการ RAP-T', 'sh_mf_sol_d', 'ต่อยอดห่วงโซ่คุณค่าสินค้าเกษตรสำคัญของประเทศ',
                 'rap-t-project.html', 'sh_mf_sol_l', 'ดูโครงการ RAP-T')),
    mega('partners', 'sh2_partners', 'พันธมิตร',
         col('sh2_h_ptypes', 'ประเภทพันธมิตร', [
             item('finance-partners.html', 'fa-building-columns', 'sh_pc2', 'สถาบันการเงิน'),
             item('technology-partners.html', 'fa-microchip', 'sh_m_tech_partner', 'พันธมิตรเทคโนโลยี'),
             item('marketplace-partners.html', 'fa-basket-shopping', 'sh_fl_buyer', 'ผู้ซื้อ'),
             item('insurance-portal.html', 'fa-user-shield', 'sh_pc7', 'ผู้ให้บริการประกันภัย'),
         ]) +
         col('sh_mh_eco_partners', 'ผู้ให้บริการและผู้ซื้อ', [
             item('logistics-portal.html', 'fa-truck', 'sh_pc4', 'ผู้ให้บริการขนส่ง'),
             item('machinery-portal.html', 'fa-tractor', 'sh_m_machinery', 'ผู้ให้บริการเครื่องจักรกลการเกษตร'),
             item('biomass-portal.html', 'fa-recycle', 'sh_pc6', 'ผู้รับซื้อชีวมวล'),
         ]) +
         col('sh2_h_join', 'ร่วมเป็นพันธมิตร', [
             item('index.html#partners', 'fa-handshake', 'sh2_p_status', 'สถานะความร่วมมือ'),
             item('register-provider.html', 'fa-user-plus', 'sh2_p_register', 'ลงทะเบียนผู้ให้บริการ'),
             item('contact.html', 'fa-envelope', 'sh2_p_contact', 'ติดต่อเพื่อร่วมมือ'),
         ]) +
         feature('sh2_mf_pt_t', 'แสดงเฉพาะความร่วมมือที่ตรวจสอบได้', 'sh2_mf_pt_d', 'รายชื่อและตราสัญลักษณ์ของหน่วยงานจะเผยแพร่เมื่อได้รับอนุญาตเป็นลายลักษณ์อักษร',
                 'index.html#partners', 'sh2_mf_pt_l', 'ดูสถานะความร่วมมือ')),
    mega('news', 'sh2_news', 'ข่าวสาร',
         col('sh2_h_articles', 'บทความ', [
             item('agrolink-platform-article.html', 'fa-handshake', 'sh2_n_platform', 'AgroLink ทำจบครบวงจร: ซื้อขาย คุณภาพ โลจิสติกส์ ตรวจสอบย้อนกลับ'),
             item('carbon-credit-article.html', 'fa-leaf', 'sh2_n_carbon', 'คาร์บอนเครดิตจากนาเปียกสลับแห้ง'),
             item('traceability-article.html', 'fa-qrcode', 'sh_m_trace', 'การตรวจสอบย้อนกลับ (Traceability)'),
             item('ai-satellite-guide.html', 'fa-satellite', 'sh2_n_ai', 'AI และดาวเทียมทำงานอย่างไร'),
         ]) +
         col('sh2_h_media', 'สื่อและข้อมูล', [
             item('about-video.html', 'fa-circle-play', 'sh2_n_video', 'วิดีโอแนะนำ AgroLink'),
             item('rice-prices.html', 'fa-chart-column', 'sh2_n_rice', 'ราคาข้าว'),
             item('guide-machinery-booking.html', 'fa-tractor', 'sh2_n_guide1', 'เอกสารชุดที่ 1: การเรียกใช้เครื่องจักรกลการเกษตร'),
             item('guide-coop-fertilizer-auction.html', 'fa-gavel', 'sh2_n_guide2', 'เอกสารชุดที่ 2: สหกรณ์เปิดประมูลซื้อปุ๋ย'),
         ]) +
         feature('sh2_mf_news_t', 'ติดตามความเคลื่อนไหว', 'sh2_mf_news_d', 'บทความ วิดีโอ และข้อมูลจาก AgroLink',
                 'contact.html', 'sh2_mf_news_l', 'ติดต่อทีมงาน')),
]

TEMPLATE = (
    MARK + ' (same on every public page; styles css/site-header.css, behaviour js/site-header.js; generated by build_header.py) ===== -->\n'
    '<a class="sh-skip" href="#sh-content" data-i18n="sh_skip">ข้ามไปยังเนื้อหาหลัก</a>\n'
    '<header class="sh-header" id="shHeader">\n'
    '  <div class="sh-container sh-row">\n'
    '    <a class="sh-brand" href="index.html"><img src="assets/agrolink-logo.png" width="284" height="220" alt="AgroLink" /></a>\n'
    '    <nav class="sh-nav" id="shNav" data-i18n="sh_nav_aria" data-i18n-attr="aria-label" aria-label="เมนูหลัก">\n'
    '      <ul class="sh-list"><li><a class="sh-link" href="index.html" data-sh-home><span data-i18n="sh2_home">หน้าหลัก</span></a></li>'
    + ''.join(MENUS) + '</ul>\n'
    '      <div class="sh-mobile-cta">@LOGIN@<a class="sh-btn sh-btn-gold" href="demo-preview.html"><span data-i18n="sh_demo">ขอชม Demo</span></a></div>\n'
    '    </nav>\n'
    '    <div class="sh-actions">\n'
    '      <button type="button" class="sh-search-btn" id="shSearchBtn" aria-expanded="false" aria-controls="shSearch" data-i18n="sh2_search_aria" data-i18n-attr="aria-label" aria-label="ค้นหา"><i class="fa-solid fa-magnifying-glass" aria-hidden="true"></i></button>\n'
    '      <button type="button" class="sh-lang" data-lang-toggle>EN</button>\n'
    '      @LOGIN@\n'
    '      <a class="sh-btn sh-btn-green" href="contact.html"><span data-i18n="sh_m_contact">ติดต่อเรา</span> <i class="fa-solid fa-arrow-right" aria-hidden="true"></i></a>\n'
    '      <button type="button" class="sh-toggle" id="shToggle" aria-expanded="false" aria-controls="shNav" data-i18n="sh_menu_aria" data-i18n-attr="aria-label" aria-label="เปิดเมนู"><i class="fa-solid fa-bars" aria-hidden="true"></i></button>\n'
    '    </div>\n'
    '  </div>\n'
    '  <div class="sh-search" id="shSearch" hidden>\n'
    '    <div class="sh-container sh-search-inner">\n'
    '      <label class="sh-search-field"><i class="fa-solid fa-magnifying-glass" aria-hidden="true"></i><input type="search" id="shSearchInput" autocomplete="off" data-i18n="sh2_search_ph" data-i18n-attr="placeholder,aria-label" placeholder="ค้นหาหน้าในเว็บไซต์ เช่น ข้าว สหกรณ์ ขนส่ง" aria-label="ค้นหาหน้าในเว็บไซต์ เช่น ข้าว สหกรณ์ ขนส่ง" /></label>\n'
    '      <ul class="sh-search-results" id="shSearchResults"></ul>\n'
    '      <p class="sh-search-none" id="shSearchNone" data-i18n="sh2_search_none" hidden>ไม่พบหน้าที่ตรงกับคำค้น</p>\n'
    '    </div>\n'
    '  </div>\n'
    '</header>'
)


FOOTER = (
    FMARK + ' (same on every public page; styles css/site-footer.css, behaviour js/site-footer.js; generated by build_header.py) ===== -->\n'
    '<footer class="sf-footer">\n'
    '  <div class="sf-container sf-row">\n'
    '    <a class="sf-brand-logo" href="index.html"><img src="assets/agrolink-logo.png" width="284" height="220" alt="AgroLink" loading="lazy" /></a>\n'
    '    <nav class="sf-links" data-i18n="sh_nav_aria" data-i18n-attr="aria-label" aria-label="เมนูหลัก">'
    '<a href="index.html"><span data-i18n="sh2_home">หน้าหลัก</span></a>'
    '<a href="about.html"><span data-i18n="sh2_about">เกี่ยวกับเรา</span></a>'
    '<a href="index.html#platforms"><span data-i18n="sh2_platform">แพลตฟอร์ม</span></a>'
    '<a href="member-portals.html"><span data-i18n="sh2_services">บริการ</span></a>'
    '<a href="carbon-credit-article.html"><span data-i18n="sh2_news">ข่าวสาร</span></a>'
    '<a href="contact.html"><span data-i18n="sh_m_contact">ติดต่อเรา</span></a></nav>\n'
    '    <div class="sf-bottom">\n'
    '      <span class="sf-copy" data-i18n="sh_copyright">© 2026 Pakdee Corporation Co.,Ltd. — สงวนลิขสิทธิ์</span>\n'
    '      <nav class="sf-legal" data-i18n="sh_legal_aria" data-i18n-attr="aria-label" aria-label="ข้อกฎหมาย">'
    '<a href="privacy-policy.html"><span data-i18n="sh_privacy">นโยบายความเป็นส่วนตัว</span></a>'
    '<a href="terms-of-use.html"><span data-i18n="sh_terms">ข้อกำหนดการใช้งาน</span></a>'
    '<a href="workos/index.html" rel="nofollow"><span data-i18n="sh_staff">สำหรับพนักงาน AgroLink</span></a></nav>\n'
    '    </div>\n'
    '  </div>\n'
    '</footer>'
)

LOGIN_RE = re.compile(r'<div class="sh-actions">.*?(<a class="sh-btn sh-btn-ghost" href="[^"]*"><span data-i18n="[^"]*">[^<]*</span></a>)', re.S)


def build(login_html):
    return TEMPLATE.replace('@LOGIN@', login_html)


def find_block(s):
    i = s.find(MARK)
    if i < 0:
        return None
    j = s.find('</header>', i)
    return i, j + len('</header>')


def main():
    root = sys.argv[1]
    check = '--check' in sys.argv
    changed = []
    for f in sorted(glob.glob(os.path.join(root, '*.html'))):
        with open(f, encoding='utf-8', newline='') as fh:
            s = fh.read()
        if 'id="shHeader"' not in s:
            continue
        blk = find_block(s)
        if not blk:
            print('SKIP (no marker):', f); continue
        old = s[blk[0]:blk[1]]
        m = LOGIN_RE.search(old.replace('\r\n', '\n'))
        login = m.group(1) if m else '<a class="sh-btn sh-btn-ghost" href="login.html"><span data-i18n="sh_login">เข้าสู่ระบบ</span></a>'
        new = build(login)
        if '\r\n' in s:
            new = new.replace('\n', '\r\n')
        out = s[:blk[0]] + new + s[blk[1]:]
        fi = out.find(FMARK)
        if fi >= 0:
            fj = out.find('</footer>', fi) + len('</footer>')
            fnew = FOOTER.replace('\n', '\r\n') if '\r\n' in s else FOOTER
            out = out[:fi] + fnew + out[fj:]
        if out != s:
            changed.append(os.path.basename(f))
            if not check:
                with open(f, 'w', encoding='utf-8', newline='') as fh:
                    fh.write(out)
    print(len(changed), 'pages', 'would change' if check else 'updated')
    print(' '.join(changed))


if __name__ == '__main__':
    main()
