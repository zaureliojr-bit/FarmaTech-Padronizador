/* O servidor não confia no total nem no preço que o navegador manda.

   Caso que trouxe isto (caça-bugs, jan/2027): o worker gravava o
   subtotal e o total exatamente como chegavam. Um pedido de uma fralda
   de R$ 68,99 podia chegar ao balcão — e à tela do Pix — custando
   R$ 1,00, e nada avisava a atendente.

   O que está sendo provado:
     1. o subtotal é a soma das linhas, e o total é subtotal + frete -
        desconto, seja lá o que o JSON disser;
     2. na fila do balcão, o item vendido abaixo da metade do preço do
        sistema da farmácia (estoque_foto) e abaixo das promoções do
        painel sai marcado para conferir;
     3. oferta normal, "leve 2 pague 1", promoção do painel e produto
        que o sistema não conhece NÃO são marcados.

   Uso: node teste-preco-conferido.mjs
*/

import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";

const fonte = readFileSync(new URL("./worker.js", import.meta.url), "utf8");
const worker = (await import("data:text/javascript," + encodeURIComponent(fonte))).default;
const ler = (nome) => readFileSync(new URL("./" + nome, import.meta.url), "utf8");

let falhas = 0;
function conferir(descricao, condicao, detalhe = "") {
    if (condicao) console.log(`  ok   ${descricao}`);
    else { console.log(`  FALHA ${descricao}${detalhe ? "  → " + detalhe : ""}`); falhas++; }
}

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
                bind(...args) { ligados = args; return stmt; },
                async first() {
                    const [s, a] = traduzir(sql, ligados);
                    return db.prepare(s).get(...a) ?? null;
                },
                async all() {
                    const [s, a] = traduzir(sql, ligados);
                    return { results: db.prepare(s).all(...a) };
                },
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

const SENHA = "senha-do-worker";
const banco = new DatabaseSync(":memory:");
banco.exec((ler("schema-lojas-colar.sql") + "\n" + ler("schema-acesso-colar.sql") + "\n" + ler("schema-colar.sql")
    + "\n" + ler("schema-cupons-colar.sql") + "\n" + ler("schema-estoque-colar.sql")
    + "\n" + ler("schema-promo-quantidade-colar.sql") + "\n" + ler("schema-acompanhamento-colar.sql")).replace(/\r?\n/g, " "));
const env = { DB: fingirD1(banco), PAINEL_KEY: SENHA, DONO_KEY: SENHA };

let ip = 10;
function pedir(caminho, { metodo = "GET", corpo, semSenha = false } = {}) {
    const cabecalhos = { "CF-Connecting-IP": "10.0.0." + (ip++) };
    if (!semSenha) cabecalhos["X-Painel-Key"] = SENHA;
    if (corpo !== undefined) cabecalhos["Content-Type"] = "application/json";
    return worker.fetch(new Request("https://exemplo.workers.dev" + caminho, {
        method: metodo, headers: cabecalhos, body: corpo === undefined ? undefined : JSON.stringify(corpo)
    }), env);
}

let n = 0;
async function pedido(itens, extra = {}) {
    const ref = "T" + (++n);
    const r = await pedir("/pedidos", { metodo: "POST", semSenha: true, corpo: {
        ref, cliente: "Teste", telefone: "11900000000", entrega: "Entrega", endereco: "Rua A, 1",
        pagamento: "Pix", subtotal: 1, frete: 3, total: 1, itens, ...extra } });
    return { ref, resposta: await r.json() };
}
const FRALDA = { ean: "7896061996627", codigo: "43378", descricao: "Fralda Babysec Ultra Sec Hiper Xg 56un" };

console.log("\n1. o total é refeito no servidor");
{
    const { ref, resposta } = await pedido([{ ...FRALDA, qtd: 2, preco: 68.99 }]);
    const p = banco.prepare("SELECT subtotal, frete, total FROM pedidos WHERE ref = ?").get(ref);
    conferir("o pedido foi aceito", resposta.sucesso === true, JSON.stringify(resposta));
    conferir("subtotal é a soma das linhas (2 x 68,99), não o R$ 1 do JSON", p && p.subtotal === 137.98, JSON.stringify(p));
    conferir("total é subtotal + frete", p && p.total === 140.98, JSON.stringify(p));
}

/* O preço do sistema da farmácia, que o extrator de estoque grava. */
banco.prepare("INSERT INTO estoque_foto (ean, codigo, descricao, estoque, preco, visto_em) VALUES (?,?,?,?,?,?)")
    .run(FRALDA.ean, FRALDA.codigo, FRALDA.descricao, 10, 68.99, Date.now());
banco.prepare("INSERT INTO estoque_foto (ean, codigo, descricao, estoque, preco, visto_em) VALUES (?,?,?,?,?,?)")
    .run("7891000000001", "555", "Shampoo", 10, 20, Date.now());

const fila = async () => {
    const d = await (await pedir("/fila")).json();
    return new Map((d.pedidos || []).map((p) => [p.ref, p]));
};

console.log("\n2. preço forjado aparece para conferir no balcão");
{
    const { ref } = await pedido([{ ...FRALDA, qtd: 1, preco: 0.01 }]);
    const p = (await fila()).get(ref);
    const c = p && p.conferir_preco || [];
    conferir("o pedido de R$ 0,01 vem marcado", c.length === 1, JSON.stringify(p && p.conferir_preco));
    conferir("com o preço do site e o do sistema", c[0] && c[0].preco === 0.01 && c[0].sistema === 68.99, JSON.stringify(c));
}

console.log("\n3. o que é preço de verdade não é marcado");
{
    const normal = await pedido([{ ...FRALDA, qtd: 1, preco: 68.99 }]);
    const oferta = await pedido([{ ...FRALDA, qtd: 1, preco: 49.9 }]);          // oferta do sistema: 28% off
    const desconhecido = await pedido([{ ean: "7890000000000", codigo: "9", descricao: "Novo", qtd: 1, preco: 0.5 }]);

    banco.prepare("INSERT INTO promocao_quantidade (codigo, tipo, leve, pague, quantidade, preco, ativo, criado_em) VALUES (?,?,?,?,?,?,?,?)")
        .run(FRALDA.codigo, "leve-pague", 2, 1, 0, 0, 1, Date.now());
    const levePague = await pedido([{ ...FRALDA, qtd: 2, preco: 34.495 }]);     // leve 2 pague 1
    banco.prepare("INSERT INTO promocoes (codigo, preco, ativo, criado_em) VALUES (?,?,?,?)").run("555", 5, 1, Date.now());
    const promoPainel = await pedido([{ ean: "7891000000001", codigo: "555", descricao: "Shampoo", qtd: 1, preco: 5 }]);

    const f = await fila();
    const marcado = (r) => (f.get(r.ref)?.conferir_preco || []).length > 0;
    conferir("preço cheio", !marcado(normal));
    conferir("oferta do sistema (28% de desconto)", !marcado(oferta));
    conferir("produto que o sistema não conhece", !marcado(desconhecido));
    conferir("leve 2 pague 1 cadastrado no painel", !marcado(levePague), JSON.stringify(f.get(levePague.ref)?.conferir_preco));
    conferir("promoção do painel abaixo da metade do preço", !marcado(promoPainel), JSON.stringify(f.get(promoPainel.ref)?.conferir_preco));
}

console.log("\n4. cupom recusado: a resposta diz por quê");
{
    const { resposta } = await pedido([{ ...FRALDA, qtd: 1, preco: 68.99 }], { cupom: "NAOEXISTE", subtotal: 68.99, total: 61.99 });
    conferir("o pedido entra sem o desconto", resposta.sucesso === true && resposta.cupom === null && resposta.total === 71.99, JSON.stringify(resposta));
    conferir("e diz o motivo", typeof resposta.cupom_recusado === "string" && resposta.cupom_recusado.length > 0, JSON.stringify(resposta));

    /* O reenvio do mesmo pedido (a cliente voltou do WhatsApp): sem aviso. */
    const ref = "T" + n;
    const r2 = await (await pedir("/pedidos", { metodo: "POST", semSenha: true, corpo: {
        ref, cliente: "Teste", telefone: "11900000000", entrega: "Entrega", endereco: "Rua A, 1", pagamento: "Pix",
        subtotal: 68.99, frete: 3, total: 61.99, cupom: "NAOEXISTE", itens: [{ ...FRALDA, qtd: 1, preco: 68.99 }] } })).json();
    conferir("no reenvio do mesmo pedido, não repete o aviso", r2.sucesso === true && !r2.cupom_recusado, JSON.stringify(r2));
}

console.log(falhas ? `\n${falhas} falha(s).` : "\nTudo certo.");
process.exitCode = falhas ? 1 : 0;
