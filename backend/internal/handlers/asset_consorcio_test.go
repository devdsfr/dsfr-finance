package handlers_test

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/dsfr/finance/internal/handlers"
)

func listAssets(t *testing.T, w ws, h *handlers.AssetHandler) []map[string]interface{} {
	t.Helper()
	rec := httptest.NewRecorder()
	router(w, http.MethodGet, "/assets", h.List).ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/assets", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("list: %d %s", rec.Code, rec.Body.String())
	}
	var out struct{ Data []map[string]interface{} }
	if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
		t.Fatal(err)
	}
	return out.Data
}

func consorcioBody() map[string]interface{} {
	return map[string]interface{}{
		"name": "Imóvel - consórcio", "type": "consorcio", "seller": "Porto Seguro",
		"credit_letter_value": 300000.0, "installment_count": 200, "installment_value": 1800.0,
		"first_due_date": "2026-10-10", "generate_installments": true,
		"admin_fee_pct": 18.0, "reserve_fund_pct": 2.0, "adjustment_index": "INCC",
		"adjustment_rate_pct": 5.5, "group_code": "1234", "quota_code": "567",
		"group_size": 400, "avg_winning_bid_pct": 35.0, "max_embedded_bid_pct": 30.0,
	}
}

// Os detalhes do consórcio são gravados, voltam na listagem e são editáveis.
func TestAsset_ConsorcioDetalhes(t *testing.T) {
	db := openDB(t)
	w := newWorkspace(t, db, "AC1")
	h := handlers.NewAssetHandler(db)

	if rec := post(t, router(w, http.MethodPost, "/assets", h.Create), "/assets", consorcioBody()); rec.Code != http.StatusCreated {
		t.Fatalf("create: %d %s", rec.Code, rec.Body.String())
	}
	a := listAssets(t, w, h)[0]
	for k, want := range map[string]interface{}{
		"admin_fee_pct": 18.0, "reserve_fund_pct": 2.0, "adjustment_index": "INCC", "adjustment_rate_pct": 5.5,
		"group_code": "1234", "quota_code": "567", "group_size": 400.0,
		"avg_winning_bid_pct": 35.0, "max_embedded_bid_pct": 30.0, "credit_letter_value": 300000.0,
	} {
		if a[k] != want {
			t.Errorf("%s = %v, esperado %v", k, a[k], want)
		}
	}

	upd := consorcioBody()
	upd["avg_winning_bid_pct"], upd["group_size"], upd["is_awarded"] = 28.5, 380, true
	upd["awarded_date"] = "2026-12-10"
	if code := doJSON(t, w, http.MethodPut, "/assets/:id", "/assets/"+a["id"].(string), h.Update, upd); code != http.StatusOK {
		t.Fatalf("update: %d", code)
	}
	a = listAssets(t, w, h)[0]
	if a["avg_winning_bid_pct"] != 28.5 || a["group_size"] != 380.0 || a["is_awarded"] != true {
		t.Errorf("update não gravou: %v %v %v", a["avg_winning_bid_pct"], a["group_size"], a["is_awarded"])
	}
	if a["market_value"] != 300000.0 {
		t.Errorf("contemplado deveria valer a carta: %v", a["market_value"])
	}
}

func TestAsset_ConsorcioValidacao(t *testing.T) {
	db := openDB(t)
	w := newWorkspace(t, db, "AC2")
	other := newWorkspace(t, db, "AC3")
	h := handlers.NewAssetHandler(db)

	bad := consorcioBody()
	bad["admin_fee_pct"] = 150.0
	if rec := post(t, router(w, http.MethodPost, "/assets", h.Create), "/assets", bad); rec.Code != http.StatusBadRequest {
		t.Errorf("taxa de 150%% aceita: %d", rec.Code)
	}
	post(t, router(w, http.MethodPost, "/assets", h.Create), "/assets", consorcioBody())
	id := listAssets(t, w, h)[0]["id"].(string)
	if code := doJSON(t, other, http.MethodPut, "/assets/:id", "/assets/"+id, h.Update, consorcioBody()); code != http.StatusNotFound {
		t.Errorf("editou consórcio de outro espaço: %d", code)
	}
}

func letterAdjust(t *testing.T, w ws, h *handlers.AssetHandler, id string, body map[string]interface{}) (int, map[string]interface{}) {
	t.Helper()
	buf, _ := json.Marshal(body)
	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodPost, "/assets/"+id+"/letter-adjustment", bytes.NewReader(buf))
	req.Header.Set("Content-Type", "application/json")
	router(w, http.MethodPost, "/assets/:id/letter-adjustment", h.AdjustLetter).ServeHTTP(rec, req)
	var out map[string]interface{}
	_ = json.Unmarshal(rec.Body.Bytes(), &out)
	return rec.Code, out
}

// Reajuste de 6%: carta e parcela sobem, só as parcelas em aberto a partir
// da data mudam, o "falta pagar" acompanha e o histórico fica gravado.
func TestAsset_ReajusteDaCarta(t *testing.T) {
	db := openDB(t)
	w := newWorkspace(t, db, "AC4")
	h := handlers.NewAssetHandler(db)
	body := consorcioBody()
	body["installment_count"], body["installment_value"], body["first_due_date"] = 12, 1000.0, "2026-01-10"
	post(t, router(w, http.MethodPost, "/assets", h.Create), "/assets", body)
	id := listAssets(t, w, h)[0]["id"].(string)
	// Paga as 3 primeiras.
	if _, err := db.Exec(`UPDATE transactions SET paid=true WHERE asset_id=$1 AND installment_number <= 3`, id); err != nil {
		t.Fatal(err)
	}

	code, out := letterAdjust(t, w, h, id, map[string]interface{}{
		"date": "2026-06-01", "pct": 6.0, "adjust_letter": true, "adjust_installments": true, "note": "INCC 2026"})
	if code != http.StatusOK {
		t.Fatalf("reajuste: %d %v", code, out)
	}
	// Parcelas 1-5 vencem antes de 01/06 (jan-mai): 3 pagas + 2 em aberto antigas. Reajustadas: jun-dez = 7.
	if out["installments_adjusted"].(float64) != 7 || out["letter_value"].(float64) != 318000 || out["installment_value"].(float64) != 1060 {
		t.Errorf("resultado: %v", out)
	}
	var paidSum, openOld, openNew float64
	db.QueryRow(`SELECT COALESCE(SUM(amount),0) FROM transactions WHERE asset_id=$1 AND paid`, id).Scan(&paidSum)
	db.QueryRow(`SELECT COALESCE(SUM(amount),0) FROM transactions WHERE asset_id=$1 AND NOT paid AND date < '2026-06-01'`, id).Scan(&openOld)
	db.QueryRow(`SELECT COALESCE(SUM(amount),0) FROM transactions WHERE asset_id=$1 AND NOT paid AND date >= '2026-06-01'`, id).Scan(&openNew)
	if paidSum != 3000 || openOld != 2000 || openNew != 7420 {
		t.Errorf("parcelas: pagas=%v abertas antigas=%v reajustadas=%v (esperado 3000, 2000, 7420)", paidSum, openOld, openNew)
	}
	a := listAssets(t, w, h)[0]
	if a["remaining_value"].(float64) != 9420 || a["credit_letter_value"].(float64) != 318000 || a["last_letter_adjustment"] != "2026-06-01" {
		t.Errorf("listagem: falta=%v carta=%v último=%v", a["remaining_value"], a["credit_letter_value"], a["last_letter_adjustment"])
	}

	rec := httptest.NewRecorder()
	router(w, http.MethodGet, "/assets/:id/letter-adjustments", h.LetterAdjustments).
		ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/assets/"+id+"/letter-adjustments", nil))
	var hist struct{ Data []map[string]interface{} }
	json.Unmarshal(rec.Body.Bytes(), &hist)
	if len(hist.Data) != 1 || hist.Data[0]["pct"].(float64) != 6 || hist.Data[0]["letter_before"].(float64) != 300000 || hist.Data[0]["note"] != "INCC 2026" {
		t.Errorf("histórico: %v", hist.Data)
	}
}

// Pelo novo valor da carta informado pela administradora; contemplado
// reajusta só as parcelas.
func TestAsset_ReajustePorValorESoParcelas(t *testing.T) {
	db := openDB(t)
	w := newWorkspace(t, db, "AC5")
	h := handlers.NewAssetHandler(db)
	post(t, router(w, http.MethodPost, "/assets", h.Create), "/assets", consorcioBody())
	id := listAssets(t, w, h)[0]["id"].(string)

	code, out := letterAdjust(t, w, h, id, map[string]interface{}{
		"date": "2026-01-01", "new_letter_value": 315000.0, "adjust_letter": true, "adjust_installments": false})
	if code != http.StatusOK || out["letter_value"].(float64) != 315000 || out["installment_value"].(float64) != 1800 || out["installments_adjusted"].(float64) != 0 {
		t.Errorf("por valor: %d %v", code, out)
	}
	code, out = letterAdjust(t, w, h, id, map[string]interface{}{
		"date": "2026-01-01", "pct": 5.0, "adjust_letter": false, "adjust_installments": true})
	if code != http.StatusOK || out["letter_value"].(float64) != 315000 || out["installment_value"].(float64) != 1890 {
		t.Errorf("só parcelas: %d %v", code, out)
	}
}

func TestAsset_ReajusteValidacoes(t *testing.T) {
	db := openDB(t)
	w := newWorkspace(t, db, "AC6")
	other := newWorkspace(t, db, "AC7")
	h := handlers.NewAssetHandler(db)
	post(t, router(w, http.MethodPost, "/assets", h.Create), "/assets", consorcioBody())
	lote := map[string]interface{}{"name": "Lote", "type": "lote", "purchase_value": 1000.0}
	post(t, router(w, http.MethodPost, "/assets", h.Create), "/assets", lote)
	var consId, loteId string
	for _, a := range listAssets(t, w, h) {
		if a["type"] == "consorcio" {
			consId = a["id"].(string)
		} else {
			loteId = a["id"].(string)
		}
	}
	ok := map[string]interface{}{"date": "2026-01-01", "pct": 5.0, "adjust_letter": true, "adjust_installments": true}
	cases := []struct {
		name string
		w    ws
		id   string
		body map[string]interface{}
		want int
	}{
		{"outro espaço", other, consId, ok, http.StatusNotFound},
		{"não é consórcio", w, loteId, ok, http.StatusBadRequest},
		{"zero", w, consId, map[string]interface{}{"pct": 0.0, "adjust_letter": true}, http.StatusBadRequest},
		{"absurdo", w, consId, map[string]interface{}{"pct": 250.0, "adjust_letter": true}, http.StatusBadRequest},
		{"nada marcado", w, consId, map[string]interface{}{"pct": 5.0}, http.StatusBadRequest},
		{"data inválida", w, consId, map[string]interface{}{"date": "01/01/2026", "pct": 5.0, "adjust_letter": true}, http.StatusBadRequest},
	}
	for _, c := range cases {
		if code, _ := letterAdjust(t, c.w, h, c.id, c.body); code != c.want {
			t.Errorf("%s: %d, esperado %d", c.name, code, c.want)
		}
	}
	if a := listAssets(t, w, h); a[0]["credit_letter_value"] != 300000.0 && a[1]["credit_letter_value"] != 300000.0 {
		t.Error("carta mudou com requisição inválida")
	}
}
