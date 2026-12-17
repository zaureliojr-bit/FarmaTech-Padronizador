-- ===================================================================
-- Estoque por categoria — a "classificação" de cada produto
-- ===================================================================
--
-- Roda no banco DE OPERAÇÃO de cada farmácia, depois do
-- schema-estoque.sql.
--
-- POR QUE UMA TABELA NOVA, E NÃO UMA COLUNA EM estoque_foto
--
-- ALTER TABLE ... ADD COLUMN não é repetível: colado duas vezes no
-- console do D1, a segunda devolve "duplicate column" e o resto do
-- arquivo não roda. Todo schema deste projeto pode ser colado de novo
-- sem medo, e este não vai ser o primeiro a quebrar a regra.
--
-- Então a categoria mora ao lado, ligada pelo EAN, e quem lê faz LEFT
-- JOIN: produto sem linha aqui aparece como "SEM CATEGORIA", e a tela
-- continua funcionando numa farmácia em que este arquivo ainda não foi
-- colado.
--
-- A categoria é a do sistema da farmácia (no Farmax, o grupo do
-- produto: PERFUMARIA, GENÉRICO, MEDICAMENTO...), do jeito que vem.
-- Não normalizamos aqui: o dono reconhece o nome que ele mesmo usa no
-- balcão, e um nome "arrumado" por nós seria outro relatório.

CREATE TABLE IF NOT EXISTS estoque_categoria (
    ean         TEXT PRIMARY KEY,
    categoria   TEXT NOT NULL
);
