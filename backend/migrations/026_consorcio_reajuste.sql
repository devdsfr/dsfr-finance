-- 026: reajuste anual da carta de consórcio
--
-- A carta (e a parcela) do consórcio é corrigida uma vez por ano por um
-- índice (INCC, IPCA...). Cada reajuste fica registrado aqui; as parcelas
-- ainda não pagas são corrigidas na mesma proporção.

CREATE TABLE IF NOT EXISTS asset_letter_adjustments (
  id                    UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  asset_id              UUID NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
  date                  DATE NOT NULL,
  pct                   DECIMAL(9,4) NOT NULL,         -- reajuste aplicado, em %
  letter_before         DECIMAL(15,2) NOT NULL,
  letter_after          DECIMAL(15,2) NOT NULL,
  installment_before    DECIMAL(15,2) NOT NULL,
  installment_after     DECIMAL(15,2) NOT NULL,
  installments_adjusted INT NOT NULL DEFAULT 0,        -- parcelas em aberto corrigidas
  note                  TEXT NOT NULL DEFAULT '',
  created_at            TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_asset_letter_adjustments ON asset_letter_adjustments (asset_id, date DESC);
