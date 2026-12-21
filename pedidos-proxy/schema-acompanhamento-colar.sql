CREATE TABLE IF NOT EXISTS pedido_etapas (
    ref     TEXT NOT NULL,
    status  TEXT NOT NULL,
    em      INTEGER NOT NULL,
    PRIMARY KEY (ref, status)
);
CREATE TABLE IF NOT EXISTS pedido_rastreio (
    codigo      TEXT PRIMARY KEY,
    ref         TEXT NOT NULL UNIQUE,
    criado_em   INTEGER NOT NULL
);
