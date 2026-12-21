-- 024: quitação de dívida
--
-- Ao quitar, a dívida não é apagada: guarda a data e o valor pago, sai das
-- somas de saldo e do plano de quitação, e continua no histórico (linha do
-- tempo de empréstimos ativos). Desfazer a quitação limpa as duas colunas.

ALTER TABLE debts
  ADD COLUMN IF NOT EXISTS paid_off_at DATE,
  ADD COLUMN IF NOT EXISTS paid_off_amount NUMERIC(15,2);
