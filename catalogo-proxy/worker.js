const REPO = "zaureliojr-bit/Produtos";
const BRANCH = "main";

const FILIAIS = {
    "1": {
        nome: "Prudente",
        arquivo: "produtos-prudente-01.json",
        secret: "CATALOGO_KEY_PRUDENTE"
    },
    "2": {
        nome: "Menezes",
        arquivo: "produtos-mb-jdsilvina.json",
        secret: "CATALOGO_KEY_MENEZES"
    },
    "3": {
        nome: "Oliveira",
        arquivo: "produtos.json",
        secret: "CATALOGO_KEY_OLIVEIRA"
    }
};

function resposta(dados, status = 200) {
    return new Response(JSON.stringify(dados), {
        status,
        headers: {
            "Content-Type": "application/json; charset=utf-8",
            "Cache-Control": "no-store"
        }
    });
}

function base64Utf8(texto) {
    const bytes = new TextEncoder().encode(texto);
    let binario = "";

    for (let i = 0; i < bytes.length; i += 8192) {
        binario += String.fromCharCode(
            ...bytes.subarray(i, i + 8192)
        );
    }

    return btoa(binario);
}

function normalizarCodigo(valor) {
    return String(valor ?? "").trim();
}

function normalizarEan(valor) {
    return String(valor ?? "").trim();
}

function precoValido(valor) {
    return typeof valor === "number" &&
        Number.isFinite(valor) &&
        valor >= 0;
}

export default {
    async fetch(request, env) {
        try {
            const url = new URL(request.url);

            if (
                request.method === "GET" &&
                url.pathname === "/health"
            ) {
                return resposta({
                    ok: true,
                    servico: "DrogaLink Catalogo",
                    versao: "1.0.0",
                    filiais: 3
                });
            }

            if (url.pathname !== "/catalogo") {
                return resposta({
                    erro: "Rota inexistente."
                }, 404);
            }

            if (request.method !== "POST") {
                return resposta({
                    erro: "Metodo nao permitido."
                }, 405);
            }

            const filial = url.searchParams.get("filial");

            if (!Object.hasOwn(FILIAIS, filial)) {
                return resposta({
                    erro: "Filial invalida."
                }, 400);
            }

            const loja = FILIAIS[filial];
            const chave = request.headers.get("X-Catalogo-Key");

            if (
                !env[loja.secret] ||
                chave !== env[loja.secret]
            ) {
                return resposta({
                    erro: "Nao autorizado."
                }, 401);
            }

            if (!env.GITHUB_TOKEN) {
                return resposta({
                    erro: "GitHub nao configurado."
                }, 503);
            }

            let corpo;

            try {
                corpo = await request.json();
            } catch {
                return resposta({
                    erro: "JSON invalido."
                }, 400);
            }

            if (String(corpo?.filial) !== filial) {
                return resposta({
                    erro: "Filial da extracao divergente."
                }, 400);
            }

            if (
                corpo.simulacao !== true &&
                corpo.simulacao !== false
            ) {
                return resposta({
                    erro: "Informe simulacao true ou false."
                }, 400);
            }

            const simulacao = corpo.simulacao;

            if (
                !Array.isArray(corpo.produtos) ||
                !corpo.produtos.length ||
                corpo.produtos.length > 100000
            ) {
                return resposta({
                    erro: "Extracao vazia ou invalida."
                }, 400);
            }

            const recebidos = new Map();

            for (const produto of corpo.produtos) {
                const codigo = normalizarCodigo(produto?.codigo);
                const ean = normalizarEan(produto?.ean);

                if (
                    !codigo ||
                    !ean ||
                    recebidos.has(codigo) ||
                    !precoValido(produto.precoVenda) ||
                    produto.precoVenda <= 0 ||
                    !precoValido(produto.precoPromocao) ||
                    produto.precoPromocao > produto.precoVenda
                ) {
                    return resposta({
                        erro: "Produto duplicado ou dados invalidos.",
                        codigo
                    }, 400);
                }

                recebidos.set(codigo, {
                    codigo,
                    ean,
                    precoVenda: produto.precoVenda,
                    precoPromocao: produto.precoPromocao
                });
            }

            const api = `https://api.github.com/repos/${REPO}/contents/${loja.arquivo}`;

            const headers = {
                "Authorization": `Bearer ${env.GITHUB_TOKEN}`,
                "Accept": "application/vnd.github+json",
                "User-Agent": "drogalink-catalogo-proxy"
            };

            const atual = await fetch(
                `${api}?ref=${BRANCH}`,
                { headers }
            );

            if (!atual.ok) {
                return resposta({
                    erro: "Falha ao consultar catalogo no GitHub."
                }, 502);
            }

            const metadata = await atual.json();

            if (!metadata.sha) {
                return resposta({
                    erro: "Catalogo sem identificador SHA."
                }, 502);
            }

            const blob = await fetch(
                `https://api.github.com/repos/${REPO}/git/blobs/${metadata.sha}`,
                {
                    headers: {
                        ...headers,
                        "Accept": "application/vnd.github.raw"
                    }
                }
            );

            if (!blob.ok) {
                return resposta({
                    erro: "Nao consegui ler o catalogo atual."
                }, 502);
            }

            let catalogo;

            try {
                catalogo = JSON.parse(await blob.text());
            } catch {
                return resposta({
                    erro: "Catalogo atual ilegivel."
                }, 502);
            }

            if (
                !Array.isArray(catalogo.produtos) ||
                !catalogo.produtos.length
            ) {
                return resposta({
                    erro: "Catalogo atual vazio."
                }, 409);
            }

            let alterados = 0;
            let precosAlterados = 0;
            let promocoesAlteradas = 0;
            let divergenciasEan = 0;

            const correspondencias = new Set();
            const exemplos = [];

            const produtosFinais = catalogo.produtos.map(produto => {
                const codigo = normalizarCodigo(produto.codigo);
                const novo = recebidos.get(codigo);

                if (!novo) return produto;

                if (normalizarEan(produto.ean) !== novo.ean) {
                    divergenciasEan++;
                    return produto;
                }

                correspondencias.add(codigo);

                const mudouPreco =
                    Number(produto.precoVenda) !== novo.precoVenda;

                const mudouPromocao =
                    Number(produto.precoPromocao || 0) !==
                    novo.precoPromocao;

                if (!mudouPreco && !mudouPromocao) {
                    return produto;
                }

                alterados++;

                if (mudouPreco) precosAlterados++;
                if (mudouPromocao) promocoesAlteradas++;

                if (exemplos.length < 10) {
                    exemplos.push({
                        codigo,
                        ean: novo.ean,
                        descricao: produto.descricao,
                        precoAnterior: produto.precoVenda,
                        precoNovo: novo.precoVenda,
                        promocaoAnterior: produto.precoPromocao || 0,
                        promocaoNova: novo.precoPromocao
                    });
                }

                return {
                    ...produto,
                    precoVenda: novo.precoVenda,
                    precoPromocao: novo.precoPromocao
                };
            });

            if (!correspondencias.size || divergenciasEan > 0) {
                return resposta({
                    erro: "Correspondencia de produtos invalida. Nada publicado.",
                    correspondencias: correspondencias.size,
                    divergenciasEan
                }, 409);
            }

            const resumo = {
                ok: true,
                filial,
                loja: loja.nome,
                arquivo: loja.arquivo,
                simulacao,
                recebidos: recebidos.size,
                correspondencias: correspondencias.size,
                totalCatalogo: produtosFinais.length,
                alterados,
                precosAlterados,
                promocoesAlteradas,
                naoCorrespondentes:
                    recebidos.size - correspondencias.size,
                exemplos
            };

            if (simulacao || !alterados) {
                return resposta({
                    ...resumo,
                    publicado: false
                });
            }

            const novoCatalogo = {
                ...catalogo,
                produtos: produtosFinais
            };

            const publicacao = await fetch(api, {
                method: "PUT",
                headers: {
                    ...headers,
                    "Content-Type": "application/json"
                },
                body: JSON.stringify({
                    message:
                        `Atualizar precos - ${loja.nome} (${alterados} produtos)`,
                    content: base64Utf8(
                        JSON.stringify(novoCatalogo, null, 2)
                    ),
                    sha: metadata.sha,
                    branch: BRANCH
                })
            });

            if (
                publicacao.status === 409 ||
                publicacao.status === 422
            ) {
                return resposta({
                    erro: "Publicacao rejeitada. Consulte o catalogo novamente."
                }, 409);
            }

            if (!publicacao.ok) {
                return resposta({
                    erro: "Falha na publicacao do catalogo."
                }, 502);
            }

            return resposta({
                ...resumo,
                publicado: true
            });

        } catch (erro) {
            console.error("Falha na sincronizacao do catalogo:", erro.message);

            return resposta({
                erro: "Erro interno na sincronizacao."
            }, 500);
        }
    }
};
