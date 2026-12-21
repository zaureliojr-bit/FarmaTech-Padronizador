/* Acompanhamento do pedido: as etapas do balcão e o link do cliente.

   O que está sendo provado:

     1. o pedido nasce com o código do link, e a página pública acha o
        pedido por ele — sem nome, telefone, endereço nem pagamento;
     2. código curto (adivinhável) é recusado, e código repetido não
        sequestra o link de outro pedido;
     3. as etapas novas (pronto, saiu) entram na fila do balcão, e a hora
        de cada etapa é guardada;
     4. pedido com receita não fica pronto antes da receita conferida —
        no servidor, não só na tela;
     5. retirada não "sai para entrega";
     6. farmácia sem o schema novo continua recebendo e andando pedido.

   Uso: node teste-acompanhar.mjs
*/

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

const SENHA = "senha-do-worker";

function montar(comAcompanhamento) {
    const banco = new DatabaseSync(":memory:");
    banco.exec(ler("schema-lojas-colar.sql"));
    banco.exec(ler("schema-acesso-colar.sql"));
    banco.exec(ler("schema-colar.sql"));
    if (comAcompanhamento) {
        /* achatado e duas vezes: é como o console do D1 recebe */
        const sql = ler("schema-acompanhamento-colar.sql").replace(/\r?\n/g, " ");
        banco.exec(sql); banco.exec(sql);
    }
    return { banco, env: { DB: fingirD1(banco), PAINEL_KEY: SENHA, DONO_KEY: SENHA } };
}

const { banco, env } = montar(true);

function pedir(caminho, { metodo = "GET", corpo, semSenha = false, em = env } = {}) {
    const cabecalhos = { "CF-Connecting-IP": "1.2.3.4" };
    if (!semSenha) cabecalhos["X-Painel-Key"] = SENHA;
    if (corpo !== undefined) cabecalhos["Content-Type"] = "application/json";
    return worker.fetch(new Request("https://exemplo.workers.dev" + caminho, {
        method: metodo, headers: cabecalhos,
        body: corpo === undefined ? undefined : JSON.stringify(corpo)
    }), em);
}

const enviarPedido = (ref, extras = {}, em = env) => pedir("/pedidos", {
    metodo: "POST", semSenha: true, em,
    corpo: {
        ref, cliente: "Maria Exemplo", telefone: "11900001111",
        entrega: "Entrega", endereco: "Rua Exemplo, 100", pagamento: "Cartão",
        subtotal: 30, frete: 5, total: 35,
        itens: [{ ean: "7890000000001", codigo: "001", descricao: "Dipirona 500mg", qtd: 2, preco: 15 }],
        ...extras
    }
});
const mudar = (ref, status, em = env) => pedir("/status", { metodo: "POST", em, corpo: { ref, status } });
const acompanhar = (c) => pedir("/acompanhar?c=" + encodeURIComponent(c), { semSenha: true });

const CODIGO = "k3Jd9sQ2mZp7Lx4Vb8Nc1Rt6";

console.log("\n1. o link do cliente acha o pedido, e só mostra o que pode");
{
    const r = await enviarPedido("A-1", { acompanhar: CODIGO });
    conferir("o pedido entra", r.status === 200, String(r.status));

    const a = await acompanhar(CODIGO);
    const d = await a.json();
    conferir("a página pública responde sem senha", a.status === 200, String(a.status) + JSON.stringify(d));
    conferir("com a etapa atual", d.status === "novo", d.status);
    conferir("com os itens", d.itens?.length === 1 && d.itens[0].qtd === 2, JSON.stringify(d.itens));
    conferir("e a hora em que chegou", typeof d.etapas?.novo === "number", JSON.stringify(d.etapas));
    const texto = JSON.stringify(d);
    conferir("sem nome, telefone nem endereço",
        !texto.includes("Maria") && !texto.includes("11900001111") && !texto.includes("Rua Exemplo"), texto);
    conferir("nem forma de pagamento", !("pagamento" in d), texto);
}

console.log("\n2. código adivinhável ou repetido");
{
    await enviarPedido("A-2", { acompanhar: "curto123" });
    const r = await acompanhar("curto123");
    conferir("código curto não vira link", r.status === 404, String(r.status));

    await enviarPedido("A-3", { acompanhar: CODIGO });
    const d = await (await acompanhar(CODIGO)).json();
    conferir("código repetido não sequestra o pedido de outro", d.ref === "A-1", d.ref);

    const n = await acompanhar("xxxxxxxxxxxxxxxxxxxxxxxxxx");
    conferir("código que não existe é 404", n.status === 404, String(n.status));
}

console.log("\n3. as etapas do balcão");
{
    for (const s of ["separando", "pronto", "saiu"]) {
        const r = await mudar("A-1", s);
        conferir(`passa para ${s}`, r.status === 200, String(r.status));
    }
    const fila = await (await pedir("/fila")).json();
    const p = fila.pedidos.find((x) => x.ref === "A-1");
    conferir("'saiu' continua na fila do balcão", p && p.status === "saiu", JSON.stringify(fila.abertos));
    conferir("a fila traz a hora de cada etapa",
        p && ["novo", "separando", "pronto", "saiu"].every((k) => typeof p.etapas[k] === "number"), JSON.stringify(p?.etapas));

    await mudar("A-1", "entregue");
    const d = await (await acompanhar(CODIGO)).json();
    conferir("o cliente vê concluído", d.status === "entregue" && d.etapas.entregue > 0, JSON.stringify(d.etapas));
    const fila2 = await (await pedir("/fila")).json();
    conferir("e sai da fila", !fila2.pedidos.some((x) => x.ref === "A-1"));
}

console.log("\n4. receita trava no servidor");
{
    await enviarPedido("R-1", { temReceita: true });
    await mudar("R-1", "separando");
    const pulou = await mudar("R-1", "pronto");
    conferir("não fica pronto sem conferir a receita", pulou.status === 409, String(pulou.status));
    const concluiu = await mudar("R-1", "entregue");
    conferir("nem é concluído", concluiu.status === 409, String(concluiu.status));
    await mudar("R-1", "receita-ok");
    const ok = await mudar("R-1", "pronto");
    conferir("com a receita conferida, fica pronto", ok.status === 200, String(ok.status));
    const cancela = await enviarPedido("R-2", { temReceita: true }).then(() => mudar("R-2", "cancelado"));
    conferir("cancelar continua livre", cancela.status === 200, String(cancela.status));
}

console.log("\n5. retirada não sai para entrega");
{
    await enviarPedido("B-1", { entrega: "Retirada", endereco: "", frete: 0, total: 30 });
    await mudar("B-1", "separando");
    const r = await mudar("B-1", "saiu");
    conferir("recusa 'saiu' em retirada", r.status === 409, String(r.status));
    const p = await mudar("B-1", "pronto");
    conferir("mas fica pronto para retirada", p.status === 200, String(p.status));
}

console.log("\n6. farmácia sem o schema novo");
{
    const velha = montar(false);
    const r = await enviarPedido("V-1", { acompanhar: CODIGO }, velha.env);
    conferir("o pedido entra mesmo assim", r.status === 200, String(r.status));
    const s = await mudar("V-1", "separando", velha.env);
    conferir("e muda de etapa", s.status === 200, String(s.status));
    const fila = await (await pedir("/fila", { em: velha.env })).json();
    conferir("a fila abre, sem as horas", fila.pedidos?.[0]?.status === "separando", JSON.stringify(fila));
}

console.log(falhas === 0 ? "\nTudo certo.\n" : `\n${falhas} falha(s).\n`);
process.exit(falhas === 0 ? 0 : 1);
