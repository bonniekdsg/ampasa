// Invariantes do HTML e dos assets, sem navegador. Uso: npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readFileSync, statSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (file) => readFileSync(join(ROOT, file), "utf8");
const pages = ["index.html", "404.html"];
const html = read("index.html");
const css = read("styles.css");

// Texto visível aproximado: sem tags, scripts, estilos nem comentários.
const visibleText = (source) =>
  source
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<(script|style)[\s\S]*?<\/\1>/g, "")
    .replace(/<[^>]+>/g, " ");

test("CSP autoriza exatamente o script inline de boot", () => {
  const inline = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
  assert.equal(inline.length, 1, "só um script inline");
  const hash = createHash("sha256").update(inline[0]).digest("base64");
  assert.match(html, new RegExp(`'sha256-${hash.replace(/[+/=]/g, "\\$&")}'`));
});

test("um h1 por página e títulos sem pular nível", () => {
  for (const page of pages) {
    const levels = [...read(page).matchAll(/<h([1-6])\b/g)].map((m) => Number(m[1]));
    assert.equal(levels.filter((l) => l === 1).length, 1, `${page}: um h1`);
    levels.reduce((prev, level) => {
      assert.ok(level <= prev + 1, `${page}: h${prev} seguido de h${level}`);
      return level;
    });
  }
});

test("toda imagem declara largura, altura e alt", () => {
  for (const page of pages) {
    for (const [tag] of read(page).matchAll(/<img\b[^>]*>/g)) {
      assert.match(tag, /\swidth="\d+"/, `sem width: ${tag}`);
      assert.match(tag, /\sheight="\d+"/, `sem height: ${tag}`);
      assert.match(tag, /\salt="[^"]*"/, `sem alt: ${tag}`);
    }
  }
});

test("todo asset local referenciado existe e não está vazio", () => {
  const refs = new Set();
  for (const page of pages) {
    const source = read(page);
    for (const [, url] of source.matchAll(/\s(?:src|href)="([^"#?]+)"/g)) refs.add(url);
    for (const [, set] of source.matchAll(/\ssrcset="([^"]+)"/g)) {
      for (const candidate of set.split(",")) refs.add(candidate.trim().split(/\s+/)[0]);
    }
  }
  for (const [, url] of css.matchAll(/url\("?([^")]+)"?\)/g)) refs.add(url);

  // Pendentes valem com ou sem a barra inicial (o 404 usa caminhos a partir da raiz).
  const pending = new Set(
    [...html.matchAll(/href="([^"]+)"[^>]*data-pendente/g)].map((m) => m[1].replace(/^\//, "")),
  );
  for (const ref of refs) {
    if (/^(https?:|mailto:|tel:|data:)/.test(ref) || ref === "./" || ref === "/" || pending.has(ref.replace(/^\//, ""))) continue;
    const file = join(ROOT, ref.replace(/^\//, ""));
    assert.ok(existsSync(file), `não existe: ${ref}`);
    assert.ok(statSync(file).size > 0, `vazio: ${ref}`);
  }
});

test("nenhuma URL temporária do Figma sobrou", () => {
  for (const file of [...pages, "styles.css", "main.js"]) {
    assert.doesNotMatch(read(file), /figma\.com\/api/, file);
  }
});

test("toda âncora interna aponta para um id que existe", () => {
  const ids = new Set([...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]));
  for (const [, target] of html.matchAll(/href="#([^"]+)"/g)) {
    assert.ok(ids.has(target), `#${target} não existe`);
  }
  for (const [, target] of html.matchAll(/(?:popovertarget|aria-controls)="([^"]+)"/g)) {
    assert.ok(ids.has(target), `${target} não existe`);
  }
});

test("copy sem travessão, exclamação nem texto provisório (CPY-03, TXT-06)", () => {
  for (const page of pages) {
    const text = visibleText(read(page));
    assert.doesNotMatch(text, /[—–!]/, `${page}: travessão ou exclamação`);
    assert.doesNotMatch(text, /lorem|ipsum|\[[^\]]*\]/i, `${page}: texto provisório`);
    assert.doesNotMatch(text, /\b(TODO|FIXME|XXX)\b/, `${page}: marcador de pendência`);
  }
  const title = html.match(/<title>([^<]+)<\/title>/)[1];
  assert.doesNotMatch(title, /[—–!]/, "title");
});

test("metadados básicos (SEO-02, SEO-09)", () => {
  assert.match(html, /<html lang="pt-BR">/);
  assert.match(html, /<meta name="viewport"/);
  assert.match(html, /<link rel="icon"/);
  const description = html.match(/<meta name="description" content="([^"]+)">/)[1];
  assert.ok(description.length <= 160, `descrição com ${description.length} caracteres`);
});

test("links ainda sem destino estão marcados com data-pendente", () => {
  // Diagnóstico: lista o que falta ligar. Só falha se um link relativo para
  // fora da página não estiver marcado (e por isso escapar da lista).
  const outbound = [...html.matchAll(/<a\b[^>]*href="([^"#][^"]*)"[^>]*>/g)].filter(
    ([, href]) => href !== "./",
  );
  for (const [tag, href] of outbound) {
    assert.match(tag, /data-pendente/, `${href} sem data-pendente`);
  }
  console.log(`  links pendentes: ${[...new Set(outbound.map(([, href]) => href))].join(", ")}`);
});

test("nada do site antigo nem segredo entra no repositório", () => {
  // O PHP antigo (public_html) tem senhas do banco e do e-mail no código.
  let tracked;
  try {
    tracked = execFileSync("git", ["ls-files"], { cwd: ROOT, encoding: "utf8" }).split("\n");
  } catch {
    return; // fora de um checkout do git não há o que conferir
  }
  const proibidos = tracked.filter((file) => /(^|\/)public_html\/|\.php$|\.sql(\.gz)?$|(^|\/)\.env$/i.test(file));
  assert.deepEqual(proibidos, [], `arquivos proibidos no git: ${proibidos.join(", ")}`);
});

test(".htaccess da Hostinger mantém prévia fora do Google, 404 e cabeçalhos", () => {
  // Só as diretivas: comentários podem citar palavras proibidas sem aplicá-las.
  const rules = read(".htaccess").split("\n").filter((line) => !line.trim().startsWith("#")).join("\n");
  assert.match(rules, /ErrorDocument 404 \/404\.html/);
  assert.match(rules, /Options -Indexes/);
  assert.match(rules, /X-Robots-Tag "noindex/, "prévia sem noindex (OPS-09): só remover na publicação no domínio");
  for (const header of ["Strict-Transport-Security", "X-Content-Type-Options", "Referrer-Policy", "frame-ancestors"]) {
    assert.match(rules, new RegExp(header), `falta ${header}`);
  }
  assert.doesNotMatch(rules, /immutable/, "sem hash no nome dos arquivos, nada pode ser immutable (OPS-22)");
});
