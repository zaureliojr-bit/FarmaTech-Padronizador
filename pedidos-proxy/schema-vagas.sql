/* Trabalhe conosco, loja a loja.

   Cada farmácia recebe currículo no SEU WhatsApp e mostra as SUAS vagas.
   Mora no banco principal, ao lado do cadastro de lojas, e não em
   coluna nova de `lojas`, pelo motivo de sempre: ALTER TABLE não roda
   duas vezes no console, CREATE TABLE IF NOT EXISTS roda.

   O worker também cria esta tabela sozinho na primeira gravação (como a
   do Pix). Colar este arquivo só adianta esse passo.

   whatsapp  com DDD, só dígitos; vazio = vai para o WhatsApp de atendimento
   vagas     uma por linha; vazio = a lista padrão do site */
CREATE TABLE IF NOT EXISTS lojas_vagas (
    slug      TEXT PRIMARY KEY,
    whatsapp  TEXT,
    vagas     TEXT
);
