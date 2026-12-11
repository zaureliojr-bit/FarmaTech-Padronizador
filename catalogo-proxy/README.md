# drogalink-catalogo-proxy

Worker que recebe os **preços** de cada filial, extraídos do Farmax pelo
`firebird-extrator` (`extrator.exe --catalogo`), e atualiza
`precoVenda` / `precoPromocao` no catálogo daquela filial no repositório
`zaureliojr-bit/Produtos`.

Deploy manual: painel da Cloudflare → Workers → `drogalink-catalogo-proxy`
→ Edit code → colar `worker.js` → Deploy. Antes de colar, guarde uma
cópia do código publicado.

## Filiais

| `?filial=` | Loja     | Arquivo                       | Secret da chave         |
|-----------:|----------|-------------------------------|-------------------------|
| 1          | Prudente | `produtos-prudente-01.json`   | `CATALOGO_KEY_PRUDENTE` |
| 2          | Menezes  | `produtos-mb-jdsilvina.json`  | `CATALOGO_KEY_MENEZES`  |
| 3          | Oliveira | `produtos.json`               | `CATALOGO_KEY_OLIVEIRA` |

Secrets do worker: as três chaves acima e `GITHUB_TOKEN` (escrita no
repositório `Produtos`). Nenhum valor fica no código.

## Rotas

- `GET /health` — status.
- `POST /catalogo?filial=N` — cabeçalho `X-Catalogo-Key` (chave da
  filial N); corpo `{ filial, simulacao, produtos: [{ codigo, ean,
  precoVenda, precoPromocao }] }`.

## Regras

- Só altera produtos que já estão no catálogo, casando por `codigo`; não
  cria nem apaga produto e não mexe em estoque.
- Recusa tudo (409, nada publicado) se algum código casar com EAN
  diferente do catálogo, ou se nenhum código casar.
- `simulacao: true` devolve o resumo (alterados, exemplos) sem publicar.
- Sem alteração de preço, não faz commit.
