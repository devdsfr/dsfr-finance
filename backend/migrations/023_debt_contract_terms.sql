-- 023: condições do contrato da dívida
--
-- O saldo digitado no cadastro fica parado: depois de algumas parcelas pagas
-- ele já não é o valor de quitação. Com a data da 1ª parcela e o total de
-- parcelas, o backend conta as parcelas vencidas e calcula o saldo para
-- quitar hoje (internal/debtcalc). Sem esses campos, vale o saldo digitado.

ALTER TABLE debts
  ADD COLUMN IF NOT EXISTS first_due_date DATE,
  ADD COLUMN IF NOT EXISTS total_installments INT NOT NULL DEFAULT 0;
