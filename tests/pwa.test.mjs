import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { test } from "node:test";
import { join } from "node:path";

const PUBLIC = new URL("../public/", import.meta.url).pathname;
const readPublic = rel => readFileSync(join(PUBLIC, rel), "utf8");

test("manifest.webmanifest define PWA instalavel com icones existentes", () => {
  const manifest = JSON.parse(readPublic("manifest.webmanifest"));
  assert.ok(manifest.name);
  assert.ok(manifest.short_name);
  assert.equal(manifest.start_url, "/");
  assert.equal(manifest.display, "standalone");
  assert.equal(manifest.theme_color, "#DA202C");
  assert.equal(manifest.background_color, "#FFFFFF");
  assert.ok(Array.isArray(manifest.icons) && manifest.icons.length >= 2);
  const sizes = new Set(manifest.icons.map(icon => icon.sizes));
  assert.ok(sizes.has("192x192"), "requer icone 192x192");
  assert.ok(sizes.has("512x512"), "requer icone 512x512");
  assert.ok(manifest.icons.some(icon => String(icon.purpose || "").includes("maskable")), "requer icone maskable");
  for (const icon of manifest.icons) {
    const file = String(icon.src || "").replace(/^\//, "");
    assert.ok(existsSync(join(PUBLIC, file)), `icone ausente: ${icon.src}`);
  }
});

test("index.html inclui meta tags de PWA e remove referencias a Atividades e Requisicoes", () => {
  const html = readPublic("index.html");
  assert.match(html, /<link\s+rel="manifest"\s+href="\/manifest\.webmanifest">/);
  assert.match(html, /<meta\s+name="theme-color"\s+content="#DA202C">/);
  assert.match(html, /<meta\s+name="apple-mobile-web-app-capable"\s+content="yes">/);
  assert.match(html, /<link\s+rel="apple-touch-icon"[^>]+href="\/icons\/apple-touch-icon\.png">/);
  for (const removed of ["activities.js", "activities.css", "requisitions.js", "requisitions.css", 'id="activityNav"', 'id="atividades"', 'id="acompanhamento"', 'id="configuracao"', 'id="requisicoes"']) {
    assert.ok(!html.includes(removed), `index.html ainda contem referencia removida: ${removed}`);
  }
  assert.ok(html.includes('src="shifts.js"'), "shifts.js continua necessario para Equipe");
});

test("sw.js sincroniza versao com changelog.json, lista assets validos e nunca cacheia api, json ou xlsx", () => {
  const sw = readPublic("sw.js");
  const changelog = JSON.parse(readPublic("changelog.json"));
  const versionMatch = /const\s+CACHE_VERSION\s*=\s*"([^"]+)"/.exec(sw);
  assert.ok(versionMatch, "CACHE_VERSION ausente em sw.js");
  assert.equal(versionMatch[1], changelog.version, "versao do Service Worker deve acompanhar changelog.json");

  const assetsMatch = /const\s+SHELL_ASSETS\s*=\s*\[([\s\S]*?)\]/.exec(sw);
  assert.ok(assetsMatch, "SHELL_ASSETS ausente em sw.js");
  const assets = [...assetsMatch[1].matchAll(/"([^"]+)"/g)].map(m => m[1]);
  assert.ok(assets.includes("/index.html") && assets.includes("/app.js") && assets.includes("/styles.css"));
  for (const asset of assets) {
    assert.ok(!asset.includes("xlsx.full.min.js"), "xlsx.full.min.js nao deve ser pre-cacheado no shell");
    assert.ok(!asset.startsWith("/api/"), "rotas /api/* nao devem ser pre-cacheadas");
    assert.ok(!asset.endsWith(".json"), "arquivos JSON dinamicos nao devem ficar no shell cache");
    if (asset === "/") continue;
    assert.ok(existsSync(join(PUBLIC, asset.replace(/^\//, ""))), `asset do sw.js nao existe em public/: ${asset}`);
  }
  assert.match(sw, /skipWaiting/);
  assert.match(sw, /caches\.delete/);
  assert.match(sw, /pathname\.startsWith\("\/api\/"\)/);
});

test("index.html define aba Inicio padrao e styles.css segue tokens do BrandBook", () => {
  const html = readPublic("index.html");
  assert.match(html, /<nav class="side-nav"[^>]*>\s*<button type="button" class="side-link active" data-menu="inicio"/);
  assert.match(html, /<section id="inicio" class="tab-panel active"/);
  assert.ok(!html.includes('id="executiveSummary"'), "faixa executiva duplicada removida");
  assert.match(html, /<section id="geral" class="tab-panel">/);

  const css = readPublic("styles.css");
  const start = css.indexOf("/* Aba Início");
  const end = css.indexOf(".search-modal[hidden]");
  assert.ok(start >= 0 && end > start, "seção CSS da aba Início presente");
  const homeBlock = css.slice(start, end);
  assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(homeBlock), "CSS da aba Início não deve usar cores hex literais fora de brand.css");
  assert.ok(homeBlock.includes("var(--trl-vermelho)") && homeBlock.includes("var(--trl-branco)") && homeBlock.includes("var(--trl-cinza-200)"));

  assert.match(html, /data-menu="rodoviaria"/);
  assert.match(html, /<section id="rodoviaria" class="tab-panel operational-base-panel road-panel">/);
  assert.match(html, /id="roadApply"/);
  assert.match(html, /src="app\.js\?v=2\.6\.2"/);
  assert.match(html, /src="road\.js\?v=2\.6\.2"/);
  const sw = readPublic("sw.js");
  assert.ok(sw.includes('"/road.css"') && sw.includes('"/road-core.js"') && sw.includes('"/road.js"'), "assets da aba Rodoviária devem estar no shell do sw.js");
  assert.match(sw, /cache:\s*"no-cache"/, "HTML/JS/CSS devem ir à rede primeiro no Service Worker");
  assert.match(sw, /isCodeAsset/, "Service Worker deve tratar HTML/JS/CSS com network-first");
  const changelog = JSON.parse(readPublic("changelog.json"));
  assert.equal(changelog.version, "v2.6.2");
  const roadCss = readPublic("road.css");
  assert.ok(!/#[0-9a-fA-F]{3,8}|rgb\(|hsl\(/i.test(roadCss), "road.css não deve conter cores literais fora de brand.css");
  assert.ok(roadCss.includes("var(--trl-vermelho)") && roadCss.includes("var(--trl-texto)"));
});
