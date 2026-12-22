const test = require('node:test');
const assert = require('node:assert/strict');
const { buildXlsx, zip } = require('../src/lib/xlsx');
const { readTable } = require('../src/lib/xlsxRead');

test('อ่าน .xlsx ที่ระบบสร้างเอง: ภาษาไทย อักขระพิเศษ ตัวเลข ช่องว่าง', () => {
  const b = buildXlsx([{ name: 'สินค้า', columns: [{ header: 'รหัส' }, { header: 'ชื่อ' }, { header: 'ราคา', type: 'number' }], rows: [['A-1', 'น้ำ <ดื่ม> & "แร่"', 60], ['A-2', '', 55.5]] }]);
  assert.deepEqual(readTable(b), [['รหัส', 'ชื่อ', 'ราคา'], ['A-1', 'น้ำ <ดื่ม> & "แร่"', '60'], ['A-2', '', '55.5']]);
});
test('อ่าน .xlsx แบบ Excel: ข้อความใช้ร่วม วันที่ ช่องที่ข้าม แผ่นงานตามลำดับ', () => {
  const b = zip([
    { name: 'xl/workbook.xml', data: '<workbook><sheets><sheet name="B" sheetId="2" r:id="rId9"/><sheet name="A" sheetId="1" r:id="rId1"/></sheets></workbook>' },
    { name: 'xl/_rels/workbook.xml.rels', data: '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/><Relationship Target="/xl/worksheets/sheet2.xml" Id="rId9"/></Relationships>' },
    { name: 'xl/sharedStrings.xml', data: '<sst><si><t>ล็อต</t></si><si><r><t>แยก</t></r><r><t xml:space="preserve"> ส่วน</t></r><rPh><t>x</t></rPh></si></sst>' },
    { name: 'xl/styles.xml', data: '<styleSheet><numFmts><numFmt numFmtId="170" formatCode="dd/mm/yyyy"/></numFmts><cellXfs><xf numFmtId="0"/><xf numFmtId="14"/><xf numFmtId="170"/></cellXfs></styleSheet>' },
    { name: 'xl/worksheets/sheet1.xml', data: '<worksheet><sheetData><row r="1"><c r="A1"><v>1</v></c></row></sheetData></worksheet>' },
    { name: 'xl/worksheets/sheet2.xml', data: '<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="C1" t="s"><v>1</v></c></row><row r="2"/><row r="3"><c r="A3" s="1"><v>46379</v></c><c r="B3" s="2"/><c r="C3"><v>0.30000000000000004</v></c></row></sheetData></worksheet>' },
  ]);
  assert.deepEqual(readTable(b), [['ล็อต', '', 'แยก ส่วน'], ['2026-12-23', '', '0.3']]);
});
test('อ่าน .csv: UTF-8 มี BOM, windows-874, คั่นด้วย ; และเครื่องหมายคำพูด', () => {
  assert.deepEqual(readTable(Buffer.from('\ufeffรหัส,ชื่อ\r\nA,"น้ำ, ""ดี"""\r\n\r\n')), [['รหัส', 'ชื่อ'], ['A', 'น้ำ, "ดี"']]);
  const th874 = Buffer.from([0xa1, 0xa2, 0x3b, 0x31, 0x0a, 0xa3, 0x3b, 0x32]); assert.deepEqual(readTable(th874), [['กข', '1'], ['ฃ', '2']]);
});
test('ไฟล์ผิดชนิด เสีย หรือใหญ่เกินถูกปฏิเสธ', () => {
  assert.throws(() => readTable(Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 1, 2])), /old_excel_file/); assert.throws(() => readTable(Buffer.from('PK\x03\x04garbage')), /invalid_file/);
  assert.throws(() => readTable(Buffer.from([1, 0, 2, 0, 3])), /invalid_file/); assert.throws(() => readTable(Buffer.from('a\n'.repeat(600))), /file_too_large/);
  const bomb = zip([{ name: 'xl/workbook.xml', data: '<sheets><sheet r:id="r"/></sheets>' }, { name: 'xl/worksheets/sheet1.xml', data: ' '.repeat(13 * 1024 * 1024) }]); assert.ok(bomb.length < 1e5); assert.throws(() => readTable(bomb), /file_too_large/);
});
