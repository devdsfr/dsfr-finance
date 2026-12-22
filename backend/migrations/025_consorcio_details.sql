-- 025: detalhes do consórcio para simulação
--
-- Os consórcios continuam em assets (type = 'consorcio'). Estes campos são
-- opcionais e alimentam a aba Consórcios: custo (taxa de administração e
-- fundo de reserva), reajuste da carta, identificação do grupo e o que a
-- simulação de lance precisa (participantes, lance médio vencedor e o
-- máximo de lance embutido permitido pela administradora).

ALTER TABLE assets
  ADD COLUMN IF NOT EXISTS admin_fee_pct        DECIMAL(7,3) NOT NULL DEFAULT 0, -- taxa de administração total (% da carta)
  ADD COLUMN IF NOT EXISTS reserve_fund_pct     DECIMAL(7,3) NOT NULL DEFAULT 0, -- fundo de reserva total (% da carta)
  ADD COLUMN IF NOT EXISTS adjustment_index     VARCHAR(20)  NOT NULL DEFAULT '', -- INCC | IPCA | IGP-M | ''
  ADD COLUMN IF NOT EXISTS adjustment_rate_pct  DECIMAL(7,3) NOT NULL DEFAULT 0, -- reajuste estimado (% ao ano)
  ADD COLUMN IF NOT EXISTS group_code           VARCHAR(40)  NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS quota_code           VARCHAR(40)  NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS group_size           INT          NOT NULL DEFAULT 0, -- participantes do grupo
  ADD COLUMN IF NOT EXISTS avg_winning_bid_pct  DECIMAL(7,3) NOT NULL DEFAULT 0, -- lance médio vencedor (% da carta)
  ADD COLUMN IF NOT EXISTS max_embedded_bid_pct DECIMAL(7,3) NOT NULL DEFAULT 0; -- lance embutido máximo (% da carta)
