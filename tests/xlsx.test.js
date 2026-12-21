import test from 'node:test';
import assert from 'node:assert/strict';
import { lerXlsx } from '../public/js/xlsx.js';
import D from '../public/js/domain.js';

// Minimal zip writer (stored entries) for a synthetic workbook.
function zipar(membros) {
  const partes = [];
  const central = [];
  let off = 0;
  for (const [nome, conteudo] of Object.entries(membros)) {
    const nomeBuf = Buffer.from(nome, 'utf8');
    const dados = Buffer.from(conteudo, 'utf8');
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(0, 8);
    local.writeUInt32LE(dados.length, 18);
    local.writeUInt16LE(nomeBuf.length, 26);
    partes.push(local, nomeBuf, dados);
    const cen = Buffer.alloc(46);
    cen.writeUInt32LE(0x02014b50, 0);
    cen.writeUInt16LE(0, 10);
    cen.writeUInt32LE(dados.length, 20);
    cen.writeUInt16LE(nomeBuf.length, 28);
    cen.writeUInt32LE(off, 42);
    central.push(cen, nomeBuf);
    off += 30 + nomeBuf.length + dados.length;
  }
  const cd = Buffer.concat(central);
  const fim = Buffer.alloc(22);
  fim.writeUInt32LE(0x06054b50, 0);
  fim.writeUInt16LE(Object.keys(membros).length, 10);
  fim.writeUInt32LE(cd.length, 12);
  fim.writeUInt32LE(off, 16);
  return new Uint8Array(Buffer.concat([...partes, cd, fim]));
}

test('xlsx no navegador: strings, números, datas e aba Base', async () => {
  const sheet = `<?xml version="1.0"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<row r="1"><c r="A1" t="inlineStr"><is><t>ServidorNome</t></is></c><c r="B1" t="inlineStr"><is><t>Matricula</t></is></c><c r="C1" t="inlineStr"><is><t>DataAdmissao</t></is></c><c r="D1" t="inlineStr"><is><t>Mes</t></is></c><c r="E1" t="inlineStr"><is><t>Ano</t></is></c></row>
<row r="2"><c r="A2" t="inlineStr"><is><t>MARIA DA SILVA</t></is></c><c r="B2"><v>100</v></c><c r="C2" s="1"><v>43174</v></c><c r="D2"><v>10</v></c><c r="E2"><v>2026</v></c></row>
<row r="3"><c r="A3" t="inlineStr"><is><t>MARIA DA SILVA</t></is></c><c r="B3"><v>100</v></c><c r="C3" s="1"><v>43174</v></c><c r="D3"><v>10</v></c><c r="E3"><v>2026</v></c></row>
</worksheet>`;
  const styles = `<?xml version="1.0"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><cellXfs count="2"><xf numFmtId="0"/><xf numFmtId="14"/></cellXfs></styleSheet>`;
  const buf = zipar({
    'xl/workbook.xml': `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheets><sheet name="Base" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    'xl/_rels/workbook.xml.rels': `<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>`,
    'xl/worksheets/sheet1.xml': sheet,
    'xl/styles.xml': styles
  });
  const rows = await lerXlsx(buf);
  assert.equal(rows.length, 2);
  const { regs, st } = D.lerLinhas(rows);
  const cons = D.consolidar(regs);
  assert.equal(cons.length, 1);
  assert.equal(cons[0].rubricas, 2);
  assert.equal(cons[0].dataAdmissao, '2018-03-15');
  assert.equal(cons[0].comp, '10/2026');
  assert.equal(st.semNome, 0);
});

test('xlsx no navegador: arquivo inválido lança erro claro', async () => {
  await assert.rejects(() => lerXlsx(new Uint8Array([1, 2, 3])), /inválido/);
});
