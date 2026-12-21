package debtcalc

import (
	"math"
	"testing"
	"time"
)

func d(s string) time.Time { t, _ := time.Parse("2006-01-02", s); return t }

func near(a, b, tol float64) bool { return math.Abs(a-b) <= tol }

// Contrato Price: um mês antes da 1ª parcela, o saldo é o PV clássico.
func TestPriceAntesDaPrimeiraParcela(t *testing.T) {
	terms := Terms{System: "price", MonthlyRate: 0.0466, MonthlyPayment: 2630.21,
		FirstDueDate: d("2026-09-10"), TotalInstallments: 36}
	st, ok := At(terms, d("2026-08-10"))
	if !ok {
		t.Fatal("sem cálculo")
	}
	pv := 2630.21 * (1 - math.Pow(1.0466, -36)) / 0.0466
	if !near(st.PayoffBalance, pv, 0.02) {
		t.Errorf("saldo %.2f, esperado ≈ %.2f", st.PayoffBalance, pv)
	}
	if st.InstallmentsPaid != 0 || st.InstallmentsLeft != 36 {
		t.Errorf("pagas=%d restantes=%d", st.InstallmentsPaid, st.InstallmentsLeft)
	}
}

// No dia do vencimento, logo após pagar a parcela, o saldo bate com o saldo
// devedor da tabela Price depois de k parcelas.
func TestPriceNoDiaDoVencimentoBateComTabela(t *testing.T) {
	i, p, n := 0.0466, 2630.21, 36
	terms := Terms{System: "price", MonthlyRate: i, MonthlyPayment: p,
		FirstDueDate: d("2026-09-10"), TotalInstallments: n}
	st, _ := At(terms, d("2026-12-10")) // 4 parcelas: set, out, nov, dez
	if st.InstallmentsPaid != 4 {
		t.Fatalf("pagas = %d, esperado 4", st.InstallmentsPaid)
	}
	table := p * (1 - math.Pow(1+i, -float64(n-4))) / i
	if !near(st.PayoffBalance, table, 0.02) {
		t.Errorf("saldo %.2f, tabela %.2f", st.PayoffBalance, table)
	}
	if !st.NextDueDate.Equal(d("2027-01-10")) {
		t.Errorf("próximo vencimento %v", st.NextDueDate)
	}
}

// O saldo cai a cada parcela paga e sobe um pouco entre um vencimento e outro
// (juros do período), nunca passa da soma simples das parcelas restantes.
func TestSaldoCaiComParcelasPagas(t *testing.T) {
	terms := Terms{System: "price", MonthlyRate: 0.0466, MonthlyPayment: 2630.21,
		FirstDueDate: d("2026-09-10"), TotalInstallments: 36}
	a, _ := At(terms, d("2026-10-10"))
	b, _ := At(terms, d("2026-11-10"))
	mid, _ := At(terms, d("2026-10-25"))
	if !(b.PayoffBalance < a.PayoffBalance) {
		t.Errorf("não caiu: %.2f → %.2f", a.PayoffBalance, b.PayoffBalance)
	}
	if !(mid.PayoffBalance > a.PayoffBalance) {
		t.Errorf("entre vencimentos deveria render juros: %.2f vs %.2f", mid.PayoffBalance, a.PayoffBalance)
	}
	if a.PayoffBalance >= float64(a.InstallmentsLeft)*2630.21 {
		t.Error("saldo maior que a soma das parcelas")
	}
}

func TestContratoQuitado(t *testing.T) {
	terms := Terms{System: "price", MonthlyRate: 0.02, MonthlyPayment: 100,
		FirstDueDate: d("2024-01-05"), TotalInstallments: 12}
	st, ok := At(terms, d("2026-12-20"))
	if !ok || st.PayoffBalance != 0 || st.InstallmentsLeft != 0 || st.InstallmentsPaid != 12 {
		t.Errorf("quitado: %+v", st)
	}
}

func TestSemDadosNaoCalcula(t *testing.T) {
	if _, ok := At(Terms{MonthlyRate: 0.02, MonthlyPayment: 100}, d("2026-12-20")); ok {
		t.Error("calculou sem data/total")
	}
}

func TestDiaDoMesCurto(t *testing.T) {
	if got := DueDate(d("2026-01-31"), 2); !got.Equal(d("2026-02-28")) {
		t.Errorf("31/jan + 1 mês = %v", got)
	}
	if got := DueDate(d("2026-01-31"), 3); !got.Equal(d("2026-03-31")) {
		t.Errorf("31/jan + 2 meses = %v", got)
	}
}

// SAC: no dia do vencimento, saldo = valor financiado − amortizações pagas.
func TestSACNoDiaDoVencimento(t *testing.T) {
	terms := Terms{System: "sac", MonthlyRate: 0.01, OriginalAmount: 120000,
		FirstDueDate: d("2026-01-15"), TotalInstallments: 120}
	st, _ := At(terms, d("2026-12-15")) // 12 pagas
	want := 120000 - 12*1000.0
	if st.InstallmentsPaid != 12 || !near(st.PayoffBalance, want, 0.02) {
		t.Errorf("pagas=%d saldo=%.2f esperado ≈ %.2f", st.InstallmentsPaid, st.PayoffBalance, want)
	}
}
