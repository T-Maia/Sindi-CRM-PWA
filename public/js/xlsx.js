// Minimal native XLSX reader for the browser (zero dependencies).
// Reads stored/deflated zip entries using DecompressionStream('deflate-raw'),
// shared/inline strings, numbers, booleans and date-formatted cells.

const td = new TextDecoder('utf-8');
const u16 = (b, o) => b[o] | (b[o + 1] << 8);
const u32 = (b, o) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;

async function inflarRaw(bytes) {
  if (typeof DecompressionStream !== 'function') throw new Error('Este navegador não suporta descompressão XLSX (use Chrome/Edge atualizado)');
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

export async function zipLer(buffer) {
  const b = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  let eocd = -1;
  for (let i = b.length - 22; i >= Math.max(0, b.length - 65558); i--) {
    if (u32(b, i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('Arquivo .xlsx inválido (zip não reconhecido)');
  const total = u16(b, eocd + 10);
  let off = u32(b, eocd + 16);
  const membros = new Map();
  for (let n = 0; n < total; n++) {
    if (u32(b, off) !== 0x02014b50) break;
    const metodo = u16(b, off + 10);
    const tamanhoComp = u32(b, off + 20);
    const nomeLen = u16(b, off + 28);
    const extraLen = u16(b, off + 30);
    const comenLen = u16(b, off + 32);
    const offLocal = u32(b, off + 42);
    const nome = td.decode(b.slice(off + 46, off + 46 + nomeLen));
    const local = offLocal;
    if (u32(b, local) !== 0x04034b50) throw new Error('Arquivo .xlsx corrompido');
    const nomeLocalLen = u16(b, local + 26);
    const extraLocalLen = u16(b, local + 28);
    const inicio = local + 30 + nomeLocalLen + extraLocalLen;
    const dados = b.slice(inicio, inicio + tamanhoComp);
    const conteudo = metodo === 0 ? dados : await inflarRaw(dados);
    membros.set(nome, conteudo);
    off += 46 + nomeLen + extraLen + comenLen;
  }
  return membros;
}

const decodeXml = (s) => String(s || '')
  .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => String.fromCodePoint(parseInt(h, 16)))
  .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(parseInt(d, 10)))
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
  .replace(/&apos;/g, "'").replace(/&amp;/g, '&');

function textoDaTag(bloco) {
  let out = '';
  const re = /<(?:\w+:)?t(?:\s[^>]*)?>([\s\S]*?)<\/(?:\w+:)?t>/g;
  let m;
  while ((m = re.exec(bloco))) out += decodeXml(m[1].replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1'));
  return out;
}

function colunasDoRef(ref) {
  const m = /^([A-Z]+)(\d+)$/.exec(String(ref || ''));
  if (!m) return null;
  let n = 0;
  for (const ch of m[1]) n = n * 26 + (ch.charCodeAt(0) - 64);
  return { col: n - 1, row: parseInt(m[2], 10) - 1 };
}

function extrairPlanilhas(membros) {
  const wb = membros.get('xl/workbook.xml');
  const rels = membros.get('xl/_rels/workbook.xml.rels');
  if (!wb || !rels) throw new Error('Arquivo .xlsx sem pasta de trabalho');
  const alvo = new Map();
  const reRel = /<(?:\w+:)?Relationship\s([^>]*)\/?>/g;
  let mr;
  while ((mr = reRel.exec(td.decode(rels)))) {
    const id = /(?:\w+:)?Id="([^"]+)"/.exec(mr[1]);
    const alvoAttr = /(?:\w+:)?Target="([^"]+)"/.exec(mr[1]);
    if (id && alvoAttr) alvo.set(id[1], alvoAttr[1]);
  }
  const planilhas = [];
  const reSheet = /<(?:\w+:)?sheet\s[^>]*?(?:\w+:)?name="([^"]+)"[^>]*?(?:\w+:)?r:id="([^"]+)"[^>]*\/?>/g;
  let ms;
  while ((ms = reSheet.exec(td.decode(wb)))) {
    const target = alvo.get(ms[2]) || '';
    const caminho = 'xl/' + String(target).replace(/^\/?(xl\/)?/, '');
    planilhas.push({ nome: decodeXml(ms[1]), caminho: membros.has(caminho) ? caminho : 'xl/' + target });
  }
  return planilhas;
}

function estilosDeData(membros) {
  const styles = membros.get('xl/styles.xml');
  if (!styles) return new Set();
  const xml = td.decode(styles);
  const custom = new Map();
  const reFmt = /<(?:\w+:)?numFmt\s[^>]*(?:\w+:)?numFmtId="(\d+)"[^>]*(?:\w+:)?formatCode="([^"]*)"/g;
  let m;
  while ((m = reFmt.exec(xml))) {
    if (/^[dy]/i.test(m[2]) || /[dy].*[dy]/i.test(m[2]) || /[mdhys].*[\[\]]/i.test(m[2]) || /dd|mm|yy/i.test(m[2])) custom.set(m[1], true);
  }
  const saoData = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 45, 46, 47].map(String));
  const xfs = [];
  const bloco = /<(?:\w+:)?cellXfs[^>]*>([\s\S]*?)<\/(?:\w+:)?cellXfs>/.exec(xml);
  if (bloco) {
    const reXf2 = /<(?:\w+:)?xf\s[^>]*?(?:\w+:)?numFmtId="(\d+)"[^>]*\/?>/g;
    let x;
    while ((x = reXf2.exec(bloco[1]))) xfs.push(saoData.has(x[1]) || custom.has(x[1]));
  }
  return new Set(xfs.map((ok, i) => (ok ? i : -1)).filter((i) => i >= 0).map(String));
}

function serialParaData(serial) {
  const ms = Math.round((Number(serial) - 25569) * 86400000);
  const d = new Date(ms);
  return isNaN(d) ? null : d;
}

export async function lerXlsx(buffer) {
  const membros = await zipLer(buffer);
  const planilhas = extrairPlanilhas(membros);
  if (!planilhas.length) throw new Error('Arquivo .xlsx sem planilhas');
  const escolhida = planilhas.find((p) => p.nome === 'Base') || planilhas[0];
  const folhaXml = membros.get(escolhida.caminho);
  if (!folhaXml) throw new Error('Planilha não encontrada no arquivo');
  const datas = estilosDeData(membros);
  const ssXml = membros.get('xl/sharedStrings.xml');
  const compartilhadas = [];
  if (ssXml) {
    const reSi = /<si(?:\s[^>]*)?>([\s\S]*?)<\/si>/g;
    let s;
    while ((s = reSi.exec(td.decode(ssXml)))) compartilhadas.push(textoDaTag(s[1]));
  }
  const xml = td.decode(folhaXml);
  const linhas = [];
  const reRow = /<(?:\w+:)?row(?:\s[^>]*)?>([\s\S]*?)<\/(?:\w+:)?row>/g;
  let r;
  while ((r = reRow.exec(xml))) {
    const celulas = [];
    const reC = /<(?:\w+:)?c(?:\s([^>]*?))?(?:\/>|>([\s\S]*?)<\/(?:\w+:)?c>)/g;
    let c;
    let pos = 0;
    while ((c = reC.exec(r[1]))) {
      const attrs = c[1];
      const mi = /r="([A-Z]+\d+)"/.exec(attrs);
      const idx = mi ? colunasDoRef(mi[1]).col : pos;
      pos = idx + 1;
      const t = (/(?:\w+:)?t="([^"]+)"/.exec(attrs) || [])[1] || '';
      const sAttr = (/(?:\w+:)?s="(\d+)"/.exec(attrs) || [])[1];
      const corpo = c[2] || '';
      let valor = '';
      if (t === 'inlineStr') valor = textoDaTag(corpo);
      else if (t === 's') {
        const v = /<(?:\w+:)?v[^>]*>([\s\S]*?)<\/(?:\w+:)?v>/.exec(corpo);
        valor = v ? compartilhadas[parseInt(v[1], 10)] ?? '' : '';
      } else if (t === 'str' || t === 'b') {
        const v = /<(?:\w+:)?v[^>]*>([\s\S]*?)<\/(?:\w+:)?v>/.exec(corpo);
        valor = v ? decodeXml(v[1]) : '';
      } else if (t === 'e') {
        valor = '';
      } else {
        const v = /<(?:\w+:)?v[^>]*>([\s\S]*?)<\/(?:\w+:)?v>/.exec(corpo);
        if (v) {
          const num = Number(v[1]);
          if (sAttr !== undefined && datas.has(sAttr)) valor = serialParaData(num) || '';
          else valor = v[1];
        }
      }
      celulas[idx] = valor;
    }
    if (celulas.some((x) => String(x ?? '').trim() !== '')) linhas.push(celulas);
  }
  if (!linhas.length) return [];
  const cabecalho = linhas[0].map((x) => String(x ?? '').trim());
  const objetos = [];
  for (let i = 1; i < linhas.length; i++) {
    const o = {};
    let tem = false;
    cabecalho.forEach((nome, idx) => {
      const v = linhas[i][idx];
      o[nome] = v === undefined ? '' : v;
      if (o[nome] !== '') tem = true;
    });
    if (tem) objetos.push(o);
  }
  return objetos;
}
