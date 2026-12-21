package handlers_test

import (
	"bytes"
	"encoding/json"
	"math"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/dsfr/finance/internal/debtcalc"
	"github.com/dsfr/finance/internal/handlers"
	"github.com/gin-gonic/gin"
)

func listDebts(t *testing.T, w ws, h *handlers.DebtHandler) []map[string]interface{} {
	t.Helper()
	r := router(w, http.MethodGet, "/debts", h.List)
	rec := httptest.NewRecorder()
	r.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/debts", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("list: %d %s", rec.Code, rec.Body.String())
	}
	var out struct{ Data []map[string]interface{} }
	if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
		t.Fatal(err)
	}
	return out.Data
}

// Com data da 1ª parcela e total de parcelas, a API devolve o saldo para
// quitar hoje e as parcelas restantes, e guarda o valor digitado à parte.
func TestDebt_SaldoAtualizadoPeloContrato(t *testing.T) {
	db := openDB(t)
	w := newWorkspace(t, db, "DB1")
	h := handlers.NewDebtHandler(db)

	first := time.Now().AddDate(0, -3, 0) // 4 parcelas vencidas, contando a de hoje
	body := map[string]interface{}{
		"name": "Itau Cons 3", "type": "consignado", "system": "price",
		"original_amount": 40847.91, "remaining_balance": 40847.91,
		"monthly_rate": 0.0466, "monthly_payment": 2630.21, "remaining_months": 36,
		"first_due_date": first.Format("2006-01-02"), "total_installments": 36,
	}
	if rec := post(t, router(w, http.MethodPost, "/debts", h.Create), "/debts", body); rec.Code != http.StatusCreated {
		t.Fatalf("create: %d %s", rec.Code, rec.Body.String())
	}

	d := listDebts(t, w, h)[0]
	want, _ := debtcalc.At(debtcalc.Terms{System: "price", MonthlyRate: 0.0466, MonthlyPayment: 2630.21,
		FirstDueDate: first, TotalInstallments: 36}, time.Now())

	if d["balance_calculated"] != true {
		t.Fatalf("balance_calculated = %v", d["balance_calculated"])
	}
	if got := d["remaining_balance"].(float64); math.Abs(got-want.PayoffBalance) > 0.01 {
		t.Errorf("remaining_balance = %.2f, esperado %.2f", got, want.PayoffBalance)
	}
	if d["stored_balance"].(float64) != 40847.91 {
		t.Errorf("stored_balance = %v", d["stored_balance"])
	}
	if d["installments_paid"].(float64) != 4 || d["remaining_months"].(float64) != 32 {
		t.Errorf("pagas=%v restantes=%v, esperado 4 e 32", d["installments_paid"], d["remaining_months"])
	}
	if d["first_due_date"] != first.Format("2006-01-02") || d["total_installments"].(float64) != 36 {
		t.Errorf("campos do contrato não voltaram: %v %v", d["first_due_date"], d["total_installments"])
	}
}

// Sem os campos do contrato, nada muda: vale o saldo digitado.
func TestDebt_SemContratoUsaSaldoDigitado(t *testing.T) {
	db := openDB(t)
	w := newWorkspace(t, db, "DB2")
	h := handlers.NewDebtHandler(db)
	body := map[string]interface{}{"name": "Cartão", "type": "personal_loan", "remaining_balance": 21606.27,
		"monthly_rate": 0.0569, "monthly_payment": 3299, "remaining_months": 0}
	if rec := post(t, router(w, http.MethodPost, "/debts", h.Create), "/debts", body); rec.Code != http.StatusCreated {
		t.Fatalf("create: %d %s", rec.Code, rec.Body.String())
	}
	d := listDebts(t, w, h)[0]
	if d["balance_calculated"] != false || d["remaining_balance"].(float64) != 21606.27 || d["first_due_date"] != nil {
		t.Errorf("sem contrato mudou o saldo: %+v", d)
	}
}

// A edição grava e apaga os campos do contrato.
func TestDebt_EditarCamposDoContrato(t *testing.T) {
	db := openDB(t)
	w := newWorkspace(t, db, "DB3")
	h := handlers.NewDebtHandler(db)
	body := map[string]interface{}{"name": "X", "remaining_balance": 1000.0, "monthly_rate": 0.02,
		"monthly_payment": 100.0}
	post(t, router(w, http.MethodPost, "/debts", h.Create), "/debts", body)
	id := listDebts(t, w, h)[0]["id"].(string)

	put := func(b map[string]interface{}) int {
		buf, _ := json.Marshal(b)
		rec := httptest.NewRecorder()
		req := httptest.NewRequest(http.MethodPut, "/debts/"+id, bytes.NewReader(buf))
		req.Header.Set("Content-Type", "application/json")
		router(w, http.MethodPut, "/debts/:id", h.Update).ServeHTTP(rec, req)
		return rec.Code
	}
	b := map[string]interface{}{"name": "X", "remaining_balance": 1000.0, "monthly_rate": 0.02,
		"monthly_payment": 100.0, "first_due_date": "2026-01-10", "total_installments": 12}
	if code := put(b); code != http.StatusOK {
		t.Fatalf("update: %d", code)
	}
	if d := listDebts(t, w, h)[0]; d["first_due_date"] != "2026-01-10" || d["balance_calculated"] != true {
		t.Errorf("não gravou o contrato: %+v", d)
	}
	b["first_due_date"], b["total_installments"] = "", 0
	put(b)
	if d := listDebts(t, w, h)[0]; d["first_due_date"] != nil || d["balance_calculated"] != false {
		t.Errorf("não apagou o contrato: %+v", d)
	}
	b["first_due_date"] = "10/01/2026"
	if code := put(b); code != http.StatusBadRequest {
		t.Errorf("data inválida aceita: %d", code)
	}
}

func doJSON(t *testing.T, w ws, method, route, path string, h func(*gin.Context), body interface{}) int {
	t.Helper()
	var rdr *bytes.Reader
	if body != nil {
		buf, _ := json.Marshal(body)
		rdr = bytes.NewReader(buf)
	} else {
		rdr = bytes.NewReader(nil)
	}
	rec := httptest.NewRecorder()
	req := httptest.NewRequest(method, path, rdr)
	req.Header.Set("Content-Type", "application/json")
	router(w, method, route, h).ServeHTTP(rec, req)
	return rec.Code
}

// Quitar tira a dívida do saldo, guarda data e valor, e pode ser desfeito.
func TestDebt_QuitarEDesfazer(t *testing.T) {
	db := openDB(t)
	w := newWorkspace(t, db, "DB4")
	h := handlers.NewDebtHandler(db)
	post(t, router(w, http.MethodPost, "/debts", h.Create), "/debts", map[string]interface{}{
		"name": "Santander Cartão", "remaining_balance": 21606.27, "monthly_rate": 0.0569, "monthly_payment": 3299.0})
	id := listDebts(t, w, h)[0]["id"].(string)

	code := doJSON(t, w, http.MethodPost, "/debts/:id/payoff", "/debts/"+id+"/payoff", h.PayOff,
		map[string]interface{}{"date": "2026-12-21", "amount": 21500.0})
	if code != http.StatusOK {
		t.Fatalf("payoff: %d", code)
	}
	d := listDebts(t, w, h)[0]
	if d["paid_off_at"] != "2026-12-21" || d["paid_off_amount"].(float64) != 21500 ||
		d["remaining_balance"].(float64) != 0 || d["stored_balance"].(float64) != 21606.27 {
		t.Errorf("quitada: %+v", d)
	}

	var total float64
	if err := db.QueryRow(`SELECT COALESCE(SUM(remaining_balance),0) FROM debts WHERE workspace_id=$1 AND paid_off_at IS NULL`,
		w.ID).Scan(&total); err != nil || total != 0 {
		t.Errorf("soma de dívidas ativas = %v (%v)", total, err)
	}

	if code := doJSON(t, w, http.MethodDelete, "/debts/:id/payoff", "/debts/"+id+"/payoff", h.UndoPayOff, nil); code != http.StatusOK {
		t.Fatalf("undo: %d", code)
	}
	if d := listDebts(t, w, h)[0]; d["paid_off_at"] != nil || d["remaining_balance"].(float64) != 21606.27 {
		t.Errorf("não desfez: %+v", d)
	}
}

func TestDebt_QuitarValidacoes(t *testing.T) {
	db := openDB(t)
	w := newWorkspace(t, db, "DB5")
	other := newWorkspace(t, db, "DB6")
	h := handlers.NewDebtHandler(db)
	post(t, router(w, http.MethodPost, "/debts", h.Create), "/debts", map[string]interface{}{
		"name": "X", "remaining_balance": 1000.0, "monthly_rate": 0.02, "monthly_payment": 100.0})
	id := listDebts(t, w, h)[0]["id"].(string)
	route, path := "/debts/:id/payoff", "/debts/"+id+"/payoff"

	future := time.Now().AddDate(0, 0, 3).Format("2006-01-02")
	cases := map[string]struct {
		w    ws
		body map[string]interface{}
		want int
	}{
		"data inválida":          {w, map[string]interface{}{"date": "21/12/2026", "amount": 10.0}, http.StatusBadRequest},
		"data no futuro":         {w, map[string]interface{}{"date": future, "amount": 10.0}, http.StatusBadRequest},
		"valor negativo":         {w, map[string]interface{}{"date": "2026-12-01", "amount": -1.0}, http.StatusBadRequest},
		"dívida de outro espaço": {other, map[string]interface{}{"date": "2026-12-01", "amount": 10.0}, http.StatusNotFound},
	}
	for name, c := range cases {
		if code := doJSON(t, c.w, http.MethodPost, route, path, h.PayOff, c.body); code != c.want {
			t.Errorf("%s: %d, esperado %d", name, code, c.want)
		}
	}
	if d := listDebts(t, w, h)[0]; d["paid_off_at"] != nil {
		t.Errorf("quitou com dados inválidos: %+v", d)
	}
}
