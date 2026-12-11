// Extrai o catálogo de produtos direto do banco Firebird do Farmax
// (tabela PRODUTOS, cruzada com LABORATORIOS/GRUPOS/CLASSES) e gera
// uma planilha .xlsx com os mesmos nomes de coluna que o FarmaTech
// Padronizador já reconhece - sobe a saída daqui direto no padronizador,
// sem precisar abrir o relatório manual do Farmax.
//
// Uso:
//   1. npm install
//   2. copia .env.example pra .env e preenche com os dados reais
//   3. npm run extrair (ou: node extrair.js)

require("dotenv").config();

const fs = require("fs");
const Firebird = require("node-firebird");
const XLSX = require("xlsx");

// A versão impressa na primeira linha do log.
//
// Existe por um problema prático de campo: o extrator roda como um .exe
// autônomo no PC da farmácia, e atualizar é copiar o arquivo por cima.
// Quando dá ruim ("a aba Estoque está vazia"), a primeira pergunta é
// "qual versão está rodando lá?" - e até aqui a resposta era espiar o
// extracao.log tentando reconhecer frases que mudaram entre as versões.
//
// Uma linha no começo do log responde isso de longe, inclusive numa
// foto do terminal mandada por WhatsApp. Sobe quando o que o extrator
// MANDA pra fora muda (colunas da planilha, fotografia de estoque) -
// não a cada ajuste interno.
const VERSAO = "3.0-beta.5 (catalogo, compras, estoque e estoque da rede)";

console.log(`Extrator DrogaLink ${VERSAO}`);

const FILIAL = Number(process.env.FB_FILIAL);

if (!Number.isInteger(FILIAL) || FILIAL < 0) {
    console.error("FB_FILIAL precisa ser um número inteiro (ver .env). Confira a tabela FILIAIS no banco.");
    process.exit(1);
}

const OPCOES = {
    host: process.env.FB_HOST || "localhost",
    port: Number(process.env.FB_PORT) || 3050,
    database: process.env.FB_DATABASE,
    user: process.env.FB_USER || "SYSDBA",
    password: process.env.FB_PASSWORD || "masterkey",
    lowercase_keys: false
};

if (!OPCOES.database) {
    console.error("Falta FB_DATABASE no .env - caminho do arquivo .FDB.");
    process.exit(1);
}

// FILIAL decide os nomes das colunas de estoque/preço/custo (ESTOQUE_3,
// PRECO_VENDA_3...) - não dá pra amarrar nome de coluna como parâmetro
// no Firebird, por isso o número entra direto na string. Já validado
// acima que é um inteiro, então não abre brecha de SQL injection.
const sufixo = (campo) => FILIAL === 0 ? campo : `${campo}_${FILIAL}`;

const CONSULTA = `
    SELECT
        P.CD_PRODUTO                    AS CODIGO,
        P.CODIGO_BARRAS_1               AS EAN,
        P.DESCRICAO                     AS DESCRICAO,
        L.NOME                          AS LABORATORIO,
        G.DESCRICAO                     AS CATEGORIA,
        C.DESCRICAO                     AS CLASSE,
        P.${sufixo("PRECO_VENDA")}      AS PRECO_VENDA,
        P.${sufixo("PRECO_PROMOCAO")}   AS PRECO_PROMOCAO,
        P.${sufixo("CUSTO_UNITARIO")}   AS PRECO_CUSTO,
        P.${sufixo("ESTOQUE")}          AS ESTOQUE
    FROM PRODUTOS P
    LEFT JOIN LABORATORIOS L ON L.CD_LABORATORIO = P.CD_LABORATORIO
    LEFT JOIN GRUPOS G ON G.CD_GRUPO = P.CD_GRUPO
    LEFT JOIN CLASSES C ON C.CD_CLASSE = P.CD_CLASSE
    WHERE P.STATUS = 'A'
      AND P.${sufixo("ESTOQUE")} > 0
    ORDER BY P.CD_PRODUTO
`;

// ---------------------------------------------------------------------
// A segunda consulta: estoque e giro
// ---------------------------------------------------------------------
//
// É a MESMA tabela da de cima, com uma diferença de uma linha - e essa
// linha é o problema inteiro. A consulta do catálogo termina com
// ESTOQUE > 0, porque não se mostra no site o que não dá pra vender.
//
// Só que ruptura É o produto com estoque zero. A consulta que alimenta
// o site descarta, por definição, tudo que a análise de ruptura precisa
// ver. Por isso são duas consultas e não um ajuste naquela: mexer lá
// encheria a vitrine de produto esgotado.
//
// Traz menos colunas de propósito: nome de laboratório e categoria não
// entram em conta nenhuma de giro, e são o grosso dos bytes de 6.800
// linhas saindo pela internet de uma farmácia.
//
// FB_COLUNA_MINIMO e FB_COLUNA_VALIDADE ficam vazias por padrão. Nem
// toda instalação do Farmax tem essas colunas, e pedir uma coluna que
// não existe derruba a consulta INTEIRA - levando junto o estoque, que
// é o que importa. Quem souber que tem, preenche no .env e ganha o
// ponto de reposição e o encalhe perto do vencimento.
const COLUNA_MINIMO = (process.env.FB_COLUNA_MINIMO || "").trim();
const COLUNA_VALIDADE = (process.env.FB_COLUNA_VALIDADE || "").trim();

function colunaOpcional(nome, apelido) {
    // Só nome de coluna: isto entra direto no SQL, e nome de coluna não
    // dá pra passar como parâmetro no Firebird.
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(nome)) return `NULL AS ${apelido}`;
    return `P.${nome} AS ${apelido}`;
}

const CONSULTA_ESTOQUE = `
    SELECT
        P.CODIGO_BARRAS_1               AS EAN,
        P.CD_PRODUTO                    AS CODIGO,
        P.DESCRICAO                     AS DESCRICAO,
        P.${sufixo("ESTOQUE")}          AS ESTOQUE,
        P.${sufixo("CUSTO_UNITARIO")}   AS CUSTO,
        P.${sufixo("PRECO_VENDA")}      AS PRECO,
        ${colunaOpcional(COLUNA_MINIMO, "MINIMO")},
        ${colunaOpcional(COLUNA_VALIDADE, "VALIDADE")}
    FROM PRODUTOS P
    WHERE P.STATUS = 'A'
    ORDER BY P.CD_PRODUTO
`;

// Nomes de coluna que o padronizador já reconhece sozinho
// (ver frontend/src/utils/camposPadrao.js) - não precisa mexer em
// nada do lado do padronizador, só subir o arquivo que sai daqui.
function paraLinhaPlanilha(linha) {

    return {
        "Código": linha.CODIGO,
        "EAN": linha.EAN,
        "Descrição": linha.DESCRICAO,
        "Laboratório": linha.LABORATORIO,
        "Categoria": linha.CATEGORIA,
        "Classe": linha.CLASSE,
        "Preço Venda": linha.PRECO_VENDA,
        "Promoção": linha.PRECO_PROMOCAO,
        "Preço Custo": linha.PRECO_CUSTO,
        "Estoque": linha.ESTOQUE
    };

}

// Manda o .xlsx pro mesmo worker que já hospeda as imagens (rotas
// /extracao* do imagens-proxy) - o painel do site, ao abrir, vê que
// tem uma extração nova esperando e avisa com um botão "Importar
// agora", sem precisar arrastar o arquivo manualmente. Se UPLOAD_URL
// não estiver configurado, só pula essa parte - o arquivo local
// continua sendo gerado normalmente.
async function enviarParaPainel(caminhoArquivo) {

    const uploadUrl = (process.env.UPLOAD_URL || "").trim().replace(/\/+$/, "");

    if (!uploadUrl) {
        console.log("UPLOAD_URL não configurado no .env - o arquivo só ficou salvo localmente (não avisei o painel).");
        return;
    }

    // .trim() - um espaço ou caractere invisível sobrando no valor
    // (ex.: de copiar/colar) quebra o cabeçalho HTTP com um erro que
    // não deixa óbvio a causa ("Invalid character in header content").
    const uploadKey = (process.env.UPLOAD_KEY || "").trim();

    const bytes = fs.readFileSync(caminhoArquivo);

    try {

        const resposta = await fetch(`${uploadUrl}/extracao?nome=${encodeURIComponent(caminhoArquivo)}`, {
            method: "POST",
            headers: {
                "Content-Type": "application/octet-stream",
                "X-Imagens-Key": uploadKey
            },
            body: bytes
        });

        if (!resposta.ok) {
            const corpo = await resposta.text().catch(() => "");
            console.error(`Não consegui avisar o painel (HTTP ${resposta.status}): ${corpo}`);
            return;
        }

        console.log("Painel avisado - a extração já aparece lá esperando um clique em \"Importar agora\".");

    } catch (erro) {

        console.error("Não consegui avisar o painel:", erro.message);

    }

}

// Manda a fotografia do estoque pro pedidos-proxy, que guarda no banco
// DA FARMÁCIA e calcula giro comparando com a fotografia de ontem.
//
// A data vai junto, e é a data LOCAL daqui. Uma extração às 22h em
// Cuiabá é do dia 14 pra quem trabalha na farmácia e seria do dia 15 em
// UTC - o relatório tem que bater com o calendário de quem lê.
async function enviarEstoque(linhas) {

    const url = (process.env.ESTOQUE_URL || "").trim().replace(/\/+$/, "");

    if (!url) {
        console.log("ESTOQUE_URL não configurado no .env - não mandei a fotografia de estoque (o catálogo não depende disso).");
        return;
    }

    const chave = (process.env.ESTOQUE_KEY || "").trim();
    const loja = (process.env.ESTOQUE_LOJA || "").trim();

    const agora = new Date();
    const dia = [
        agora.getFullYear(),
        String(agora.getMonth() + 1).padStart(2, "0"),
        String(agora.getDate()).padStart(2, "0")
    ].join("-");

    const comoData = (v) => {
        if (!v) return null;
        const d = v instanceof Date ? v : new Date(v);
        return isNaN(d) ? null : d.toISOString().slice(0, 10);
    };

    const produtos = linhas.map((l) => ({
        ean: String(l.EAN || "").trim(),
        codigo: l.CODIGO,
        descricao: l.DESCRICAO,
        estoque: l.ESTOQUE,
        custo: l.CUSTO,
        preco: l.PRECO,
        minimo: l.MINIMO,
        validade: comoData(l.VALIDADE)
    }));

    // Em pedaços porque o worker recusa envio grande demais - e porque
    // um erro de rede no meio de 6.800 produtos custa um pedaço, não a
    // extração inteira. Cada pedaço é atômico do lado de lá.
    const TAMANHO = 1000;
    let enviados = 0;
    let movimentos = 0;

    for (let i = 0; i < produtos.length; i += TAMANHO) {

        const pedaco = produtos.slice(i, i + TAMANHO);

        try {

            const resposta = await fetch(`${url}/estoque`, {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    "X-Painel-Key": chave,
                    ...(loja ? { "X-Painel-Loja": loja } : {})
                },
                body: JSON.stringify({ dia, produtos: pedaco })
            });

            if (!resposta.ok) {
                const corpo = await resposta.text().catch(() => "");
                console.error(`Estoque: o worker recusou o pedaço ${i / TAMANHO + 1} (HTTP ${resposta.status}): ${corpo}`);
                return;
            }

            const dados = await resposta.json().catch(() => ({}));
            enviados += dados.gravados || 0;
            movimentos += dados.movimentos || 0;

        } catch (erroRede) {
            console.error("Estoque: não consegui falar com o worker:", erroRede.message);
            return;
        }

    }

    console.log(`Estoque do dia ${dia} enviado: ${enviados} produtos, ${movimentos} com movimento desde a última extração.`);

    if (movimentos === 0 && enviados > 0) {
        // Primeira extração da vida: não há "ontem" pra comparar, e é
        // esperado. Dito aqui pra ninguém achar que não funcionou.
        console.log("Nenhum movimento ainda - se esta foi a primeira extração, é o esperado: o giro começa a aparecer amanhã.");
    }

}

async function sincronizarEstoqueVitrine(linhas,
    url = process.env.ESTOQUE_SYNC_URL, chave = process.env.ESTOQUE_SYNC_KEY, rotulo = "") {

    try {
        const destino = new URL((url || "").trim());
        chave = (chave || "").trim();
        if (destino.protocol !== "https:" || destino.pathname !== "/estoque" || !chave) {
            throw new Error("Configure a URL HTTPS de estoque e a chave da filial.");
        }
        if (!linhas?.length) throw new Error("A consulta de estoque não trouxe produtos.");
        const produtos = linhas.map(linha => ({
            codigo: linha.CODIGO,
            estoque: linha.ESTOQUE == null ? null : Number(linha.ESTOQUE)
        }));
        const resposta = await fetch(destino, {
            method: "POST",
            headers: { "Content-Type": "application/json", "X-Estoque-Sync-Key": chave },
            body: JSON.stringify({ produtos }),
            signal: AbortSignal.timeout(60000),
            redirect: "error"
        });
        const dados = await resposta.json().catch(() => null);
        if (!resposta.ok || !dados?.ok) throw new Error(dados?.erro || `HTTP ${resposta.status}`);
        console.log(`${rotulo}Estoque da vitrine confirmado em ${dados.arquivo}: ${dados.enviados} saldos recebidos.`);
        return true;
    } catch (erro) {
        console.error(`${rotulo}Falha na sincronização da vitrine:`, erro.message);
        process.exitCode = 1;
        return false;
    }
}

// ---------------------------------------------------------------------
// Estoque da rede inteira, lido na matriz (--estoque-rede)
// ---------------------------------------------------------------------
//
// Lojas interligadas no Farmax gravam o saldo de cada filial no MESMO
// banco, cada uma na sua coluna (ESTOQUE_1, ESTOQUE_2, ESTOQUE_3). Então
// o PC da matriz lê as três numa consulta só e publica cada saldo no
// worker de estoque daquela filial - o mesmo destino que o
// --estoque-vitrine de cada loja usava. As filiais deixam de precisar de
// extrator ligado (e de PC ligado) pra vitrine ficar em dia.
//
// No .env da matriz:
//   FB_FILIAIS_REDE=3,1,2                 filiais a publicar
//   ESTOQUE_SYNC_URL_<n> / _KEY_<n>       destino de cada uma (os mesmos
//                                         valores do .env daquela loja)
// Para a própria FB_FILIAL valem também ESTOQUE_SYNC_URL/KEY sem número.
//
// --simulacao lê e mostra o resumo de cada filial sem publicar nada.
//
// Trava: filial cuja coluna veio sem NENHUM produto com saldo não é
// publicada - isso é coluna errada ou banco não interligado, e publicar
// zeraria a vitrine inteira daquela loja.
function filiaisDaRede() {
    const lista = String(process.env.FB_FILIAIS_REDE || "")
        .split(",").map(t => t.trim()).filter(Boolean).map(Number);
    if (!lista.length || lista.some(n => !Number.isInteger(n) || n < 1 || n > 99)
        || new Set(lista).size !== lista.length) {
        throw new Error("Configure FB_FILIAIS_REDE no .env (ex.: 3,1,2) - números das filiais na tabela FILIAIS.");
    }
    return lista;
}

function consultaEstoqueRede(filiais) {
    // Os números já foram validados como inteiros: entram direto no SQL,
    // como no sufixo() lá em cima.
    return `
    SELECT
        P.CD_PRODUTO                    AS CODIGO,
        ${filiais.map(n => `P.ESTOQUE_${n} AS ESTOQUE_${n}`).join(",\n        ")}
    FROM PRODUTOS P
    WHERE P.STATUS = 'A'
    ORDER BY P.CD_PRODUTO
`;
}

async function publicarEstoqueDaRede(linhas, filiais) {
    const simulacao = process.argv.includes("--simulacao");
    if (!linhas?.length) throw new Error("A consulta de estoque não trouxe produtos.");

    for (const n of filiais) {
        const rotulo = `[filial ${n}] `;
        const daFilial = linhas.map(l => ({ CODIGO: l.CODIGO, ESTOQUE: l[`ESTOQUE_${n}`] }));
        const comSaldo = daFilial.filter(l => Number(l.ESTOQUE) > 0);
        const unidades = comSaldo.reduce((t, l) => t + Number(l.ESTOQUE), 0);
        console.log(`${rotulo}${daFilial.length} produtos ativos, ${comSaldo.length} com saldo (${Math.round(unidades)} unidades).`);

        if (!comSaldo.length) {
            console.error(`${rotulo}Nenhum produto com saldo - NÃO publiquei. Confira se a coluna ESTOQUE_${n} é mesmo desta filial e se o banco da matriz está interligado.`);
            process.exitCode = 1;
            continue;
        }
        if (simulacao) {
            const amostra = comSaldo.slice(0, 3).map(l => `${l.CODIGO}=${l.ESTOQUE}`).join(", ");
            console.log(`${rotulo}Simulação: nada publicado. Amostra: ${amostra}`);
            continue;
        }

        const propria = n === FILIAL;
        const url = process.env[`ESTOQUE_SYNC_URL_${n}`] || (propria ? process.env.ESTOQUE_SYNC_URL : "");
        const chave = process.env[`ESTOQUE_SYNC_KEY_${n}`] || (propria ? process.env.ESTOQUE_SYNC_KEY : "");
        await sincronizarEstoqueVitrine(daFilial, url, chave, rotulo);
    }
}



 // Piloto administrativo: somente leitura, sem envio para a vitrine.
async function exportarCompras(db) {
    const dias = Number(process.env.COMPRAS_DIAS || "90");
    if (!Number.isInteger(dias) || dias < 1 || dias > 366 || FILIAL < 1)
        throw new Error("Configure FB_FILIAL real e COMPRAS_DIAS entre 1 e 366.");
    const isolation = Firebird.ISOLATION_READ_COMMITTED_READ_ONLY;
    if (isolation == null) throw new Error("Driver sem isolamento somente leitura.");
    const tx = await new Promise((resolve, reject) =>
        db.transaction(isolation, (err, t) => err ? reject(err) : resolve(t)));
    const query = (sql) => new Promise((resolve, reject) =>
        tx.query(sql, [], (err, rows) => err ? reject(err) : resolve(rows)));
    // Ambos os números foram validados como inteiros; evita inferência DATE no parâmetro do driver.
    const filtro = `C.CD_FILIAL = ${FILIAL} AND C.DT_ENTRADA >= CURRENT_DATE - ${dias} AND C.DT_ENTRADA <= CURRENT_DATE`;
    let notas, itens, janela;
    try {
        const datas = await query(`SELECT CAST(CURRENT_DATE - ${dias} AS VARCHAR(10)) AS INICIO, CAST(CURRENT_DATE AS VARCHAR(10)) AS FIM FROM RDB$DATABASE`);
        janela = { inicio: String(datas[0].INICIO).trim(), fim: String(datas[0].FIM).trim() };
        console.log("Compras: consultando notas...");
        notas = await query(`SELECT C.CD_COMPRAS, C.CD_FILIAL, C.CD_DISTRIBUIDOR, D.NOME AS FORNECEDOR, D.CNPJ AS CNPJ_FORNECEDOR, C.DT_PEDIDO, C.DT_ENTRADA, C.DT_EMISSAO, C.NOTA_FISCAL, C.SERIE_NOTA_FISCAL, C.CHAVENFE, C.STATUS, C.CD_CFOP, C.BONIFICACAO, C.TRANSFERENCIA, C.CONSIGNACAO, C.TOTAL_NOTA, C.VL_TOTALPRODUTOS, C.VL_DESCONTO_NOTA, C.VL_FRETE, C.VL_SEGURO, C.OUTRAS_DESPESAS, C.VL_IPI, C.ICM_VALORSUBST, C.CD_USUARIO_CRIACAO, C.CD_USUARIO_CONCLUSAO FROM COMPRAS C LEFT JOIN DISTRIBUIDORES D ON D.CD_DISTRIBUIDOR = C.CD_DISTRIBUIDOR WHERE ${filtro} ORDER BY C.CD_COMPRAS`);
        console.log("Compras: consultando itens...");
        itens = await query(`SELECT I.CD_ITENS_COMPRA, I.CD_COMPRAS, I.CD_FILIAL, I.ID_PRODUTO, I.CD_PRODUTO, I.CODIGO_BARRAS, I.DESCRICAO, I.QUANTIDADE, I.QT_EMBALAGEM, I.UNIDADE, I.VL_UNITARIO, I.VL_DESCONTO, I.VL_TOTAL, I.CUSTO_APLICADO, I.ULTIMOCUSTO, I.NOVO_CUSTO, I.VALOR_FRETE, I.VALOR_SEGURO, I.VALOR_OUTRASDESPESAS, I.VL_IPI, I.VALORICMSSUBTITUICAO, I.CFOP, I.LOTE, I.SALDO, I.ESTOQUE_MINIMO, I.ESTOQUE_MAXIMO, P.CD_CLASSE AS CD_CLASSE, CL.DESCRICAO AS CLASSE FROM ITENS_COMPRA I JOIN COMPRAS C ON C.CD_COMPRAS = I.CD_COMPRAS AND C.CD_FILIAL = I.CD_FILIAL LEFT JOIN PRODUTOS P ON P.ID_PRODUTO = I.ID_PRODUTO LEFT JOIN CLASSES CL ON CL.CD_CLASSE = P.CD_CLASSE WHERE ${filtro} ORDER BY I.CD_COMPRAS, I.CD_ITENS_COMPRA`);
    } finally {
        await new Promise((resolve, reject) => tx.rollback(err => err ? reject(err) : resolve()));
    }
    // Mantém todos os status e itens originais; não deduz comprador nem elimina linhas.
    const ids = new Set();
    let idsAusentes = 0, idsRepetidos = 0;
    for (const i of itens) {
        if (i.CD_ITENS_COMPRA == null) { idsAusentes++; continue; }
        const k = [i.CD_FILIAL, i.CD_COMPRAS, i.CD_ITENS_COMPRA].join(":");
        if (ids.has(k)) idsRepetidos++;
        ids.add(k);
    }
    const payload = { schema: 1, filial: FILIAL, dias, extraido_em: new Date().toISOString(), diagnostico: { idsAusentes, idsRepetidos }, notas, itens };
    const saida = "compras_piloto_filial_" + FILIAL + ".json";
    const tmp = saida + ".tmp";
    fs.writeFileSync(tmp, JSON.stringify(payload, null, 2), { encoding: "utf8" });
    fs.renameSync(tmp, saida);
    console.log("Compras piloto: " + notas.length + " notas, " + itens.length + " itens. Arquivo local: " + saida);
    console.log("IDs ausentes: " + idsAusentes + "; IDs repetidos: " + idsRepetidos);
    const classificados = itens.filter(i => i.CD_CLASSE != null && String(i.CLASSE ?? "").trim()).length;
    console.log("Classes Farmax: " + classificados + "/" + itens.length + " itens classificados; " + (itens.length - classificados) + " sem classe.");
    if (process.argv.includes("--enviar-compras") || process.argv.includes("--enviar-compras-incremental")) {
        if (idsAusentes || idsRepetidos) throw new Error("IDs inválidos; envio bloqueado.");
        if (process.argv.includes("--enviar-compras-incremental")) {
            if (process.argv.includes("--enviar-compras")) throw new Error("Escolha apenas um modo de envio.");
            await enviarComprasIncremental(payload, janela);
        } else await enviarCompras(payload);
    }
}

// O servidor é a fonte de verdade dos hashes conhecidos; não depende de cache local.
function canonCompras(v) {
    if (Array.isArray(v)) return "[" + v.map(canonCompras).join(",") + "]";
    if (v !== null && typeof v === "object") return "{" + Object.keys(v).sort().map(k => JSON.stringify(k) + ":" + canonCompras(v[k])).join(",") + "}";
    return JSON.stringify(v);
}
async function enviarComprasIncremental(payload, janela) {
    const destino = new URL((process.env.COMPRAS_URL || "").trim());
    const chave = (process.env.COMPRAS_KEY || "").trim();
    if (destino.protocol !== "https:" || destino.pathname !== "/" || destino.search || destino.hash || destino.username || destino.password || !chave)
        throw new Error("Configure COMPRAS_URL HTTPS e COMPRAS_KEY exclusiva da filial.");
    if (!janela || !/^\d{4}-\d{2}-\d{2}$/.test(janela.inicio) || !/^\d{4}-\d{2}-\d{2}$/.test(janela.fim)) throw new Error("Janela de compras inválida.");
    const crypto = require("crypto"), lote = crypto.randomUUID(), compras = new Map();
    for (const original of payload.notas) {
        const nota = JSON.parse(JSON.stringify(original)), compra = nota.CD_COMPRAS;
        if (nota.CD_FILIAL !== FILIAL || !Number.isSafeInteger(compra) || compra < 1 || compras.has(compra)) throw new Error("Nota inválida ou repetida.");
        compras.set(compra, { nota, itens: [] });
    }
    for (const original of payload.itens) {
        const i = JSON.parse(JSON.stringify(original)), r = compras.get(i.CD_COMPRAS);
        if (!r || i.CD_FILIAL !== FILIAL) throw new Error("Item sem nota correspondente.");
        r.itens.push(i);
    }
    const registros = [];
    for (const [compra, r] of compras) {
        r.itens.sort((a,b)=>a.CD_ITENS_COMPRA-b.CD_ITENS_COMPRA);
        r.hash = crypto.createHash("sha256").update(canonCompras({nota:r.nota,itens:r.itens}),"utf8").digest("hex");
        registros.push({ compra, hash:r.hash });
    }
    async function post(rota,dados) {
        const body=JSON.stringify({lote,...dados});
        if(Buffer.byteLength(body,"utf8")>500000)throw new Error("Compra excede limite de envio; lote não publicado.");
        const resp=await fetch(new URL("/compras/inc/"+rota,destino),{method:"POST",headers:{"Content-Type":"application/json",Authorization:"Bearer "+chave},body,signal:AbortSignal.timeout(60000),redirect:"error"});
        const r=await resp.json().catch(()=>null);
        if(!resp.ok||!r?.ok)throw new Error("Compras incremental: "+rota+" HTTP "+resp.status);
        return r;
    }
    await post("iniciar",{filial:FILIAL,extraido_em:payload.extraido_em,...janela,quantidade:registros.length});
    let enviados=0;
    for(let i=0;i<registros.length;i+=40){
        const bloco=registros.slice(i,i+40), resposta=await post("manifesto",{registros:bloco});
        if(!Array.isArray(resposta.faltantes)||new Set(resposta.faltantes).size!==resposta.faltantes.length||resposta.faltantes.some(k=>!bloco.some(r=>r.compra===k)))throw new Error("Manifesto retornado inválido.");
        for(const compra of resposta.faltantes){await post("conteudo",compras.get(compra));enviados++;}
        console.log("Compras incremental: "+Math.min(i+40,registros.length)+"/"+registros.length+" verificadas, "+enviados+" enviadas.");
    }
    await post("concluir",{});
    console.log("Lote incremental publicado: "+enviados+" novas/alteradas, "+(registros.length-enviados)+" reaproveitadas.");
}

async function enviarCompras(payload) {
    const destino = new URL((process.env.COMPRAS_URL || "").trim());
    const chave = (process.env.COMPRAS_KEY || "").trim();
    if (destino.protocol !== "https:" || destino.pathname !== "/" || destino.search || destino.hash || destino.username || destino.password || !chave)
        throw new Error("Configure COMPRAS_URL HTTPS na raiz e COMPRAS_KEY exclusiva da filial.");
    const lote = require("crypto").randomUUID();
    const post = async (rota, dados) => {
        const resp = await fetch(new URL(rota, destino), {
            method: "POST", headers: { "Content-Type": "application/json", Authorization: "Bearer " + chave },
            body: JSON.stringify({ lote, ...dados }), signal: AbortSignal.timeout(60000), redirect: "error"
        });
        const r = await resp.json().catch(() => null);
        if (!resp.ok || !r?.ok) throw new Error("Compras: " + rota + " HTTP " + resp.status);
    };
    await post("/compras/iniciar", { filial: FILIAL, extraido_em: payload.extraido_em, notas: payload.notas.length, itens: payload.itens.length });
    for (const tipo of ["notas", "itens"]) {
        for (let i = 0; i < payload[tipo].length; i += 100)
            await post("/compras/parte", { tipo, pos: i / 100, dados: payload[tipo].slice(i, i + 100) });
    }
    await post("/compras/concluir", {});
    console.log("Compras: lote publicado no banco administrativo.");
}

async function sincronizarCatalogo(linhas) {
    try {
        const destino = new URL((process.env.CATALOGO_URL || "").trim());
        const chave = (process.env.CATALOGO_KEY || "").trim();
        if (![1,2,3].includes(FILIAL) || destino.protocol !== "https:" ||
            destino.hostname !== "drogalink-catalogo-proxy.zaureliojr.workers.dev" ||
            destino.pathname !== "/catalogo" || destino.username || destino.password ||
            destino.search || destino.hash || !chave)
            throw new Error("Configure CATALOGO_URL, CATALOGO_KEY e FB_FILIAL.");
        if (process.argv.includes("--publicar") && process.argv.includes("--simulacao"))
            throw new Error("Escolha publicar ou simular, nao ambos.");
        const simulacao = !process.argv.includes("--publicar");
        const produtos = [];
        let ignorados = 0;
        for (const l of linhas || []) {
            const codigo = String(l.CODIGO ?? "").trim();
            const ean = String(l.EAN ?? "").trim();
            const precoVenda = l.PRECO_VENDA == null ? NaN : Number(l.PRECO_VENDA);
            const precoPromocao = Number(l.PRECO_PROMOCAO ?? 0);
            if (!codigo || !ean || !Number.isFinite(precoVenda) || precoVenda <= 0 ||
                !Number.isFinite(precoPromocao) || precoPromocao < 0 || precoPromocao > precoVenda) {
                ignorados++;
                continue;
            }
            produtos.push({ codigo, ean, precoVenda, precoPromocao });
        }
        if (!produtos.length) throw new Error("Nenhum produto valido.");
        if (ignorados && !simulacao) throw new Error("Extracao contem " + ignorados + " linhas invalidas; publicacao bloqueada.");
        destino.searchParams.set("filial", String(FILIAL));
        const resp = await fetch(destino, {
            method: "POST",
            headers: { "Content-Type": "application/json", "X-Catalogo-Key": chave },
            body: JSON.stringify({ filial: FILIAL, simulacao, produtos }),
            signal: AbortSignal.timeout(120000),
            redirect: "error"
        });
        const dados = await resp.json().catch(() => null);
        if (!resp.ok || !dados?.ok) throw new Error(dados?.erro || "HTTP " + resp.status);
        console.log(JSON.stringify({ ...dados, ignorados }, null, 2));
        console.log(simulacao ? "Simulacao concluida; nenhum preco publicado." : "Catalogo: operacao confirmada.");
    } catch (erro) {
        console.error("Falha no catalogo:", erro.message);
        process.exitCode = 1;
    }
}

Firebird.attach(OPCOES, (erro, db) => {

    if (erro) {

        console.error("Não consegui conectar no Firebird:", erro.message);
        console.error("Confere: Firebird rodando, caminho do arquivo, usuário/senha no .env.");
        process.exit(1);

    }

    if (process.argv.includes("--compras")) {
        exportarCompras(db).catch(erro => {
            console.error("Falha na extração de compras:", erro.message);
            process.exitCode = 1;
        }).finally(() => db.detach());
        return;
    }

    if (process.argv.includes("--catalogo")) {
        db.query(CONSULTA, [], async (erroConsulta, linhas) => {
            db.detach();
            if (erroConsulta) {
                console.error("Falha na consulta de catalogo:", erroConsulta.message);
                process.exitCode = 1;
                return;
            }
            await sincronizarCatalogo(linhas);
        });
        return;
    }

    if (process.argv.includes("--estoque-rede")) {
        let filiais;
        try { filiais = filiaisDaRede(); }
        catch (erroConfig) {
            db.detach();
            console.error(erroConfig.message);
            process.exitCode = 1;
            return;
        }
        db.query(consultaEstoqueRede(filiais), [], async (erroEstoque, linhas) => {
            db.detach();
            if (erroEstoque) {
                console.error("Não consegui ler o estoque da rede:", erroEstoque.message);
                console.error("Confere FB_FILIAIS_REDE: cada número precisa ter a coluna ESTOQUE_<n> na tabela PRODUTOS.");
                process.exitCode = 1;
                return;
            }
            try { await publicarEstoqueDaRede(linhas, filiais); }
            catch (erroRede) { console.error(erroRede.message); process.exitCode = 1; }
        });
        return;
    }

    if (process.argv.includes("--estoque-vitrine")) {
        db.query(CONSULTA_ESTOQUE, [], async (erroEstoque, linhas) => {
            db.detach();
            if (erroEstoque) {
                console.error("Não consegui ler o estoque:", erroEstoque.message);
                process.exitCode = 1;
                return;
            }
            await sincronizarEstoqueVitrine(linhas);
        });
        return;
    }

    // node-firebird 2.x exige o array de parâmetros (mesmo vazio) -
    // sem ele, versões antigas aceitavam só consulta+callback.
    db.query(CONSULTA, [], async (erroConsulta, linhas) => {

        // A consulta de estoque roda ANTES do detach, na mesma conexão:
        // abrir uma segunda conexão custaria outra autenticação no
        // Firebird e, em instalação com licença limitada de usuários,
        // pode simplesmente ser recusada.
        //
        // O resultado dela é guardado e usado lá embaixo, depois que o
        // .xlsx estiver salvo. A ordem importa: o catálogo é o que a
        // farmácia contratou, e uma falha no estoque - que é extra -
        // não pode impedir a planilha de ser gerada.
        const estoque = await new Promise((resolver) => {
            db.query(CONSULTA_ESTOQUE, [], (erroEstoque, linhasEstoque) => {
                if (erroEstoque) {
                    console.error("Não consegui ler o estoque:", erroEstoque.message);
                    if (COLUNA_MINIMO || COLUNA_VALIDADE) {
                        console.error("Confere FB_COLUNA_MINIMO e FB_COLUNA_VALIDADE no .env - se a coluna não existir nesta instalação, deixe vazio.");
                    }
                    return resolver(null);
                }
                resolver(linhasEstoque || []);
            });
        });

        db.detach();

        if (erroConsulta) {
            console.error("Erro ao rodar a consulta:", erroConsulta.message);
            process.exit(1);
        }

        if (!linhas || !linhas.length) {
            console.warn("A consulta não trouxe nenhuma linha - confere o filtro STATUS = 'A' e o FB_FILIAL no .env.");
            return;
        }

        const planilha = linhas.map(paraLinhaPlanilha);

        const livro = XLSX.utils.book_new();
        const aba = XLSX.utils.json_to_sheet(planilha);

        XLSX.utils.book_append_sheet(livro, aba, "PRODUTOS");

        const saida = process.env.SAIDA_ARQUIVO || "produtos_extraidos.xlsx";

        XLSX.writeFile(livro, saida);

        console.log(`Pronto! ${linhas.length} produtos exportados pra "${saida}" (filial ${FILIAL}).`);
        console.log("Já pode subir esse arquivo direto no DrogaLink Padronizador.");

        await enviarParaPainel(saida);

        if (estoque && estoque.length) await enviarEstoque(estoque);

    });

});
