package handlers_test

import (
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
