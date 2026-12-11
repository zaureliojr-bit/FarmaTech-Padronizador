/* O cupom da REDE: criado na principal, vale nas três unidades.

   O site único da Drogaria Mais Barato manda cada pedido para o banco da
   unidade que vai entregar. Antes disto, o cupom criado no painel da
   principal era "Cupom não encontrado" em todo pedido da Prudente ou da
   Jardim Silvina.

   O que está sendo provado, com bancos SQLite de verdade, um por loja:

     1. cupom da principal vale num pedido da Prudente — no carrinho e no
        envio do pedido;
     2. o PEDIDO cai no banco da Prudente, e o USO do cupom no banco da
        principal, que é onde o limite mora;
     3. reenvio do mesmo pedido não gasta dois usos;
     4. "uma vez por pessoa" vale para a rede inteira;
     5. cupom só da unidade continua funcionando, contado nela;
     6. unidade que nunca rodou o schema-cupons usa o da rede, em vez de
        dar erro;
     7. farmácia de OUTRO dono na plataforma não usa o cupom da rede.

   Uso: node teste-cupom-rede.mjs
*/

import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";

const fonte = readFileSync(new URL("./worker.js", import.meta.url), "utf8");
const worker = (await import("data:text/javascript," + encodeURIComponent(fonte))).default;
const ler = (nome) => readFileSync(new URL("./" + nome, import.meta.url), "utf8");
const semComentario = (s) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*--.*$/gm, "");

let falhas = 0;
function conferir(descricao, condicao, detalhe = "") {
    if (condicao) console.log(`  ok   ${descricao}`);
    else { console.log(`  FALHA ${descricao}${detalhe ? "  → " + detalhe : ""}`); falhas++; }
}

/* O mesmo D1 de mentira do teste-duas-lojas. */
function fingirD1(db) {
    const traduzir = (sql, ligados) => {
        const usados = [];
        const novo = sql.replace(/\?(\d+)/g, (_, n) => { usados.push(ligados[Number(n) - 1]); return "?"; });
        return [novo, usados.length ? usados : ligados];
    };
    return {
        prepare(sql) {
            let ligados = [];
            const stmt = {
                bind(...args) { ligados = args; return stmt; },
                async first() { const [s, a] = traduzir(sql, ligados); return db.prepare(s).get(...a) ?? null; },
                async all() { const [s, a] = traduzir(sql, ligados); return { results: db.prepare(s).all(...a) }; },
                async run() {
                    const [s, a] = traduzir(sql, ligados);
                    const r = db.prepare(s).run(...a);
                    return { success: true, meta: { changes: Number(r.changes ?? 0), last_row_id: Number(r.lastInsertRowid ?? 0) } };
                },
                _executar() {
                    const [s, a] = traduzir(sql, ligados);
                    if (s.trim().toUpperCase().startsWith("SELECT")) return { results: db.prepare(s).all(...a) };
                    db.prepare(s).run(...a);
                    return { success: true };
                }
            };
            return stmt;
        },
        async batch(lista) { return lista.map((s) => s._executar()); }
    };
}

const operacao = semComentario(ler("schema.sql"));
const cupons = semComentario(ler("schema-cupons.sql"));

/* principal (mais-barato): o banco de sempre, com o cadastro de lojas */
const principal = new DatabaseSync(":memory:");
principal.exec(operacao);
principal.exec(cupons);
principal.exec(semComentario(ler("schema-lojas.sql")));
principal.exec(semComentario(ler("schema-acesso.sql")));

/* Prudente: banco próprio, com cupons */
const prudente = new DatabaseSync(":memory:");
prudente.exec(operacao);
prudente.exec(cupons);

/* Jardim Silvina: banco próprio, SEM o schema de cupons */
const silvina = new DatabaseSync(":memory:");
silvina.exec(operacao);

/* Farmácia de outro dono */
const outra = new DatabaseSync(":memory:");
outra.exec(operacao);
outra.exec(cupons);

principal.exec(`
    INSERT INTO lojas (slug, nome, cidade, uf, ativo, criado_em) VALUES
      ('prudente-01',  'Drogaria Mais Barato', 'São Bernardo do Campo', 'SP', 1, '2099-01-01 00:00:00'),
      ('mb-jdsilvina', 'Drogaria Mais Barato', 'São Bernardo do Campo', 'SP', 1, '2099-01-02 00:00:00'),
      ('farma-centro', 'Farmácia do Centro',   'Cuiabá',                'MT', 1, '2099-01-03 00:00:00');
    INSERT INTO lojas_acesso (slug, banco, prefixo_r2) VALUES
      ('prudente-01',  'DB_PRUDENTE_01',  'prudente-01'),
      ('mb-jdsilvina', 'DB_MB_JDSILVINA', 'mb-jdsilvina'),
      ('farma-centro', 'DB_FARMA_CENTRO', 'farma-centro');
`);

const AGORA = Date.now();
principal.exec(`INSERT INTO cupons (codigo, tipo, valor, minimo, limite_pessoa, ativo, criado_em)
                VALUES ('REDE10', 'valor', 10, 30, 1, 1, ${AGORA})`);
prudente.exec(`INSERT INTO cupons (codigo, tipo, valor, minimo, limite_pessoa, ativo, criado_em)
               VALUES ('SOPRUDENTE', 'valor', 5, 0, 0, 1, ${AGORA})`);

const env = {
    DB: fingirD1(principal),
    DB_PRUDENTE_01: fingirD1(prudente),
    DB_MB_JDSILVINA: fingirD1(silvina),
    DB_FARMA_CENTRO: fingirD1(outra),
    PAINEL_KEY: "x", DONO_KEY: "y"
};

let ip = 10;
function publico(caminho, corpo) {
    return worker.fetch(new Request("https://exemplo.workers.dev" + caminho, {
        method: "POST",
        headers: { "Content-Type": "application/json", "CF-Connecting-IP": "10.0.0." + (ip++) },
        body: JSON.stringify(corpo)
    }), env).then((r) => r.json());
}

const validar = (loja, codigo, telefone = "") =>
    publico(`/cupom/validar?loja=${loja}`, { codigo, subtotal: 50, frete: 5, telefone });

const pedir = (loja, ref, codigo, telefone = "11954664429") => publico(`/pedidos?loja=${loja}`, {
    ref, cliente: "Maria", telefone, entrega: "Entrega", endereco: "Rua Tal, 10", pagamento: "Pix",
    subtotal: 50, frete: 5, total: 55, cupom: codigo,
    itens: [{ ean: "7891106000888", codigo: "1", descricao: "Dipirona", qtd: 1, preco: 50 }]
});

const usos = (db, codigo) => db.prepare(`SELECT usos FROM cupons WHERE codigo = ?`).get(codigo)?.usos;
const linhasUso = (db) => db.prepare(`SELECT COUNT(*) AS n FROM cupom_usos`).get().n;
const temPedido = (db, ref) => !!db.prepare(`SELECT 1 FROM pedidos WHERE ref = ?`).get(ref);

console.log("\n1. cupom da principal num pedido da Prudente");
{
    const v = await validar("prudente-01", "rede10");
    conferir("carrinho da Prudente aceita o cupom da rede", v.valido === true && v.desconto === 10, JSON.stringify(v));

    const r = await pedir("prudente-01", "P-001", "REDE10");
    conferir("pedido aceito com o desconto", r.sucesso && r.cupom === "REDE10" && r.desconto === 10 && r.total === 45,
        JSON.stringify(r));
    conferir("pedido gravado no banco da PRUDENTE", temPedido(prudente, "P-001") && !temPedido(principal, "P-001"));
    conferir("uso contado no banco da PRINCIPAL", usos(principal, "REDE10") === 1 && linhasUso(principal) === 1,
        `usos=${usos(principal, "REDE10")} linhas=${linhasUso(principal)}`);
    conferir("nada gravado nos cupons da Prudente", linhasUso(prudente) === 0);
}

console.log("\n2. reenvio do mesmo pedido");
{
    await pedir("prudente-01", "P-001", "REDE10");
    conferir("não gasta outro uso", usos(principal, "REDE10") === 1 && linhasUso(principal) === 1,
        `usos=${usos(principal, "REDE10")}`);
}

console.log("\n3. uma vez por pessoa vale na rede inteira");
{
    const v = await validar("mais-barato", "REDE10", "11954664429");
    conferir("mesmo telefone na principal: recusado", v.valido === false && /já usou/i.test(v.motivo), JSON.stringify(v));
    const r = await pedir("prudente-01", "P-002", "REDE10");
    conferir("segundo pedido entra, mas sem desconto", r.sucesso && r.cupom === null && r.desconto === 0, JSON.stringify(r));
    const outroFone = await validar("prudente-01", "REDE10", "11900000000");
    conferir("outro telefone continua podendo", outroFone.valido === true);
}

console.log("\n4. cupom só da unidade");
{
    const r = await pedir("prudente-01", "P-003", "SOPRUDENTE", "11911111111");
    conferir("vale na Prudente", r.sucesso && r.cupom === "SOPRUDENTE" && r.desconto === 5, JSON.stringify(r));
    conferir("contado na Prudente", usos(prudente, "SOPRUDENTE") === 1 && linhasUso(prudente) === 1);
    const v = await validar("mais-barato", "SOPRUDENTE");
    conferir("não vale na principal", v.valido === false);
}

console.log("\n5. unidade sem o schema de cupons");
{
    const v = await validar("mb-jdsilvina", "REDE10", "11922222222");
    conferir("Jardim Silvina usa o cupom da rede em vez de dar erro", v.valido === true, JSON.stringify(v));
    const r = await pedir("mb-jdsilvina", "S-001", "REDE10", "11922222222");
    conferir("pedido da Jardim Silvina com desconto", r.sucesso && r.desconto === 10, JSON.stringify(r));
    conferir("pedido no banco da Jardim Silvina", temPedido(silvina, "S-001"));
    conferir("uso na principal", usos(principal, "REDE10") === 2, String(usos(principal, "REDE10")));
}

console.log("\n6. farmácia de outro dono");
{
    const v = await validar("farma-centro", "REDE10", "65988880001");
    conferir("não usa o cupom da rede", v.valido === false && /não encontrado/i.test(v.motivo), JSON.stringify(v));
    const r = await pedir("farma-centro", "F-001", "REDE10", "65988880001");
    conferir("pedido sem desconto", r.sucesso && r.desconto === 0, JSON.stringify(r));
    conferir("contador da rede intacto", usos(principal, "REDE10") === 2);
}

console.log(falhas ? `\n${falhas} falha(s).` : "\nTudo certo.");
process.exitCode = falhas ? 1 : 0;
