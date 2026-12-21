-- ===================================================================
-- Acompanhamento do pedido — as etapas e o link do cliente
-- ===================================================================
--
-- Roda no banco DE OPERAÇÃO de cada farmácia, depois do schema.sql.
--
-- POR QUE TABELAS NOVAS, E NÃO COLUNAS EM pedidos
--
-- ALTER TABLE não é repetível no console do D1 ("duplicate column").
-- Sem estas tabelas o pedido continua entrando e mudando de status —
-- só não guarda a hora de cada etapa nem abre o link do cliente.

-- A hora em que o pedido CHEGOU a cada etapa. Uma linha por etapa: se
-- o pedido voltar para uma etapa (alguém clicou errado e desfez), vale
-- a hora mais recente. É o que a tela do balcão usa para "há 12 min em
-- separação" e o que a página do cliente mostra na linha do tempo.
CREATE TABLE IF NOT EXISTS pedido_etapas (
    ref     TEXT NOT NULL,
    status  TEXT NOT NULL,
    em      INTEGER NOT NULL,           -- epoch em milissegundos, UTC
    PRIMARY KEY (ref, status)
);

-- O código do link "Acompanhe seu pedido".
--
-- NÃO é o número do pedido: o número é curto e sequencial o bastante
-- para alguém trocar um dígito no endereço e ver o pedido do vizinho.
-- O código é aleatório e longo, gerado no navegador de quem comprou, e
-- só existe na conversa do WhatsApp dele. A página pública nunca mostra
-- nome, telefone nem endereço — só as etapas e os itens.
CREATE TABLE IF NOT EXISTS pedido_rastreio (
    codigo      TEXT PRIMARY KEY,
    ref         TEXT NOT NULL UNIQUE,
    criado_em   INTEGER NOT NULL
);
