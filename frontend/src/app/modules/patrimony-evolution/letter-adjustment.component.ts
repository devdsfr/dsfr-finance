import { Component, EventEmitter, Input, OnInit, Output, inject, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { catchError, of } from 'rxjs';
import { ApiService } from '../../core/services/api.service';
import { ToastService } from '../../core/services/toast.service';
import { DismissOnBackdropDirective } from '../../shared/directives/dismiss-on-backdrop.directive';
import { MoneyMaskDirective } from '../../shared/directives/money-mask.directive';

/** O mínimo de um consórcio que o reajuste precisa. */
export interface AdjustableConsortium {
  id: string;
  name: string;
  credit_letter_value: number;
  installment_value: number;
  installment_count: number;
  paid_count: number;
  is_awarded: boolean;
  adjustment_index?: string;
  adjustment_rate_pct?: number;
  purchase_date?: string | null;
  first_due_date?: string | null;
  last_letter_adjustment?: string | null;
}

/**
 * Próxima data de reajuste anual: 12 meses depois do último reajuste, ou da
 * adesão (ou 1ª parcela) quando ainda não houve nenhum. null sem referência.
 */
export function nextAdjustmentDate(c: AdjustableConsortium): Date | null {
  const base = c.last_letter_adjustment || c.purchase_date || c.first_due_date;
  if (!base) return null;
  const d = new Date(base.slice(0, 10) + 'T12:00:00');
  d.setFullYear(d.getFullYear() + 1);
  return d;
}

/** O reajuste anual já venceu e não foi registrado. */
export function adjustmentDue(c: AdjustableConsortium, today = new Date()): boolean {
  const next = nextAdjustmentDate(c);
  return !!next && next <= today;
}

/**
 * Janela de reajuste anual da carta de consórcio. Aplica o percentual do
 * índice (ou o novo valor informado pela administradora) na carta e nas
 * parcelas em aberto, e mostra o histórico de reajustes.
 */
@Component({
  selector: 'app-letter-adjustment',
  standalone: true,
  imports: [CommonModule, FormsModule, DismissOnBackdropDirective, MoneyMaskDirective],
  template: `
<div class="overlay" appDismissOnBackdrop (backdropDismiss)="closed.emit()">
  <div class="modal">
    <h2>📈 Reajustar carta — {{ c.name }}</h2>
    <p class="lead">Todo ano a carta do consórcio é corrigida por um índice{{ c.adjustment_index ? ' (' + c.adjustment_index + ')' : '' }}
      para acompanhar o preço do bem. A parcela sobe na mesma proporção.</p>

    <div class="now">
      <div><span>Carta hoje</span><strong>{{ c.credit_letter_value | currency:'BRL':'symbol':'1.2-2':'pt-BR' }}</strong></div>
      <div><span>Parcela hoje</span><strong>{{ c.installment_value | currency:'BRL':'symbol':'1.2-2':'pt-BR' }}</strong></div>
      <div><span>Último reajuste</span><strong>{{ c.last_letter_adjustment ? (c.last_letter_adjustment | date:'dd/MM/yyyy':'UTC') : 'nenhum' }}</strong></div>
    </div>

    <div class="seg">
      <button type="button" [class.on]="mode() === 'pct'" (click)="mode.set('pct')">Pelo percentual</button>
      <button type="button" [class.on]="mode() === 'value'" (click)="mode.set('value')">Pelo novo valor da carta</button>
    </div>

    <div class="row">
      @if (mode() === 'pct') {
        <div class="fg">
          <label for="la-pct">Reajuste (%)</label>
          <input id="la-pct" class="input" type="number" step="0.01" [(ngModel)]="pct" name="la-pct" />
          <small>O índice do ano está no extrato ou no app da administradora</small>
        </div>
      } @else {
        <div class="fg">
          <label for="la-val">Novo valor da carta</label>
          <input id="la-val" class="input" type="text" inputmode="decimal" appMoneyMask [(ngModel)]="newLetter" name="la-val" />
          <small>Como aparece no extrato depois do reajuste</small>
        </div>
      }
      <div class="fg">
        <label for="la-date">Data do reajuste</label>
        <input id="la-date" class="input" type="date" [(ngModel)]="date" name="la-date" />
        <small>Parcelas em aberto a partir desta data são corrigidas</small>
      </div>
    </div>

    <label class="check"><input type="checkbox" [(ngModel)]="adjustLetter" name="la-l" />
      <span>Reajustar a carta de crédito</span></label>
    @if (c.is_awarded && adjustLetter) {
      <p class="warn">Este consórcio já foi contemplado: em geral a carta não muda mais depois de liberada, só o saldo devedor e as parcelas.</p>
    }
    <label class="check"><input type="checkbox" [(ngModel)]="adjustInstallments" name="la-i" />
      <span>Reajustar as parcelas que ainda não foram pagas</span></label>

    <div class="fg"><label for="la-note">Observação</label>
      <input id="la-note" class="input" [(ngModel)]="note" name="la-note" placeholder="Ex: INCC 2026" /></div>

    @if (factor() !== null) {
      <div class="preview">
        <div><span>Reajuste</span><strong [class.up]="factor()! > 1">{{ (factor()! - 1) * 100 | number:'1.2-2' }}%</strong></div>
        <div><span>Nova carta</span><strong>{{ (adjustLetter ? newLetterValue() : c.credit_letter_value) | currency:'BRL':'symbol':'1.2-2':'pt-BR' }}</strong></div>
        <div><span>Nova parcela</span><strong>{{ (adjustInstallments ? c.installment_value * factor()! : c.installment_value) | currency:'BRL':'symbol':'1.2-2':'pt-BR' }}</strong></div>
      </div>
    }

    @if (history().length) {
      <h4>Histórico</h4>
      <table class="hist">
        <thead><tr><th>Data</th><th>%</th><th>Carta</th><th>Parcela</th><th></th></tr></thead>
        <tbody>
          @for (h of history(); track $index) {
            <tr>
              <td>{{ h.date | date:'dd/MM/yyyy':'UTC' }}</td>
              <td>{{ h.pct | number:'1.2-2' }}%</td>
              <td>{{ h.letter_before | currency:'BRL':'symbol':'1.0-0':'pt-BR' }} → {{ h.letter_after | currency:'BRL':'symbol':'1.0-0':'pt-BR' }}</td>
              <td>{{ h.installment_before | currency:'BRL':'symbol':'1.2-2':'pt-BR' }} → {{ h.installment_after | currency:'BRL':'symbol':'1.2-2':'pt-BR' }}</td>
              <td class="muted">{{ h.note }}</td>
            </tr>
          }
        </tbody>
      </table>
    }

    <div class="foot">
      <button class="btn btn--ghost" (click)="closed.emit()">Cancelar</button>
      <button class="btn btn--primary" [disabled]="!canSave() || saving()" (click)="save()">
        {{ saving() ? 'Salvando…' : 'Aplicar reajuste' }}</button>
    </div>
  </div>
</div>
`,
  styles: [`
    .overlay { position: fixed; inset: 0; background: rgba(0,0,0,.45); z-index: 750; display: flex; align-items: center; justify-content: center; padding: 1rem; }
    .modal { background: #fff; border-radius: .75rem; padding: 1.5rem; width: 100%; max-width: 620px; max-height: 92vh; overflow-y: auto; }
    h2 { font-size: 1.05rem; margin: 0 0 .4rem; color: #111; }
    h4 { font-size: .78rem; text-transform: uppercase; letter-spacing: .05em; color: #2e7736; margin: 1rem 0 .4rem; }
    .lead { font-size: .82rem; color: #6b7280; margin: 0 0 1rem; line-height: 1.5; }
    .now, .preview { display: grid; grid-template-columns: repeat(3, 1fr); gap: .6rem; margin-bottom: 1rem; }
    .now > div, .preview > div { background: #f9fafb; border-radius: .5rem; padding: .55rem .7rem; display: flex; flex-direction: column; gap: .1rem; }
    .preview > div { background: #f0fdf4; }
    .now span, .preview span { font-size: .66rem; text-transform: uppercase; letter-spacing: .04em; color: #6b7280; }
    .now strong, .preview strong { font-size: .95rem; color: #111; }
    .preview strong.up { color: #16a34a; }
    .seg { display: inline-flex; border: 1px solid #d1d5db; border-radius: .45rem; overflow: hidden; margin-bottom: .8rem; }
    .seg button { background: #fff; border: none; padding: .4rem .8rem; font-size: .78rem; color: #4b5563; cursor: pointer; }
    .seg button + button { border-left: 1px solid #d1d5db; }
    .seg button.on { background: #2e7736; color: #fff; font-weight: 600; }
    .row { display: flex; gap: .8rem; flex-wrap: wrap; }
    .fg { display: flex; flex-direction: column; gap: .25rem; flex: 1; min-width: 180px; margin-bottom: .6rem; }
    .fg label { font-size: .74rem; font-weight: 600; color: #374151; }
    .fg small { font-size: .7rem; color: #9ca3af; }
    .input { padding: .45rem .7rem; border: 1px solid #d1d5db; border-radius: .35rem; font-size: .85rem; width: 100%; background: #fff; color: #111; }
    .check { display: flex; align-items: center; gap: .45rem; font-size: .84rem; color: #374151; margin: .35rem 0; cursor: pointer; }
    .warn { font-size: .75rem; color: #92400e; background: #fef3c7; border-radius: .35rem; padding: .4rem .6rem; margin: 0 0 .4rem; }
    .hist { width: 100%; border-collapse: collapse; font-size: .76rem; }
    .hist th { text-align: left; color: #6b7280; font-weight: 600; padding: .3rem; border-bottom: 1px solid #e5e7eb; }
    .hist td { padding: .35rem .3rem; border-bottom: 1px solid #f3f4f6; color: #374151; white-space: nowrap; }
    .muted { color: #9ca3af; }
    .foot { display: flex; justify-content: flex-end; gap: .6rem; margin-top: 1rem; }
    .btn { border-radius: .4rem; padding: .5rem 1.1rem; font-size: .85rem; font-weight: 600; cursor: pointer; }
    .btn--primary { background: #2e7736; color: #fff; border: none; }
    .btn--primary:disabled { opacity: .45; cursor: default; }
    .btn--ghost { background: none; border: 1px solid #d1d5db; color: #374151; }
    :host-context([data-theme="dark"]) .modal { background: #161c28 !important; }
    :host-context([data-theme="dark"]) h2, :host-context([data-theme="dark"]) .now strong, :host-context([data-theme="dark"]) .preview strong { color: #e2e8f5 !important; }
    :host-context([data-theme="dark"]) .preview strong.up { color: #4ade80 !important; }
    :host-context([data-theme="dark"]) .now > div { background: #1e2638 !important; }
    :host-context([data-theme="dark"]) .preview > div { background: rgba(34,197,94,.10) !important; }
    :host-context([data-theme="dark"]) .lead, :host-context([data-theme="dark"]) .now span, :host-context([data-theme="dark"]) .preview span { color: #8393ad !important; }
    :host-context([data-theme="dark"]) .fg label, :host-context([data-theme="dark"]) .check, :host-context([data-theme="dark"]) .hist td { color: #c5cdd9 !important; }
    :host-context([data-theme="dark"]) .input { background: #1e2638 !important; border-color: #2a3550 !important; color: #e2e8f5 !important; }
    :host-context([data-theme="dark"]) .seg button { background: #1e2638 !important; border-color: #2a3550 !important; color: #c5cdd9 !important; }
    :host-context([data-theme="dark"]) .seg button.on { background: #2e7736 !important; color: #fff !important; }
    :host-context([data-theme="dark"]) .hist th, :host-context([data-theme="dark"]) .hist td { border-color: #232d42 !important; }
    :host-context([data-theme="dark"]) .btn--ghost { border-color: #2a3550 !important; color: #c5cdd9 !important; }
  `],
})
export class LetterAdjustmentComponent implements OnInit {
  @Input({ required: true }) c!: AdjustableConsortium;
  @Output() closed = new EventEmitter<void>();
  @Output() saved = new EventEmitter<void>();

  private api = inject(ApiService);
  private toast = inject(ToastService);

  mode = signal<'pct' | 'value'>('pct');
  saving = signal(false);
  history = signal<any[]>([]);

  pct: number | null = null;
  newLetter: number | null = null;
  date = new Date().toLocaleDateString('sv-SE');
  adjustLetter = true;
  adjustInstallments = true;
  note = '';

  ngOnInit() {
    this.pct = this.c.adjustment_rate_pct || null;
    this.adjustLetter = !this.c.is_awarded;
    this.note = this.c.adjustment_index ? `${this.c.adjustment_index} ${new Date().getFullYear()}` : '';
    this.api.get<any>(`/assets/${this.c.id}/letter-adjustments`).pipe(catchError(() => of({ data: [] })))
      .subscribe(r => this.history.set(r.data ?? []));
  }

  /** Fator de reajuste (1,06 = +6%); null enquanto não dá para calcular. */
  factor(): number | null {
    if (this.mode() === 'value') {
      const v = +(this.newLetter ?? 0);
      return v > 0 && this.c.credit_letter_value > 0 ? v / this.c.credit_letter_value : null;
    }
    const p = +(this.pct ?? 0);
    return p ? 1 + p / 100 : null;
  }
  newLetterValue(): number {
    if (this.mode() === 'value') return +(this.newLetter ?? 0);
    return this.c.credit_letter_value * (this.factor() ?? 1);
  }
  canSave(): boolean {
    const f = this.factor();
    return f !== null && f > 0.5 && f < 2 && f !== 1 && !!this.date && (this.adjustLetter || this.adjustInstallments);
  }

  save() {
    if (!this.canSave()) return;
    this.saving.set(true);
    const body: any = {
      date: this.date, adjust_letter: this.adjustLetter, adjust_installments: this.adjustInstallments, note: this.note,
    };
    if (this.mode() === 'value') body.new_letter_value = +(this.newLetter ?? 0);
    else body.pct = +(this.pct ?? 0);
    this.api.post<any>(`/assets/${this.c.id}/letter-adjustment`, body).subscribe({
      next: r => {
        this.saving.set(false);
        const n = r?.installments_adjusted ?? 0;
        this.toast.success(`Reajuste aplicado${n ? `: ${n} parcelas corrigidas` : ''}.`);
        this.saved.emit();
      },
      error: (e: any) => {
        this.saving.set(false);
        this.toast.error(e?.error?.error ?? 'Não foi possível aplicar o reajuste.');
      },
    });
  }
}
