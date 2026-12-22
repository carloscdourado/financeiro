/* Regras do Financeiro Vida no navegador. É a mesma lógica de app/regras.py, conferida caso a caso contra ele
   (app/testes_js). Ao mudar uma regra, mude nos dois lugares e rode a conferência.

   Meses são textos "AAAA-MM". Valores são positivos; o lado ("E" entrada, "S" saída) dá o sinal.
   Regras de conta fixa: REPETE, REAJUSTE, PERCENTUAL, IGUAL, CARTAO, DIGITADO (ver regras.py). */
"use strict";

const Regras = (() => {
  const REGRAS = ["REPETE", "REAJUSTE", "PERCENTUAL", "IGUAL", "CARTAO", "DIGITADO"];
  const EDITAVEIS = ["REPETE", "REAJUSTE", "DIGITADO"];

  const SEM_CATEGORIA = "sem", CARTAO_SEM_DETALHE = "cartao";   // categorias calculadas, que não ficam gravadas
  const NOMES_FIXOS = { sem: "A classificar", cartao: "Cartão sem detalhe" };

  class ErroValor extends Error {}                       // entrada inválida: nada é alterado

  // ---------------------------------------------------------------- números e meses
  /* Arredonda para centavos como o Python: empate exato (x,xx5 representável) vai para o par. */
  function r2(x) {
    const s = Math.abs(x).toFixed(20), p = s.indexOf(".");
    let v = Number(x.toFixed(2));
    if (s.slice(p + 3) === "5" + "0".repeat(17)) {
      const baixo = Math.floor(Math.abs(x) * 100 + 1e-9);
      v = (baixo % 2 === 0 ? baixo : baixo + 1) / 100 * Math.sign(x);
    }
    return v === 0 ? 0 : v;
  }
  const soma = xs => { let t = 0; for (const x of xs) t += x; return t; };
  const idx = mes => Number(mes.slice(0, 4)) * 12 + Number(mes.slice(5, 7)) - 1;
  const deIdx = i => `${String(Math.floor(i / 12)).padStart(4, "0")}-${String(i % 12 + 1).padStart(2, "0")}`;
  const somaMes = (mes, n) => deIdx(idx(mes) + n);
  const mesDe = iso => iso.slice(0, 7);
  const diasNoMes = (a, m) => new Date(Date.UTC(a, m, 0)).getUTCDate();
  const iso = (a, m, d) => `${String(a).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
  const hojeIso = () => { const d = new Date(); return iso(d.getFullYear(), d.getMonth() + 1, d.getDate()); };
  const vazio = v => v === null || v === undefined || v === "";
  /* Maiúsculas, sem acento e com espaços simples: é assim que as regras de categoria comparam descrições. */
  function normalizar(txt) {
    const t = [...String(txt || "").normalize("NFKD")].filter(ch => ch.codePointAt(0) < 128).join("");
    return t.toUpperCase().replace(/\s+/g, " ").trim();
  }

  /* Nome do PDF com ' PG' antes da extensão (pago) ou sem ele (não pago). Não duplica nem mexe no resto do nome. */
  const RE_PG = /(^|[^A-Za-z0-9])PG(?![A-Za-z0-9])/i;
  function nomeComPg(nome, pago) {
    nome = String(nome);
    const ponto = nome.lastIndexOf(".");
    const base = ponto > 0 ? nome.slice(0, ponto) : nome, ext = ponto > 0 ? nome.slice(ponto) : "";
    const tem = RE_PG.test(base);
    if (pago) return tem ? nome : `${base.trimEnd()} PG${ext}`;
    if (!tem) return nome;
    const limpo = base.replace(new RegExp(RE_PG.source, "gi"), (_, antes) => " _-".includes(antes) ? "" : antes).trim().replace(/[ _-]+$/, "");
    return (limpo || base) + ext;
  }

  function novoDb() {
    return { versao: 1, seq: 0, config: { saldo_inicial: 0, inicio: "2026-01" },
             fixas: [], valores: {}, pontuais: {}, pagos: {}, datas: {}, ausentes: {},
             avulsos: [], cartoes: [], itens: [], faturas_digitadas: {},
             aplicacoes: [], saldos_aplic: {}, a_receber: [] };
  }
  function novoId(db, prefixo) { db.seq = Math.trunc(Number(db.seq || 0)) + 1; return `${prefixo}${db.seq}`; }

  function num(v, nome = "valor") {
    if (vazio(v)) return null;
    const n = typeof v === "number" ? v : (typeof v === "string" && /^\s*[-+]?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?\s*$/.test(v) ? Number(v) : NaN);
    if (!Number.isFinite(n) || Math.abs(n) > 1e9) throw new ErroValor(`${nome} inválido`);
    return r2(n);
  }
  function taxa(v) {
    if (vazio(v)) return null;
    const n = typeof v === "number" ? v : Number(v);
    if (!Number.isFinite(n) || Math.abs(n) > 1000) throw new ErroValor("parâmetro inválido");
    return n;
  }
  function inteiro(v, nome) {
    const n = typeof v === "number" ? v : (typeof v === "string" && /^\s*[-+]?\d+\s*$/.test(v) ? Number(v) : NaN);
    if (!Number.isFinite(n)) throw new ErroValor(`${nome} inválido`);
    return Math.trunc(n);
  }
  function mesOk(mes) {
    if (!(typeof mes === "string" && /^\d{4}-\d{2}$/.test(mes) && Number(mes.slice(5)) >= 1 && Number(mes.slice(5)) <= 12)) throw new ErroValor("mês inválido");
    return mes;
  }
  function dataOk(d) {
    if (vazio(d)) return null;
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(d));
    if (!m || +m[2] < 1 || +m[2] > 12 || +m[3] < 1 || +m[3] > diasNoMes(+m[1], +m[2]) || +m[1] < 1) throw new ErroValor("data inválida");
    return m[0];
  }
  const cmp = (a, b) => { for (let i = 0; i < a.length; i++) { if (a[i] < b[i]) return -1; if (a[i] > b[i]) return 1; } return 0; };

  // ---------------------------------------------------------------- leitura
  class Livro {
    /* Visão calculada dos dados. Crie um por consulta: guarda índices e somas já feitas. */
    constructor(db, hoje) {
      this.db = db;
      this.hoje = hoje || hojeIso();
      this.fixas = {};
      for (const f of db.fixas) this.fixas[f.id] = f;
      this._itens = new Map();
      for (const it of db.itens) {
        const k = `${it.cartao}|${it.mes}`;
        if (!this._itens.has(k)) this._itens.set(k, { cartao: it.cartao, mes: it.mes, itens: [] });
        this._itens.get(k).itens.push(it);
      }
      this._resumos = {};
      this._cats = new Map((db.categorias || []).map(c => [c.id, c]));
      this._catDaDescricao = new Map();
      this._totaisCat = new Map();
    }

    ativa(f, mes) {
      if (f.inicio && mes < f.inicio) return false;
      if (f.fim && mes > f.fim) return false;
      return !(this.db.ausentes[f.id] || []).includes(mes);
    }
    descricao(f, mes) {
      let d = f.descricao;
      if (d.includes("#") && f.parcela_inicial && f.inicio) d = d.split("#").join(String(Math.trunc(f.parcela_inicial) + idx(mes) - idx(f.inicio)));
      return d;
    }
    data(f, mes) {
      const d = (this.db.datas[f.id] || {})[mes];
      if (d) return d;
      if (vazio(f.dia)) return null;
      let a = Number(mes.slice(0, 4)), m = Number(mes.slice(5, 7));
      const dia = Math.trunc(Number(f.dia));
      if (dia <= 0) {                                   // dia 0 = último dia do mês anterior
        if (m > 1) m -= 1; else { a -= 1; m = 12; }
        return iso(a, m, diasNoMes(a, m));
      }
      return iso(a, m, Math.min(dia, diasNoMes(a, m)));
    }
    valor(f, mes, pilha = []) {
      const pont = this.db.pontuais[f.id] || {};
      if (mes in pont) return pont[mes];
      const regra = f.regra;
      if (regra === "CARTAO") return this.fatura(f.cartao, mes).total;
      if (regra === "PERCENTUAL" || regra === "IGUAL") {
        const ref = this.fixas[f.ref];
        if (!ref || pilha.includes(f.id)) return null;
        const base = this.ativa(ref, mes) ? this.valor(ref, mes, [...pilha, f.id]) : null;
        if (base === null || base === undefined) return null;
        return regra === "PERCENTUAL" ? r2(base * Number(f.param || 0)) : base;
      }
      if (regra === "DIGITADO") return null;
      const inf = this.db.valores[f.id] || {};
      let m0 = null;
      for (const m of Object.keys(inf)) if (m <= mes && (m0 === null || m > m0)) m0 = m;
      if (m0 === null) return null;
      if (regra === "REAJUSTE") {
        let v = inf[m0];
        const fator = 1 + Number(f.param || 0);
        for (let i = idx(mes) - idx(m0); i > 0; i--) v *= fator;
        return r2(v);
      }
      return inf[m0];
    }

    fatura(cartao, mes) {
      const g = this._itens.get(`${cartao}|${mes}`);
      if (g && g.itens.length) {
        const status = new Set(g.itens.map(i => i.status));
        const sit = status.has("confirmado") ? "importada" : (status.has("manual") ? "lançada" : "prevista");
        return { total: r2(soma(g.itens.map(i => i.valor))), situacao: sit, itens: g.itens.length };
      }
      const dig = (this.db.faturas_digitadas[cartao] || {})[mes];
      const tem = dig !== undefined && dig !== null;
      return { total: tem ? dig : null, situacao: tem ? "digitada" : "vazia", itens: 0 };
    }

    vencimentoDe(c, mes) {
      const a = Number(mes.slice(0, 4)), m = Number(mes.slice(5, 7)), ultimo = diasNoMes(a, m);
      return iso(a, m, Math.min(c.vencimento ? Math.trunc(c.vencimento) : ultimo, ultimo));
    }
    /* Dia em que fecha a fatura que vence em `mes`. Sem dia de fechamento no cadastro: 7 dias antes do vencimento. */
    fechamentoDaFatura(c, mes) {
      const venc = this.vencimentoDe(c, mes);
      let a = Number(venc.slice(0, 4)), m = Number(venc.slice(5, 7));
      const diaVenc = Number(venc.slice(8));
      if (!c.fechamento) {
        const t = new Date(Date.UTC(a, m - 1, diaVenc - 7));
        return iso(t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate());
      }
      const dia = Math.trunc(c.fechamento);
      if (dia >= diaVenc) { if (m > 1) m -= 1; else { a -= 1; m = 12; } }   // fecha no mês anterior ao do vencimento
      return iso(a, m, Math.min(dia, diasNoMes(a, m)));
    }
    /* Cartões ativos cuja fatura de `mes` já fechou e ainda não foi importada.
       Total digitado conta como pendência; zero digitado quer dizer que não houve fatura no mês. */
    faturasPendentes(mes) {
      const cfg = this.db.config, desde = cfg.faturas_desde || cfg.inicio;
      if (desde && mes < desde) return [];
      const out = [];
      for (const c of this.db.cartoes) {
        if (!(c.ativo === undefined ? true : !!c.ativo)) continue;
        const fat = this.fatura(c.id, mes);
        if (fat.situacao === "importada" || (fat.situacao === "digitada" && !fat.total)) continue;
        const fechou = this.fechamentoDaFatura(c, mes);
        if (this.hoje < fechou) continue;
        out.push({ cartao: c.id, nome: c.nome, vencimento: this.vencimentoDe(c, mes), fechou_em: fechou, situacao: fat.situacao });
      }
      return out.sort((x, y) => cmp([x.vencimento, x.nome], [y.vencimento, y.nome]));
    }
    _alvoPago(alvo) {
      if (alvo.tipo === "fixa") return !!(this.db.pagos[alvo.id] || {})[alvo.mes];
      return this.db.avulsos.some(a => a.id === alvo.id && a.pago);
    }
    /* PDFs ligados à linha cujo nome não combina com o pago/não pago: [{chave, caminho, nome, novo}].
       Um PDF com várias parcelas só ganha o PG quando todas estão pagas. Contracheque não é renomeado. */
    docsDaLinha(tipo, id, mes) {
      const out = [];
      for (const [chave, d] of Object.entries(this.db.docs || {})) {
        const alvos = d.alvos || [];
        if (!d.caminho || d.tipo === "contracheque") continue;
        if (!alvos.some(a => a.tipo === tipo && a.id === id && (tipo !== "fixa" || a.mes === mes))) continue;
        const nome = d.caminho.split("/").pop();
        const novo = nomeComPg(nome, alvos.every(a => this._alvoPago(a)));
        if (novo !== nome) out.push({ chave, caminho: d.caminho, nome, novo });
      }
      return out;
    }
    /* O que sai ao apagar o cartão do mês `mes` em diante: faturas (com total) e número de itens. */
    previaApagarCartao(id, mes) {
      const c = this.db.cartoes.find(x => x.id === id);
      if (!c || c.apagado) throw new ErroValor("cartão não encontrado");
      mesOk(mes);
      const meses = new Set();
      let itens = 0;
      for (const g of this._itens.values()) if (g.cartao === id && g.mes >= mes) { meses.add(g.mes); itens += g.itens.length; }
      for (const m of Object.keys(this.db.faturas_digitadas[id] || {})) if (m >= mes) meses.add(m);
      const faturas = [...meses].sort().map(m => { const f = this.fatura(id, m); return { mes: m, total: f.total, situacao: f.situacao }; });
      return { nome: c.nome, faturas, itens };
    }

    linhas(mes) {
      const out = { E: [], S: [] };
      const hoje = this.hoje;
      const fixas = [...this.db.fixas].sort((a, b) => (a.ordem || 0) - (b.ordem || 0));
      for (const f of fixas) {
        if (!this.ativa(f, mes)) continue;
        const v = this.valor(f, mes), d = this.data(f, mes);
        const marca = (this.db.pagos[f.id] || {})[mes];   // true (sem data) ou o dia em que foi marcada
        const pago = !!marca;
        const fat = f.regra === "CARTAO" ? this.fatura(f.cartao, mes) : null;
        out[f.lado].push({
          tipo: "fixa", id: f.id, lado: f.lado, descricao: this.descricao(f, mes), data: d,
          valor: v === undefined ? null : v, pago, pago_em: typeof marca === "string" ? marca : null,
          regra: f.regra, cartao: f.cartao || null,
          situacao: fat ? fat.situacao : null,
          pontual: mes in (this.db.pontuais[f.id] || {}),
          editavel: EDITAVEIS.includes(f.regra) || (fat !== null && fat.itens === 0),
          vencida: !!(d && !pago && d < hoje && (v || 0) > 0),
        });
      }
      for (const a of this.db.avulsos) {
        if (a.mes !== mes) continue;
        out[a.lado].push({
          tipo: "avulso", id: a.id, lado: a.lado, descricao: a.descricao, data: a.data || null,
          valor: a.valor === undefined ? null : a.valor, pago: !!a.pago, pago_em: a.pago ? (a.pago_em || null) : null,
          regra: null, cartao: null, situacao: null,
          pontual: false, editavel: true,
          vencida: !!(a.data && !a.pago && a.data < hoje && (a.valor || 0) > 0),
        });
      }
      for (const lado of ["E", "S"]) out[lado].sort((x, y) => cmp([x.data === null, x.data || "", x.descricao], [y.data === null, y.data || "", y.descricao]));
      return { entradas: out.E, saidas: out.S };
    }

    resumo(mes) {
      if (!(mes in this._resumos)) {
        const l = this.linhas(mes);
        const s = (xs, soPago = false) => r2(soma(xs.filter(x => x.pago || !soPago).map(x => x.valor || 0)));
        const ent = s(l.entradas), sai = s(l.saidas), rec = s(l.entradas, true), pago = s(l.saidas, true);
        this._resumos[mes] = { entradas: ent, recebido: rec, saidas: sai, pago, a_pagar: r2(sai - pago),
                               a_receber: r2(ent - rec), sobra: r2(ent - sai) };
      }
      return this._resumos[mes];
    }
    saldos(mes) {
      const ini = this.db.config.inicio || mes;
      let conta = Number(this.db.config.saldo_inicial || 0), prev = conta;
      for (let i = idx(ini); i <= idx(mes); i++) {
        const r = this.resumo(deIdx(i));
        conta += r.recebido - r.pago;
        prev += r.entradas - r.saidas;
      }
      return { em_conta: r2(conta), previsto: r2(prev) };
    }
    mes(mes) {
      const l = this.linhas(mes);
      const vencidas = l.saidas.filter(x => x.vencida).map(x => x.descricao);
      const semFatura = l.saidas.filter(x => x.regra === "CARTAO" && (x.situacao === "vazia" || x.situacao === "prevista")).map(x => x.descricao);
      return { mes, ...l, resumo: { ...this.resumo(mes), ...this.saldos(mes) }, avisos: { vencidas, sem_fatura: semFatura },
               pendentes: this.faturasPendentes(mes) };
    }
    ano(ano) {
      const out = [];
      for (let m = 1; m <= 12; m++) { const mes = iso(ano, m, 1).slice(0, 7); out.push({ mes, ...this.resumo(mes), ...this.saldos(mes) }); }
      return out;
    }

    cartoes(mes, mesesFuturos = 6) {
      const fixaDo = {};
      for (const f of this.db.fixas) if (f.regra === "CARTAO") fixaDo[f.cartao] = f;
      const paineis = [];
      for (const c of this.db.cartoes) {
        const fat = this.fatura(c.id, mes);
        const g = this._itens.get(`${c.id}|${mes}`);
        const itens = [...(g ? g.itens : [])].sort((x, y) => cmp([x.data || "", x.descricao], [y.data || "", y.descricao]));
        const ativo = c.ativo === undefined ? true : !!c.ativo;
        if (!ativo && fat.situacao === "vazia") continue;
        const f = fixaDo[c.id];
        const valores = [];
        for (const grupo of this._itens.values()) if (grupo.cartao === c.id && grupo.mes >= mes) for (const i of grupo.itens) valores.push(i.valor);
        const a = Number(mes.slice(0, 4)), m = Number(mes.slice(5, 7));
        const vence = c.vencimento ? iso(a, m, Math.min(Math.trunc(c.vencimento), diasNoMes(a, m))) : null;
        paineis.push({ ...c, total: fat.total, situacao: fat.situacao, itens, vence, fixa: f ? f.id : null,
                       comprometido: r2(soma(valores)), pago: !!(f && (this.db.pagos[f.id] || {})[mes]),
                       pago_em: f && typeof (this.db.pagos[f.id] || {})[mes] === "string" ? this.db.pagos[f.id][mes] : null });
      }
      const futuro = [];
      for (let k = 1; k <= mesesFuturos; k++) {
        const mm = somaMes(mes, k), valores = [];
        for (const grupo of this._itens.values()) if (grupo.mes === mm) for (const i of grupo.itens) valores.push(i.valor);
        futuro.push({ mes: mm, total: r2(soma(valores)) });
      }
      return { mes, cartoes: paineis, total: r2(soma(paineis.map(p => p.total || 0))), futuro, pendentes: this.faturasPendentes(mes) };
    }

    /* Categoria de um gasto: a escolhida para ele; senão a da primeira regra que casa com a descrição; senão "sem". */
    categoriaDe(reg) {
      if (reg.categoria && this._cats.has(reg.categoria)) return reg.categoria;
      const d = normalizar(reg.descricao);
      if (!this._catDaDescricao.has(d)) {
        let achada = SEM_CATEGORIA;
        for (const r of this.db.regras_cat || []) if (r.texto && d.includes(r.texto) && this._cats.has(r.categoria)) { achada = r.categoria; break; }
        this._catDaDescricao.set(d, achada);
      }
      return this._catDaDescricao.get(d);
    }
    /* Todas as saídas do mês, uma por gasto. Fatura só com o total entra como "Cartão sem detalhe". */
    gastos(mes) {
      const avulsos = new Map(this.db.avulsos.map(a => [a.id, a]));
      const nomeCartao = new Map(this.db.cartoes.map(c => [c.id, c.nome]));
      const out = [];
      for (const l of this.linhas(mes).saidas) {
        const temValor = l.valor !== null && l.valor !== undefined;
        if (l.tipo === "avulso") {
          if (temValor) out.push({ tipo: "avulso", id: l.id, descricao: l.descricao, valor: l.valor, categoria: this.categoriaDe(avulsos.get(l.id)), origem: "avulso" });
        } else if (l.regra === "CARTAO") {
          const origem = nomeCartao.has(l.cartao) ? nomeCartao.get(l.cartao) : "cartão";
          const g = this._itens.get(`${l.cartao}|${mes}`);
          const itens = [...(g ? g.itens : [])].sort((x, y) => cmp([x.data || "", x.descricao, String(x.id)], [y.data || "", y.descricao, String(y.id)]));
          for (const i of itens) out.push({ tipo: "item", id: i.id, descricao: i.descricao, valor: i.valor, categoria: this.categoriaDe(i), origem });
          if (!itens.length && temValor) out.push({ tipo: "fatura", id: l.id, descricao: l.descricao, valor: l.valor, categoria: CARTAO_SEM_DETALHE, origem });
        } else if (temValor) {
          out.push({ tipo: "fixa", id: l.id, descricao: l.descricao, valor: l.valor, categoria: this.categoriaDe(this.fixas[l.id]), origem: "conta fixa" });
        }
      }
      return out;
    }
    _totaisPorCategoria(mes) {
      if (!this._totaisCat.has(mes)) {
        const tot = new Map();
        for (const g of this.gastos(mes)) {
          if (!tot.has(g.categoria)) tot.set(g.categoria, [0, 0]);
          const t = tot.get(g.categoria);
          t[0] += g.valor; t[1] += 1;
        }
        for (const t of tot.values()) t[0] = r2(t[0]);
        this._totaisCat.set(mes, tot);
      }
      return this._totaisCat.get(mes);
    }
    /* Resumo das saídas do mês por categoria, com a meta e a média dos 3 meses anteriores.
       Mês anterior com fatura só de total fica fora da média (a divisão por categoria dele está incompleta). */
    categorias(mes) {
      const tot = this._totaisPorCategoria(mes);
      const ini = this.db.config.inicio || mes;
      const anteriores = [1, 2, 3].map(k => somaMes(mes, -k)).filter(m => m >= ini && !this._totaisPorCategoria(m).has(CARTAO_SEM_DETALHE));
      const cats = this.db.categorias || [];
      const ids = new Set([...tot.keys(), ...cats.filter(c => c.meta).map(c => c.id)]);
      const linhas = [];
      for (const cid of ids) {
        const [valor, n] = tot.get(cid) || [0, 0];
        const c = this._cats.get(cid);
        const media = anteriores.length ? r2(soma(anteriores.map(m => (this._totaisPorCategoria(m).get(cid) || [0, 0])[0])) / anteriores.length) : null;
        linhas.push({ id: cid, nome: c ? c.nome : NOMES_FIXOS[cid], valor, itens: n, meta: c && c.meta ? c.meta : null,
                      media3: media, variacao: media === null ? null : r2(valor - media) });
      }
      linhas.sort((x, y) => cmp([-x.valor, x.nome], [-y.valor, y.nome]));
      const gastos = this.gastos(mes);
      const fila = gastos.filter(g => g.categoria === SEM_CATEGORIA).sort((x, y) => cmp([-x.valor, x.descricao, String(x.id)], [-y.valor, y.descricao, String(y.id)]));
      const opcoes = [...cats].sort((x, y) => cmp([x.nome], [y.nome])).map(c => ({ id: c.id, nome: c.nome }));
      return { mes, total: r2(soma(gastos.map(g => g.valor))), linhas, a_classificar: fila, meses_da_media: anteriores.length, opcoes };
    }
    gastosDaCategoria(mes, categoria) {
      return this.gastos(mes).filter(g => g.categoria === categoria).sort((x, y) => cmp([-x.valor, x.descricao, String(x.id)], [-y.valor, y.descricao, String(y.id)]));
    }

    saldoAplic(apId, mes) {
      const inf = this.db.saldos_aplic[apId] || {};
      let m0 = null;
      for (const m of Object.keys(inf)) if (m <= mes && (m0 === null || m > m0)) m0 = m;
      return m0 === null ? null : inf[m0];
    }
    aplicacoes(ano) {
      const meses = [];
      for (let m = 1; m <= 12; m++) meses.push(iso(ano, m, 1).slice(0, 7));
      const linhas = [];
      for (const ap of this.db.aplicacoes) {
        const vals = meses.map(m => this.saldoAplic(ap.id, m));
        if (vals.some(v => v) || !ap.encerrada) linhas.push({ id: ap.id, nome: ap.nome, saldos: vals, informado: meses.map(m => m in (this.db.saldos_aplic[ap.id] || {})) });
      }
      const totais = meses.map((_, i) => r2(soma(linhas.map(l => l.saldos[i] || 0))));
      return { ano, meses, aplicacoes: linhas, totais };
    }
    aReceber() {
      const itens = [...this.db.a_receber].sort((x, y) => cmp([!!x.recebido, x.mes || "", x.descricao], [!!y.recebido, y.mes || "", y.descricao]));
      const aberto = r2(soma(itens.filter(r => !r.recebido).map(r => r.valor)));
      const porDevedor = {};
      for (const r of itens) if (!r.recebido) porDevedor[r.devedor] = r2((porDevedor[r.devedor] || 0) + r.valor);
      return { itens, aberto, por_devedor: porDevedor };
    }
    cadastro(mes) {
      const fixas = [...this.db.fixas].sort((a, b) => cmp([a.lado, a.ordem || 0], [b.lado, b.ordem || 0])).map(f => {
        const ref = this.fixas[f.ref], prox = somaMes(mes, 1);
        const valor = this.ativa(f, mes) ? this.valor(f, mes) : (this.ativa(f, prox) ? this.valor(f, prox) : null);
        return { ...f, valor: valor === undefined ? null : valor, ref_nome: ref ? ref.descricao : null, encerrada: !!(f.fim && f.fim < mes) };
      });
      return { fixas, cartoes: this.db.cartoes.filter(c => !c.apagado), regras: REGRAS, config: this.db.config, mes };
    }
    sugestoes() {
      const unicos = lado => [...new Set(this.db.avulsos.filter(a => a.lado === lado).map(a => a.descricao))].sort();
      return { E: unicos("E"), S: unicos("S") };
    }
  }

  // ---------------------------------------------------------------- alterações (mesmos nomes e campos do Python)
  function fixaDe(db, fid) {
    const f = db.fixas.find(x => x.id === fid);
    if (!f) throw new ErroValor("conta fixa não encontrada");
    return f;
  }
  const mapa = (obj, chave, padrao) => { if (!(chave in obj)) obj[chave] = padrao; return obj[chave]; };
  const texto = v => String(vazio(v) ? "" : v).trim();

  const ops = {
    valor(db, { fixa, mes, valor, escopo = "adiante" }) {
      const f = fixaDe(db, fixa); mesOk(mes);
      const v = num(valor);
      if (v !== null && v < 0) throw new ErroValor("valor não pode ser negativo");
      if (f.regra === "CARTAO") {
        const dig = mapa(db.faturas_digitadas, f.cartao, {});
        if (v === null) delete dig[mes]; else dig[mes] = v;
        return null;
      }
      const pont = mapa(db.pontuais, f.id, {});
      if (escopo === "mes" || !(f.regra === "REPETE" || f.regra === "REAJUSTE")) {
        if (v === null) delete pont[mes]; else pont[mes] = v;
        return null;
      }
      if (v === null) throw new ErroValor("informe o valor");
      mapa(db.valores, f.id, {})[mes] = v;
      delete pont[mes];
      return null;
    },
    /* Marca ou desmarca como pago. `em` é o dia do check (AAAA-MM-DD): fica guardado para aparecer na linha.
       Conta fixa: pagos[id][mes] = o dia, ou true quando o dia não é conhecido. Avulso: campo pago_em. */
    pago(db, { tipo, id, mes, pago, em = null }) {
      em = dataOk(em);
      if (tipo === "fixa") {
        const p = mapa(db.pagos, fixaDe(db, id).id, {});
        if (pago) p[mesOk(mes)] = em || true; else delete p[mes];
        return null;
      }
      const a = db.avulsos.find(x => x.id === id);
      if (!a) throw new ErroValor("lançamento não encontrado");
      a.pago = !!pago;
      if (pago && em) a.pago_em = em; else delete a.pago_em;
      return null;
    },
    data(db, { fixa, mes, data }) {
      const f = fixaDe(db, fixa), d = dataOk(data); mesOk(mes);
      const datas = mapa(db.datas, f.id, {});
      if (d === null) delete datas[mes]; else datas[mes] = d;
      return null;
    },
    ausente(db, { fixa, mes, ausente = true }) {
      const f = fixaDe(db, fixa); mesOk(mes);
      const a = mapa(db.ausentes, f.id, []);
      if (ausente && !a.includes(mes)) a.push(mes);
      if (!ausente && a.includes(mes)) a.splice(a.indexOf(mes), 1);
      return null;
    },
    avulso_novo(db, { mes, lado, descricao, data = null, valor = null, pago = false }) {
      if (lado !== "E" && lado !== "S") throw new ErroValor("lado inválido");
      const desc = texto(descricao);
      if (!desc) throw new ErroValor("informe a descrição");
      const a = { mes: mesOk(mes), lado, descricao: desc.slice(0, 80), data: dataOk(data), valor: num(valor), pago: !!pago };
      a.id = novoId(db, "a");
      db.avulsos.push(a);
      return a.id;
    },
    avulso_editar(db, { id, ...campos }) {
      const a = db.avulsos.find(x => x.id === id);
      if (!a) throw new ErroValor("lançamento não encontrado");
      const novo = {};
      if ("descricao" in campos) { const d = texto(campos.descricao); if (!d) throw new ErroValor("informe a descrição"); novo.descricao = d.slice(0, 80); }
      if ("valor" in campos) novo.valor = num(campos.valor);
      if ("data" in campos) novo.data = dataOk(campos.data);
      Object.assign(a, novo);
      return null;
    },
    avulso_excluir(db, { id }) {
      const n = db.avulsos.length;
      db.avulsos = db.avulsos.filter(a => a.id !== id);
      if (db.avulsos.length === n) throw new ErroValor("lançamento não encontrado");
      return null;
    },
    compra_nova(db, { cartao, mes, descricao, valor_parcela, parcelas = 1, data = null }) {
      if (!db.cartoes.some(c => c.id === cartao)) throw new ErroValor("cartão não encontrado");
      const v = num(valor_parcela), n = inteiro(vazio(parcelas) ? 1 : parcelas, "número de parcelas");
      const desc = texto(descricao);
      if (!desc || v === null || v === 0 || !(n >= 1 && n <= 120)) throw new ErroValor("informe descrição, valor e parcelas (1 a 120)");
      mesOk(mes); const d = dataOk(data);
      const compra = novoId(db, "c");
      for (let k = 1; k <= n; k++) {
        db.itens.push({ id: `${compra}-${k}`, compra, cartao, mes: somaMes(mes, k - 1), data: d, descricao: desc.slice(0, 80), valor: v,
                        parcela: n > 1 ? k : null, total: n > 1 ? n : null, status: "manual", origem: "manual", portador: "" });
      }
      return compra;
    },
    compra_excluir(db, { compra }) {
      const n = db.itens.length;
      db.itens = db.itens.filter(i => !(i.compra === compra && i.status === "manual"));
      if (db.itens.length === n) throw new ErroValor("compra não encontrada (só compras digitadas podem ser excluídas)");
      return null;
    },
    fixa_salvar(db, { dados, mes_valor = null }) {
      const lado = dados.lado, regra = dados.regra, desc = texto(dados.descricao);
      if (!(lado === "E" || lado === "S") || !REGRAS.includes(regra) || !desc) throw new ErroValor("informe descrição, lado e regra");
      const dia = vazio(dados.dia) ? null : inteiro(dados.dia, "dia");
      if (dia !== null && !(dia >= 0 && dia <= 31)) throw new ErroValor("dia entre 0 e 31");
      for (const campo of ["inicio", "fim"]) if (dados[campo]) mesOk(dados[campo]);
      const param = taxa(dados.param), v = num(dados.valor);
      const parc = dados.parcela_inicial ? inteiro(dados.parcela_inicial, "parcela") : null;
      if (mes_valor) mesOk(mes_valor);
      let f = dados.id ? fixaDe(db, dados.id) : null;
      if (!f) {
        f = { id: novoId(db, "f"), ordem: Math.max(0, ...db.fixas.map(x => x.ordem || 0)) + 1 };
        db.fixas.push(f);
      }
      Object.assign(f, { lado, descricao: desc.slice(0, 60), dia, regra, param, ref: dados.ref || null, cartao: dados.cartao || null,
                         inicio: dados.inicio || null, fim: dados.fim || null, parcela_inicial: parc });
      if (v !== null && (regra === "REPETE" || regra === "REAJUSTE")) mapa(db.valores, f.id, {})[mesOk(mes_valor || f.inicio || db.config.inicio)] = v;
      return f.id;
    },
    cartao_salvar(db, { dados }) {
      const nome = texto(dados.nome);
      if (!nome) throw new ErroValor("informe o nome do cartão");
      const fech = dados.fechamento ? inteiro(dados.fechamento, "fechamento") : null;
      const venc = dados.vencimento ? inteiro(dados.vencimento, "vencimento") : null;
      const limite = num(dados.limite, "limite");
      let c = db.cartoes.find(x => x.id === dados.id);
      const novo = !c;
      if (novo) { c = { id: novoId(db, "k") }; db.cartoes.push(c); }
      Object.assign(c, { nome: nome.slice(0, 40), fechamento: fech, vencimento: venc, limite, pasta: String(vazio(dados.pasta) ? "" : dados.pasta),
                         ativo: dados.ativo === undefined ? true : !!dados.ativo });
      if (novo) ops.fixa_salvar(db, { dados: { lado: "S", descricao: `CARTÃO ${nome}`.slice(0, 60), dia: c.vencimento, regra: "CARTAO", cartao: c.id } });
      return c.id;
    },
    /* Apaga o cartão do mês `mes` em diante. Os meses anteriores ficam como estão. */
    cartao_apagar(db, { id, mes }) {
      mesOk(mes);
      const c = db.cartoes.find(x => x.id === id);
      if (!c || c.apagado) throw new ErroValor("cartão não encontrado");
      const fim = somaMes(mes, -1);
      Object.assign(c, { apagado: true, ativo: false, fim });
      for (const f of db.fixas) if (f.regra === "CARTAO" && f.cartao === id && !(f.fim && f.fim < fim)) f.fim = fim;
      db.itens = db.itens.filter(i => !(i.cartao === id && i.mes >= mes));
      const dig = db.faturas_digitadas[id] || {};
      for (const m of Object.keys(dig)) if (m >= mes) delete dig[m];
      return null;
    },
    /* Escolhe a categoria de um gasto ("item", "fixa" ou "avulso"). Vazia volta ao automático.
       Com `lembrar`, cria a regra que classifica igual os outros gastos de mesma descrição. */
    categoria_definir(db, { tipo, id, categoria, lembrar = false }) {
      const listas = new Map([["item", db.itens], ["fixa", db.fixas], ["avulso", db.avulsos]]);
      if (!listas.has(tipo)) throw new ErroValor("este gasto não pode ser classificado");
      const reg = listas.get(tipo).find(r => r.id === id);
      if (!reg) throw new ErroValor("gasto não encontrado");
      categoria = categoria || null;
      if (categoria !== null && !(db.categorias || []).some(c => c.id === categoria)) throw new ErroValor("categoria não encontrada");
      const txt = normalizar(reg.descricao);
      if (lembrar && (categoria === null || !txt)) throw new ErroValor("para lembrar, escolha uma categoria");
      if (categoria === null) { delete reg.categoria; return null; }
      reg.categoria = categoria;
      if (lembrar) db.regras_cat = [{ texto: txt, categoria }, ...(db.regras_cat || []).filter(r => r.texto !== txt)];
      return null;
    },
    /* Cria (sem id) ou altera uma categoria: nome e meta mensal (vazia ou zero = sem meta). */
    categoria_salvar(db, { dados }) {
      const nome = String(dados.nome || "").replace(/\s+/g, " ").trim();
      const meta = num(dados.meta, "meta");
      if (!nome) throw new ErroValor("informe o nome da categoria");
      if (meta !== null && meta < 0) throw new ErroValor("meta não pode ser negativa");
      if (!db.categorias) db.categorias = [];
      let c = dados.id ? db.categorias.find(x => x.id === dados.id) : null;
      if (dados.id && !c) throw new ErroValor("categoria não encontrada");
      if (db.categorias.some(o => normalizar(o.nome) === normalizar(nome) && o !== c)) throw new ErroValor("já existe uma categoria com esse nome");
      if (!c) { c = { id: novoId(db, "g") }; db.categorias.push(c); }
      Object.assign(c, { nome: nome.slice(0, 40), meta: meta || null });
      return c.id;
    },
    aplic_nova(db, { nome }) {
      nome = texto(nome);
      if (!nome) throw new ErroValor("informe o nome da aplicação");
      const ap = { id: novoId(db, "p"), nome: nome.slice(0, 50) };
      db.aplicacoes.push(ap);
      return ap.id;
    },
    aplic_saldo(db, { aplicacao, mes, valor }) {
      if (!db.aplicacoes.some(a => a.id === aplicacao)) throw new ErroValor("aplicação não encontrada");
      const v = num(valor); mesOk(mes);
      const s = mapa(db.saldos_aplic, aplicacao, {});
      if (v === null) delete s[mes]; else s[mes] = v;
      return null;
    },
    receber_novo(db, { devedor, descricao, valor, mes = null }) {
      const v = num(valor);
      if (!texto(devedor) || !texto(descricao) || !v) throw new ErroValor("informe devedor, descrição e valor");
      if (mes) mesOk(mes);
      const r = { id: novoId(db, "r"), devedor: texto(devedor).slice(0, 30), descricao: texto(descricao).slice(0, 80), mes: mes || null, valor: v,
                  recebido: false, data_recebimento: null };
      db.a_receber.push(r);
      return r.id;
    },
    receber_marcar(db, { id, recebido, data = null }) {
      const r = db.a_receber.find(x => x.id === id);
      if (!r) throw new ErroValor("item não encontrado");
      const d = dataOk(data);
      r.recebido = !!recebido;
      r.data_recebimento = recebido ? (d || hojeIso()) : null;
      return null;
    },
    receber_excluir(db, { id }) {
      const n = db.a_receber.length;
      db.a_receber = db.a_receber.filter(r => r.id !== id);
      if (db.a_receber.length === n) throw new ErroValor("item não encontrado");
      return null;
    },
    /* A página renomeou o PDF no OneDrive: acerta o registro, para a busca não tratar o arquivo como novo. */
    doc_renomeado(db, { chave, nome }) {
      const docs = db.docs || {};
      const d = typeof chave === "string" && Object.prototype.hasOwnProperty.call(docs, chave) ? docs[chave] : null;
      nome = String(nome === null || nome === undefined ? "" : nome).trim();
      if (!d || !d.caminho) throw new ErroValor("documento não encontrado");
      if (!nome || /[/\\|]/.test(nome)) throw new ErroValor("nome de arquivo inválido");
      const partes = chave.split("|");
      if (partes.length < 2) throw new ErroValor("documento não encontrado");
      const trocaNome = caminho => (caminho.includes("/") ? caminho.slice(0, caminho.lastIndexOf("/") + 1) : "") + nome;
      partes[1] = trocaNome(partes[1]);
      const nova = partes.join("|");
      d.caminho = trocaNome(d.caminho);
      db.docs = Object.fromEntries(Object.entries(docs).map(([k, v]) => [k === chave ? nova : k, v]));
      return null;
    },
  };

  const OBRIGATORIOS = { valor: ["fixa", "mes", "valor"], pago: ["tipo", "id", "mes", "pago"], data: ["fixa", "mes", "data"], ausente: ["fixa", "mes"],
    avulso_novo: ["mes", "lado", "descricao"], avulso_editar: ["id"], avulso_excluir: ["id"], compra_nova: ["cartao", "mes", "descricao", "valor_parcela"],
    compra_excluir: ["compra"], fixa_salvar: ["dados"], cartao_salvar: ["dados"], cartao_apagar: ["id", "mes"], categoria_definir: ["tipo", "id", "categoria"], categoria_salvar: ["dados"], aplic_nova: ["nome"], aplic_saldo: ["aplicacao", "mes", "valor"],
    receber_novo: ["devedor", "descricao", "valor"], receber_marcar: ["id", "recebido"], receber_excluir: ["id"], doc_renomeado: ["chave", "nome"] };

  /* Aplica uma operação numa cópia dos dados. -> { db: novo, resultado }. O db recebido não é alterado. */
  function operar(db, nome, args) {
    if (!(nome in ops) || typeof args !== "object" || args === null) throw new ErroValor("operação desconhecida");
    for (const campo of OBRIGATORIOS[nome]) if (!(campo in args)) throw new ErroValor("dados incompletos para a operação");
    const copia = JSON.parse(JSON.stringify(db));
    const resultado = ops[nome](copia, args);
    return { db: copia, resultado };
  }

  return { REGRAS, ErroValor, Livro, operar, novoDb, r2, idx, deIdx, somaMes, mesDe, hojeIso, normalizar, nomeComPg };
})();

if (typeof module !== "undefined") module.exports = Regras;
