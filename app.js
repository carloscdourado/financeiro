/* Financeiro Vida: página única, sem biblioteca. Os cálculos rodam aqui (regras.js) e os dados ficam no OneDrive
   (armazenamento.js). Todo texto vindo dos dados passa por esc() antes de ir para o HTML. */
"use strict";

const MESES = ["Janeiro", "Fevereiro", "Março", "Abril", "Maio", "Junho", "Julho", "Agosto", "Setembro", "Outubro", "Novembro", "Dezembro"];
const ABREV = MESES.map(m => m.slice(0, 3).toLowerCase());
const SITUACAO = { importada: "fatura importada", digitada: "fatura digitada", prevista: "só parcelas previstas",
                   "lançada": "compras lançadas", vazia: "sem fatura" };
const REGRA_NOME = { REPETE: "Repete o mês anterior", REAJUSTE: "Reajuste mensal (%)", PERCENTUAL: "Percentual de outra conta",
                     IGUAL: "Igual a outra conta", CARTAO: "Fatura de cartão", DIGITADO: "Digitado todo mês" };
const $ = (s, el = document) => el.querySelector(s);
const tela = $("#tela");
let estado = null;      // /api/estado
let aberto = null;      // linha com o editor aberto: "tipo:id"
let apagando = null;    // cartão em processo de apagar: { id, passo: 1 ou 2 }
let catAberta = null;   // tela Gastos: categoria com a lista de gastos aberta
let lembrarCat = true;  // tela Gastos: ao classificar, lembrar para as próximas compras de mesma descrição

// ------------------------------------------------------------------ utilidades
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const fmt = new Intl.NumberFormat("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const fmt0 = new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 0 });
const RS = "R$" + String.fromCharCode(160);                // R$ com espaço que não quebra a linha
const dinheiro = v => (v === null || v === undefined) ? "" : (v < 0 ? "−" : "") + RS + fmt.format(Math.abs(v));   // "R$ 1.234,56", "−R$ 9,90"
const inteiro = v => { const n = Math.round(v || 0); return (n < 0 ? "−" : "") + RS + fmt0.format(Math.abs(n)); };
const semCifra = v => fmt0.format(Math.round(v || 0)).replace("-", "−");   // células das tabelas de 12 meses: o R$ fica no título
const nomeMes = mes => `${MESES[+mes.slice(5) - 1]}`;
const somaMes = (mes, n) => { const i = (+mes.slice(0, 4)) * 12 + (+mes.slice(5)) - 1 + n; return `${String(Math.floor(i / 12)).padStart(4, "0")}-${String(i % 12 + 1).padStart(2, "0")}`; };
const dataCurta = d => d ? `${+d.slice(8)} ${ABREV[+d.slice(5, 7) - 1]}` : "";
const SIGLAS = new Set(["PJ", "CLT", "NFE", "FIES", "IPVA", "CREA", "AMEX", "IR", "CDI", "LCI", "DI", "XP"]);
let siglasExtras = new Set();      // siglas suas (clientes, bancos) ficam no arquivo de dados, não no código público
const ehSigla = p => SIGLAS.has(p) || siglasExtras.has(p);
const MIUDAS = new Set(["de", "da", "do", "das", "dos", "e", "em", "a", "o"]);
function bonito(s) {                  // "CONTA DE LUZ" -> "Conta de Luz"; mantém siglas e o que já tem minúsculas
  s = String(s ?? "");
  if (s !== s.toUpperCase()) return s;
  return s.split(" ").map((p, i) => ehSigla(p) ? p : (i > 0 && MIUDAS.has(p.toLowerCase())) ? p.toLowerCase()
    : p.split(/([-/])/).map(q => ehSigla(q) ? q : q.charAt(0) + q.slice(1).toLowerCase()).join("")).join(" ")
    .replace(/^(.)/, c => c.toUpperCase());
}
function lerValor(txt) {              // "1.234,56", "20.000" ou "1234.56" -> número; vazio -> null; inválido -> NaN
  txt = String(txt ?? "").trim().replace(/\s|R\$/g, "");
  if (txt === "") return null;
  if (txt.includes(",")) txt = txt.replace(/\./g, "").replace(",", ".");
  else if (/^-?\d{1,3}(\.\d{3})+$/.test(txt)) txt = txt.replace(/\./g, "");   // "20.000" é vinte mil, não vinte
  return /^-?\d+(\.\d+)?$/.test(txt) ? Number(txt) : NaN;
}

/* As telas pedem os dados pelos mesmos "endereços" do programa local; aqui eles são calculados no próprio navegador. */
async function api(rota, corpo) {
  const u = new URL(rota, location.origin), q = u.searchParams, l = Banco.livro();
  const mesAtual = Regras.hojeIso().slice(0, 7);
  switch (u.pathname) {
    case "/api/estado": { const hoje = Regras.hojeIso(); return { hoje, mes_atual: mesAtual, inicio: Banco.db().config.inicio, sugestoes: l.sugestoes() }; }
    case "/api/mes": return l.mes(q.get("mes") || mesAtual);
    case "/api/cartoes": return l.cartoes(q.get("mes") || mesAtual);
    case "/api/gastos": { const mes = q.get("mes") || mesAtual; return { ...l.categorias(mes), aberta: q.get("cat") ? l.gastosDaCategoria(mes, q.get("cat")) : [] }; }
    case "/api/ano": return { ano: +q.get("ano"), meses: l.ano(+q.get("ano")) };
    case "/api/aplicacoes": return l.aplicacoes(+q.get("ano"));
    case "/api/receber": return l.aReceber();
    case "/api/cadastro": return l.cadastro(mesAtual);
    case "/api/op": return Banco.operar(corpo.op, corpo.args);
  }
  throw new Error("Isso só está disponível no computador.");
}
const op = (nome, args) => api("/api/op", { op: nome, args });

function avisar(msg, erro = false) {
  const el = document.createElement("div");
  el.className = "aviso" + (erro ? " erro-aviso" : "");
  el.textContent = msg;
  $("#avisos").append(el);
  setTimeout(() => el.remove(), erro ? 6000 : 2600);
}
async function tentar(fn, okMsg) {
  try { const r = await fn(); if (okMsg) avisar(okMsg); return r; } catch (e) { avisar(e.message, true); return undefined; }
}

// ------------------------------------------------------------------ rotas
function rota() {
  const p = location.hash.replace(/^#\/?/, "").split("/");
  return { tela: p[0] || "mes", arg: p[1] };
}
const ir = (t, arg) => { location.hash = `#/${t}${arg ? "/" + arg : ""}`; };

async function desenhar(manterRolagem = false) {
  if (!Banco.pronto()) return telaEntrada();
  $("#nav").hidden = false;
  const r = rota();
  const y = window.scrollY;
  document.querySelectorAll("#nav a").forEach(a => a.toggleAttribute("aria-current", false));
  const link = $(`#nav a[data-tela="${r.tela}"]`);
  if (link) link.setAttribute("aria-current", "page");
  const telas = { mes: telaMes, cartoes: telaCartoes, gastos: telaGastos, ano: telaAno, aplicacoes: telaAplicacoes, receber: telaReceber, cadastro: telaCadastro };
  if (!telas[r.tela]) return ir("mes");
  if (!manterRolagem) tela.innerHTML = `<div class="resumo">${'<div class="esqueleto"></div>'.repeat(4)}</div><div class="esqueleto alto"></div>`;
  try {
    estado = await api("/api/estado");
    siglasExtras = new Set(Banco.db().config.siglas || []);
    await telas[r.tela](r.arg);
    if (manterRolagem) window.scrollTo(0, y); else { tela.classList.remove("entrando"); void tela.offsetWidth; tela.classList.add("entrando"); }
  } catch (e) {
    tela.innerHTML = `<div class="vidro bloco"><h2>NÃO FOI POSSÍVEL ABRIR</h2><p>${esc(e.message)}</p><p class="nota">Recarregue a página. Se continuar, saia e entre de novo pela tela Cadastro.</p></div>`;
  }
}
const redesenhar = () => desenhar(true);
window.addEventListener("hashchange", () => { aberto = null; apagando = null; catAberta = null; desenhar(); });

function cabecalho(titulo, sobre) { $("#titulo").textContent = titulo; $("#sobretitulo").textContent = sobre || ""; document.title = `${titulo} · Financeiro`; }
function navLinks(mes) {  // os links do topo guardam o mês em que você está
  $('#nav a[data-tela="mes"]').href = `#/mes/${mes}`;
  $('#nav a[data-tela="cartoes"]').href = `#/cartoes/${mes}`;
  $('#nav a[data-tela="gastos"]').href = `#/gastos/${mes}`;
  $('#nav a[data-tela="ano"]').href = `#/ano/${mes.slice(0, 4)}`;
  $('#nav a[data-tela="aplicacoes"]').href = `#/aplicacoes/${mes.slice(0, 4)}`;
}
function barraMes(t, mes, extra = "") {
  return `<div class="barra">
    <button class="btn redondo" data-ir="${t}/${somaMes(mes, -1)}" aria-label="Mês anterior">‹</button>
    <button class="btn redondo" data-ir="${t}/${somaMes(mes, 1)}" aria-label="Próximo mês">›</button>
    ${mes !== estado.mes_atual ? `<button class="btn" data-ir="${t}/${estado.mes_atual}">Mês atual</button>` : ""}
    <span class="espaco"></span>${extra}</div>`;
}
function avisoPendentes(pend, mes) {
  if (!pend.length) return "";
  const nomes = pend.map(p => `${esc(p.nome)} (vence ${dataCurta(p.vencimento)}${p.situacao === "digitada" ? ", só o total digitado" : ""})`).join(", ");
  const titulo = pend.length === 1 ? "Falta importar 1 fatura" : `Faltam importar ${pend.length} faturas`;
  return `<div class="vidro aviso-pendente" role="status"><strong>${titulo} de ${nomeMes(mes).toLowerCase()}:</strong> ${nomes}.
    <span class="nota">Importe pelo computador, com o atalho IMPORTAR FATURAS. Cartão sem uso no mês: digite 0 no valor dele.</span></div>`;
}
function mesValido(m) { return /^\d{4}-(0[1-9]|1[0-2])$/.test(m || "") ? m : estado.mes_atual; }

// ------------------------------------------------------------------ tela do mês
function rotulo(l) {
  const partes = [];
  if (l.data) partes.push(dataCurta(l.data));
  if (l.vencida) partes.push('<span class="vencida">vencida</span>');
  if (l.tipo === "avulso") partes.push("avulsa");
  else if (l.regra === "CARTAO") partes.push(SITUACAO[l.situacao] || "");
  else if (l.pontual) partes.push("valor só deste mês");
  else if (l.regra === "DIGITADO") partes.push("informe o valor");
  else if (l.regra === "REAJUSTE") partes.push("fixa · reajuste mensal");
  else if (l.regra === "PERCENTUAL" || l.regra === "IGUAL") partes.push("calculada");
  else partes.push("fixa");
  return partes.filter(Boolean).join(" · ");
}
function linhaHtml(l, mes) {
  const chave = `${l.tipo}:${l.id}`;
  const valor = l.valor === null || l.valor === undefined
    ? `<span class="valor vazio">informar</span>` : `<span class="valor num">${dinheiro(l.valor)}</span>`;
  const nomePago = l.lado === "E" ? "recebida" : "paga";
  let h = `<div class="linha${l.pago ? " paga" : ""}${l.lado === "E" ? " lado-entrada" : " lado-saida"}" data-linha="${esc(chave)}" role="button" tabindex="0" aria-expanded="${aberto === chave}">
    <button class="marca" aria-pressed="${l.pago}" aria-label="Marcar ${esc(bonito(l.descricao))} como ${nomePago}" data-pago="${esc(chave)}"></button>
    <div><div class="desc">${esc(bonito(l.descricao))}</div><div class="meta">${rotulo(l)}</div></div>${valor}</div>`;
  if (aberto === chave) h += editorHtml(l, mes);
  return h;
}
/* Nome do PDF do boleto ligado à linha (é ele que ganha o "PG" quando a linha é marcada como paga). */
function pdfDaLinha(l, mes) {
  const nomes = Object.values(Banco.db().docs || {}).filter(d => d.caminho && d.tipo !== "contracheque"
    && (d.alvos || []).some(a => a.tipo === l.tipo && a.id === l.id && (l.tipo !== "fixa" || a.mes === mes))).map(d => d.caminho.split("/").pop());
  return nomes.length ? `<p class="nota">PDF: ${esc(nomes.join(", "))}. Ao marcar como paga, o nome ganha "PG".</p>` : "";
}
function editorHtml(l, mes) {
  const id = esc(l.id);
  if (l.tipo === "avulso") {
    return `<form class="editor" data-form="avulso" data-id="${id}">
      <div class="campos">
        <label class="campo cresce">Descrição<input name="descricao" value="${esc(l.descricao)}" maxlength="80" required></label>
        <label class="campo">Data<input name="data" type="date" value="${esc(l.data || "")}"></label>
        <label class="campo valor">Valor<input name="valor" inputmode="decimal" value="${l.valor == null ? "" : fmt.format(l.valor)}"></label>
        ${l.lado === "S" ? (() => { const atual = (Banco.db().avulsos.find(a => a.id === l.id) || {}).categoria || ""; return `<label class="campo">Categoria<select name="categoria" data-antes="${esc(atual)}">${opcoesCategoria(categoriasDoBanco(), atual, "Automática")}</select></label>`; })() : ""}
      </div>${pdfDaLinha(l, mes)}<div class="erro" role="alert"></div>
      <div class="acoes"><button class="btn principal">Salvar</button><button type="button" class="btn" data-fechar>Cancelar</button>
        <span class="espaco"></span><button type="button" class="btn perigo" data-excluir-avulso="${id}">Excluir</button></div></form>`;
  }
  if (l.regra === "CARTAO" && !l.editavel) {
    return `<div class="editor"><p class="nota">O valor é a soma dos itens da fatura deste cartão no mês.</p>
      <div class="acoes"><a class="btn principal" href="#/cartoes/${mes}">Ver a fatura</a><button type="button" class="btn" data-fechar>Fechar</button></div></div>`;
  }
  const repete = l.regra === "REPETE" || l.regra === "REAJUSTE";
  const calculada = l.regra === "PERCENTUAL" || l.regra === "IGUAL";
  const escopo = repete ? `<div class="segmento" role="radiogroup" aria-label="Onde vale o valor">
        <label><input type="radio" name="escopo" value="adiante" checked><span>Deste mês em diante</span></label>
        <label><input type="radio" name="escopo" value="mes"><span>Só este mês</span></label></div>` : "";
  const nota = l.regra === "CARTAO" ? "Sem itens na fatura: digite o total. Quando houver fatura importada, ela passa a valer."
    : calculada ? "Esta conta é calculada. Um valor digitado vale só neste mês." : l.regra === "DIGITADO" ? "Esta conta é informada mês a mês." : "";
  return `<form class="editor" data-form="fixa" data-id="${id}" data-regra="${esc(l.regra)}" data-data="${esc(l.data || "")}">
      <div class="campos">
        <label class="campo valor">Valor<input name="valor" inputmode="decimal" value="${l.valor == null ? "" : fmt.format(l.valor)}" autocomplete="off"></label>
        ${l.regra === "CARTAO" ? "" : `<label class="campo">Data neste mês<input name="data" type="date" value="${esc(l.data || "")}"></label>`}
        ${escopo}
      </div>${nota ? `<p class="nota">${nota}</p>` : ""}${pdfDaLinha(l, mes)}<div class="erro" role="alert"></div>
      <div class="acoes"><button class="btn principal">Salvar</button><button type="button" class="btn" data-fechar>Cancelar</button>
        ${l.pontual ? `<button type="button" class="btn" data-desfazer="${id}">Voltar ao valor automático</button>` : ""}
        <span class="espaco"></span>
        ${l.regra === "CARTAO" ? `<a class="btn" href="#/cartoes/${mes}">Ver cartões</a>` : `<button type="button" class="btn perigo" data-ausente="${id}">Não tem neste mês</button>`}</div></form>`;
}
function novoHtml(lado, mes) {
  const nome = lado === "E" ? "entrada" : "saída";
  return `<details class="novo"><summary>Nova ${nome}</summary>
    <form class="campos" data-form="novo" data-lado="${lado}">
      <label class="campo cresce">Descrição<input name="descricao" maxlength="80" required list="sug-${lado}" autocomplete="off"></label>
      <label class="campo">Data<input name="data" type="date" value="${mes}-10" min="${somaMes(mes, -2)}-01"></label>
      <label class="campo valor">Valor<input name="valor" inputmode="decimal" autocomplete="off"></label>
      ${lado === "S" ? `<label class="campo">Categoria<select name="categoria">${opcoesCategoria(categoriasDoBanco(), "", "Automática")}</select></label>` : ""}
      <button class="btn principal">Adicionar</button>
      <div class="erro" role="alert" style="flex-basis:100%"></div>
    </form><datalist id="sug-${lado}">${(estado.sugestoes[lado] || []).map(s => `<option value="${esc(s)}">`).join("")}</datalist></details>`;
}
function saldoAnteriorHtml(mes, valor) {
  const ant = MESES[+somaMes(mes, -1).slice(5) - 1].toLowerCase();
  return `<div class="linha saldo-anterior" title="Calculado pelo sistema. Não pode ser alterado aqui.">
    <span class="cadeado" aria-hidden="true"></span>
    <div><div class="desc">Saldo do mês anterior</div><div class="meta">vem de ${ant} · fixo, não soma nas entradas</div></div>
    <span class="valor num${valor < 0 ? " negativo" : ""}">${dinheiro(valor)}</span></div>`;
}
function listaHtml(titulo, linhas, lado, mes, total, anterior) {
  const topo = anterior === undefined ? "" : saldoAnteriorHtml(mes, anterior);
  const corpo = topo + (linhas.length ? linhas.map(l => linhaHtml(l, mes)).join("")
    : `<div class="vazio-lista">Nada lançado neste mês. Use o botão abaixo para incluir.</div>`);
  return `<section><div class="cab-lista"><h2>${titulo}</h2><span class="num">${dinheiro(total)}</span></div>
    <div class="vidro lista">${corpo}${novoHtml(lado, mes)}</div></section>`;
}
async function telaMes(arg) {
  const mes = mesValido(arg);
  const d = await api(`/api/mes?mes=${mes}`);
  const r = d.resumo;
  cabecalho(nomeMes(mes), mes.slice(0, 4));
  navLinks(mes);
  const avisos = [];
  if (d.avisos.vencidas.length) avisos.push(`<span class="chip">${d.avisos.vencidas.length} conta(s) vencida(s): ${esc(d.avisos.vencidas.slice(0, 3).map(bonito).join(", "))}${d.avisos.vencidas.length > 3 ? "…" : ""}</span>`);
  tela.innerHTML = `${barraMes("mes", mes, `<a class="btn" href="#/cartoes/${mes}">Cartões do mês</a>`)}
    <div class="resumo">
      <div class="vidro kpi"><div class="rot">Entradas</div><div class="val num verde">${inteiro(r.entradas)}</div><div class="sub num">${inteiro(r.recebido)} recebidos</div></div>
      <div class="vidro kpi"><div class="rot">Saídas</div><div class="val num coral">${inteiro(r.saidas)}</div><div class="sub num">${inteiro(r.pago)} pagos</div></div>
      <div class="vidro kpi"><div class="rot">A pagar</div><div class="val num">${inteiro(r.a_pagar)}</div><div class="sub num">a receber: ${inteiro(r.a_receber)}</div></div>
      <div class="vidro kpi"><div class="rot">Saldo previsto no fim do mês</div><div class="val num ${r.previsto < 0 ? "coral" : "azul"}">${inteiro(r.previsto)}</div><div class="sub num">em conta: ${inteiro(r.em_conta)}</div></div>
    </div>
    ${avisos.length ? `<div class="faixa-aviso">${avisos.join("")}</div>` : ""}
    ${avisoPendentes(d.pendentes, mes)}
    <div class="colunas">${listaHtml("ENTRADAS", d.entradas, "E", mes, r.entradas, Math.round((r.previsto - r.sobra) * 100) / 100)}${listaHtml("SAÍDAS", d.saidas, "S", mes, r.saidas)}</div>`;
  tela.dataset.mes = mes;
  const campo = $(".editor input[name=valor]");
  if (campo) { campo.focus(); campo.select(); }
}

// ------------------------------------------------------------------ cartões do mês
async function telaCartoes(arg) {
  const mes = mesValido(arg);
  const d = await api(`/api/cartoes?mes=${mes}`);
  cabecalho("Cartões", `${nomeMes(mes)} de ${mes.slice(0, 4)}`);
  navLinks(mes);
  const falta = new Set(d.pendentes.map(p => p.cartao));
  const comLimite = d.cartoes.filter(c => c.limite), semLimite = d.cartoes.length - comLimite.length;
  const limTotal = comLimite.reduce((s, c) => s + c.limite, 0), limUsado = comLimite.reduce((s, c) => s + c.comprometido, 0);
  const resumoLimite = !d.cartoes.length ? "" : `<div class="vidro faixa-limite"><span><span class="rot">Limite total</span> <strong class="num">${inteiro(limTotal)}</strong></span>
      <span><span class="rot">Comprometido</span> <strong class="num">${inteiro(limUsado)}</strong></span>
      <span><span class="rot">Livre</span> <strong class="num ${limTotal - limUsado < 0 ? "coral" : "verde"}">${inteiro(limTotal - limUsado)}</strong></span>
      ${semLimite ? `<span class="nota">${semLimite} ${semLimite === 1 ? "cartão sem limite informado" : "cartões sem limite informado"}</span>` : ""}</div>`;
  const paineis = d.cartoes.map(c => {
    const usado = c.limite ? Math.min(100, Math.round(100 * c.comprometido / c.limite)) : 0;
    const total = c.total === null || c.total === undefined
      ? `<div class="total vazio">sem fatura</div>` : `<div class="total num${c.pago ? " pago" : ""}">${dinheiro(c.total)}</div>`;
    const itens = c.itens.map(i => `<div class="item"><span class="d num">${i.data ? `${i.data.slice(8)}/${i.data.slice(5, 7)}` : ""}</span>
        <span class="n" title="${esc(i.descricao)}">${esc(i.descricao)}${i.parcela ? `<span class="p">${i.parcela} de ${i.total}</span>` : ""}</span>
        <span class="num">${dinheiro(i.valor)}${i.status === "manual" ? `<button class="x" data-excluir-compra="${esc(i.compra)}" aria-label="Excluir a compra ${esc(i.descricao)}">×</button>` : ""}</span></div>`).join("");
    return `<article class="vidro cartao">
      <div class="cab"><h3>${esc(c.nome)}</h3><span class="nota">${c.vence ? "vence " + dataCurta(c.vence) : ""}</span></div>
      ${total}
      ${falta.has(c.id) ? '<div class="etiqueta-falta">Falta importar a fatura</div>' : ""}
      ${c.limite ? `<div class="barra-limite" title="Comprometido com este mês e os próximos"><i class="${usado > 80 ? "alto" : ""}" style="width:${usado}%"></i></div>
        <div class="nota num">${inteiro(c.comprometido)} de ${inteiro(c.limite)} do limite · ${SITUACAO[c.situacao]}</div>` : `<div class="nota">limite não informado · ${SITUACAO[c.situacao]}</div>`}
      ${c.itens.length ? `<details><summary class="link" style="margin-top:8px;cursor:pointer">${c.itens.length} ${c.itens.length === 1 ? "item" : "itens"}</summary><div class="itens">${itens}</div></details>` : ""}
      <div class="rodape-cartao">
        ${c.fixa ? `<button class="marca" aria-pressed="${c.pago}" aria-label="Marcar a fatura ${esc(c.nome)} como paga" data-pago="fixa:${esc(c.fixa)}"></button><span class="nota">${c.pago ? "paga" : "marcar como paga"}</span>` : ""}
        <span style="flex:1"></span><button class="btn" data-compra="${esc(c.id)}">+ Compra</button></div>
      <div data-form-compra="${esc(c.id)}"></div>
    </article>`;
  }).join("");
  const maxF = Math.max(1, ...d.futuro.map(f => f.total));
  tela.innerHTML = `${barraMes("cartoes", mes, `<a class="btn" href="#/mes/${mes}">Voltar ao mês</a>`)}
    <div class="resumo">
      <div class="vidro kpi"><div class="rot">Total das faturas</div><div class="val num coral">${dinheiro(d.total)}</div><div class="sub">${d.cartoes.filter(c => c.total).length} cartão(ões) com valor</div></div>
      <div class="vidro kpi"><div class="rot">Já pagas</div><div class="val num">${dinheiro(d.cartoes.filter(c => c.pago).reduce((s, c) => s + (c.total || 0), 0))}</div><div class="sub">${d.cartoes.filter(c => c.pago).length} fatura(s)</div></div>
      <div class="vidro kpi"><div class="rot">Próximo mês, já assumido</div><div class="val num">${dinheiro(d.futuro[0].total)}</div><div class="sub">parcelas e compras lançadas</div></div>
      <div class="vidro kpi"><div class="rot">Próximos 6 meses</div><div class="val num">${dinheiro(d.futuro.reduce((s, f) => s + f.total, 0))}</div><div class="sub">soma das parcelas</div></div>
    </div>
    ${avisoPendentes(d.pendentes, mes)}${resumoLimite}
    <div class="grade-cartoes">${paineis || '<div class="vidro bloco">Nenhum cartão ativo. Inclua um na tela Cadastro.</div>'}</div>
    <div class="cab-lista" style="margin-top:22px"><h2>PARCELAS JÁ ASSUMIDAS NOS PRÓXIMOS MESES (R$)</h2></div>
    <div class="vidro futuro">${d.futuro.map(f => `<div class="col"><div class="pilha"><i style="height:${Math.round(100 * f.total / maxF)}%"></i></div>
      <div class="num">${semCifra(f.total)}</div><div>${ABREV[+f.mes.slice(5) - 1]}/${f.mes.slice(2, 4)}</div></div>`).join("")}</div>
    <p class="nota" style="margin:10px 4px 0">Para importar faturas em PDF, use o atalho IMPORTAR FATURAS no computador.</p>`;
  tela.dataset.mes = mes;
}
function formCompra(cartao, mes) {
  return `<form class="editor" data-form="compra" data-cartao="${esc(cartao)}" style="margin:10px -18px -12px;border-radius:0 0 24px 24px">
    <div class="campos">
      <label class="campo cresce">Descrição<input name="descricao" maxlength="80" required autocomplete="off"></label>
      <label class="campo">Data da compra<input name="data" type="date"></label>
      <label class="campo valor">Valor da parcela<input name="valor" inputmode="decimal" required autocomplete="off"></label>
      <label class="campo curto">Parcelas<input name="parcelas" type="number" min="1" max="120" value="1" required></label>
    </div><p class="nota">A 1ª parcela entra na fatura de ${nomeMes(mes).toLowerCase()}; as seguintes, nos meses seguintes.</p>
    <div class="erro" role="alert"></div>
    <div class="acoes"><button class="btn principal">Lançar</button><button type="button" class="btn" data-fechar-compra>Cancelar</button></div></form>`;
}
// ------------------------------------------------------------------ gastos por categoria
function opcoesCategoria(opcoes, atual, vazio) {
  return `<option value="">${vazio}</option>` + opcoes.map(o => `<option value="${esc(o.id)}"${o.id === atual ? " selected" : ""}>${esc(bonito(o.nome))}</option>`).join("");
}
function textoMeta(c) {       // sempre texto junto da cor: "82% do teto de R$ 1.000" ou "passou R$ 120 do teto de R$ 1.000"
  if (!c.meta) return "";
  const uso = c.valor / c.meta, cls = uso > 1 ? "estourou" : uso >= 0.8 ? "perto" : "";
  const txt = uso > 1 ? `passou ${inteiro(c.valor - c.meta)} do teto de ${inteiro(c.meta)}`
    : `${Math.round(uso * 100)}% do teto de ${inteiro(c.meta)}${uso >= 0.8 ? " · perto do teto" : ""}`;
  return `<div class="meta-barra ${cls}" role="img" aria-label="${esc(txt)}"><i style="width:${Math.min(100, Math.round(uso * 100))}%"></i></div>
    <div class="meta-texto ${cls}">${txt}</div>`;
}
function textoMedia(c, meses) {
  if (c.media3 === null || c.media3 === undefined || !meses) return "";
  const quando = meses === 1 ? "do mês anterior" : `da média de ${meses} meses`;
  if (Math.abs(c.variacao) < 1) return `igual ${meses === 1 ? "ao mês anterior" : "à média de " + meses + " meses"}`;
  return c.variacao > 0 ? `<span class="acima">▲ ${inteiro(c.variacao)} acima ${quando}</span>` : `<span class="abaixo">▼ ${inteiro(-c.variacao)} abaixo ${quando}</span>`;
}
function gastoHtml(g, opcoes, classificavel) {
  const sel = classificavel && g.tipo !== "fatura"
    ? `<select class="sel-cat" aria-label="Categoria de ${esc(g.descricao)}" data-classificar="${esc(g.tipo)}" data-id="${esc(g.id)}">${opcoesCategoria(opcoes, g.categoria, g.categoria === "sem" ? "Escolher…" : "Automática")}</select>`
    : `<span class="nota">importe a fatura para ver o detalhe</span>`;
  return `<div class="gasto"><div class="g-texto"><div class="desc" title="${esc(g.descricao)}">${esc(bonito(g.descricao))}</div><div class="meta">${esc(bonito(g.origem))}</div></div>
    <span class="valor num">${dinheiro(g.valor)}</span>${sel}</div>`;
}
const lembrarHtml = () => `<label class="lembrar"><input type="checkbox" id="lembrar-cat"${lembrarCat ? " checked" : ""}> Lembrar para as próximas compras com a mesma descrição</label>`;
async function telaGastos(arg) {
  const mes = mesValido(arg);
  const d = await api(`/api/gastos?mes=${mes}${catAberta ? "&cat=" + encodeURIComponent(catAberta) : ""}`);
  cabecalho("Gastos", `${nomeMes(mes)} de ${mes.slice(0, 4)}`);
  navLinks(mes);
  const semCat = d.linhas.find(c => c.id === "sem"), maior = d.linhas.find(c => c.id !== "sem" && c.valor > 0);
  const comMeta = d.linhas.filter(c => c.meta), dentro = comMeta.filter(c => c.valor <= c.meta).length;
  const maxV = Math.max(1, ...d.linhas.map(c => c.valor));
  const linhaCat = c => {
    const abertaAqui = catAberta === c.id;
    const pct = d.total > 0 ? Math.round(100 * c.valor / d.total) : 0;
    const detalhe = [`${c.itens} ${c.itens === 1 ? "gasto" : "gastos"}`, `${pct}% das saídas`, textoMedia(c, d.meses_da_media)].filter(Boolean).join(" · ");
    let h = `<div class="linha cat${abertaAqui ? " aberta" : ""}" data-cat="${esc(c.id)}" role="button" tabindex="0" aria-expanded="${abertaAqui}">
      <div class="c-topo"><div class="desc">${esc(bonito(c.nome))}</div><span class="valor num">${dinheiro(c.valor)}</span></div>
      <div class="c-barra"><i style="width:${Math.max(0, Math.round(100 * c.valor / maxV))}%"></i></div>
      <div class="meta">${detalhe}</div>${textoMeta(c)}</div>`;
    if (abertaAqui) {
      const editavel = c.id !== "sem" && c.id !== "cartao";
      h += `<div class="editor cat-detalhe">
        ${editavel ? `<form class="campos" data-form="categoria" data-id="${esc(c.id)}">
          <label class="campo cresce">Nome<input name="nome" value="${esc(c.nome)}" maxlength="40" required></label>
          <label class="campo valor">Teto mensal<input name="meta" inputmode="decimal" value="${c.meta ? fmt.format(c.meta) : ""}" placeholder="sem teto" autocomplete="off"></label>
          <button class="btn principal">Salvar</button><div class="erro" role="alert" style="flex-basis:100%"></div></form>` : ""}
        ${c.id === "cartao" ? "" : lembrarHtml()}
        <div class="gastos">${d.aberta.map(g => gastoHtml(g, d.opcoes, true)).join("") || '<div class="nota">Nenhum gasto nesta categoria neste mês.</div>'}</div>
        <div class="acoes"><button type="button" class="btn" data-fechar-cat>Fechar</button></div></div>`;
    }
    return h;
  };
  tela.innerHTML = `${barraMes("gastos", mes, `<a class="btn" href="#/mes/${mes}">Voltar ao mês</a>`)}
    <div class="resumo">
      <div class="vidro kpi"><div class="rot">Saídas do mês</div><div class="val num coral">${inteiro(d.total)}</div><div class="sub">${d.linhas.reduce((s, c) => s + c.itens, 0)} gastos</div></div>
      <div class="vidro kpi"><div class="rot">A classificar</div><div class="val num ${semCat && semCat.valor ? "" : "verde"}">${inteiro(semCat ? semCat.valor : 0)}</div><div class="sub">${semCat ? semCat.itens : 0} gasto(s) sem categoria</div></div>
      <div class="vidro kpi"><div class="rot">Maior categoria</div><div class="val num">${maior ? inteiro(maior.valor) : "–"}</div><div class="sub">${maior ? esc(bonito(maior.nome)) : "nada lançado"}</div></div>
      <div class="vidro kpi"><div class="rot">Tetos</div><div class="val num ${comMeta.length && dentro < comMeta.length ? "coral" : ""}">${comMeta.length ? `${dentro} de ${comMeta.length}` : "–"}</div><div class="sub">${comMeta.length ? "categorias dentro do teto" : "nenhum teto definido"}</div></div>
    </div>
    ${semCat && semCat.itens && catAberta !== "sem" ? `<div class="vidro aviso-pendente" role="status"><strong>${semCat.itens} ${semCat.itens === 1 ? "gasto sem categoria" : "gastos sem categoria"}</strong> (${dinheiro(semCat.valor)}).
      <button class="link" data-cat="sem">Classificar agora</button></div>` : ""}
    <div class="cab-lista"><h2>POR CATEGORIA</h2><span class="num">${dinheiro(d.total)}</span></div>
    <div class="vidro lista">${d.linhas.map(linhaCat).join("") || '<div class="vazio-lista">Nenhuma saída lançada neste mês.</div>'}</div>
    ${d.meses_da_media ? "" : `<p class="nota" style="margin:10px 4px 0">A comparação com meses anteriores aparece quando houver um mês anterior com todas as faturas detalhadas.</p>`}
    <div class="cab-lista" style="margin-top:22px"><h2>NOVA CATEGORIA</h2></div>
    <form class="vidro bloco campos" data-form="categoria">
      <label class="campo cresce">Nome<input name="nome" maxlength="40" required autocomplete="off"></label>
      <label class="campo valor">Teto mensal<input name="meta" inputmode="decimal" placeholder="opcional" autocomplete="off"></label>
      <button class="btn principal">Incluir</button><div class="erro" role="alert" style="flex-basis:100%"></div></form>`;
  tela.dataset.mes = mes;
}

// ------------------------------------------------------------------ ano
async function telaAno(arg) {
  const ano = /^\d{4}$/.test(arg || "") ? +arg : +estado.mes_atual.slice(0, 4);
  const d = await api(`/api/ano?ano=${ano}`);
  cabecalho(String(ano), "O ano mês a mês");
  const m = d.meses;
  const tot = k => m.reduce((s, x) => s + x[k], 0);
  const maxB = Math.max(1, ...m.map(x => Math.max(x.entradas, x.saidas)));
  const vals = m.map(x => x.previsto), lo = Math.min(0, ...vals), hi = Math.max(1, ...vals), W = 600, H = 110;
  const px = i => 12 + i * (W - 24) / 11, py = v => 6 + (H - 12) * (1 - (v - lo) / (hi - lo || 1));
  const pontos = vals.map((v, i) => `${px(i).toFixed(1)},${py(v).toFixed(1)}`).join(" ");
  tela.innerHTML = `<div class="barra">
      <button class="btn redondo" data-ir="ano/${ano - 1}" aria-label="Ano anterior">‹</button>
      <button class="btn redondo" data-ir="ano/${ano + 1}" aria-label="Próximo ano">›</button><span class="espaco"></span></div>
    <div class="resumo">
      <div class="vidro kpi"><div class="rot">Entradas no ano</div><div class="val num verde">${inteiro(tot("entradas"))}</div><div class="sub num">${inteiro(tot("recebido"))} recebidos</div></div>
      <div class="vidro kpi"><div class="rot">Saídas no ano</div><div class="val num coral">${inteiro(tot("saidas"))}</div><div class="sub num">${inteiro(tot("pago"))} pagos</div></div>
      <div class="vidro kpi"><div class="rot">Sobra do ano</div><div class="val num ${tot("sobra") < 0 ? "coral" : "azul"}">${inteiro(tot("sobra"))}</div><div class="sub">entradas menos saídas</div></div>
      <div class="vidro kpi"><div class="rot">Saldo previsto em dezembro</div><div class="val num ${m[11].previsto < 0 ? "coral" : "azul"}">${inteiro(m[11].previsto)}</div><div class="sub">se tudo o que está lançado acontecer</div></div>
    </div>
    <div class="duas">
      <div class="vidro grafico"><h2>ENTRADAS E SAÍDAS</h2>
        <div class="barras" role="img" aria-label="Entradas e saídas por mês">${m.map(x => `<div class="par" title="${ABREV[+x.mes.slice(5) - 1]}: entradas ${inteiro(x.entradas)}, saídas ${inteiro(x.saidas)}"><i class="e" style="height:${Math.round(100 * x.entradas / maxB)}%"></i><i class="s" style="height:${Math.round(100 * x.saidas / maxB)}%"></i></div>`).join("")}</div>
        <div class="eixo">${ABREV.map(a => `<span>${a}</span>`).join("")}</div>
        <div class="legenda"><span><i style="background:var(--verde-cheio)"></i>Entradas</span><span><i style="background:var(--coral)"></i>Saídas</span></div></div>
      <div class="vidro grafico"><h2>SALDO PREVISTO NO FIM DE CADA MÊS</h2>
        <svg class="linha-saldo" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="Saldo previsto por mês">
          <line x1="0" x2="${W}" y1="${py(0).toFixed(1)}" y2="${py(0).toFixed(1)}" stroke="var(--fio)" stroke-width="1" vector-effect="non-scaling-stroke"/>
          <polyline points="${pontos}" fill="none" stroke="var(--azul)" stroke-width="2.5" stroke-linejoin="round" stroke-linecap="round" vector-effect="non-scaling-stroke"/></svg>
        <div class="eixo">${ABREV.map(a => `<span>${a}</span>`).join("")}</div>
        <div class="legenda"><span class="num">menor: ${inteiro(Math.min(...vals))}</span><span class="num">maior: ${inteiro(Math.max(...vals))}</span></div></div>
    </div>
    <div class="so-estreito">${m.map(x => `<a class="vidro mes-cartao${x.mes === estado.mes_atual ? " atual" : ""}" href="#/mes/${x.mes}">
        <div class="mc-topo"><strong>${MESES[+x.mes.slice(5) - 1]}</strong><span class="num ${x.sobra < 0 ? "coral" : "verde"}">${dinheiro(x.sobra)}</span></div>
        <div class="mc-linha"><span>Entradas</span><span class="num">${dinheiro(x.entradas)}</span></div>
        <div class="mc-linha"><span>Saídas</span><span class="num">${dinheiro(x.saidas)}</span></div>
        <div class="mc-linha"><span>Saldo previsto</span><span class="num ${x.previsto < 0 ? "coral" : ""}">${dinheiro(x.previsto)}</span></div></a>`).join("")}</div>
    <div class="vidro bloco sem-pad tabela-wrap so-largo"><table>
      <thead><tr><th>MÊS</th><th>ENTRADAS</th><th>SAÍDAS</th><th>SOBRA</th><th>A PAGAR</th><th>SALDO EM CONTA</th><th>SALDO PREVISTO</th></tr></thead>
      <tbody>${m.map(x => `<tr class="clicavel${x.mes === estado.mes_atual ? " atual" : ""}" data-ir="mes/${x.mes}" tabindex="0">
        <td>${MESES[+x.mes.slice(5) - 1]}</td><td class="num">${dinheiro(x.entradas)}</td><td class="num">${dinheiro(x.saidas)}</td>
        <td class="num ${x.sobra < 0 ? "coral" : ""}">${dinheiro(x.sobra)}</td><td class="num">${dinheiro(x.a_pagar)}</td>
        <td class="num">${x.mes <= estado.mes_atual ? dinheiro(x.em_conta) : ""}</td><td class="num ${x.previsto < 0 ? "coral" : ""}">${dinheiro(x.previsto)}</td></tr>`).join("")}
        <tr class="total"><td>Total</td><td class="num">${dinheiro(tot("entradas"))}</td><td class="num">${dinheiro(tot("saidas"))}</td><td class="num">${dinheiro(tot("sobra"))}</td><td class="num">${dinheiro(tot("a_pagar"))}</td><td></td><td></td></tr>
      </tbody></table></div>`;
}

// ------------------------------------------------------------------ aplicações
async function telaAplicacoes(arg) {
  const ano = /^\d{4}$/.test(arg || "") ? +arg : +estado.mes_atual.slice(0, 4);
  const d = await api(`/api/aplicacoes?ano=${ano}`);
  cabecalho("Aplicações", String(ano));
  const atual = d.meses.indexOf(estado.mes_atual);
  const ref = atual >= 0 ? atual : 11;
  tela.innerHTML = `<div class="barra">
      <button class="btn redondo" data-ir="aplicacoes/${ano - 1}" aria-label="Ano anterior">‹</button>
      <button class="btn redondo" data-ir="aplicacoes/${ano + 1}" aria-label="Próximo ano">›</button><span class="espaco"></span></div>
    <div class="resumo">
      <div class="vidro kpi"><div class="rot">Total aplicado em ${ABREV[ref]}/${String(ano).slice(2)}</div><div class="val num azul">${dinheiro(d.totais[ref])}</div><div class="sub">${d.aplicacoes.filter(a => a.saldos[ref]).length} aplicação(ões) com saldo</div></div>
      <div class="vidro kpi"><div class="rot">Variação no ano</div><div class="val num ${d.totais[ref] - d.totais[0] < 0 ? "coral" : "verde"}">${dinheiro(d.totais[ref] - d.totais[0])}</div><div class="sub">desde janeiro</div></div>
    </div>
    <div class="vidro bloco sem-pad tabela-wrap"><table>
      <thead><tr><th>APLICAÇÃO</th>${ABREV.map(a => `<th>${a.toUpperCase()}</th>`).join("")}</tr></thead>
      <tbody>${d.aplicacoes.map(a => `<tr><td>${esc(a.nome)}</td>${a.saldos.map((v, i) => `<td class="num editavel${a.informado[i] ? "" : " herdado"}" data-aplic="${esc(a.id)}" data-mes="${d.meses[i]}" tabindex="0" title="Clique para informar o saldo de ${ABREV[i]}">${v ? semCifra(v) : "–"}</td>`).join("")}</tr>`).join("")
        || `<tr><td colspan="13" class="nota">Nenhuma aplicação. Inclua a primeira abaixo.</td></tr>`}
        <tr class="total"><td>Total</td>${d.totais.map(v => `<td class="num">${v ? semCifra(v) : "–"}</td>`).join("")}</tr></tbody></table></div>
    <p class="nota" style="margin:-6px 4px 16px">Valores da tabela em R$. O saldo repete o do mês anterior até você informar outro. Valores em cinza são repetidos. Para encerrar uma aplicação, informe 0.</p>
    <form class="vidro bloco campos" data-form="aplic">
      <label class="campo cresce">Nova aplicação<input name="nome" maxlength="50" required placeholder="CDB 110% CDI" autocomplete="off"></label>
      <button class="btn principal">Incluir</button><div class="erro" role="alert" style="flex-basis:100%"></div></form>`;
}

// ------------------------------------------------------------------ a receber
async function telaReceber() {
  const d = await api("/api/receber");
  cabecalho("A receber", "O que outras pessoas devem");
  const devs = Object.entries(d.por_devedor);
  const linha = r => `<div class="linha lado-entrada${r.recebido ? " paga" : ""}" style="cursor:default">
      <button class="marca" aria-pressed="${!!r.recebido}" aria-label="Marcar ${esc(r.descricao)} como recebido" data-recebido="${esc(r.id)}"></button>
      <div><div class="desc">${esc(bonito(r.devedor))} · ${esc(r.descricao)}</div><div class="meta">${r.mes ? `${ABREV[+r.mes.slice(5) - 1]}/${r.mes.slice(0, 4)}` : "sem mês"}${r.recebido && r.data_recebimento ? ` · recebido em ${dataCurta(r.data_recebimento)}` : ""}</div></div>
      <span class="valor num">${dinheiro(r.valor)} <button class="x" style="color:var(--texto-3);padding:0 2px 0 8px" data-excluir-receber="${esc(r.id)}" aria-label="Excluir ${esc(r.descricao)}">×</button></span></div>`;
  const abertos = d.itens.filter(r => !r.recebido), recebidos = d.itens.filter(r => r.recebido);
  tela.innerHTML = `<div class="resumo">
      <div class="vidro kpi"><div class="rot">Total em aberto</div><div class="val num azul">${dinheiro(d.aberto)}</div><div class="sub">${abertos.length} item(ns)</div></div>
      ${devs.slice(0, 3).map(([n, v]) => `<div class="vidro kpi"><div class="rot">${esc(bonito(n))}</div><div class="val num">${dinheiro(v)}</div><div class="sub">em aberto</div></div>`).join("")}
    </div>
    <div class="colunas">
      <section><div class="cab-lista"><h2>EM ABERTO</h2><span class="num">${dinheiro(d.aberto)}</span></div>
        <div class="vidro lista">${abertos.map(linha).join("") || '<div class="vazio-lista">Ninguém deve nada. Inclua um item ao lado quando precisar.</div>'}</div></section>
      <section><div class="cab-lista"><h2>NOVO ITEM</h2></div>
        <form class="vidro bloco" data-form="receber" style="display:grid;gap:10px"><div class="campos">
          <label class="campo cresce">Quem deve<input name="devedor" maxlength="30" required list="devs" autocomplete="off"></label>
          <label class="campo cresce">Descrição<input name="descricao" maxlength="80" required autocomplete="off"></label></div>
          <div class="campos"><label class="campo">Mês<input name="mes" type="month" value="${estado.mes_atual}"></label>
          <label class="campo valor">Valor<input name="valor" inputmode="decimal" required autocomplete="off"></label>
          <button class="btn principal">Incluir</button></div><div class="erro" role="alert"></div>
          <datalist id="devs">${[...new Set(d.itens.map(r => r.devedor))].map(n => `<option value="${esc(n)}">`).join("")}</datalist></form>
        ${recebidos.length ? `<div class="cab-lista" style="margin-top:8px"><h2>JÁ RECEBIDO</h2></div><div class="vidro lista">${recebidos.map(linha).join("")}</div>` : ""}</section>
    </div>`;
}

// ------------------------------------------------------------------ cadastro
let cadastro = null;
async function telaCadastro() {
  cadastro = await api("/api/cadastro");
  cabecalho("Cadastro", "Contas fixas e cartões");
  const linhaFixa = f => `<div class="linha" data-fixa="${esc(f.id)}" role="button" tabindex="0" style="grid-template-columns:minmax(0,1fr) auto">
      <div><div class="desc">${esc(bonito(f.descricao))}</div><div class="meta">${esc(REGRA_NOME[f.regra])}${f.dia !== null && f.dia !== undefined ? ` · dia ${f.dia}` : ""}${f.inicio ? ` · desde ${f.inicio}` : ""}${f.fim ? ` · até ${f.fim}` : ""}${f.encerrada ? " · encerrada" : ""}</div></div>
      <span class="valor num">${f.valor == null ? "" : dinheiro(f.valor)}</span></div>${aberto === "cad:" + f.id ? formFixa(f) : ""}`;
  const grupo = (titulo, lado) => `<section><div class="cab-lista"><h2>${titulo}</h2></div><div class="vidro lista">
      ${cadastro.fixas.filter(f => f.lado === lado).map(linhaFixa).join("")}
      ${aberto === "cad:novo-" + lado ? formFixa({ lado, regra: "REPETE" }) : `<div class="novo"><button class="link" data-nova-fixa="${lado}">+ Nova conta fixa</button></div>`}</div></section>`;
  tela.innerHTML = `<div class="colunas">${grupo("ENTRADAS FIXAS", "E")}${grupo("SAÍDAS FIXAS", "S")}</div>
    <div class="cab-lista" style="margin-top:22px"><h2>CARTÕES</h2></div>
    <div class="vidro lista">${cadastro.cartoes.map(c => `<div class="linha" data-cartao="${esc(c.id)}" role="button" tabindex="0" style="grid-template-columns:minmax(0,1fr) auto">
        <div><div class="desc">${esc(c.nome)}${c.ativo === false ? " (inativo)" : ""}</div><div class="meta">fecha dia ${c.fechamento ?? "–"} · vence dia ${c.vencimento ?? "–"} · pasta ${esc(c.pasta || "–")}</div></div>
        <span class="valor num">${c.limite ? "limite " + inteiro(c.limite) : ""}</span></div>${aberto === "cartao:" + c.id ? formCartao(c) : ""}`).join("")}
      ${aberto === "cartao:novo" ? formCartao({ ativo: true }) : `<div class="novo"><button class="link" data-novo-cartao>+ Novo cartão</button></div>`}</div>
    <div class="cab-lista" style="margin-top:22px"><h2>DADOS</h2></div>
    <div class="vidro bloco"><p>Tudo o que você lança é gravado na hora no arquivo <strong>financeiro.json</strong>, na pasta <strong>Aplicativos › Financeiro Vida</strong> do seu OneDrive, com uma cópia por dia na subpasta <strong>backups</strong>.</p>
      <p class="nota" style="margin-top:8px">Importar faturas em PDF e exportar para Excel são feitos no computador, pelos atalhos da pasta 02-PROGRAMAÇÃO MENSAL. Depois de importar, use "Recarregar dados".</p>
      <div class="acoes" style="margin-top:12px"><button class="btn" id="recarregar">Recarregar dados</button><span class="espaco"></span><button class="btn perigo" id="sair">Sair deste aparelho</button></div></div>`;
  const foco = $("[data-foco]");
  if (foco) foco.focus();
}
const categoriasDoBanco = () => [...(Banco.db().categorias || [])].sort((a, b) => a.nome < b.nome ? -1 : a.nome > b.nome ? 1 : 0);
function formFixa(f) {
  const outras = cadastro.fixas.filter(x => x.id !== f.id);
  const opc = (v, sel, txt) => `<option value="${esc(v)}"${v === sel ? " selected" : ""}>${esc(txt)}</option>`;
  return `<form class="editor" data-form="fixa-cad" data-id="${esc(f.id || "")}" data-lado="${esc(f.lado)}">
    <div class="campos">
      <label class="campo cresce">Descrição<input name="descricao" value="${esc(f.descricao || "")}" maxlength="60" required></label>
      <label class="campo curto">Dia<input name="dia" type="number" min="0" max="31" value="${f.dia ?? ""}"></label>
      <label class="campo">Regra<select name="regra">${cadastro.regras.map(r => opc(r, f.regra, REGRA_NOME[r])).join("")}</select></label>
    </div><div class="campos">
      <label class="campo valor">Valor a partir de ${cadastro.mes.slice(5)}/${cadastro.mes.slice(0, 4)}<input name="valor" inputmode="decimal" placeholder="${f.valor == null ? "" : fmt.format(f.valor)}" autocomplete="off"></label>
      <label class="campo curto">% ou taxa<input name="param" inputmode="decimal" value="${f.param == null ? "" : String(+(f.param * 100).toFixed(6)).replace(".", ",")}"></label>
      <label class="campo">Conta de origem<select name="ref"><option value=""></option>${outras.map(x => opc(x.id, f.ref, x.descricao)).join("")}</select></label>
      <label class="campo">Cartão<select name="cartao"><option value=""></option>${cadastro.cartoes.map(c => opc(c.id, f.cartao, c.nome)).join("")}</select></label>
    </div><div class="campos">
      <label class="campo">Início<input name="inicio" type="month" value="${esc(f.inicio || "")}"></label>
      <label class="campo">Fim<input name="fim" type="month" value="${esc(f.fim || "")}"></label>
      <label class="campo curto">1ª parcela nº<input name="parcela_inicial" type="number" min="1" value="${f.parcela_inicial ?? ""}"></label>
      ${f.lado === "S" ? `<label class="campo">Categoria<select name="categoria" data-antes="${esc(f.categoria || "")}">${opcoesCategoria(categoriasDoBanco(), f.categoria, "Automática")}</select></label>` : ""}
    </div><p class="nota">Deixe o valor vazio para não mudar. "% ou taxa" vale para reajuste (0,9) e percentual (4,5). Use # na descrição para numerar parcelas.</p>
    <div class="erro" role="alert"></div>
    <div class="acoes"><button class="btn principal">Salvar</button><button type="button" class="btn" data-fechar>Cancelar</button>
      ${f.id && !f.fim ? `<span class="espaco"></span><button type="button" class="btn perigo" data-encerrar="${esc(f.id)}">Encerrar a partir do mês que vem</button>` : ""}</div></form>`;
}
function apagarCartaoHtml(c) {
  const mes = cadastro.mes, quando = `${nomeMes(mes).toLowerCase()} de ${mes.slice(0, 4)}`;
  if (apagando.passo === 2) {
    return `<div class="editor confirma" role="alertdialog" aria-labelledby="t-apagar">
      <h3 id="t-apagar">Confirma apagar o cartão ${esc(c.nome)}?</h3>
      <p>Pela página não dá para desfazer. Para voltar atrás, só com a cópia diária do arquivo de dados, no computador.</p>
      <div class="acoes"><button type="button" class="btn" data-apagar-cancelar data-foco>Cancelar</button><span class="espaco"></span>
        <button type="button" class="btn perigo-cheio" data-apagar-definitivo="${esc(c.id)}">Apagar definitivamente</button></div></div>`;
  }
  const p = Banco.livro().previaApagarCartao(c.id, mes);
  const total = p.faturas.reduce((s, f) => s + (f.total || 0), 0);
  const MOSTRA = 4, resto = p.faturas.slice(MOSTRA);
  const lista = p.faturas.slice(0, MOSTRA).map(f => `<li><span>${ABREV[+f.mes.slice(5) - 1]}/${f.mes.slice(0, 4)} · ${SITUACAO[f.situacao]}</span><span class="num">${dinheiro(f.total)}</span></li>`).join("")
    + (resto.length ? `<li><span>mais ${resto.length} ${resto.length === 1 ? "mês" : "meses"}, até ${ABREV[+resto[resto.length - 1].mes.slice(5) - 1]}/${resto[resto.length - 1].mes.slice(0, 4)}</span><span class="num">${dinheiro(resto.reduce((s, f) => s + (f.total || 0), 0))}</span></li>` : "");
  return `<div class="editor confirma" role="alertdialog" aria-labelledby="t-apagar">
    <h3 id="t-apagar">Apagar o cartão ${esc(c.nome)}</h3>
    <p><strong>O que sai,</strong> de ${quando} em diante: ${p.faturas.length ? `${p.faturas.length} fatura(s) e ${p.itens} item(ns), somando ${dinheiro(total)}.` : "nenhuma fatura ou parcela lançada."}</p>
    ${lista ? `<ul class="sai">${lista}</ul>` : ""}
    <p><strong>O que fica:</strong> as faturas e os saldos dos meses anteriores a ${quando}.</p>
    <div class="acoes"><button type="button" class="btn" data-apagar-cancelar data-foco>Cancelar</button><span class="espaco"></span>
      <button type="button" class="btn perigo" data-apagar-continuar>Continuar</button></div></div>`;
}
function formCartao(c) {
  if (apagando && apagando.id === c.id) return apagarCartaoHtml(c);
  return `<form class="editor" data-form="cartao-cad" data-id="${esc(c.id || "")}">
    <div class="campos">
      <label class="campo cresce">Nome<input name="nome" value="${esc(c.nome || "")}" maxlength="40" required></label>
      <label class="campo curto">Fecha dia<input name="fechamento" type="number" min="1" max="31" value="${c.fechamento ?? ""}"></label>
      <label class="campo curto">Vence dia<input name="vencimento" type="number" min="1" max="31" value="${c.vencimento ?? ""}"></label>
      <label class="campo valor">Limite<input name="limite" inputmode="decimal" value="${c.limite ? fmt.format(c.limite) : ""}"></label>
    </div><div class="campos">
      <label class="campo cresce">Pasta das faturas (dentro de 03-FATURA CARTÕES)<input name="pasta" value="${esc(c.pasta || "")}" maxlength="60"></label>
      <label class="campo">Situação<select name="ativo"><option value="1"${c.ativo !== false ? " selected" : ""}>Ativo</option><option value=""${c.ativo === false ? " selected" : ""}>Inativo</option></select></label>
    </div><div class="erro" role="alert"></div>
    <div class="acoes"><button class="btn principal">Salvar</button><button type="button" class="btn" data-fechar>Cancelar</button>
      ${c.id ? `<span class="espaco"></span><button type="button" class="btn perigo" data-apagar-cartao="${esc(c.id)}">Apagar cartão</button>` : ""}</div></form>`;
}

// ------------------------------------------------------------------ eventos
function erroForm(form, msg) { const e = $(".erro", form); if (e) e.textContent = msg; return false; }
function valorDoForm(form, nome = "valor", obrigatorio = false) {
  const v = lerValor(form.elements[nome].value);
  if (Number.isNaN(v)) { erroForm(form, "Valor inválido. Use o formato 1.234,56."); return undefined; }
  if (v === null && obrigatorio) { erroForm(form, "Informe o valor."); return undefined; }
  return v;
}

document.addEventListener("click", async e => {
  const t = e.target;
  const alvo = sel => t.closest(sel);
  let el;
  if ((el = alvo("[data-pago]"))) {
    e.stopPropagation();
    const [tipo, id] = el.dataset.pago.split(":");
    const novo = el.getAttribute("aria-pressed") !== "true";
    el.setAttribute("aria-pressed", novo);
    if (await tentar(() => op("pago", { tipo, id, mes: tela.dataset.mes, pago: novo })) === undefined) el.setAttribute("aria-pressed", !novo);
    return redesenhar();
  }
  if ((el = alvo("[data-recebido]"))) {
    const novo = el.getAttribute("aria-pressed") !== "true";
    el.setAttribute("aria-pressed", novo);
    await tentar(() => op("receber_marcar", { id: el.dataset.recebido, recebido: novo }));
    return redesenhar();
  }
  if ((el = alvo("[data-ir]"))) { const [tl, arg] = el.dataset.ir.split("/"); return ir(tl, arg); }
  if (alvo("[data-fechar-cat]")) { catAberta = null; return redesenhar(); }
  if ((el = alvo("[data-cat]")) && !alvo(".editor")) { catAberta = catAberta === el.dataset.cat ? null : el.dataset.cat; return redesenhar(); }
  if (alvo("[data-fechar]")) { aberto = null; apagando = null; return redesenhar(); }
  if ((el = alvo("[data-apagar-cartao]"))) { apagando = { id: el.dataset.apagarCartao, passo: 1 }; return redesenhar(); }
  if (alvo("[data-apagar-cancelar]")) { apagando = null; return redesenhar(); }
  if (alvo("[data-apagar-continuar]")) { if (apagando) apagando.passo = 2; return redesenhar(); }
  if ((el = alvo("[data-apagar-definitivo]"))) {
    if (!apagando || apagando.passo !== 2 || apagando.id !== el.dataset.apagarDefinitivo) return;   // só vale depois dos dois avisos
    const id = apagando.id;
    apagando = null;
    if (await tentar(() => op("cartao_apagar", { id, mes: cadastro.mes }), "Cartão apagado. O histórico foi mantido.") !== undefined) aberto = null;
    return redesenhar();
  }
  if ((el = alvo("[data-excluir-avulso]"))) { if (confirm("Excluir este lançamento?")) { await tentar(() => op("avulso_excluir", { id: el.dataset.excluirAvulso }), "Lançamento excluído."); aberto = null; redesenhar(); } return; }
  if ((el = alvo("[data-ausente]"))) { await tentar(() => op("ausente", { fixa: el.dataset.ausente, mes: tela.dataset.mes, ausente: true }), "Conta retirada deste mês."); aberto = null; return redesenhar(); }
  if ((el = alvo("[data-desfazer]"))) { await tentar(() => op("valor", { fixa: el.dataset.desfazer, mes: tela.dataset.mes, valor: null, escopo: "mes" }), "Voltou ao valor automático."); aberto = null; return redesenhar(); }
  if ((el = alvo("[data-compra]"))) { const alvoForm = $(`[data-form-compra="${CSS.escape(el.dataset.compra)}"]`); alvoForm.innerHTML = alvoForm.innerHTML ? "" : formCompra(el.dataset.compra, tela.dataset.mes); const c = $("input", alvoForm); if (c) c.focus(); return; }
  if ((el = alvo("[data-fechar-compra]"))) { el.closest("[data-form-compra]").innerHTML = ""; return; }
  if ((el = alvo("[data-excluir-compra]"))) { if (confirm("Excluir esta compra e todas as parcelas dela?")) { await tentar(() => op("compra_excluir", { compra: el.dataset.excluirCompra }), "Compra excluída."); redesenhar(); } return; }
  if ((el = alvo("[data-excluir-receber]"))) { if (confirm("Excluir este item?")) { await tentar(() => op("receber_excluir", { id: el.dataset.excluirReceber })); redesenhar(); } return; }
  if (alvo("#sair")) { if (confirm("Sair? O acesso é apagado deste aparelho. Os dados continuam no OneDrive.")) { Banco.sair(); location.hash = ""; location.reload(); } return; }
  if (alvo("#recarregar")) { const mudou = await tentar(() => Banco.atualizarSeMudou()); if (mudou !== undefined) { avisar(mudou ? "Dados atualizados." : "Já está atualizado."); redesenhar(); } return; }
  if (alvo("#entrar")) { return tentar(() => OneDrive.entrar()); }
  if ((el = alvo("[data-nova-fixa]"))) { aberto = "cad:novo-" + el.dataset.novaFixa; return redesenhar(); }
  if (alvo("[data-novo-cartao]")) { aberto = "cartao:novo"; return redesenhar(); }
  if ((el = alvo("[data-encerrar]"))) {
    const f = cadastro.fixas.find(x => x.id === el.dataset.encerrar);
    if (confirm(`Encerrar "${f.descricao}"? Ela deixa de aparecer a partir do mês que vem. O histórico fica.`)) {
      await tentar(() => op("fixa_salvar", { dados: { ...f, valor: null, fim: cadastro.mes } }), "Conta encerrada."); aberto = null; redesenhar();
    }
    return;
  }
  if ((el = alvo("td.editavel")) && !$("input", el)) return editarCelula(el);
  if ((el = alvo("[data-fixa]")) && !alvo(".editor")) { aberto = aberto === "cad:" + el.dataset.fixa ? null : "cad:" + el.dataset.fixa; return redesenhar(); }
  if ((el = alvo("[data-cartao]")) && !alvo(".editor")) { apagando = null; aberto = aberto === "cartao:" + el.dataset.cartao ? null : "cartao:" + el.dataset.cartao; return redesenhar(); }
  if ((el = alvo("[data-linha]")) && !alvo(".editor")) { aberto = aberto === el.dataset.linha ? null : el.dataset.linha; return redesenhar(); }
});

document.addEventListener("change", async e => {
  const t = e.target;
  if (t.id === "lembrar-cat") { lembrarCat = t.checked; return; }
  if (t.matches("select[data-classificar]")) {
    const categoria = t.value || null;
    await tentar(() => op("categoria_definir", { tipo: t.dataset.classificar, id: t.dataset.id, categoria, lembrar: lembrarCat && !!categoria }),
      categoria ? (lembrarCat ? "Classificado. As próximas iguais entram na mesma categoria." : "Classificado.") : "Voltou à classificação automática.");
    return redesenhar();
  }
});

document.addEventListener("keydown", e => {
  if ((e.key === "Enter" || e.key === " ") && e.target.matches("[data-linha],[data-fixa],[data-cartao],[data-cat].linha,tr.clicavel,td.editavel")) { e.preventDefault(); e.target.click(); }
  if (e.key === "Escape" && aberto) { if (apagando) apagando = null; else aberto = null; redesenhar(); }
  else if (e.key === "Escape" && catAberta && !e.target.matches("select")) { catAberta = null; redesenhar(); }
  if (!e.target.matches("input,select,textarea") && !e.ctrlKey && !e.altKey && !e.metaKey) {
    const r = rota();
    if ((r.tela === "mes" || r.tela === "cartoes" || r.tela === "gastos") && (e.key === "ArrowLeft" || e.key === "ArrowRight")) ir(r.tela, somaMes(tela.dataset.mes, e.key === "ArrowLeft" ? -1 : 1));
  }
});

document.addEventListener("submit", async e => {
  const form = e.target;
  const tipo = form.dataset.form;
  if (!tipo) return;
  e.preventDefault();
  const mes = tela.dataset.mes;
  const F = form.elements;
  const enviar = async (fn, msg) => { const r = await tentar(fn, msg); if (r === undefined) return false; aberto = null; redesenhar(); return true; };
  if (tipo === "fixa") {
    const v = valorDoForm(form);
    if (v === undefined) return;
    const regra = form.dataset.regra;
    const escopo = F.escopo ? F.escopo.value : "mes";
    if (v === null && (regra === "REPETE" || regra === "REAJUSTE") && escopo === "adiante") return erroForm(form, "Informe o valor.");
    try {
      await op("valor", { fixa: form.dataset.id, mes, valor: v, escopo });
      if (F.data && F.data.value !== form.dataset.data) await op("data", { fixa: form.dataset.id, mes, data: F.data.value || null });
    } catch (err) { return erroForm(form, err.message); }
    avisar("Valor gravado."); aberto = null; return redesenhar();
  }
  if (tipo === "avulso") {
    const v = valorDoForm(form);
    if (v === undefined) return;
    return enviar(async () => {
      await op("avulso_editar", { id: form.dataset.id, descricao: F.descricao.value, valor: v, data: F.data.value || null });
      if (F.categoria && F.categoria.value !== F.categoria.dataset.antes) await op("categoria_definir", { tipo: "avulso", id: form.dataset.id, categoria: F.categoria.value || null });
      return true;
    }, "Lançamento gravado.");
  }
  if (tipo === "novo") {
    const v = valorDoForm(form, "valor", true);
    if (v === undefined) return;
    await enviar(async () => {
      const id = await op("avulso_novo", { mes, lado: form.dataset.lado, descricao: F.descricao.value, data: F.data.value || null, valor: v });
      if (F.categoria && F.categoria.value) await op("categoria_definir", { tipo: "avulso", id, categoria: F.categoria.value });
      return id;
    }, "Lançamento incluído.");
    return;
  }
  if (tipo === "compra") {
    const v = valorDoForm(form, "valor", true);
    if (v === undefined) return;
    return enviar(() => op("compra_nova", { cartao: form.dataset.cartao, mes, descricao: F.descricao.value, valor_parcela: v, parcelas: +F.parcelas.value || 1, data: F.data.value || null }), "Compra lançada.");
  }
  if (tipo === "categoria") {
    const meta = valorDoForm(form, "meta");
    if (meta === undefined) return;
    try { await op("categoria_salvar", { dados: { id: form.dataset.id || undefined, nome: F.nome.value, meta } }); }
    catch (err) { return erroForm(form, err.message); }
    avisar(form.dataset.id ? "Categoria gravada." : "Categoria incluída."); return redesenhar();
  }
  if (tipo === "aplic") return enviar(() => op("aplic_nova", { nome: F.nome.value }), "Aplicação incluída. Clique num mês para informar o saldo.");
  if (tipo === "receber") {
    const v = valorDoForm(form, "valor", true);
    if (v === undefined) return;
    return enviar(() => op("receber_novo", { devedor: F.devedor.value, descricao: F.descricao.value, valor: v, mes: F.mes.value || null }), "Item incluído.");
  }
  if (tipo === "fixa-cad") {
    const v = valorDoForm(form), p = lerValor(F.param.value);
    if (v === undefined) return;
    if (Number.isNaN(p)) return erroForm(form, "Percentual inválido.");
    const dados = { id: form.dataset.id || undefined, lado: form.dataset.lado, descricao: F.descricao.value, dia: F.dia.value === "" ? null : +F.dia.value,
                    regra: F.regra.value, valor: v, param: p === null ? null : p / 100, ref: F.ref.value || null, cartao: F.cartao.value || null,
                    inicio: F.inicio.value || null, fim: F.fim.value || null, parcela_inicial: F.parcela_inicial.value || null };
    if (dados.regra === "CARTAO" && !dados.cartao) return erroForm(form, "Escolha o cartão.");
    if ((dados.regra === "PERCENTUAL" || dados.regra === "IGUAL") && !dados.ref) return erroForm(form, "Escolha a conta de origem.");
    return enviar(async () => {
      const id = await op("fixa_salvar", { dados, mes_valor: v === null ? null : (dados.inicio && dados.inicio > cadastro.mes ? dados.inicio : cadastro.mes) });
      if (F.categoria && F.categoria.value !== F.categoria.dataset.antes) await op("categoria_definir", { tipo: "fixa", id, categoria: F.categoria.value || null });
      return id;
    }, "Conta gravada.");
  }
  if (tipo === "cartao-cad") {
    const lim = valorDoForm(form, "limite");
    if (lim === undefined) return;
    return enviar(() => op("cartao_salvar", { dados: { id: form.dataset.id || undefined, nome: F.nome.value, fechamento: F.fechamento.value || null,
      vencimento: F.vencimento.value || null, limite: lim, pasta: F.pasta.value, ativo: !!F.ativo.value } }), "Cartão gravado.");
  }
});

function editarCelula(td) {
  const antes = td.textContent;
  td.innerHTML = `<input class="celula" inputmode="decimal" aria-label="Saldo" value="${antes === "–" ? "" : antes}">`;
  const inp = $("input", td);
  inp.focus(); inp.select();
  let feito = false;
  const fim = async salvar => {
    if (feito) return; feito = true;
    const v = lerValor(inp.value);
    if (!salvar || Number.isNaN(v) || inp.value === (antes === "–" ? "" : antes)) { td.textContent = antes; if (salvar && Number.isNaN(v)) avisar("Valor inválido.", true); return; }
    await tentar(() => op("aplic_saldo", { aplicacao: td.dataset.aplic, mes: td.dataset.mes, valor: v }), "Saldo gravado.");
    redesenhar();
  };
  inp.addEventListener("keydown", e => { if (e.key === "Enter") fim(true); if (e.key === "Escape") { e.stopPropagation(); fim(false); } });
  inp.addEventListener("blur", () => fim(true));
}

// ------------------------------------------------------------------ entrada, situação e início
let erroInicial = null;
function telaEntrada() {
  $("#nav").hidden = true;
  cabecalho("Financeiro", "");
  document.title = "Financeiro";
  const semArquivo = erroInicial && erroInicial.tipo === "vazio";
  const conectado = !Banco.emTeste() && OneDrive.conectado();
  tela.innerHTML = `<div class="vidro bloco entrada">
      <h2>${conectado ? "NÃO FOI POSSÍVEL ABRIR OS DADOS" : "ENTRAR"}</h2>
      ${erroInicial ? `<p class="erro" role="alert">${esc(erroInicial.message)}</p>` : ""}
      ${semArquivo ? '<p class="nota">No computador, copie o arquivo de dados para a pasta Aplicativos › Financeiro Vida do OneDrive e recarregue esta página.</p>' : ""}
      ${conectado ? "" : "<p>Os seus dados ficam no seu OneDrive. Entre com a sua conta Microsoft para abrir.</p>"}
      <div class="acoes" style="margin-top:14px">${conectado ? '<button class="btn principal" data-recarregar-pagina>Tentar de novo</button><button class="btn" id="sair">Sair</button>' : '<button class="btn principal" id="entrar">Entrar com a Microsoft</button>'}</div>
    </div>`;
}
document.addEventListener("click", e => { if (e.target.closest("[data-recarregar-pagina]")) location.reload(); });

let ultimoTipo = "";
Banco.aoAvisar((texto, erro) => avisar(texto, erro));
Banco.aoMudar(s => {
  // gravação em segundo plano que falhou ou trouxe dados de outro aparelho: a tela volta ao que está de fato gravado
  if (s.tipo === "erro" && ultimoTipo !== "erro") { avisar("Não foi possível gravar. O que ainda não tinha sido gravado foi desfeito.", true); aberto = null; redesenhar(); }
  else if (s.tipo === "atualizado" && ultimoTipo === "gravando") redesenhar();
  ultimoTipo = s.tipo;
  const el = $("#situacao");
  el.textContent = s.texto;
  el.dataset.tipo = s.tipo;
  el.hidden = !s.texto;
  clearTimeout(el._t);
  if (s.tipo === "gravado" || s.tipo === "atualizado") el._t = setTimeout(() => { el.hidden = true; }, 2500);
});

// fechar a página com gravação em curso: o navegador pergunta antes de sair
window.addEventListener("beforeunload", e => { if (Banco.pronto() && Banco.pendente()) { e.preventDefault(); e.returnValue = ""; } });

// ao voltar para a página depois de um tempo, confere se o arquivo mudou em outro aparelho
document.addEventListener("visibilitychange", async () => {
  if (document.visibilityState !== "visible" || !Banco.pronto() || aberto || Banco.idadeDaLeitura() < 30000) return;
  try { if (await Banco.atualizarSeMudou()) redesenhar(); } catch { /* sem conexão: segue com o que está na tela */ }
});

(async () => {
  try { await Banco.iniciar(); } catch (e) { erroInicial = e; }
  desenhar();
})();
