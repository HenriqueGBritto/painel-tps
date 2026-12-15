/* Conta de serviço do painel no Google (FIREBASE_SERVICE_ACCOUNT_JSON).
   As leituras das planilhas usam exclusivamente escopos somente leitura (spreadsheets.readonly e drive.readonly).
   WRITE_SCOPE fica isolado para o espelho opcional de escrita (sof-mirror.mjs). */
import { createSign } from "node:crypto";

export const READONLY_SCOPES = [
  "https://www.googleapis.com/auth/spreadsheets.readonly",
  "https://www.googleapis.com/auth/drive.readonly"
];
export const READONLY_SCOPE = READONLY_SCOPES.join(" ");
export const WRITE_SCOPE = "https://www.googleapis.com/auth/spreadsheets";

const base64url = value => Buffer.from(typeof value === "string" ? value : JSON.stringify(value)).toString("base64url");
const tokenCache = new Map();

/** Conta de serviço da variável de ambiente, ou null quando não está configurada. */
export function serviceAccount(env = process.env) {
  try {
    const parsed = env.FIREBASE_SERVICE_ACCOUNT_JSON ? JSON.parse(env.FIREBASE_SERVICE_ACCOUNT_JSON) : null;
    return parsed && typeof parsed === "object" && parsed.client_email && parsed.private_key ? parsed : null;
  } catch {
    return null;
  }
}

export function clearTokenCache() {
  tokenCache.clear();
}

/** Token de acesso da conta de serviço (padrão: somente leitura). */
export async function googleToken(account, fetchImpl = fetch, now = Date.now(), scope = READONLY_SCOPE) {
  if (!account?.client_email || !account?.private_key) {
    throw new Error("Conta de serviço inválida em FIREBASE_SERVICE_ACCOUNT_JSON.");
  }
  const iat = Math.floor(now / 1000);
  const unsigned = `${base64url({ alg: "RS256", typ: "JWT" })}.${base64url({ iss: account.client_email, scope, aud: "https://oauth2.googleapis.com/token", iat, exp: iat + 3600 })}`;
  const signature = createSign("RSA-SHA256").update(unsigned).sign(account.private_key, "base64url");
  const response = await fetchImpl("https://oauth2.googleapis.com/token", {
    method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: `${unsigned}.${signature}` })
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok || !body.access_token) throw new Error(`Google recusou a conta de serviço: ${body.error_description || body.error || response.status}`);
  return body.access_token;
}

/** Token com cache em memória (50 min) indexado por e-mail e escopo. */
export async function cachedGoogleToken(account, { fetchImpl = fetch, now = Date.now(), scope = READONLY_SCOPE } = {}) {
  if (!account?.client_email || !account?.private_key) {
    throw new Error("Conta de serviço inválida em FIREBASE_SERVICE_ACCOUNT_JSON.");
  }
  const key = `${account.client_email}|${scope}`;
  const cached = tokenCache.get(key);
  if (cached && cached.until > now) return cached.value;
  const value = await googleToken(account, fetchImpl, now, scope);
  tokenCache.set(key, { value, until: now + 50 * 60000 });
  return value;
}
