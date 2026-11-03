// QA no Chrome headless de verdade, via CDP. Mede por script o que a captura
// só sugere (QA-14): rolagem horizontal, imagens carregadas, texto abaixo de
// 14px, alvos de toque, contraste do texto do hero sobre a foto, submenus e
// menu do celular. Salva capturas da página inteira em tests/shots/.
//
// Uso: npm run serve (em outro terminal) e depois npm run test:browser [url]
// Sai com código 1 se alguma verificação falhar.

import { spawn, execFileSync } from "node:child_process";
import { mkdtemp, rm, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as sleep } from "node:timers/promises";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SHOTS = join(ROOT, "tests", "shots");
const CHROME = process.env.CHROME ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const URL = process.argv[2] ?? "http://127.0.0.1:4330/";
const PORT = 9334;

// QA-01 e RSP-08: desktop largo, laptop, tablet e a faixa de celulares.
const VIEWPORTS = [
  { name: "1920", width: 1920, height: 1080 },
  { name: "1440", width: 1440, height: 900 },
  { name: "1248", width: 1248, height: 800 },
  { name: "1280-baixo", width: 1280, height: 720 },
  { name: "1024", width: 1024, height: 768, mobile: true },
  { name: "768", width: 768, height: 1024, mobile: true },
  { name: "414", width: 414, height: 896, mobile: true },
  { name: "390", width: 390, height: 844, mobile: true },
  { name: "375", width: 375, height: 812, mobile: true },
  { name: "360", width: 360, height: 780, mobile: true },
  { name: "320", width: 320, height: 640, mobile: true },
];

const results = [];
const check = (ok, label, detail = "") => {
  results.push({ ok, line: `${ok ? "PASS" : "FAIL"}  ${label}${detail ? `  (${detail})` : ""}` });
};

const profile = await mkdtemp(join(tmpdir(), "ampasa-qa-"));
const chrome = spawn(
  CHROME,
  ["--headless=new", `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`, "--hide-scrollbars", "--no-first-run", "about:blank"],
  { stdio: "ignore" },
);

let exitCode = 1;
try {
  await mkdir(SHOTS, { recursive: true });
  const ws = new WebSocket(await pageSocketUrl());
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });

  let seq = 0;
  const waiting = new Map();
  const listeners = new Set();
  ws.onmessage = ({ data }) => {
    const msg = JSON.parse(data);
    if (msg.id) { waiting.get(msg.id)?.(msg); waiting.delete(msg.id); }
    else for (const fn of listeners) fn(msg);
  };
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = ++seq;
      waiting.set(id, (msg) => (msg.error ? reject(new Error(`${method}: ${msg.error.message}`)) : resolve(msg.result)));
      ws.send(JSON.stringify({ id, method, params }));
    });
  const evaluate = async (fn, ...args) => {
    const res = await send("Runtime.evaluate", {
      expression: `(${fn})(...${JSON.stringify(args)})`,
      awaitPromise: true,
      returnByValue: true,
    });
    if (res.exceptionDetails) throw new Error(res.exceptionDetails.exception?.description ?? "erro no evaluate");
    return res.result.value;
  };
  const consoleErrors = [];
  listeners.add((msg) => {
    if (msg.method === "Runtime.exceptionThrown") consoleErrors.push(msg.params.exceptionDetails.exception?.description);
    if (msg.method === "Log.entryAdded" && msg.params.entry.level === "error") consoleErrors.push(msg.params.entry.text);
  });

  await send("Page.enable");
  await send("Runtime.enable");
  await send("Log.enable");
  // Entradas desligadas nas medições: o estado final é o que se mede (MOV-29).
  await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });

  async function load(vp) {
    await send("Emulation.setDeviceMetricsOverride", {
      width: vp.width, height: vp.height, deviceScaleFactor: 1, mobile: Boolean(vp.mobile),
    });
    await send("Emulation.setTouchEmulationEnabled", vp.mobile ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
    await send("Page.navigate", { url: URL });
    await evaluate(async () => {
      const deadline = Date.now() + 15000;
      while ((document.readyState !== "complete" || !window.__ampasaReady) && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 50));
      }
      for (const img of document.images) img.loading = "eager";
      await document.fonts.ready;
      await Promise.all([...document.images].map((img) => (img.complete ? null : new Promise((r) => { img.onload = img.onerror = r; }))));
      for (const el of document.querySelectorAll("[data-reveal]")) el.classList.add("is-visible");
    });
    await sleep(150);
  }

  for (const vp of VIEWPORTS) {
    await load(vp);
    const m = await evaluate((isMobile, deviceWidth) => {
      const doc = document.documentElement;
      // Contra a largura do aparelho, não innerWidth: na emulação de celular o Chrome
      // encolhe a página para caber o que vaza e innerWidth cresce junto (QA-12).
      const overflow = Math.max(doc.scrollWidth, window.innerWidth) - deviceWidth;
      const out = { overflow, brokenImages: [], smallText: [], smallTargets: [], clipped: [] };

      for (const img of document.images) {
        if (!img.complete || img.naturalWidth === 0) out.brokenImages.push(img.currentSrc || img.src);
      }

      // Texto visível abaixo de 14px (TIP-10).
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      while (walker.nextNode()) {
        const node = walker.currentNode;
        if (!node.textContent.trim()) continue;
        const el = node.parentElement;
        if (el.closest(".visually-hidden, [popover]:not(:popover-open), .skip-link")) continue;
        const style = getComputedStyle(el);
        if (style.visibility === "hidden" || el.getClientRects().length === 0) continue;
        if (parseFloat(style.fontSize) < 14) out.smallText.push(`${node.textContent.trim().slice(0, 30)} ${style.fontSize}`);
      }

      // Alvos: 24×24 sempre (WCAG 2.5.8) e 40 de altura no celular (CTL-09).
      const minH = isMobile ? 40 : 24;
      for (const el of document.querySelectorAll("a[href], button")) {
        if (el.closest("[popover]:not(:popover-open)") || el.classList.contains("skip-link")) continue;
        const rect = el.getBoundingClientRect();
        if (rect.width === 0 || getComputedStyle(el).visibility === "hidden") continue;
        const target = el.classList.contains("card__link") ? el.closest(".card").getBoundingClientRect() : rect;
        if (target.width < 24 || target.height < minH) {
          out.smallTargets.push(`${(el.textContent || el.getAttribute("aria-label") || "").trim().slice(0, 24)} ${Math.round(target.width)}×${Math.round(target.height)}`);
        }
      }

      // Texto cortado: conteúdo maior que a própria caixa.
      for (const el of document.querySelectorAll("h1, h2, h3, p, .btn, .tag, .nav__link")) {
        if (el.getClientRects().length === 0) continue;
        if (el.scrollWidth > el.clientWidth + 1) out.clipped.push(el.textContent.trim().slice(0, 30));
      }

      // Cards vizinhos com a mesma altura (CRD-11) e "Leia mais" na mesma linha de base.
      const cards = [...document.querySelectorAll(".card")].map((c) => c.getBoundingClientRect());
      const rows = new Map();
      for (const r of cards) rows.set(Math.round(r.top), [...(rows.get(Math.round(r.top)) ?? []), r.height]);
      out.cardRows = [...rows.values()].filter((hs) => hs.length > 1).map((hs) => Math.max(...hs) - Math.min(...hs));
      const mores = [...document.querySelectorAll(".card__more")].map((e) => e.getBoundingClientRect());
      const moreRows = new Map();
      for (const r of mores) moreRows.set(Math.round(r.top / 50), [...(moreRows.get(Math.round(r.top / 50)) ?? []), r.bottom]);
      out.moreSpread = [...moreRows.values()].filter((b) => b.length > 1).map((b) => Math.max(...b) - Math.min(...b));

      // Header: logo, menu e botão sem se tocar e dentro da faixa (só quando o menu está aberto na barra).
      const logo = document.querySelector(".header__logo").getBoundingClientRect();
      const bar = document.querySelector(".header__inner").getBoundingClientRect();
      const toggleShown = getComputedStyle(document.querySelector("[data-menu-toggle]")).display !== "none";
      if (toggleShown) {
        out.headerGap = null;
      } else {
        const menu = document.querySelector("[data-menu]").getBoundingClientRect();
        out.headerGap = Math.round(menu.left - logo.right);
        out.headerInside = menu.right <= bar.right + 0.5;
      }
      out.h1Lines = Math.round(document.querySelector("h1").getBoundingClientRect().height / parseFloat(getComputedStyle(document.querySelector("h1")).lineHeight));
      out.height = doc.scrollHeight;
      return out;
    }, Boolean(vp.mobile), vp.width);

    check(m.overflow <= 0, `${vp.name}: sem rolagem horizontal`, m.overflow > 0 ? `${m.overflow}px a mais` : "");
    check(m.brokenImages.length === 0, `${vp.name}: imagens carregadas`, m.brokenImages.join(", "));
    check(m.smallText.length === 0, `${vp.name}: nenhum texto abaixo de 14px`, m.smallText.slice(0, 4).join("; "));
    check(m.smallTargets.length === 0, `${vp.name}: alvos de toque no tamanho mínimo`, m.smallTargets.slice(0, 4).join("; "));
    check(m.clipped.length === 0, `${vp.name}: nenhum texto cortado`, m.clipped.join("; "));
    check(
      m.headerGap === null || (m.headerGap >= 32 && m.headerInside),
      `${vp.name}: header sem itens encostados`,
      m.headerGap === null ? "menu recolhido" : `${m.headerGap}px entre logo e menu`,
    );
    check(m.h1Lines <= 2, `${vp.name}: H1 em até duas linhas`, `${m.h1Lines} linhas`);
    check(m.cardRows.every((d) => d < 1), `${vp.name}: cards da mesma linha com a mesma altura`, m.cardRows.join(", "));
    check(m.moreSpread.every((d) => d < 1), `${vp.name}: "Leia mais" na mesma linha de base`, m.moreSpread.join(", "));

    // Captura da página inteira.
    await send("Emulation.setDeviceMetricsOverride", {
      width: vp.width, height: m.height, deviceScaleFactor: 1, mobile: Boolean(vp.mobile),
    });
    await sleep(200);
    const shot = await send("Page.captureScreenshot", { format: "png" });
    await writeFile(join(SHOTS, `${vp.name}.png`), Buffer.from(shot.data, "base64"));
  }

  // ---------- Contraste do texto do hero sobre foto e degradê (A11-01) ----------
  // Some com o texto, fotografa o fundo e mede o pixel mais claro (percentil 98)
  // atrás de cada linha. Texto grande (≥24px, ou ≥18,66px em negrito) pede 3:1;
  // o resto, 4,5:1.
  for (const vp of VIEWPORTS.filter((v) => ["1920", "1440", "1280-baixo", "1024", "390"].includes(v.name))) {
    await load(vp);
    const boxes = await evaluate(() => {
      const els = [...document.querySelectorAll(".hero__title span, .hero__lead")];
      const out = [];
      for (const el of els) {
        const style = getComputedStyle(el);
        const size = parseFloat(style.fontSize);
        const large = size >= 24 || (size >= 18.66 && Number(style.fontWeight) >= 700);
        const range = document.createRange();
        range.selectNodeContents(el);
        for (const r of range.getClientRects()) {
          out.push({ label: el.textContent.trim().slice(0, 24), large, x: r.left, y: r.top, w: r.width, h: r.height });
        }
        el.style.setProperty("color", "transparent");
      }
      return out;
    });
    await sleep(100);
    const shot = await send("Page.captureScreenshot", { format: "png" });
    const png = join(profile, `hero-${vp.name}.png`);
    await writeFile(png, Buffer.from(shot.data, "base64"));
    let worst = Infinity;
    let worstLabel = "";
    let failed = false;
    for (const b of boxes) {
      const x = Math.max(0, Math.floor(b.x)), y = Math.max(0, Math.floor(b.y));
      const w = Math.max(2, Math.floor(b.w) & ~1), h = Math.max(2, Math.floor(b.h) & ~1);
      const raw = execFileSync("ffmpeg", ["-loglevel", "error", "-i", png, "-vf", `crop=${w}:${h}:${x}:${y}`, "-f", "rawvideo", "-pix_fmt", "rgb24", "-"]);
      const lums = [];
      for (let i = 0; i < raw.length; i += 3) lums.push(luminance(raw[i], raw[i + 1], raw[i + 2]));
      lums.sort((a, z) => a - z);
      const light = lums[Math.floor(lums.length * 0.98)];
      const ratio = 1.05 / (light + 0.05);
      const need = b.large ? 3 : 4.5;
      if (ratio < need) failed = true;
      if (ratio < worst) { worst = ratio; worstLabel = `${b.label} pede ${need}:1`; }
    }
    check(!failed, `${vp.name}: contraste do texto do hero sobre o fundo`, `pior ${worst.toFixed(2)}:1 em "${worstLabel}"`);
  }

  // ---------- Interação: submenus (desktop) ----------
  await load(VIEWPORTS[1]);
  const sub = await evaluate(async () => {
    const trigger = document.querySelector('[popovertarget="submenu-atuacao"]');
    const panel = document.getElementById("submenu-atuacao");
    trigger.click();
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    const t = trigger.getBoundingClientRect(), p = panel.getBoundingClientRect();
    const opened = panel.matches(":popover-open");
    const expanded = trigger.getAttribute("aria-expanded");
    panel.querySelector("a").focus({ focusVisible: true });
    return { opened, expanded, below: p.top >= t.bottom && p.top - t.bottom <= 16, aligned: Math.abs(p.left - (t.left - 12)) <= 2, inside: p.right <= window.innerWidth };
  });
  await sleep(300);
  const subShot = await send("Page.captureScreenshot", { format: "png", clip: { x: 300, y: 0, width: 1140, height: 420, scale: 1 } });
  await writeFile(join(SHOTS, "submenu-1440.png"), Buffer.from(subShot.data, "base64"));
  await evaluate(() => document.getElementById("submenu-atuacao").hidePopover());
  check(sub.opened && sub.expanded === "true", "submenu abre no clique e marca aria-expanded");
  check(sub.below && sub.aligned && sub.inside, "submenu nasce logo abaixo do botão, dentro da janela", JSON.stringify(sub));

  // ---------- Interação: menu do celular ----------
  await load(VIEWPORTS.find((v) => v.name === "390"));
  const mob = await evaluate(async () => {
    const toggle = document.querySelector("[data-menu-toggle]");
    const menu = document.querySelector("[data-menu]");
    const before = getComputedStyle(menu).visibility;
    toggle.click();
    await new Promise((r) => setTimeout(r, 50));
    const open = menu.classList.contains("is-open") && toggle.getAttribute("aria-expanded") === "true";
    const label = toggle.textContent.trim();
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await new Promise((r) => setTimeout(r, 50));
    const closed = !menu.classList.contains("is-open") && document.activeElement === toggle;
    return { before, open, label, closed };
  });
  check(mob.before === "hidden", "menu do celular começa fechado e fora da ordem de foco");
  check(mob.open && mob.label === "Fechar menu", "botão abre o menu e troca o nome acessível");
  check(mob.closed, "Esc fecha o menu e devolve o foco ao botão");

  // ---------- Movimento (com animação ligada) ----------
  await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "no-preference" }] });
  const desk = VIEWPORTS.find((v) => v.name === "1440");
  await send("Emulation.setDeviceMetricsOverride", { width: desk.width, height: desk.height, deviceScaleFactor: 1, mobile: false });
  await send("Emulation.setTouchEmulationEnabled", { enabled: false });
  await send("Page.navigate", { url: URL });
  const motion = await evaluate(async () => {
    const lcp = new Promise((resolve) => {
      new PerformanceObserver((list) => resolve(list.getEntries().at(-1))).observe({ type: "largest-contentful-paint", buffered: true });
    });
    while (document.readyState === "loading") await new Promise((r) => setTimeout(r, 20));
    const names = document.getAnimations().map((a) => a.animationName);
    const heroIn = document.getAnimations().find((a) => a.animationName === "hero-in");
    const firstOpacity = heroIn ? Number(heroIn.effect.getKeyframes()[0].opacity) : null;
    const entry = await lcp;
    const lcpEl = entry?.element;
    while (!window.__ampasaReady) await new Promise((r) => setTimeout(r, 20));
    const card = document.querySelector(".news__grid [data-reveal]");
    const hiddenBefore = getComputedStyle(card).opacity === "0";
    card.scrollIntoView({ block: "center", behavior: "instant" });
    await new Promise((r) => setTimeout(r, 2000));
    const shownAfter = getComputedStyle(card).opacity === "1";
    location.hash = "#articulacao-nacional";
    await new Promise((r) => setTimeout(r, 900));
    const arrive = document.querySelector("#articulacao-nacional .pillar__icon").getAnimations().map((a) => a.animationName);
    return {
      names: [...new Set(names)],
      firstOpacity,
      lcp: lcpEl ? `${lcpEl.tagName.toLowerCase()}.${lcpEl.className || ""}`.replace(/\s+/g, ".") : "nenhum",
      lcpReveal: Boolean(lcpEl?.closest("[data-reveal]")),
      lcpTime: Math.round(entry?.startTime ?? 0),
      hiddenBefore,
      shownAfter,
      arrive,
    };
  });
  check(motion.names.includes("hero-in") && motion.names.includes("photo-settle"), "abertura do hero e foto assentando rodam em CSS no carregamento", motion.names.join(", "));
  check(motion.firstOpacity > 0, "abertura do hero nunca parte de opacidade 0 (MOV-28)", `começa em ${motion.firstOpacity}`);
  check(!motion.lcpReveal, "o maior elemento da tela não depende da entrada por JS", `LCP: ${motion.lcp} em ${motion.lcpTime}ms`);
  check(motion.hiddenBefore && motion.shownAfter, "cards entram quando chegam na tela");
  check(motion.arrive.includes("pillar-arrive"), "pilar de destino acende ao chegar pelo menu", motion.arrive.join(", "));

  await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
  await send("Page.navigate", { url: URL });
  const reduced = await evaluate(async () => {
    while (document.readyState !== "complete" || !window.__ampasaReady) await new Promise((r) => setTimeout(r, 20));
    await new Promise((r) => setTimeout(r, 100));
    const hidden = [...document.querySelectorAll("[data-reveal]")].filter((el) => getComputedStyle(el).opacity !== "1").length;
    return { running: document.getAnimations().filter((a) => a.playState === "running").length, hidden };
  });
  check(reduced.running === 0 && reduced.hidden === 0, "com menos movimento, nada anima e tudo já aparece (A11-03)", JSON.stringify(reduced));

  check(consoleErrors.length === 0, "nenhum erro no console", consoleErrors.join(" | "));

  console.log(results.map((r) => r.line).join("\n"));
  const fails = results.filter((r) => !r.ok).length;
  console.log(`\n${results.length - fails}/${results.length} passaram. Capturas em tests/shots/`);
  exitCode = fails ? 1 : 0;
  ws.close();
} catch (error) {
  console.error(error);
} finally {
  chrome.kill();
  await rm(profile, { recursive: true, force: true }).catch(() => {});
  process.exit(exitCode);
}

function luminance(r, g, b) {
  const lin = (c) => { c /= 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

async function pageSocketUrl() {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
      const page = list.find((t) => t.type === "page");
      if (page) return page.webSocketDebuggerUrl;
    } catch {}
    await sleep(200);
  }
  throw new Error("Chrome não respondeu no CDP");
}
