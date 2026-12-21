package handlers

import (
	"database/sql"
	"net/http"
	"time"

	"github.com/dsfr/finance/internal/debtcalc"
	"github.com/dsfr/finance/internal/middleware"
	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
)

type DebtHandler struct{ db *sql.DB }

func NewDebtHandler(db *sql.DB) *DebtHandler { return &DebtHandler{db: db} }

func (h *DebtHandler) List(c *gin.Context) {
	rows, err := h.db.QueryContext(c,
		`SELECT id, name, type, system, original_amount, remaining_balance,
		        monthly_rate, monthly_payment, remaining_months, notes, created_at,
		        first_due_date, total_installments, paid_off_at, paid_off_amount
		   FROM debts WHERE workspace_id = $1 ORDER BY created_at DESC`,
		middleware.GetWorkspaceID(c))
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
		return
	}
	defer rows.Close()
	var data []gin.H
	today := time.Now()
	for rows.Next() {
		var id, name, typ, sys, notes string
		var origAmt, balance, rate, payment float64
		var months, total int
		var createdAt interface{}
		var firstDue, paidOffAt sql.NullTime
		var paidOffAmount sql.NullFloat64
		if err := rows.Scan(&id, &name, &typ, &sys, &origAmt, &balance, &rate, &payment, &months, &notes, &createdAt,
			&firstDue, &total, &paidOffAt, &paidOffAmount); err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
			return
		}
		terms := debtcalc.Terms{System: sys, MonthlyRate: rate, MonthlyPayment: payment,
			OriginalAmount: origAmt, TotalInstallments: total}
		if firstDue.Valid {
			terms.FirstDueDate = firstDue.Time
		}
		// remaining_balance/remaining_months já saem atualizados para hoje
		// quando o contrato tem data e total de parcelas; o valor digitado
		// fica em stored_balance.
		curBalance, curMonths, st, calculated := debtcalc.Current(balance, months, terms, today)
		item := gin.H{
			"id": id, "name": name, "type": typ, "system": sys,
			"original_amount": origAmt, "remaining_balance": curBalance,
			"monthly_rate": rate, "monthly_payment": payment,
			"remaining_months": curMonths, "notes": notes, "created_at": createdAt,
			"stored_balance": balance, "balance_calculated": calculated,
			"total_installments": total, "first_due_date": nil,
		}
		if firstDue.Valid {
			item["first_due_date"] = firstDue.Time.Format("2006-01-02")
		}
		if calculated {
			item["installments_paid"] = st.InstallmentsPaid
			if !st.NextDueDate.IsZero() {
				item["next_due_date"] = st.NextDueDate.Format("2006-01-02")
			}
		}
		// Quitada: não deve mais nada. O saldo digitado continua em
		// stored_balance para o histórico.
		item["paid_off_at"] = nil
		if paidOffAt.Valid {
			item["paid_off_at"] = paidOffAt.Time.Format("2006-01-02")
			item["paid_off_amount"] = paidOffAmount.Float64
			item["remaining_balance"] = 0
			item["remaining_months"] = 0
			item["balance_calculated"] = false
			delete(item, "next_due_date")
		}
		data = append(data, item)
	}
	if data == nil { data = []gin.H{} }
	c.JSON(http.StatusOK, gin.H{"data": data})
}

func (h *DebtHandler) Create(c *gin.Context) {
	var body struct {
		Name            string  `json:"name"`
		Type            string  `json:"type"`
		System          string  `json:"system"`
		OriginalAmount  float64 `json:"original_amount"`
		RemainingBalance float64 `json:"remaining_balance"`
		MonthlyRate     float64 `json:"monthly_rate"`
		MonthlyPayment  float64 `json:"monthly_payment"`
		RemainingMonths int     `json:"remaining_months"`
		Notes           string  `json:"notes"`
		FirstDueDate      string `json:"first_due_date"`
		TotalInstallments int    `json:"total_installments"`
	}
	if err := c.ShouldBindJSON(&body); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
		return
	}
	if body.System == "" { body.System = "price" }
	firstDue, ok := parseOptionalDate(body.FirstDueDate)
	if !ok || body.TotalInstallments < 0 {
		c.JSON(http.StatusBadRequest, gin.H{"error": "data da 1ª parcela ou total de parcelas inválido"})
		return
	}
	id := uuid.New().String()
	_, err := h.db.ExecContext(c,
		`INSERT INTO debts (id, workspace_id, name, type, system, original_amount,
		  remaining_balance, monthly_rate, monthly_payment, remaining_months, notes,
		  first_due_date, total_installments)
		 VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
		id, middleware.GetWorkspaceID(c), body.Name, body.Type, body.System,
		body.OriginalAmount, body.RemainingBalance, body.MonthlyRate,
		body.MonthlyPayment, body.RemainingMonths, body.Notes,
		firstDue, body.TotalInstallments)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
		return
	}
	c.JSON(http.StatusCreated, gin.H{"id": id})
}

func (h *DebtHandler) Update(c *gin.Context) {
	var body struct {
		Name             string  `json:"name"`
		RemainingBalance float64 `json:"remaining_balance"`
		MonthlyRate      float64 `json:"monthly_rate"`
		MonthlyPayment   float64 `json:"monthly_payment"`
		RemainingMonths  int     `json:"remaining_months"`
		Notes            string  `json:"notes"`
		FirstDueDate      string `json:"first_due_date"`
		TotalInstallments int    `json:"total_installments"`
	}
	c.ShouldBindJSON(&body)
	firstDue, ok := parseOptionalDate(body.FirstDueDate)
	if !ok || body.TotalInstallments < 0 {
		c.JSON(http.StatusBadRequest, gin.H{"error": "data da 1ª parcela ou total de parcelas inválido"})
		return
	}
	_, err := h.db.ExecContext(c,
		`UPDATE debts SET name=$1, remaining_balance=$2, monthly_rate=$3,
		  monthly_payment=$4, remaining_months=$5, notes=$6,
		  first_due_date=$7, total_installments=$8, updated_at=NOW()
		 WHERE id=$9 AND workspace_id=$10`,
		body.Name, body.RemainingBalance, body.MonthlyRate,
		body.MonthlyPayment, body.RemainingMonths, body.Notes,
		firstDue, body.TotalInstallments,
		c.Param("id"), middleware.GetWorkspaceID(c))
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
		return
	}
	c.JSON(http.StatusOK, gin.H{"ok": true})
}

func (h *DebtHandler) Delete(c *gin.Context) {
	h.db.ExecContext(c, `DELETE FROM debts WHERE id=$1 AND workspace_id=$2`,
		c.Param("id"), middleware.GetWorkspaceID(c))
	c.JSON(http.StatusOK, gin.H{"ok": true})
}

// PayOff registra a quitação: data e valor pago. A dívida sai do saldo e do
// plano, mas fica no histórico.
func (h *DebtHandler) PayOff(c *gin.Context) {
	var body struct {
		Date   string  `json:"date"`
		Amount float64 `json:"amount"`
	}
	if err := c.ShouldBindJSON(&body); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
		return
	}
	date, err := time.Parse("2006-01-02", body.Date)
	if err != nil || body.Amount < 0 {
		c.JSON(http.StatusBadRequest, gin.H{"error": "data (AAAA-MM-DD) ou valor pago inválido"})
		return
	}
	if date.After(time.Now()) {
		c.JSON(http.StatusBadRequest, gin.H{"error": "a data da quitação não pode ser no futuro"})
		return
	}
	res, err := h.db.ExecContext(c,
		`UPDATE debts SET paid_off_at=$1, paid_off_amount=$2, updated_at=NOW()
		 WHERE id=$3 AND workspace_id=$4`,
		date, body.Amount, c.Param("id"), middleware.GetWorkspaceID(c))
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
		return
	}
	if n, _ := res.RowsAffected(); n == 0 {
		c.JSON(http.StatusNotFound, gin.H{"error": "dívida não encontrada"})
		return
	}
	c.JSON(http.StatusOK, gin.H{"ok": true})
}

// UndoPayOff desfaz uma quitação registrada por engano.
func (h *DebtHandler) UndoPayOff(c *gin.Context) {
	res, err := h.db.ExecContext(c,
		`UPDATE debts SET paid_off_at=NULL, paid_off_amount=NULL, updated_at=NOW()
		 WHERE id=$1 AND workspace_id=$2`,
		c.Param("id"), middleware.GetWorkspaceID(c))
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
		return
	}
	if n, _ := res.RowsAffected(); n == 0 {
		c.JSON(http.StatusNotFound, gin.H{"error": "dívida não encontrada"})
		return
	}
	c.JSON(http.StatusOK, gin.H{"ok": true})
}

// parseOptionalDate aceita "" (sem data → NULL) ou "AAAA-MM-DD".
func parseOptionalDate(s string) (interface{}, bool) {
	if s == "" {
		return nil, true
	}
	t, err := time.Parse("2006-01-02", s)
	if err != nil {
		return nil, false
	}
	return t, true
}
