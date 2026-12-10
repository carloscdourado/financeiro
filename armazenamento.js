/* Os dados do Financeiro: um arquivo financeiro.json na pasta do aplicativo no OneDrive.

   - Toda alteração vale na tela na hora (`visao`) e é gravada em segundo plano; `db` é o que o OneDrive já confirmou.
   - As gravações vão uma de cada vez; alterações feitas durante uma gravação seguem juntas na próxima.
   - Se a gravação falhar, o que ainda não foi gravado é desfeito na tela e a situação vira "erro".
   - Se o arquivo mudou em outro aparelho, recarrega, refaz as alterações sobre os dados novos e grava de novo.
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
        if (ctl.atraso) await new Promise(r => setTimeout(r, ctl.atraso));   // só nos testes: imita a demora da internet
        rede();
        ctl.gravacoes = (ctl.gravacoes || 0) + 1;
        if (etag && arquivos[nome] && arquivos[nome].etag !== etag) throw new Erro("conflito", "O arquivo foi alterado em outro aparelho.");
        arquivos[nome] = { texto, etag: `v${++versao}` };
        return arquivos[nome].etag;
      },
      async renomear(caminho, novoNome) {
        rede();
        if (ctl.falhaRenomear) throw new Erro(ctl.falhaRenomear, ctl.falhaRenomear === "ausente" ? "o arquivo não está mais na pasta" : "Para renomear os PDFs, saia e entre de novo na página.");
        (ctl.renomeios = ctl.renomeios || []).push({ caminho, novoNome });
      },
      async gravarSeNovo(nome, texto) { rede(); if (arquivos[nome]) return false; arquivos[nome] = { texto, etag: `v${++versao}` }; return true; },
    };
  })();
  const A = FONTE_TESTE ? Memoria : OneDrive;

  let db = null, etag = null, fila = Promise.resolve(), ultimaLeitura = 0;
  let visao = null;          // db mais as alterações ainda não gravadas: é o que a tela mostra
  const pendentes = [];      // alterações feitas e ainda não confirmadas pelo OneDrive
  const aRenomear = [];      // linhas marcadas ou desmarcadas: depois de gravar, o PDF do boleto ganha ou perde o "PG"
  const ouvintesAviso = [];
  const avisarTela = (texto, erro) => { for (const f of ouvintesAviso) f(texto, erro); };
  let gravando = false;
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
    await carregarConfirmado();
    visao = db;
    return db;
  }
  async function carregarConfirmado() {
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

  /* Aplica uma operação (ver Regras.operar): a tela passa a valer na hora e a gravação segue em segundo plano.
     -> resultado da operação. Entrada inválida lança ErroValor e nada muda.
     Operações feitas enquanto uma gravação está em curso vão juntas na gravação seguinte.
     Se a gravação falhar (rede, sessão), as operações ainda não gravadas são desfeitas e a situação vira "erro". */
  async function operar(nome, args) {
    const r = Regras.operar(visao, nome, args);
    visao = r.db;
    pendentes.push({ nome, args });
    if (nome === "pago") aRenomear.push({ tipo: args.tipo, id: args.id, mes: args.mes });
    mudar("gravando", "Gravando…");
    if (!gravando) fila = gravarPendentes();
    return r.resultado;
  }

  /* Refaz as operações pendentes sobre `base`. A que não couber mais (o dado mudou em outro aparelho) é deixada de fora. */
  function refazer(base, ops) {
    let atual = base, perdidas = 0;
    for (const o of ops) {
      try { atual = Regras.operar(atual, o.nome, o.args).db; } catch { perdidas++; }
    }
    return { db: atual, perdidas };
  }

  /* Com o pago/não pago já gravado, acerta o nome dos PDFs dessas linhas. Falha aqui não desfaz o check: só avisa. */
  async function renomearPdfs() {
    const linhas = aRenomear.splice(0), feitos = new Set();
    for (const l of linhas) {
      for (const d of new Regras.Livro(db).docsDaLinha(l.tipo, l.id, l.mes)) {
        if (feitos.has(d.chave)) continue;
        feitos.add(d.chave);
        try {
          await A.renomear(d.caminho, d.novo);
          const r = Regras.operar(visao, "doc_renomeado", { chave: d.chave, nome: d.novo });
          visao = r.db;
          pendentes.push({ nome: "doc_renomeado", args: { chave: d.chave, nome: d.novo } });
          avisarTela(`PDF renomeado: ${d.novo}`, false);
        } catch (e) {
          if (e.tipo === "permissao") { avisarTela(e.message, true); return; }
          avisarTela(`O PDF ${d.nome} ficou com o nome antigo: ${e.tipo === "rede" ? "sem conexão" : e.message}.`, true);
        }
      }
    }
  }

  async function gravarPendentes() {
    gravando = true;
    try {
      while (pendentes.length || aRenomear.length) {
        if (!pendentes.length) { await renomearPdfs(); continue; }
        const lote = pendentes.slice();
        let tentativa = 0;
        for (;;) {
          const feito = refazer(db, lote);
          try {
            await copiaDoDia(JSON.stringify(db, null, 1));
            const novo = await A.gravar(ARQUIVO, JSON.stringify(feito.db, null, 1), etag);
            db = feito.db; etag = novo; ultimaLeitura = Date.now();
            pendentes.splice(0, lote.length);
            visao = refazer(db, pendentes).db;
            if (feito.perdidas || tentativa) mudar("atualizado", "Dados atualizados de outro aparelho");
            break;
          } catch (e) {
            if (e.tipo === "conflito" && tentativa++ < 2) { await carregarConfirmado(); continue; }
            pendentes.length = 0;                      // não gravou: desfaz na tela o que ainda não foi para o OneDrive
            aRenomear.length = 0;
            visao = db;
            mudar("erro", e.tipo === "rede" ? "Sem conexão: não gravado" : e.tipo === "sessao" ? "Sessão expirada" : "Não gravado");
            return;
          }
        }
      }
      mudar("gravado", "Gravado");
    } finally { gravando = false; }
  }

  /* Recarrega se o arquivo mudou no OneDrive (outro aparelho ou importação no computador). -> true se recarregou */
  async function atualizarSeMudou() {
    if (!db) return false;
    await fila;
    if (pendentes.length) return false;
    const atual = await A.etagDe(ARQUIVO);
    if (!atual || atual === etag) { ultimaLeitura = Date.now(); return false; }
    await carregar();
    mudar("atualizado", "Dados atualizados");
    return true;
  }

  return { Erro, iniciar, carregar, operar, atualizarSeMudou, pronto: () => db !== null, db: () => visao, livro: () => new Regras.Livro(visao), pendente: () => pendentes.length > 0 || gravando,
           situacao: () => situacao, aoMudar: f => ouvintes.push(f), aoAvisar: f => ouvintesAviso.push(f), idadeDaLeitura: () => Date.now() - ultimaLeitura,
           emTeste: () => !!FONTE_TESTE, sair() { if (!FONTE_TESTE) OneDrive.sair(); db = null; visao = null; pendentes.length = 0; } };
})();
