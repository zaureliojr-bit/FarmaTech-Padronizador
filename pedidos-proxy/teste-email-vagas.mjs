/* Entrar no painel pelo e-mail do perfil da loja, e o WhatsApp de vagas
   de cada farmácia. Rode com: node teste-email-vagas.mjs */

import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";

const fonte = readFileSync(new URL("./worker.js", import.meta.url), "utf8");
const worker = (await import("data:text/javascript," + encodeURIComponent(fonte))).default;

const ler = (nome) => readFileSync(new URL("./" + nome, import.meta.url), "utf8");

let falhas = 0;
const conferir = (d, c, det = "") => {
    if (c) console.log(`  ok   ${d}`);
    else { console.log(`  FALHA ${d}${det ? "  → " + det : ""}`); falhas++; }
};

function fingirD1(db) {
    const traduzir = (sql, ligados) => {
        const usados = [];
        const novo = sql.replace(/\?(\d+)/g, (_, n) => {
            usados.push(ligados[Number(n) - 1]);
            return "?";
        });
        return [novo, usados.length ? usados : ligados];
    };
    return {
        prepare(sql) {
            let ligados = [];
            const stmt = {
                _sql: sql,
                get _ligados() { return ligados; },
                bind(...a) { ligados = a; return stmt; },
                async first() { const [s, a] = traduzir(sql, ligados); return db.prepare(s).get(...a) ?? null; },
                async all() { const [s, a] = traduzir(sql, ligados); return { results: db.prepare(s).all(...a) }; },
                async run() {
                    const [s, a] = traduzir(sql, ligados);
                    const r = db.prepare(s).run(...a);
                    return { success: true, meta: { changes: r.changes } };
                }
            };
            return stmt;
        },
        async batch(comandos) {
            const saidas = [];
            for (const c of comandos) {
                const [s, a] = traduzir(c._sql, c._ligados);
                if (/^\s*(select|with)\b/i.test(c._sql)) {
                    saidas.push({ results: db.prepare(s).all(...a), success: true });
                } else {
                    const r = db.prepare(s).run(...a);
                    saidas.push({ results: [], success: true, meta: { changes: r.changes } });
                }
            }
            return saidas;
        }
    };
}

const CHAVE_DONO = "chave-de-dono";
const banco = new DatabaseSync(":memory:");
for (const f of ["schema-lojas-colar.sql", "schema-acesso-colar.sql", "schema-colar.sql", "schema-visual-colar.sql"]) banco.exec(ler(f));
const bancoB = new DatabaseSync(":memory:");
bancoB.exec(ler("schema-colar.sql"));
const bancoC = new DatabaseSync(":memory:");
bancoC.exec(ler("schema-colar.sql"));

const env = { DB: fingirD1(banco), DB_LOJA_B: fingirD1(bancoB), DB_LOJA_C: fingirD1(bancoC),
              PAINEL_KEY: "senha-antiga", DONO_KEY: CHAVE_DONO };

let ip = 10;
function pedir(caminho, { metodo = "GET", corpo, chave, loja, email } = {}) {
    const cab = { "CF-Connecting-IP": "9.9." + Math.floor(ip / 250) + "." + (ip++ % 250) };
    if (chave) cab["X-Painel-Key"] = chave;
    if (loja) cab["X-Painel-Loja"] = loja;
    if (email !== undefined) cab["X-Painel-Email"] = email;
    if (corpo !== undefined) cab["Content-Type"] = "application/json";
    return worker.fetch(new Request("https://exemplo.workers.dev" + caminho, {
        method: metodo, headers: cab, body: corpo === undefined ? undefined : JSON.stringify(corpo)
    }), env);
}

/* A principal (a mais antiga) é a que o schema já semeia. Mais duas,
   cada uma com banco próprio; B e C com o MESMO e-mail (mesmo dono). */
const principal = banco.prepare("SELECT slug FROM lojas ORDER BY criado_em LIMIT 1").get().slug;
for (const [slug, nomeBanco, quando] of [["loja-b", "DB_LOJA_B", "2030-01-01"], ["loja-c", "DB_LOJA_C", "2030-01-02"]]) {
    banco.prepare("INSERT INTO lojas (slug, nome, ativo, criado_em) VALUES (?, ?, 1, ?)").run(slug, "Farmácia " + slug, quando);
    banco.prepare("INSERT INTO lojas_acesso (slug, banco, prefixo_r2) VALUES (?, ?, ?)").run(slug, nomeBanco, slug);
}
const senhas = { [principal]: "senha-da-principal", "loja-b": "senha-da-loja-b", "loja-c": "senha-da-loja-c" };
for (const [slug, senha] of Object.entries(senhas)) {
    const r = await pedir("/loja/senha", { metodo: "POST", chave: CHAVE_DONO, corpo: { slug, senha } });
    if (r.status !== 200) throw new Error("senha " + slug + " " + r.status + " " + await r.text());
}
for (const [slug, email] of [[principal, "principal@exemplo.com"], ["loja-b", "Dono@Exemplo.com "], ["loja-c", "dono@exemplo.com"]]) {
    const r = await pedir("/lojas/" + slug, { metodo: "POST", chave: CHAVE_DONO, corpo: { email } });
    if (r.status !== 200) throw new Error("email " + slug + " " + r.status + " " + await r.text());
}

const sessao = async (opcoes) => {
    const r = await pedir("/sessao", opcoes);
    return { status: r.status, corpo: await r.json().catch(() => ({})) };
};

console.log("\n1. entrar pelo e-mail");
{
    const a = await sessao({ email: "principal@exemplo.com", chave: "senha-da-principal" });
    conferir("e-mail e senha da principal abrem a principal", a.status === 200 && a.corpo.loja?.slug === principal, JSON.stringify(a));
    const b = await sessao({ email: "DONO@exemplo.com", chave: "senha-da-loja-b" });
    conferir("maiúscula e espaço não atrapalham", b.status === 200 && b.corpo.loja?.slug === "loja-b", JSON.stringify(b));
    const c = await sessao({ email: "dono@exemplo.com", chave: "senha-da-loja-c" });
    conferir("e-mail de duas lojas: a senha decide qual", c.status === 200 && c.corpo.loja?.slug === "loja-c", JSON.stringify(c));
    const d = await sessao({ email: "dono@exemplo.com", chave: CHAVE_DONO });
    conferir("a chave do dono com o e-mail de uma loja entra nela", d.status === 200 && d.corpo.dono === true && d.corpo.loja?.slug === "loja-b", JSON.stringify(d));
}

console.log("\n2. o que não pode entrar");
{
    const x = await sessao({ email: "principal@exemplo.com", chave: "senha-da-loja-b" });
    conferir("senha de outra loja com este e-mail: 401", x.status === 401, String(x.status));
    const y = await sessao({ email: "ninguem@exemplo.com", chave: "senha-da-principal" });
    conferir("e-mail que não existe não cai na principal", y.status === 401, String(y.status));
    conferir("e o recado é o mesmo da senha errada", y.corpo.erro === "Não autorizado.", JSON.stringify(y.corpo));
    const w = await sessao({ email: "sem-arroba", chave: "senha-da-principal" });
    conferir("e-mail mal escrito: 401", w.status === 401, String(w.status));
    const d = await sessao({ email: "ninguem@exemplo.com", chave: CHAVE_DONO });
    conferir("nem a chave do dono com e-mail inventado", d.status === 401, String(d.status));
    const sem = await sessao({ chave: "senha-da-principal" });
    conferir("sem e-mail e sem apelido segue o caminho de sempre (principal)", sem.status === 200 && sem.corpo.loja?.slug === principal, JSON.stringify(sem));
}

console.log("\n3. depois de entrar, a loja trabalha no banco dela");
{
    bancoB.exec(`INSERT INTO banners (imagem, alt, ativo, ordem, criado_em) VALUES ('https://x/b.png', 'Banner da B', 1, 1, 1)`);
    const r = await pedir("/banners/todos", { email: "dono@exemplo.com", chave: "senha-da-loja-b" });
    const lista = ((await r.json()).banners || []).map((b) => b.alt);
    conferir("a loja B vê os banners dela", r.status === 200 && lista.join() === "Banner da B", r.status + " " + lista);
    const s = await pedir("/banners", { metodo: "POST", loja: "loja-c", chave: "senha-da-loja-c",
                                       corpo: { imagem: "https://x/c.png", alt: "Banner da C", ativo: true } });
    conferir("a loja C cadastra banner sem a chave do dono", s.status === 200, String(s.status));
    conferir("e ele vai para o banco da C, não da B",
        bancoC.prepare("SELECT COUNT(*) n FROM banners").get().n === 1 && bancoB.prepare("SELECT COUNT(*) n FROM banners").get().n === 1);
    const pub = await (await pedir("/banners?loja=loja-c")).json();
    conferir("o site mostra só o banner da unidade", (pub.banners || []).map((b) => b.alt).join() === "Banner da C");
    const cupom = await pedir("/cupons", { loja: "loja-c", chave: "senha-da-loja-c" });
    conferir("cupom continua sendo do dono", cupom.status === 403, String(cupom.status));
}

console.log("\n4. WhatsApp de vagas, loja a loja");
{
    const antes = await (await pedir("/loja?loja=loja-b")).json();
    conferir("sem cadastro, vem vazio (o site usa o de atendimento)",
        antes.vagas && antes.vagas.whatsapp === "" && antes.vagas.vagas.length === 0, JSON.stringify(antes.vagas));
    const r = await pedir("/lojas/loja-b", { metodo: "POST", chave: CHAVE_DONO,
        corpo: { whatsappVagas: "(11) 98888-7777", vagas: "Balconista\nFarmacêutico(a)\n\nBalconista" } });
    conferir("o dono grava o WhatsApp e as vagas", r.status === 200, String(r.status));
    const depois = await (await pedir("/loja?loja=loja-b")).json();
    conferir("o site da loja B recebe o número dela", depois.vagas.whatsapp === "11988887777", JSON.stringify(depois.vagas));
    conferir("as vagas sem linha vazia nem repetida", depois.vagas.vagas.join("|") === "Balconista|Farmacêutico(a)", depois.vagas.vagas.join("|"));
    const c = await (await pedir("/loja?loja=loja-c")).json();
    conferir("a loja C não herda o número da B", c.vagas.whatsapp === "", JSON.stringify(c.vagas));
    const lido = await (await pedir("/lojas/loja-b", { chave: CHAVE_DONO })).json();
    conferir("a edição da filial mostra o que está gravado", lido.loja.whatsapp_vagas === "11988887777" && lido.loja.vagas.length === 2);
    const so = await pedir("/lojas/loja-b", { metodo: "POST", chave: CHAVE_DONO, corpo: { vagas: ["Entregador"] } });
    const so2 = await (await pedir("/loja?loja=loja-b")).json();
    conferir("trocar só as vagas mantém o número",
        so.status === 200 && so2.vagas.whatsapp === "11988887777" && so2.vagas.vagas.join() === "Entregador", JSON.stringify(so2.vagas));
    const ruim = await pedir("/lojas/loja-b", { metodo: "POST", chave: CHAVE_DONO, corpo: { whatsappVagas: "1234" } });
    conferir("número curto demais é recusado", ruim.status === 400, String(ruim.status));
    const propria = await pedir("/lojas/loja-b", { metodo: "POST", loja: "loja-b", chave: "senha-da-loja-b", corpo: { whatsappVagas: "11977776666" } });
    conferir("a própria loja não mexe no perfil (é do dono)", propria.status === 403, String(propria.status));
}

console.log("\n5. o cabeçalho novo passa no preflight");
{
    const r = await worker.fetch(new Request("https://exemplo.workers.dev/sessao", { method: "OPTIONS" }), env);
    conferir("X-Painel-Email está na lista do CORS", /X-Painel-Email/.test(r.headers.get("Access-Control-Allow-Headers") || ""));
}

console.log(falhas === 0 ? "\nTudo certo.\n" : `\n${falhas} falha(s).\n`);
process.exit(falhas === 0 ? 0 : 1);
