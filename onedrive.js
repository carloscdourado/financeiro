/* Login com a conta Microsoft e arquivo na pasta do aplicativo no OneDrive. Sem biblioteca externa.

   - Login: código de autorização com PKCE (o fluxo da Microsoft para páginas sem servidor). Não existe senha
     nem segredo do aplicativo nesta página; a senha da conta é digitada só na tela da própria Microsoft.
   - Permissão: Files.ReadWrite (todo o OneDrive), pedida para pôr e tirar o "PG" do nome do PDF do boleto.
     O código só usa esse alcance em renomear(); os dados continuam na pasta "Aplicativos/<nome do aplicativo>".
     Sessão antiga, feita só com a pasta do aplicativo, continua valendo: só não renomeia até entrar de novo.
   - Conflito: gravar com o eTag lido evita sobrescrever o que outro aparelho gravou depois.
*/
"use strict";

const OneDrive = (() => {
  const AUTORIDADE = "https://login.microsoftonline.com/consumers/oauth2/v2.0";
  const ESCOPO = "Files.ReadWrite offline_access";
  const ESCOPO_ANTIGO = "Files.ReadWrite.AppFolder offline_access";
  const RAIZ = "https://graph.microsoft.com/v1.0/me/drive/root";
  const PASTA = "https://graph.microsoft.com/v1.0/me/drive/special/approot";
  const CH = { cliente: "fv.cliente", sessao: "fv.sessao", pkce: "fv.pkce" };

  class Erro extends Error {
    constructor(tipo, msg) { super(msg); this.tipo = tipo; }   // tipo: config | sessao | conflito | rede | servico
  }

  const b64url = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  const aleatorio = n => b64url(crypto.getRandomValues(new Uint8Array(n)));
  const retorno = () => location.origin + location.pathname.replace(/index\.html$/, "");
  const cliente = () => (localStorage.getItem(CH.cliente) || window.FV_CLIENTE || "").trim();   // config.js traz o padrão
  const sessao = () => { try { return JSON.parse(localStorage.getItem(CH.sessao) || "null"); } catch { return null; } };

  function definirCliente(id) {
    id = String(id || "").trim();
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) throw new Erro("config", "O identificador do aplicativo tem o formato 00000000-0000-0000-0000-000000000000.");
    localStorage.setItem(CH.cliente, id);
  }

  async function urlDeLogin() {
    if (!cliente()) throw new Erro("config", "Informe o identificador do aplicativo.");
    const verificador = aleatorio(48), estado = aleatorio(16);
    const desafio = b64url(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verificador)));
    sessionStorage.setItem(CH.pkce, JSON.stringify({ verificador, estado }));
    const p = new URLSearchParams({ client_id: cliente(), response_type: "code", redirect_uri: retorno(), response_mode: "query",
      scope: ESCOPO, code_challenge: desafio, code_challenge_method: "S256", state: estado, prompt: "select_account" });
    return `${AUTORIDADE}/authorize?${p}`;
  }
  async function entrar() { location.assign(await urlDeLogin()); }

  async function pedirToken(campos) {
    let r;
    try {
      r = await fetch(`${AUTORIDADE}/token`, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ client_id: cliente(), ...campos }) });
    } catch { throw new Erro("rede", "Sem conexão com a Microsoft."); }
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Erro("sessao", j.error_description ? j.error_description.split("\r\n")[0] : "A Microsoft recusou o login.");
    const s = { acesso: j.access_token, expira: Date.now() + (j.expires_in - 60) * 1000, renovacao: j.refresh_token || (sessao() || {}).renovacao };
    if (campos.grant_type === "refresh_token" && (sessao() || {}).so_pasta) s.so_pasta = true;
    localStorage.setItem(CH.sessao, JSON.stringify(s));
    return s;
  }

  /* Chamar ao abrir a página: conclui o login se a Microsoft acabou de devolver o código. -> true se concluiu agora */
  async function concluirLogin() {
    const q = new URLSearchParams(location.search);
    if (!q.has("code") && !q.has("error")) return false;
    const guardado = JSON.parse(sessionStorage.getItem(CH.pkce) || "null");
    sessionStorage.removeItem(CH.pkce);
    history.replaceState(null, "", retorno() + location.hash);     // tira o código do endereço
    if (q.has("error")) throw new Erro("sessao", (q.get("error_description") || q.get("error")).split("\r\n")[0]);
    if (!guardado || guardado.estado !== q.get("state")) throw new Erro("sessao", "Resposta de login inesperada. Tente entrar de novo.");
    await pedirToken({ grant_type: "authorization_code", code: q.get("code"), redirect_uri: retorno(), code_verifier: guardado.verificador });
    return true;
  }

  async function acesso() {
    let s = sessao();
    if (!s) throw new Erro("sessao", "Entre com a sua conta Microsoft.");
    if (Date.now() < s.expira) return s.acesso;
    if (!s.renovacao) { sair(); throw new Erro("sessao", "Sessão expirada. Entre de novo."); }
    const antiga = s.renovacao;
    try { s = await pedirToken({ grant_type: "refresh_token", refresh_token: antiga, scope: s.so_pasta ? ESCOPO_ANTIGO : ESCOPO }); }
    catch (e) {
      if (e.tipo !== "sessao") throw e;
      // login feito antes da permissão nova: segue com a permissão da pasta do aplicativo (sem renomear PDFs)
      try { s = await pedirToken({ grant_type: "refresh_token", refresh_token: antiga, scope: ESCOPO_ANTIGO }); s.so_pasta = true; localStorage.setItem(CH.sessao, JSON.stringify(s)); }
      catch (e2) { if (e2.tipo === "sessao") sair(); throw e2.tipo === "sessao" ? new Erro("sessao", "Sessão expirada. Entre de novo.") : e2; }
    }
    return s.acesso;
  }
  const conectado = () => !!sessao();
  function sair() { localStorage.removeItem(CH.sessao); sessionStorage.removeItem(CH.pkce); }

  async function graph(caminho, opcoes = {}) {
    const token = await acesso();
    let r;
    try { r = await fetch(`${PASTA}${caminho}`, { ...opcoes, headers: { Authorization: `Bearer ${token}`, ...(opcoes.headers || {}) } }); }
    catch { throw new Erro("rede", "Sem conexão com o OneDrive."); }
    if (r.status === 401) { sair(); throw new Erro("sessao", "Sessão expirada. Entre de novo."); }
    return r;
  }
  const nomeOk = nome => { if (!/^[\w.\-/ ]+$/.test(nome) || nome.includes("..")) throw new Erro("config", "Nome de arquivo inválido."); return nome.split("/").map(encodeURIComponent).join("/"); };

  /* -> { texto, etag } ou null se o arquivo não existe */
  async function ler(nome) {
    const r = await graph(`:/${nomeOk(nome)}`);
    if (r.status === 404) return null;
    if (!r.ok) throw new Erro("servico", `O OneDrive respondeu ${r.status} ao ler.`);
    const item = await r.json();
    let c;
    try { c = await fetch(item["@microsoft.graph.downloadUrl"]); } catch { throw new Erro("rede", "Sem conexão com o OneDrive."); }
    if (!c.ok) throw new Erro("servico", `O OneDrive respondeu ${c.status} ao baixar.`);
    return { texto: await c.text(), etag: item.eTag };
  }

  /* Grava o texto. Com etag, só grava se o arquivo não mudou desde a leitura (senão: Erro "conflito"). -> novo etag */
  async function gravar(nome, texto, etag) {
    const headers = { "Content-Type": "text/plain" };
    if (etag) headers["If-Match"] = etag;
    const r = await graph(`:/${nomeOk(nome)}:/content`, { method: "PUT", headers, body: texto });
    if (r.status === 412 || r.status === 409) throw new Erro("conflito", "O arquivo foi alterado em outro aparelho.");
    if (!r.ok) throw new Erro("servico", `O OneDrive respondeu ${r.status} ao gravar.`);
    return (await r.json()).eTag;
  }

  /* -> eTag atual do arquivo (sem baixar o conteúdo), ou null se não existe */
  async function etagDe(nome) {
    const r = await graph(`:/${nomeOk(nome)}?$select=eTag`);
    if (r.status === 404) return null;
    if (!r.ok) throw new Erro("servico", `O OneDrive respondeu ${r.status}.`);
    return (await r.json()).eTag;
  }

  /* Grava só se o arquivo ainda não existe (cópia diária). -> true se gravou, false se já existia */
  async function gravarSeNovo(nome, texto) {
    const r = await graph(`:/${nomeOk(nome)}:/content?@microsoft.graph.conflictBehavior=fail`, { method: "PUT", headers: { "Content-Type": "text/plain" }, body: texto });
    if (r.status === 409 || r.status === 412) return false;
    if (!r.ok) throw new Erro("servico", `O OneDrive respondeu ${r.status} ao gravar a cópia.`);
    return true;
  }

  /* Troca o nome de um arquivo do OneDrive. `caminho` parte da raiz do OneDrive (ex.: "00-Casa/2026/12-DEZ.pdf").
     Erros: "permissao" (sessão sem o alcance novo), "ausente" (arquivo não está mais lá), "conflito" (nome já existe). */
  async function renomear(caminho, novoNome) {
    if (!caminho || caminho.split("/").includes("..") || !novoNome || /[/\\]/.test(novoNome)) throw new Erro("config", "Nome de arquivo inválido.");
    const token = await acesso();
    if ((sessao() || {}).so_pasta) throw new Erro("permissao", "Para renomear os PDFs, saia e entre de novo na página.");
    let r;
    try {
      r = await fetch(`${RAIZ}:/${caminho.split("/").map(encodeURIComponent).join("/")}`, { method: "PATCH",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: JSON.stringify({ name: novoNome }) });
    } catch { throw new Erro("rede", "Sem conexão com o OneDrive."); }
    if (r.status === 401 || r.status === 403) throw new Erro("permissao", "Para renomear os PDFs, saia e entre de novo na página.");
    if (r.status === 404) throw new Erro("ausente", "o arquivo não está mais na pasta");
    if (r.status === 409) throw new Erro("conflito", "já existe um arquivo com o nome novo");
    if (r.status === 423) throw new Erro("servico", "o arquivo está aberto em outro programa");
    if (!r.ok) throw new Erro("servico", `o OneDrive respondeu ${r.status}`);
  }

  return { renomear, Erro, definirCliente, cliente, retorno, urlDeLogin, entrar, concluirLogin, conectado, sair, ler, gravar, etagDe, gravarSeNovo };
})();
