// AMPASA, home: menu do celular, submenus (popover nativo) e entradas na rolagem.
// Sem dependências. O HTML funciona sem este arquivo: o conteúdo é todo estático.

const header = document.querySelector("[data-header]");
const menu = document.querySelector("[data-menu]");
const toggle = document.querySelector("[data-menu-toggle]");
const toggleLabel = document.querySelector("[data-menu-label]");
const compact = window.matchMedia("(max-width: 1240px)");

// ---------- Menu do celular ----------
function setMenu(open, { returnFocus = false } = {}) {
  if (!menu || !toggle) return;
  menu.classList.toggle("is-open", open);
  toggle.setAttribute("aria-expanded", String(open));
  toggleLabel.textContent = open ? "Fechar menu" : "Abrir menu";
  if (!open && returnFocus) toggle.focus();
}

toggle?.addEventListener("click", () => {
  setMenu(toggle.getAttribute("aria-expanded") !== "true");
});

document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && menu?.classList.contains("is-open") && !document.querySelector(".submenu:popover-open")) {
    setMenu(false, { returnFocus: true });
  }
});

document.addEventListener("click", (event) => {
  if (!menu?.classList.contains("is-open")) return;
  if (!header.contains(event.target) && !event.target.closest("[data-submenu]")) setMenu(false);
});

// Link de âncora fecha o menu e qualquer submenu aberto.
document.addEventListener("click", (event) => {
  const link = event.target.closest('a[href^="#"]');
  if (!link) return;
  link.closest("[data-submenu]")?.hidePopover();
  setMenu(false);
});

compact.addEventListener("change", () => setMenu(false));

// ---------- Submenus ----------
// O popover nativo cuida de Esc, clique fora e top layer; aqui só o lugar:
// logo abaixo do botão que o abriu, sem sair da janela.
for (const trigger of document.querySelectorAll("[data-submenu-trigger]")) {
  const panel = document.getElementById(trigger.getAttribute("popovertarget"));
  if (!panel) continue;

  panel.addEventListener("beforetoggle", (event) => {
    const open = event.newState === "open";
    trigger.setAttribute("aria-expanded", String(open));
    if (!open) return;
    const rect = trigger.getBoundingClientRect();
    const gap = 8;
    const maxLeft = document.documentElement.clientWidth - panel.offsetWidth - gap;
    panel.style.setProperty("top", `${Math.round(rect.bottom + gap)}px`);
    panel.style.setProperty("left", `${Math.round(Math.max(gap, Math.min(rect.left - 12, maxLeft)))}px`);
  });

  // A largura só é conhecida depois de aberto; corrige a borda direita se preciso.
  panel.addEventListener("toggle", (event) => {
    if (event.newState !== "open") return;
    const overflow = panel.getBoundingClientRect().right - (document.documentElement.clientWidth - 8);
    if (overflow > 0) panel.style.setProperty("left", `${Math.round(panel.offsetLeft - overflow)}px`);
  });
}

// Rolar ou redimensionar com um submenu aberto o fecharia descolado do botão.
for (const type of ["scroll", "resize"]) {
  window.addEventListener(type, () => document.querySelector(".submenu:popover-open")?.hidePopover(), { passive: true });
}

// ---------- Entradas na rolagem ----------
// Sobe 12px e aparece, em cascata entre irmãos (MOV-04). O efeito está no CSS;
// aqui só o atraso de cada irmão e o gatilho quando o bloco entra na tela.
const reveals = [...document.querySelectorAll("[data-reveal]")];
// Lê o mesmo --stagger do CSS, para hero e rolagem andarem no mesmo ritmo.
const STAGGER_MS = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--stagger")) || 120;

for (const el of reveals) {
  const siblings = [...el.parentElement.children].filter((child) => child.hasAttribute("data-reveal"));
  el.style.setProperty("--reveal-delay", `${siblings.indexOf(el) * STAGGER_MS}ms`);
}

if ("IntersectionObserver" in window) {
  const observer = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        entry.target.classList.add("is-visible");
        observer.unobserve(entry.target);
      }
    },
    { rootMargin: "0px 0px -8% 0px", threshold: 0.12 },
  );
  for (const el of reveals) observer.observe(el);
} else {
  for (const el of reveals) el.classList.add("is-visible");
}

window.__ampasaReady = true;
