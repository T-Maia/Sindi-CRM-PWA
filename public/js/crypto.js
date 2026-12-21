// WebCrypto helpers for the local-first PWA.
//
// Key model:
// - A random 256-bit data-encryption key (DEK) protects the database.
// - Each local user stores a copy of the DEK wrapped (AES-GCM) with a key
//   derived from their password via PBKDF2-SHA256.
// - HKDF splits the DEK into independent keys for field encryption, blind
//   indexes and the audit HMAC chain.

const subtle = globalThis.crypto.subtle;
const te = new TextEncoder();
const td = new TextDecoder();

export const KDF_ITERACOES = 600000;
export const MIN_SENHA = 8;
export const DEK_BYTES = 32;

export class CryptoError extends Error {
  constructor(message) {
    super(message);
    this.name = 'CryptoError';
  }
}

export function b64(bytes) {
  const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let s = '';
  for (let i = 0; i < arr.length; i++) s += String.fromCharCode(arr[i]);
  return btoa(s);
}

export function unb64(text) {
  const s = atob(String(text || ''));
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

export function randomBytes(n) {
  const b = new Uint8Array(n);
  globalThis.crypto.getRandomValues(b);
  return b;
}

export const randomId = () => globalThis.crypto.randomUUID();

async function deriveKek(password, salt, iteracoes) {
  const base = await subtle.importKey('raw', te.encode(String(password)), 'PBKDF2', false, ['deriveKey']);
  return subtle.deriveKey(
    { name: 'PBKDF2', salt, iterations: iteracoes, hash: 'SHA-256' },
    base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']
  );
}

// Wraps the raw DEK bytes under a password-derived key.
export async function wrapDek(dekBytes, password, { salt, iteracoes = KDF_ITERACOES } = {}) {
  if (!(dekBytes instanceof Uint8Array) || dekBytes.length !== DEK_BYTES) throw new CryptoError('DEK inválida');
  if (String(password || '').length < MIN_SENHA) throw new CryptoError('A senha deve ter pelo menos 8 caracteres');
  const saltBytes = salt ? unb64(salt) : randomBytes(16);
  const key = await deriveKek(password, saltBytes, iteracoes);
  const iv = randomBytes(12);
  const ct = await subtle.encrypt({ name: 'AES-GCM', iv }, key, dekBytes);
  return { alg: 'PBKDF2-SHA256', iteracoes, salt: b64(saltBytes), iv: b64(iv), wrapped: b64(ct) };
}

// Returns raw DEK bytes; any wrong password/tamper fails GCM authentication.
export async function unwrapDek(wrap, password) {
  try {
    const salt = unb64(wrap.salt);
    const key = await deriveKek(password, salt, Number(wrap.iteracoes) || KDF_ITERACOES);
    const plain = await subtle.decrypt({ name: 'AES-GCM', iv: unb64(wrap.iv) }, key, unb64(wrap.wrapped));
    const out = new Uint8Array(plain);
    if (out.length !== DEK_BYTES) throw new CryptoError('DEK inválida');
    return out;
  } catch {
    throw new CryptoError('Senha incorreta');
  }
}

// Derives the runtime keys from the DEK (extract once + HKDF).
export async function deriveKeys(dekBytes) {
  const base = await subtle.importKey('raw', dekBytes, 'HKDF', false, ['deriveKey']);
  const derive = (info, tipo, usos) => subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: te.encode('sindicrm-pwa-v1'), info: te.encode(info) },
    base, tipo, false, usos
  );
  const aes = await derive('field-aes', { name: 'AES-GCM', length: 256 }, ['encrypt', 'decrypt']);
  const mac = await derive('audit-mac', { name: 'HMAC', hash: 'SHA-256', length: 256 }, ['sign']);
  const blind = await derive('blind-index', { name: 'HMAC', hash: 'SHA-256', length: 256 }, ['sign']);
  return { dekBytes, aes, mac, blind };
}

// Field-level encryption: token format "v1.<iv b64>.<ciphertext b64>".
export async function encryptField(keys, value) {
  const texto = String(value ?? '');
  if (!texto) return '';
  const iv = randomBytes(12);
  const ct = await subtle.encrypt({ name: 'AES-GCM', iv }, keys.aes, te.encode(texto));
  return 'v1.' + b64(iv) + '.' + b64(ct);
}

export async function decryptField(keys, token) {
  const t = String(token ?? '');
  if (!t) return '';
  if (!t.startsWith('v1.')) return t;
  const partes = t.split('.');
  if (partes.length !== 3) throw new CryptoError('Campo cifrado inválido');
  try {
    const plain = await subtle.decrypt({ name: 'AES-GCM', iv: unb64(partes[1]) }, keys.aes, unb64(partes[2]));
    return td.decode(plain);
  } catch {
    throw new CryptoError('Falha ao decifrar campo (dados adulterados ou chave errada)');
  }
}

async function hmacHex(key, text) {
  const sig = await subtle.sign('HMAC', key, te.encode(String(text)));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

// Deterministic blind index for CPF lookup/uniqueness (digits only).
export async function blindIndex(keys, cpf) {
  const d = String(cpf || '').replace(/\D/g, '');
  if (!d) return '';
  return hmacHex(keys.blind, 'cpf:' + d);
}

export async function auditHmac(keys, payload) {
  return hmacHex(keys.mac, payload);
}

// Whole-payload encryption for snapshots/backups (JSON UTF-8, AES-GCM).
export async function encryptPayload(keys, obj) {
  const iv = randomBytes(12);
  const ct = await subtle.encrypt({ name: 'AES-GCM', iv }, keys.aes, te.encode(JSON.stringify(obj)));
  return { alg: 'AES-256-GCM', iv: b64(iv), dados: b64(ct) };
}

export async function decryptPayload(keys, blob) {
  if (!blob || blob.alg !== 'AES-256-GCM' || !blob.iv || !blob.dados) throw new CryptoError('Payload cifrado inválido');
  try {
    const plain = await subtle.decrypt({ name: 'AES-GCM', iv: unb64(blob.iv) }, keys.aes, unb64(blob.dados));
    return JSON.parse(td.decode(plain));
  } catch {
    throw new CryptoError('Não foi possível decifrar o backup (senha/chave incorreta ou arquivo corrompido)');
  }
}

export async function sha256Hex(text) {
  const digest = await subtle.digest('SHA-256', te.encode(String(text)));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
