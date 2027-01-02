/* Pedido novo aparece mesmo com a fila cheia de pedido esquecido.

   A fila devolve no máximo 60 pedidos. Eram os 60 mais ANTIGOS: a loja
   que não clicava em "Concluir" juntava 60 abertos e, daí em diante,
   nenhum pedido novo chegava à tela nem fazia o painel tocar.

   Uso: node teste-fila-cheia.mjs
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
const banco = new DatabaseSync(":memory:");

banco.exec(ler("schema-lojas-colar.sql"));
banco.exec(ler("schema-acesso-colar.sql"));
banco.exec(ler("schema-colar.sql"));
banco.exec(ler("schema-cupons-colar.sql"));

/* A MESMA senha vale como chave de dono aqui: cupom, banner, encarte
   e campanha são telas de quem administra a plataforma (ver
   SO_DO_DONO no worker, e o teste-permissoes, que é quem prova
   essa separação). Este arquivo trata de outro assunto, e separar
   as duas chaves aqui só acrescentaria ruído ao que ele mede. */
const env = { DB: fingirD1(banco), PAINEL_KEY: SENHA, DONO_KEY: SENHA };

function pedir(caminho, { metodo = "GET", corpo, semSenha = false } = {}) {
    const cabecalhos = { "CF-Connecting-IP": "1.2.3.4" };
    if (!semSenha) cabecalhos["X-Painel-Key"] = SENHA;
    if (corpo !== undefined) cabecalhos["Content-Type"] = "application/json";
    return worker.fetch(new Request("https://exemplo.workers.dev" + caminho, {
        method: metodo, headers: cabecalhos,
        body: corpo === undefined ? undefined : JSON.stringify(corpo)
    }), env);
}

const enviarPedido = (ref, total, extras = {}) => pedir("/pedidos", {
    metodo: "POST", semSenha: true,
    corpo: {
        ref, cliente: "Djalma JR", telefone: "11940266948",
        entrega: "Retirada", pagamento: "Cartão", subtotal: total, frete: 0, total,
        itens: [{ ean: "7896004810140", codigo: "000054",
                  descricao: "Bismu-Jet Solução Gts 20ml", qtd: 1, preco: total }],
        ...extras
    }
});

const AGORA = Date.now();
const por = (ref, status, minutosAtras) => banco.prepare(
    `INSERT INTO pedidos (ref, criado_em, cliente, telefone, entrega, subtotal, frete, total, status)
     VALUES (?, ?, 'Cliente', '11900000000', 'Retirada', 10, 0, 10, ?)`
).run(ref, AGORA - minutosAtras * 60000, status);

for (let i = 0; i < 70; i++) por("VELHO-" + i, "saiu", 100000 - i);
por("SEPARANDO-HOJE", "separando", 30);
por("NOVO-1", "novo", 20);
por("NOVO-2", "novo", 1);

const { pedidos } = await (await pedir("/fila")).json();
const refs = pedidos.map((p) => p.ref);

console.log("\na fila com 70 pedidos esquecidos");
conferir("o pedido que acabou de entrar vem", refs.includes("NOVO-2"));
conferir("o outro novo também", refs.includes("NOVO-1"));
conferir("e o que está sendo separado hoje", refs.includes("SEPARANDO-HOJE"));
conferir("continuam no máximo 60", refs.length === 60, String(refs.length));
conferir("na tela, do mais antigo para o mais novo, como sempre foi",
    pedidos.every((p, i) => !i || pedidos[i - 1].criado_em <= p.criado_em));

console.log(falhas ? `\n${falhas} falha(s)` : "\ntudo certo");
process.exit(falhas ? 1 : 0);
