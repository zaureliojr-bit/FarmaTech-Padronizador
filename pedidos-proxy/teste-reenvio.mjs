/* O mesmo pedido enviado de novo não pode contar como outro.

   Caso que trouxe isto (caça-bugs, jan/2027): a cliente finaliza, o
   WhatsApp não abre, ela toca de novo. O site manda o MESMO número, e o
   pedido não duplicava — mas o resumo do cliente somava outra vez: um
   pedido de R$ 50 virava 2 pedidos e R$ 100 na aba de clientes.

   O que está sendo provado:
     1. reenviar não soma no cliente, nem no funil;
     2. os dois toques ao mesmo tempo também não;
     3. o mesmo número com outros itens não troca os itens do pedido
        que já entrou (o total ficava o antigo, e a conta não fechava);
     4. pedido novo do mesmo cliente continua somando;
     5. reenviar um pedido cancelado não devolve o valor ao cliente.

   Uso: node teste-reenvio.mjs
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
    + "\n" + ler("schema-promo-quantidade-colar.sql") + "\n" + ler("schema-acompanhamento-colar.sql") + "\n" + ler("schema-funil-colar.sql")).replace(/\r?\n/g, " "));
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

const TEL = "11900000000";
const montar = (ref, preco, extra = {}) => ({
    ref, cliente: "Teste", telefone: TEL, entrega: "Entrega", endereco: "Rua A, 1", pagamento: "Pix",
    subtotal: preco, frete: 0, total: preco,
    itens: [{ ean: "7890000000001", codigo: "1", descricao: "Produto", qtd: 1, preco }], ...extra
});
const enviar = (corpo) => pedir("/pedidos", { metodo: "POST", semSenha: true, corpo });
const cliente = () => banco.prepare("SELECT pedidos, total_gasto FROM clientes WHERE telefone = ?").get(TEL);
const doPedido = (ref) => ({
    total: banco.prepare("SELECT total FROM pedidos WHERE ref = ?").get(ref)?.total,
    itens: banco.prepare("SELECT COUNT(*) AS n, SUM(total_item) AS soma FROM pedido_itens WHERE ref = ?").get(ref)
});
const funil = () => banco.prepare("SELECT COALESCE(SUM(total),0) AS n FROM funil WHERE etapa = 'pedido'").get().n;

console.log("\n1. o mesmo pedido, três vezes");
{
    for (let i = 0; i < 3; i++) {
        const r = await enviar(montar("R1", 50));
        conferir(`envio ${i + 1} responde sucesso`, r.status === 200 && (await r.json()).sucesso === true);
    }
    const c = cliente();
    conferir("o cliente tem 1 pedido e R$ 50", c.pedidos === 1 && c.total_gasto === 50, JSON.stringify(c));
    conferir("os itens não duplicaram", doPedido("R1").itens.n === 1, JSON.stringify(doPedido("R1")));
    conferir("o funil conta uma venda", funil() === 1, String(funil()));
}

console.log("\n2. dois toques ao mesmo tempo");
{
    const rs = await Promise.all([enviar(montar("R2", 30)), enviar(montar("R2", 30))]);
    const c = cliente();
    conferir("os dois respondem sucesso", rs.every((r) => r.status === 200), rs.map((r) => r.status).join());
    conferir("soma uma vez só: 2 pedidos e R$ 80", c.pedidos === 2 && c.total_gasto === 80, JSON.stringify(c));
    conferir("e um item só", doPedido("R2").itens.n === 1, JSON.stringify(doPedido("R2")));
}

console.log("\n3. o mesmo número com outros itens");
{
    await enviar(montar("R1", 80));
    const p = doPedido("R1");
    conferir("vale o que entrou primeiro, e a conta fecha", p.total === 50 && p.itens.soma === 50, JSON.stringify(p));
}

console.log("\n4. pedido novo do mesmo cliente");
{
    await enviar(montar("R3", 20));
    const c = cliente();
    conferir("soma: 3 pedidos e R$ 100", c.pedidos === 3 && c.total_gasto === 100, JSON.stringify(c));
}

console.log("\n5. reenviar um pedido cancelado");
{
    const r = await pedir("/status", { metodo: "POST", corpo: { ref: "R3", status: "cancelado" } });
    conferir("cancelou", r.status === 200, String(r.status));
    await enviar(montar("R3", 20));
    const c = cliente();
    conferir("continua fora da conta: 2 pedidos e R$ 80", c.pedidos === 2 && c.total_gasto === 80, JSON.stringify(c));
}

console.log(falhas ? `\n${falhas} falha(s).` : "\nTudo certo.");
process.exitCode = falhas ? 1 : 0;
