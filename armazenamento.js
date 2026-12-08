/* Os dados do Financeiro: um arquivo financeiro.json na pasta do aplicativo no OneDrive.

   - Toda alteração é aplicada numa cópia, gravada e só então passa a valer na tela.
   - As gravações entram numa fila, uma de cada vez.
   - Se o arquivo mudou em outro aparelho, recarrega, refaz a alteração sobre os dados novos e grava de novo.
   - Antes da primeira alteração do dia, guarda uma cópia em backups/financeiro-AAAA-MM-DD.json.
   - Em localhost, "?memoria=<endereço de um JSON>" troca o OneDrive por um arquivo em memória (só para testes). */
"use strict";

const Banco = (() => {
  const ARQUIVO = "financeiro.json";
  const LOCAL = ["localhost", "127.0.0.1"].includes(location.hostname);
  const FONTE_TESTE = LOCAL ? new URLSearchParams(location.search).get("memoria") : null;

  class Erro extends Error { constructor(tipo, msg) { super(msg); this.tipo = tipo; } }

  // ---- arquivo em memória para testes locais (mesma interface do OneDrive)
  const Memoria = (() => {
    const arquivos = {};
    let versao = 0;
    const ctl = { semRede: false, arquivos, mudarPorFora(nome, texto) { arquivos[nome] = { texto, etag: `v${++versao}` }; } };
    if (FONTE_TESTE) window.__memoria = ctl;
    const rede = () => { if (ctl.semRede) throw new Erro("rede", "Sem conexão com o OneDrive."); };
    return {
      async preparar() {
        const r = await fetch(FONTE_TESTE, { cache: "no-store" });
        const j = await r.json();
        arquivos[ARQUIVO] = { texto: JSON.stringify(j.db || j), etag: `v${++versao}` };
      },
      async ler(nome) { rede(); const a = arquivos[nome]; return a ? { texto: a.texto, etag: a.etag } : null; },
      async etagDe(nome) { rede(); return arquivos[nome] ? arquivos[nome].etag : null; },
      async gravar(nome, texto, etag) {
        rede();
        if (etag && arquivos[nome] && arquivos[nome].etag !== etag) throw new Erro("conflito", "O arquivo foi alterado em outro aparelho.");
        arquivos[nome] = { texto, etag: `v${++versao}` };
        return arquivos[nome].etag;
      },
      async gravarSeNovo(nome, texto) { rede(); if (arquivos[nome]) return false; arquivos[nome] = { texto, etag: `v${++versao}` }; return true; },
    };
  })();
  const A = FONTE_TESTE ? Memoria : OneDrive;

  let db = null, etag = null, fila = Promise.resolve(), ultimaLeitura = 0;
  let situacao = { tipo: "ocioso", texto: "" };
  const ouvintes = [];
  function mudar(tipo, texto) { situacao = { tipo, texto }; for (const f of ouvintes) f(situacao); }

  function validar(obj) {
    if (!obj || typeof obj !== "object" || !Array.isArray(obj.fixas) || !obj.config) throw new Erro("arquivo", "O arquivo financeiro.json não é do Financeiro.");
    const vazio = Regras.novoDb();
    for (const k of Object.keys(vazio)) if (!(k in obj)) obj[k] = vazio[k];
    return obj;
  }
  async function carregar() {
    const r = await A.ler(ARQUIVO);
    if (!r) throw new Erro("vazio", "Não encontrei o arquivo financeiro.json na pasta do aplicativo no seu OneDrive.");
    let obj;
    try { obj = JSON.parse(r.texto); } catch { throw new Erro("arquivo", "O arquivo financeiro.json está ilegível."); }
    db = validar(obj); etag = r.etag; ultimaLeitura = Date.now();
    return db;
  }

  /* -> "entrar" (falta o login) ou "pronto" */
  async function iniciar() {
    if (FONTE_TESTE) { await Memoria.preparar(); await carregar(); return "pronto"; }
    await OneDrive.concluirLogin();
    if (!OneDrive.conectado()) return "entrar";
    await carregar();
    return "pronto";
  }

  async function copiaDoDia(textoAntes) {
    const hoje = Regras.hojeIso();
    if (localStorage.getItem("fv.copia") === hoje) return;
    try { await A.gravarSeNovo(`backups/financeiro-${hoje}.json`, textoAntes); localStorage.setItem("fv.copia", hoje); }
    catch (e) { if (e.tipo === "rede" || e.tipo === "sessao") throw e; localStorage.setItem("fv.copia.erro", `${hoje}: ${e.message}`); }
  }

  /* Aplica uma operação (ver Regras.operar) e grava. -> resultado da operação. Erros: ErroValor, rede, sessao, conflito. */
  function operar(nome, args) {
    const tarefa = fila.then(async () => {
      for (let tentativa = 0; ; tentativa++) {
        const r = Regras.operar(db, nome, args);                 // entrada inválida: lança antes de gravar
        mudar("gravando", "Gravando…");
        try {
          await copiaDoDia(JSON.stringify(db, null, 1));
          const novo = await A.gravar(ARQUIVO, JSON.stringify(r.db, null, 1), etag);
          db = r.db; etag = novo; ultimaLeitura = Date.now();
          mudar("gravado", "Gravado");
          return r.resultado;
        } catch (e) {
          if (e.tipo === "conflito" && tentativa < 2) { await carregar(); mudar("atualizado", "Dados atualizados de outro aparelho"); continue; }
          mudar("erro", e.tipo === "rede" ? "Sem conexão: não gravado" : e.tipo === "sessao" ? "Sessão expirada" : "Não gravado");
          throw e;
        }
      }
    });
    fila = tarefa.catch(() => {});
    return tarefa;
  }

  /* Recarrega se o arquivo mudou no OneDrive (outro aparelho ou importação no computador). -> true se recarregou */
  async function atualizarSeMudou() {
    if (!db) return false;
    await fila;
    const atual = await A.etagDe(ARQUIVO);
    if (!atual || atual === etag) { ultimaLeitura = Date.now(); return false; }
    await carregar();
    mudar("atualizado", "Dados atualizados");
    return true;
  }

  return { Erro, iniciar, carregar, operar, atualizarSeMudou, pronto: () => db !== null, db: () => db, livro: () => new Regras.Livro(db),
           situacao: () => situacao, aoMudar: f => ouvintes.push(f), idadeDaLeitura: () => Date.now() - ultimaLeitura,
           emTeste: () => !!FONTE_TESTE, sair() { if (!FONTE_TESTE) OneDrive.sair(); db = null; } };
})();
