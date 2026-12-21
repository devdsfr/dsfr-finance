// Package debtcalc calcula o saldo de uma dívida parcelada numa data, a partir
// das condições do contrato. Existe porque o saldo digitado no cadastro fica
// parado: depois de algumas parcelas pagas ele já não é o valor de quitação.
package debtcalc

import (
	"math"
	"time"
)

// Terms são as condições do contrato necessárias para o cálculo.
type Terms struct {
	System            string    // "price" (parcelas iguais) ou "sac"
	MonthlyRate       float64   // fração: 0.0466 = 4,66% a.m.
	MonthlyPayment    float64   // parcela (no Price, a parcela fixa)
	OriginalAmount    float64   // valor financiado (usado no SAC)
	FirstDueDate      time.Time // vencimento da 1ª parcela
	TotalInstallments int       // total de parcelas do contrato
}

// Status é a situação da dívida numa data.
type Status struct {
	// PayoffBalance é o valor para quitar na data: cada parcela que falta
	// trazida a valor presente pela taxa do contrato (quitação antecipada com
	// desconto dos juros futuros, Resolução CMN 3.516). O prazo de cada
	// parcela é contado em meses inteiros entre vencimentos, mais a fração do
	// período corrente pelos dias que faltam até o próximo vencimento. No dia
	// de um vencimento o valor bate com o saldo da tabela do contrato.
	PayoffBalance    float64
	InstallmentsPaid int // parcelas com vencimento até a data (inclusive)
	InstallmentsLeft int
	NextDueDate      time.Time // zero quando não falta nenhuma
}

// DueDate devolve o vencimento da parcela k (1 = primeira). Meses mais curtos
// que o dia da 1ª parcela caem no último dia do mês (31/jan → 28/fev).
func DueDate(first time.Time, k int) time.Time {
	y, m, d := first.Date()
	target := time.Date(y, m+time.Month(k-1), 1, 0, 0, 0, 0, first.Location())
	last := target.AddDate(0, 1, -1).Day()
	if d > last {
		d = last
	}
	return time.Date(target.Year(), target.Month(), d, 0, 0, 0, 0, first.Location())
}

func dayStart(t time.Time) time.Time {
	y, m, d := t.Date()
	return time.Date(y, m, d, 0, 0, 0, 0, time.UTC)
}

// At calcula a situação do contrato na data informada. Considera pagas as
// parcelas vencidas até a data (inclusive): em consignado o desconto é
// automático, e nos demais é o caso normal de quem está em dia.
// ok=false quando faltam dados do contrato.
func At(t Terms, today time.Time) (Status, bool) {
	if t.FirstDueDate.IsZero() || t.TotalInstallments <= 0 || t.MonthlyRate < 0 {
		return Status{}, false
	}
	today = dayStart(today)
	first := dayStart(t.FirstDueDate)

	paid := 0
	for paid < t.TotalInstallments && !DueDate(first, paid+1).After(today) {
		paid++
	}
	st := Status{InstallmentsPaid: paid, InstallmentsLeft: t.TotalInstallments - paid}
	if st.InstallmentsLeft == 0 {
		return st, true
	}
	st.NextDueDate = DueDate(first, paid+1)

	amort := 0.0
	if t.System == "sac" && t.OriginalAmount > 0 {
		amort = t.OriginalAmount / float64(t.TotalInstallments)
	}
	// Fração do período corrente: 1 no dia do último vencimento pago (ou na
	// data da contratação), indo a 0 no dia do próximo vencimento.
	prev := DueDate(first, paid) // paid=0 → um mês antes da 1ª parcela
	period := st.NextDueDate.Sub(prev).Hours() / 24
	frac := st.NextDueDate.Sub(today).Hours() / 24 / period
	if frac > 1 {
		frac = 1 // contratou há menos de um mês da 1ª parcela: no máximo 1 período
	}
	for k := paid + 1; k <= t.TotalInstallments; k++ {
		periods := float64(k-paid-1) + frac
		payment := t.MonthlyPayment
		if amort > 0 {
			// SAC: amortização fixa + juros sobre o saldo antes da parcela k.
			balanceBefore := t.OriginalAmount - amort*float64(k-1)
			payment = amort + balanceBefore*t.MonthlyRate
		}
		st.PayoffBalance += payment / math.Pow(1+t.MonthlyRate, periods)
	}
	st.PayoffBalance = math.Round(st.PayoffBalance*100) / 100
	return st, true
}

// Current devolve o saldo e as parcelas restantes que a aplicação deve usar
// hoje: os calculados pelo contrato quando ele tem data da 1ª parcela e total
// de parcelas, ou os digitados no cadastro quando não tem.
func Current(storedBalance float64, storedMonths int, t Terms, today time.Time) (balance float64, months int, st Status, calculated bool) {
	st, ok := At(t, today)
	if !ok {
		return storedBalance, storedMonths, Status{}, false
	}
	return st.PayoffBalance, st.InstallmentsLeft, st, true
}
