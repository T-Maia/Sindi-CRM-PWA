import test from 'node:test';
import assert from 'node:assert/strict';
import {
  wrapDek, unwrapDek, deriveKeys, encryptField, decryptField, blindIndex,
  encryptPayload, decryptPayload, auditHmac, randomBytes
} from '../public/js/crypto.js';

const ITER = 1000;

test('senha correta desembrulha a DEK; senha errada falha', async () => {
  const dek = randomBytes(32);
  const wrap = await wrapDek(dek, 'senha-forte-123', { iteracoes: ITER });
  assert.equal(wrap.alg, 'PBKDF2-SHA256');
  assert.ok(!JSON.stringify(wrap).includes(Buffer.from(dek).toString('hex')));
  const out = await unwrapDek(wrap, 'senha-forte-123');
  assert.deepEqual([...out], [...dek]);
  await assert.rejects(() => unwrapDek(wrap, 'senha-errada'), /Senha incorreta/);
});

test('senha curta é rejeitada ao embrulhar', async () => {
  await assert.rejects(() => wrapDek(randomBytes(32), '123', { iteracoes: ITER }), /pelo menos 8/);
});

test('campos cifrados: ida e volta, vazio preservado, adulteração detectada', async () => {
  const keys = await deriveKeys(randomBytes(32));
  const token = await encryptField(keys, '529.982.247-25');
  assert.ok(token.startsWith('v1.'));
  assert.ok(!token.includes('529'));
  assert.equal(await decryptField(keys, token), '529.982.247-25');
  assert.equal(await encryptField(keys, ''), '');
  assert.equal(await decryptField(keys, ''), '');
  const parts = token.split('.');
  const tampered = parts[0] + '.' + parts[1] + '.' + Buffer.from('x').toString('base64');
  await assert.rejects(() => decryptField(keys, tampered), /Falha ao decifrar/);
  const other = await deriveKeys(randomBytes(32));
  await assert.rejects(() => decryptField(other, token), /Falha ao decifrar/);
});

test('blind index é determinístico e normaliza pontuação', async () => {
  const keys = await deriveKeys(randomBytes(32));
  const a = await blindIndex(keys, '529.982.247-25');
  const b = await blindIndex(keys, '52998224725');
  assert.equal(a, b);
  assert.notEqual(a, await blindIndex(keys, '111.444.777-35'));
  assert.equal(await blindIndex(keys, ''), '');
});

test('payload JSON cifrado ida/volta e detecção de chave errada', async () => {
  const keys = await deriveKeys(randomBytes(32));
  const blob = await encryptPayload(keys, { filiados: [{ name: 'Ana', cpf: '529.982.247-25' }] });
  assert.ok(!JSON.stringify(blob).includes('529'));
  assert.deepEqual(await decryptPayload(keys, blob), { filiados: [{ name: 'Ana', cpf: '529.982.247-25' }] });
  const other = await deriveKeys(randomBytes(32));
  await assert.rejects(() => decryptPayload(other, blob), /Não foi possível decifrar/);
});

test('HMAC de auditoria depende da chave', async () => {
  const k1 = await deriveKeys(randomBytes(32));
  const k2 = await deriveKeys(randomBytes(32));
  assert.equal(await auditHmac(k1, 'linha'), await auditHmac(k1, 'linha'));
  assert.notEqual(await auditHmac(k1, 'linha'), await auditHmac(k2, 'linha'));
});
