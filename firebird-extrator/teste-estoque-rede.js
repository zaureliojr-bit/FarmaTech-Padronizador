// Teste do --estoque-rede sem Firebird e sem internet: o banco e os
// workers de estoque são simulados.
//
// Uso: node teste-estoque-rede.js

const Module = require("module");
const { execFileSync } = require("child_process");

if (process.argv[2] === "--filho") {
    // ---- processo filho: roda o extrair.js de verdade, com dublês ----
    const cenario = JSON.parse(process.env.CENARIO);
    const carregar = Module._load;
    Module._load = function (pedido, ...resto) {
        if (pedido === "dotenv") return { config() {} };
        if (pedido === "xlsx") return {};
        if (pedido === "node-firebird") return {
            attach(_o, cb) {
                cb(null, {
                    query(sql, _p, cbq) {
                        console.log("SQL:" + sql.replace(/\s+/g, " ").trim());
                        if (cenario.erroSql) return cbq(new Error("Column unknown ESTOQUE_9"));
                        cbq(null, cenario.linhas);
                    },
                    detach() {}
                });
            }
        };
        return carregar.call(this, pedido, ...resto);
    };
    global.fetch = async (url, opcoes) => {
        const corpo = JSON.parse(opcoes.body);
        console.log("POST:" + JSON.stringify({ url: String(url), chave: opcoes.headers["X-Estoque-Sync-Key"], produtos: corpo.produtos }));
        if (String(url).includes("quebrado")) return { ok: false, status: 500, json: async () => ({ erro: "falhou" }) };
        return { ok: true, json: async () => ({ ok: true, arquivo: "x.json", enviados: corpo.produtos.length }) };
    };
    process.argv = ["node", "extrair.js", ...cenario.args];
    require("./extrair.js");
    return;
}

let falhas = 0;
function conferir(descricao, condicao, detalhe = "") {
    if (condicao) console.log(`  ok   ${descricao}`);
    else { console.log(`  FALHA ${descricao}${detalhe ? "  → " + detalhe : ""}`); falhas++; }
}

const LINHAS = [
    { CODIGO: 10, ESTOQUE_3: 5, ESTOQUE_1: 0, ESTOQUE_2: 2 },
    { CODIGO: 11, ESTOQUE_3: 0, ESTOQUE_1: 4, ESTOQUE_2: 0 },
    { CODIGO: 12, ESTOQUE_3: null, ESTOQUE_1: 1, ESTOQUE_2: 0 }
];

const ENV_BASE = {
    FB_DATABASE: "C:/x.FDB", FB_FILIAL: "3", FB_FILIAIS_REDE: "3,1,2",
    ESTOQUE_SYNC_URL: "https://estoque-oliveira.exemplo.dev/estoque", ESTOQUE_SYNC_KEY: "k3",
    ESTOQUE_SYNC_URL_1: "https://estoque-prudente.exemplo.dev/estoque", ESTOQUE_SYNC_KEY_1: "k1",
    ESTOQUE_SYNC_URL_2: "https://estoque-silvina.exemplo.dev/estoque", ESTOQUE_SYNC_KEY_2: "k2"
};

function rodar(cenario, env = {}) {
    let saida, codigo = 0;
    try {
        saida = execFileSync(process.execPath, [__filename, "--filho"], {
            env: { ...process.env, ...ENV_BASE, ...env, CENARIO: JSON.stringify(cenario) },
            encoding: "utf8", stdio: ["ignore", "pipe", "pipe"]
        });
    } catch (e) { saida = (e.stdout || "") + (e.stderr || ""); codigo = e.status; }
    const posts = saida.split("\n").filter(l => l.startsWith("POST:")).map(l => JSON.parse(l.slice(5)));
    const sql = (saida.split("\n").find(l => l.startsWith("SQL:")) || "").slice(4);
    return { saida, codigo, posts, sql };
}

console.log("1. publica as três filiais, cada uma no seu destino");
{
    const r = rodar({ args: ["--estoque-rede"], linhas: LINHAS });
    conferir("uma consulta só, com as três colunas",
        /ESTOQUE_3 AS ESTOQUE_3, P\.ESTOQUE_1 AS ESTOQUE_1, P\.ESTOQUE_2 AS ESTOQUE_2/.test(r.sql), r.sql);
    conferir("três publicações", r.posts.length === 3, r.saida);
    const por = Object.fromEntries(r.posts.map(p => [p.chave, p]));
    conferir("matriz usa o destino sem número", por.k3 && por.k3.url.includes("oliveira"));
    conferir("Prudente no destino dela", por.k1 && por.k1.url.includes("prudente"));
    conferir("Jardim Silvina no destino dela", por.k2 && por.k2.url.includes("silvina"));
    conferir("saldos da coluna certa (Prudente)",
        JSON.stringify(por.k1.produtos) === JSON.stringify([{ codigo: 10, estoque: 0 }, { codigo: 11, estoque: 4 }, { codigo: 12, estoque: 1 }]),
        JSON.stringify(por.k1.produtos));
    conferir("saldo nulo vai nulo", por.k3.produtos[2].estoque === null);
    conferir("sai com código 0", r.codigo === 0, r.saida);
}

console.log("\n2. simulação não publica");
{
    const r = rodar({ args: ["--estoque-rede", "--simulacao"], linhas: LINHAS });
    conferir("nenhum POST", r.posts.length === 0);
    conferir("mostra o resumo de cada filial",
        /\[filial 1\] 3 produtos ativos, 2 com saldo \(5 unidades\)/.test(r.saida), r.saida);
}

console.log("\n3. coluna toda zerada não é publicada");
{
    const linhas = LINHAS.map(l => ({ ...l, ESTOQUE_2: 0 }));
    const r = rodar({ args: ["--estoque-rede"], linhas });
    conferir("as outras duas publicam", r.posts.length === 2 && !r.posts.some(p => p.chave === "k2"));
    conferir("avisa e sai com erro", /\[filial 2\] Nenhum produto com saldo - NÃO publiquei/.test(r.saida) && r.codigo === 1, r.saida);
}

console.log("\n4. configuração e falhas");
{
    let r = rodar({ args: ["--estoque-rede"], linhas: LINHAS }, { FB_FILIAIS_REDE: "3,1,abc" });
    conferir("FB_FILIAIS_REDE inválido: não consulta nem publica",
        r.posts.length === 0 && !r.sql && r.codigo === 1 && /FB_FILIAIS_REDE/.test(r.saida), r.saida);

    r = rodar({ args: ["--estoque-rede"], linhas: LINHAS }, { ESTOQUE_SYNC_URL_2: "", ESTOQUE_SYNC_KEY_2: "" });
    conferir("filial sem destino: as outras publicam, ela falha",
        r.posts.length === 2 && r.codigo === 1 && /\[filial 2\] Falha/.test(r.saida), r.saida);

    r = rodar({ args: ["--estoque-rede"], linhas: LINHAS }, { ESTOQUE_SYNC_URL_1: "https://quebrado.exemplo.dev/estoque" });
    conferir("destino fora do ar não impede as outras",
        r.posts.length === 3 && r.codigo === 1 && /\[filial 1\] Falha.*falhou/.test(r.saida), r.saida);

    r = rodar({ args: ["--estoque-rede"], linhas: LINHAS, erroSql: true });
    conferir("coluna inexistente: erro claro, nada publicado",
        r.posts.length === 0 && r.codigo === 1 && /ESTOQUE_<n>/.test(r.saida), r.saida);
}

console.log("\n5. matriz em PC à parte (FB_FILIAL=0)");
{
    const r = rodar({ args: ["--estoque-rede"], linhas: LINHAS }, {
        FB_FILIAL: "0", ESTOQUE_SYNC_URL: "", ESTOQUE_SYNC_KEY: "",
        ESTOQUE_SYNC_URL_3: "https://estoque-oliveira.exemplo.dev/estoque", ESTOQUE_SYNC_KEY_3: "k3"
    });
    conferir("três publicações, cada uma no destino numerado",
        r.posts.length === 3 && ["k1", "k2", "k3"].every(k => r.posts.some(p => p.chave === k)) && r.codigo === 0, r.saida);

    const sem = rodar({ args: ["--estoque-rede"], linhas: LINHAS }, { FB_FILIAL: "0" });
    conferir("sem destino numerado da 3, não cai no destino sem número",
        sem.posts.length === 2 && !sem.posts.some(p => p.chave === "k3") && sem.codigo === 1, sem.saida);
}

console.log("\n6. o --estoque-vitrine de sempre continua igual");
{
    const r = rodar({ args: ["--estoque-vitrine"], linhas: [{ CODIGO: 10, ESTOQUE: 7 }] });
    conferir("publica no destino sem número",
        r.posts.length === 1 && r.posts[0].chave === "k3" && r.posts[0].produtos[0].estoque === 7, r.saida);
    conferir("lê só a coluna da própria filial", /P\.ESTOQUE_3 AS ESTOQUE,/.test(r.sql), r.sql);
}

console.log(falhas ? `\n${falhas} falha(s)` : "\nTudo certo.");
process.exitCode = falhas ? 1 : 0;
