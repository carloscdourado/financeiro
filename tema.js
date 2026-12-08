/* Tema claro ou escuro escolhido no botão do topo (só no computador). Sem escolha, a página segue o aparelho.
   A folha de estilo usa @media (prefers-color-scheme: dark); aqui essas regras são ligadas ou desligadas à força.
   Carregado no <head>, logo depois do estilo, para a página já abrir no tema certo. */
"use strict";

const Tema = (() => {
  const CHAVE = "fv.tema";                          // "claro", "escuro" ou ausente (segue o aparelho)
  const ESCURO = "(prefers-color-scheme: dark)";
  const COR_TOPO = { claro: "#D3E2FA", escuro: "#12284E" };
  const regras = [];                                // regras @media de tema escuro da folha de estilo

  for (const folha of document.styleSheets) {
    let lista;
    try { lista = folha.cssRules; } catch { continue; }
    for (const r of lista) if (r instanceof CSSMediaRule && r.conditionText.includes("prefers-color-scheme: dark")) regras.push(r);
  }

  const doAparelho = () => (matchMedia(ESCURO).matches ? "escuro" : "claro");
  function escolhido() {
    try { const v = localStorage.getItem(CHAVE); return v === "claro" || v === "escuro" ? v : null; } catch { return null; }
  }
  const atual = () => escolhido() || doAparelho();

  function aplicar() {
    const e = escolhido();
    for (const r of regras) r.media.mediaText = e === "escuro" ? "all" : e === "claro" ? "not all" : ESCURO;
    document.documentElement.style.colorScheme = e === "escuro" ? "dark" : e === "claro" ? "light" : "";
    const metas = document.querySelectorAll('meta[name="theme-color"]');
    if (metas.length === 2) {                       // a primeira vale no aparelho claro; a segunda, no escuro
      metas[0].content = COR_TOPO[e || "claro"];
      metas[1].content = COR_TOPO[e || "escuro"];
    }
    const botao = document.querySelector("#tema");
    if (botao) {
      const outro = atual() === "escuro" ? "claro" : "escuro";
      botao.textContent = `Tema ${outro}`;
      botao.setAttribute("aria-label", `Mudar para o tema ${outro}`);
    }
  }

  function alternar() {
    const novo = atual() === "escuro" ? "claro" : "escuro";
    try {
      if (novo === doAparelho()) localStorage.removeItem(CHAVE);   // igual ao do aparelho: volta a seguir o aparelho
      else localStorage.setItem(CHAVE, novo);
    } catch { /* sem armazenamento: a escolha não é guardada */ }
    aplicar();
  }

  aplicar();
  document.addEventListener("DOMContentLoaded", () => {
    aplicar();
    const botao = document.querySelector("#tema");
    if (botao) botao.addEventListener("click", alternar);
  });
  matchMedia(ESCURO).addEventListener("change", aplicar);
  return { atual, alternar, aplicar };
})();
