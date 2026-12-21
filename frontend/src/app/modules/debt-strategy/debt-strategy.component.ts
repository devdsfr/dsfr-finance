import { Component, OnInit, inject, signal, computed } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { RouterModule } from '@angular/router';
import { ApiService } from '../../core/services/api.service';
import { ToastService } from '../../core/services/toast.service';
import { DismissOnBackdropDirective } from '../../shared/directives/dismiss-on-backdrop.directive';
import { PlanService } from '../../core/services/plan.service';
import { MoneyMaskDirective } from '../../shared/directives/money-mask.directive';
import { ConfirmModalComponent } from '../../shared/components/confirm-modal/confirm-modal.component';
import { FinanceAgentPanelComponent } from '../../shared/components/finance-agent-panel.component';
import { buildFocusPlan, suggestedExtra, ReliefDebt, reliefSummary, bestReliefWithin, reliefPer1000,
         TimelineDebt, loanTimeline, addMonthsISO } from './debt-plan';

interface Debt {
  id: string; name: string; type: string; system: string;
  original_amount: number; remaining_balance: number;
  monthly_rate: number; monthly_payment: number; remaining_months: number; notes: string;
  /** Data da 1ª parcela (AAAA-MM-DD) e total de parcelas do contrato. */
  first_due_date?: string | null; total_installments?: number;
  /**
   * true quando o backend calculou remaining_balance/remaining_months para
   * hoje a partir do contrato; false quando vale o saldo digitado.
   */
  balance_calculated?: boolean; stored_balance?: number;
  installments_paid?: number; next_due_date?: string;
  /** Quitação registrada: data (AAAA-MM-DD) e valor pago. */
  paid_off_at?: string | null; paid_off_amount?: number;
  created_at?: string;
}

interface AmorRow {
  month: number; payment: number; interest: number; amort: number; balance: number;
  /** Competência projetada da parcela (parcela 1 = próximo mês). */
  dueLabel: string;
  dueYear: number;
  /**
   * Valor presente da parcela: quanto custa HOJE eliminar essa parcela específica,
   * já descontados os juros que ainda não correram (CDC art. 52 §2º).
   */
  pv: number;
  /** Soma dos valores presentes desta parcela até a última (quitar daqui até o fim). */
  pvToEnd: number;
}

const TYPES: Record<string, string> = {
  mortgage:      '🏠 Financiamento Imobiliário',
  car:           '🚗 Financiamento Veículo',
  consorcio:     '🤝 Consórcio',
  consignado:    '💼 Consignado',
  personal_loan: '💳 Empréstimo Pessoal',
  other:         '📄 Outro',
};

// ── Math helpers ──────────────────────────────────────────────────────────────
function calcMonths(balance: number, r: number, pmt: number): number {
  if (r === 0) return Math.ceil(balance / pmt);
  if (pmt <= balance * r + 0.01) return 9999;
  return Math.ceil(-Math.log(1 - (balance * r) / pmt) / Math.log(1 + r));
}
function calcInterestTotal(balance: number, r: number, pmt: number): number {
  const n = calcMonths(balance, r, pmt);
  if (n >= 9999) return Infinity;
  return n * pmt - balance;
}
function fv(pmt: number, r: number, n: number): number {
  if (r === 0) return pmt * n;
  return pmt * ((Math.pow(1 + r, n) - 1) / r);
}
const MONTH_ABBR = ['jan','fev','mar','abr','mai','jun','jul','ago','set','out','nov','dez'];

/** Passo "redondo" para o eixo (1, 2, 5 × 10^k). */
function niceStep(raw: number): number {
  const p = Math.pow(10, Math.floor(Math.log10(Math.max(raw, 1))));
  const f = raw / p;
  return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10) * p;
}
/** R$ curto para eixo: R$ 12 mil, R$ 950. */
function brlShort(v: number): string {
  return v >= 1000 ? `R$ ${(v / 1000).toLocaleString('pt-BR', { maximumFractionDigits: 1 })} mil` : `R$ ${Math.round(v)}`;
}

/** Competência da parcela n (parcela 1 = próximo mês). */
function dueDateFor(n: number): { label: string; year: number } {
  const now = new Date();
  const d = new Date(now.getFullYear(), now.getMonth() + n, 1);
  return { label: `${MONTH_ABBR[d.getMonth()]}/${d.getFullYear()}`, year: d.getFullYear() };
}

/**
 * Tabela de amortização completa — vai até a quitação, sem corte artificial.
 * `cap` existe apenas como trava de segurança (50 anos).
 */
function amortTable(balance: number, r: number, pmt: number, cap = 600): AmorRow[] {
  const result: AmorRow[] = [];
  let b = balance;
  for (let i = 1; i <= cap && b > 0.01; i++) {
    const interest = b * r;
    // Parcela menor que os juros: a dívida nunca amortiza, não faz sentido projetar.
    if (pmt <= interest) break;
    const amort = Math.min(pmt - interest, b);
    b = Math.max(0, b - amort);
    const due = dueDateFor(i);
    // Última parcela costuma ser menor que as demais (resíduo do saldo).
    const payment = amort + interest;
    result.push({
      month: i, payment, interest, amort, balance: b,
      dueLabel: due.label, dueYear: due.year,
      pv: r > 0 ? payment / Math.pow(1 + r, i) : payment,
      pvToEnd: 0,
    });
  }
  // Acumulado do fim para o começo: quanto custa hoje quitar daquela parcela até a última.
  let acc = 0;
  for (let i = result.length - 1; i >= 0; i--) {
    acc += result[i].pv;
    result[i].pvToEnd = acc;
  }
  return result;
}
function months2text(n: number): string {
  if (n >= 9999) return '∞';
  const y = Math.floor(n / 12), m = n % 12;
  return y > 0 ? (m > 0 ? `${y}a ${m}m` : `${y} anos`) : `${m} meses`;
}

@Component({
  selector: 'app-debt-strategy',
  standalone: true,
  imports: [CommonModule, FormsModule, RouterModule, MoneyMaskDirective, ConfirmModalComponent, DismissOnBackdropDirective, FinanceAgentPanelComponent],
  template: `
    @if (!plan.isPremium()) {
      <div class="upsell-card">
        <div class="upsell-icon">🔒</div>
        <h2>Recurso Premium</h2>
        <p>Simule estratégias de quitação de dívidas (bola de neve, avalanche, amortização) e descubra quanto você
           economiza pagando parcelas maiores ou investindo a diferença.</p>
        <a routerLink="/plan" class="btn btn--primary">Ver planos</a>
      </div>
    } @else {
    <div class="ds-page">

      <!-- ── Sidebar ──────────────────────────────────────────────────── -->
      <aside class="sidebar">
        <div class="sidebar__head">
          <h2>Minhas Dívidas</h2>
          <button class="btn btn--primary btn--sm" (click)="openForm()">+ Nova</button>
        </div>

        @if (loading()) {
          @for (i of [1,2,3]; track i) {
            <div class="debt-card">
              <div class="skel-block skel-p" style="width:60px;margin-bottom:.4rem"></div>
              <div class="skel-block skel-h3" style="width:120px;margin-bottom:.4rem"></div>
              <div class="skel-block skel-p" style="width:100px;margin-bottom:.5rem"></div>
              <div class="skel-block" style="height:4px;width:100%;border-radius:2px"></div>
            </div>
          }
        }
        @for (d of debts(); track d.id) {
          <div class="debt-card" [class.debt-card--active]="selected()?.id === d.id"
               (click)="select(d)">
            <div class="debt-card__type">{{ typeLabel(d.type) }}</div>
            <div class="debt-card__name">{{ d.name }}</div>
            <div class="debt-card__balance">
              {{ d.remaining_balance | currency:'BRL':'symbol':'1.2-2':'pt-BR' }}
              <span class="debt-card__rate">{{ (d.monthly_rate * 100) | number:'1.2-2' }}% a.m.</span>
            </div>
            @if (d.balance_calculated) {
              <div class="debt-card__paid">para quitar hoje · {{ d.installments_paid }}/{{ d.total_installments }} pagas</div>
            } @else {
              <div class="debt-card__paid debt-card__paid--stale">saldo digitado no cadastro</div>
            }
            <div class="debt-card__bar">
              <div class="debt-card__bar-fill"
                   [style.width.%]="debtProgress(d)"
                   [class.high]="d.monthly_rate > 0.015"
                   [class.mid]="d.monthly_rate > 0.005 && d.monthly_rate <= 0.015"
                   [class.low]="d.monthly_rate <= 0.005">
              </div>
            </div>
          </div>
        }

        @if (paidDebts().length) {
          <div class="paid-head">✅ Quitadas ({{ paidDebts().length }})</div>
          @for (d of paidDebts(); track d.id) {
            <div class="debt-card debt-card--paidoff" [class.debt-card--active]="selected()?.id === d.id" (click)="select(d)">
              <div class="debt-card__name">✓ {{ d.name }}</div>
              <div class="debt-card__paid">quitada em {{ d.paid_off_at | date:'dd/MM/yyyy' }}</div>
            </div>
          }
        }

        @if (!loading() && allDebts().length === 0) {
          <div class="empty-sidebar">
            <p>Nenhuma dívida cadastrada.</p>
            <p>Cadastre financiamentos, consórcios, empréstimos e simule estratégias para quitá-los.</p>
          </div>
        }
      </aside>

      <!-- ── Main ─────────────────────────────────────────────────────── -->
      <main class="ds-main">

        @if (allDebts().length > 0) {
          <div class="tabs" role="tablist">
            <button role="tab" class="tab" [class.tab--active]="tab() === 'overview'"
                    [attr.aria-selected]="tab() === 'overview'" (click)="tab.set('overview')">
              🎯 Visão Geral
            </button>
            <button role="tab" class="tab" [class.tab--active]="tab() === 'detail'"
                    [attr.aria-selected]="tab() === 'detail'" (click)="openDetail()">
              📄 {{ selected()?.name ?? 'Detalhe da dívida' }}
            </button>
          </div>
        }

        <!-- ── Visão Geral: qual dívida atacar e quanto isso economiza ── -->
        @if (allDebts().length > 0 && tab() === 'overview') {
          @if (debts().length === 0) {
            <div class="ov-hero ov-hero--done">
              <span class="ov-hero__kicker">🎉 Nenhum empréstimo ativo</span>
              <h1 class="ov-hero__name">Todas as dívidas cadastradas estão quitadas</h1>
            </div>
          }
          @if (focusPlan(); as fp) {

            @if (staleDebts().length) {
              <div class="ov-stale">
                <span>📅</span>
                <p>
                  <strong>{{ staleDebts().length === 1 ? '1 dívida usa' : staleDebts().length + ' dívidas usam' }}
                    o saldo digitado no cadastro</strong>, que não diminui com as parcelas pagas:
                  {{ staleNames() }}. Em cada uma, clique em Editar e informe a
                  <strong>data da 1ª parcela</strong> e o <strong>total de parcelas</strong>: o app passa a
                  calcular sozinho o saldo para quitar hoje.
                </p>
              </div>
            }

            @for (issue of fp.issues; track issue.debt.id) {
              <div class="ov-issue">
                <span class="ov-issue__icon">⚠️</span>
                <div>
                  <strong>{{ issue.debt.name }} ficou fora da conta</strong>
                  <p>
                    A parcela de {{ issue.debt.monthly_payment | currency:'BRL':'symbol':'1.2-2':'pt-BR' }}
                    não cobre nem os juros do mês ({{ issue.monthlyInterest | currency:'BRL':'symbol':'1.2-2':'pt-BR' }}).
                    @if (issue.looksLikeTotalToPay) {
                      O saldo cadastrado ({{ issue.debt.remaining_balance | currency:'BRL':'symbol':'1.2-2':'pt-BR' }})
                      é igual a parcela × parcelas restantes: parece o <strong>total a pagar</strong> do contrato,
                      que já inclui os juros futuros. Troque pelo saldo devedor que aparece no app do banco.
                    } @else {
                      Confira o saldo, a taxa e a parcela cadastrados.
                    }
                    @if (fp.focus && issue.debt.monthly_rate > fp.focus.monthly_rate) {
                      Com a taxa de {{ (issue.debt.monthly_rate * 100) | number:'1.2-2' }}% a.m., ela pode virar a prioridade depois de corrigida.
                    }
                  </p>
                </div>
                <button class="btn btn--outline btn--sm" (click)="editById(issue.debt.id)">Corrigir</button>
              </div>
            }

            @if (fp.focus; as f) {
              <div class="ov-hero">
                <span class="ov-hero__kicker">🎯 Foque em quitar esta dívida</span>
                <h1 class="ov-hero__name">{{ f.name }}</h1>
                <p class="ov-hero__why">
                  É a dívida com os juros mais altos:
                  <strong>{{ (f.monthly_rate * 100) | number:'1.2-2' }}% ao mês</strong>
                  ({{ (annualRateOf(f.monthly_rate) * 100) | number:'1.0-1' }}% ao ano).
                  Só neste mês, ela cobra
                  <strong>{{ fp.focusMonthlyInterest | currency:'BRL':'symbol':'1.2-2':'pt-BR' }}</strong> de juros.
                </p>

                <div class="ov-extra">
                  <label for="ov-extra">Quanto você consegue pagar a mais por mês?</label>
                  <input id="ov-extra" type="text" inputmode="decimal" appMoneyMask class="input input--md"
                         [ngModel]="extraPayment()" (ngModelChange)="setExtra($event)" name="extra" />
                </div>

                @if (extraPayment() > 0) {
                  <div class="ov-stats">
                    <div class="ov-stat ov-stat--main">
                      <span class="ov-stat__l">Nesta dívida você economiza</span>
                      <span class="ov-stat__v">{{ fp.focusInterestSaved | currency:'BRL':'symbol':'1.2-2':'pt-BR' }}</span>
                      <span class="ov-stat__s">em juros de {{ f.name }}</span>
                    </div>
                    <div class="ov-stat">
                      <span class="ov-stat__l">{{ f.name }} quitada em</span>
                      <span class="ov-stat__v">{{ dueLabel(fp.focusPlanMonths) }}</span>
                      <span class="ov-stat__s">em vez de {{ dueLabel(fp.focusBaselineMonths) }}
                        @if (fp.focusBaselineMonths > fp.focusPlanMonths) {
                          ({{ months2text(fp.focusBaselineMonths - fp.focusPlanMonths) }} antes)
                        }</span>
                    </div>
                  </div>

                  @if (fp.order.length > 1) {
                    <div class="ov-plan">
                      <div class="ov-plan__head">
                        <span>Seguindo o plano com todas as {{ fp.order.length }} dívidas</span>
                        <strong>{{ fp.interestSaved | currency:'BRL':'symbol':'1.0-0':'pt-BR' }} a menos de juros</strong>
                      </div>
                      <ul class="ov-plan__parts">
                        <li><span>Do valor extra de {{ extraPayment() | currency:'BRL':'symbol':'1.0-0':'pt-BR' }} por mês</span>
                            <span>{{ fp.interestSaved - fp.rolloverSaved | currency:'BRL':'symbol':'1.0-0':'pt-BR' }}</span></li>
                        <li><span>De levar a parcela de cada dívida quitada para a próxima</span>
                            <span>{{ fp.rolloverSaved | currency:'BRL':'symbol':'1.0-0':'pt-BR' }}</span></li>
                      </ul>
                      <p class="ov-plan__end">
                        Sem nenhuma dívida em <strong>{{ dueLabel(fp.planMonths) }}</strong>,
                        em vez de {{ dueLabel(fp.baselineMonths) }} pagando só as parcelas
                        ({{ fp.baselineInterest | currency:'BRL':'symbol':'1.0-0':'pt-BR' }} de juros →
                        {{ fp.planInterest | currency:'BRL':'symbol':'1.0-0':'pt-BR' }}).
                      </p>
                    </div>
                  }
                  <p class="ov-how">
                    <strong>Como fazer:</strong> mantenha as parcelas de todas as dívidas e coloque
                    {{ extraPayment() | currency:'BRL':'symbol':'1.2-2':'pt-BR' }} a mais por mês em
                    <strong>{{ f.name }}</strong>, pedindo ao banco amortização com redução de prazo.
                    Quando ela acabar, leve a parcela dela e o valor extra para a próxima da lista.
                  </p>
                } @else {
                  <p class="ov-how">Informe um valor extra por mês para ver quanto você economiza.</p>
                }

                @if (fp.next; as n) {
                  <p class="ov-compare">
                    Por que ela primeiro? Cada R$ 1.000 de saldo em {{ f.name }} custa
                    {{ 1000 * f.monthly_rate | currency:'BRL':'symbol':'1.2-2':'pt-BR' }} de juros por mês;
                    em {{ n.name }}, a próxima da lista, custa
                    {{ 1000 * n.monthly_rate | currency:'BRL':'symbol':'1.2-2':'pt-BR' }}.
                  </p>
                }
              </div>


            <!-- ── Linha do tempo: empréstimos ativos mês a mês ── -->
            @if (timeline().length > 1) {
              <div class="panel tl">
                <div class="tl__head">
                  <div>
                    <h3>📈 Linha do tempo dos seus empréstimos</h3>
                    <p>
                      Hoje: <strong>{{ debts().length }} {{ debts().length === 1 ? 'empréstimo ativo' : 'empréstimos ativos' }}</strong>,
                      {{ totalMonthly() | currency:'BRL':'symbol':'1.2-2':'pt-BR' }}/mês em parcelas.
                      @if (paidDebts().length) {
                        {{ paidDebts().length }} {{ paidDebts().length === 1 ? 'quitado' : 'quitados' }}.
                      }
                      @if (lastEnd()) { Pagando só as parcelas, o último termina em {{ lastEnd() }}. }
                    </p>
                  </div>
                  <div class="seg">
                    <button type="button" [class.seg--on]="tlMetric() === 'count'" (click)="tlMetric.set('count')">Quantidade</button>
                    <button type="button" [class.seg--on]="tlMetric() === 'monthly'" (click)="tlMetric.set('monthly')">Parcela mensal</button>
                  </div>
                </div>

                @if (tlChart(); as ch) {
                  <div class="tl__info">
                    @if (ch.hover; as h) {
                      <strong>{{ h.label }}</strong>:
                      {{ h.count }} {{ h.count === 1 ? 'empréstimo' : 'empréstimos' }} ·
                      {{ h.monthly | currency:'BRL':'symbol':'1.0-0':'pt-BR' }}/mês
                      @for (e of h.events; track e.name) {
                        <span class="tl__ev" [class.tl__ev--paid]="e.kind === 'paid'">
                          {{ e.kind === 'paid' ? '✓ quitado:' : 'última parcela:' }} {{ e.name }}
                        </span>
                      }
                    } @else {
                      Passe o mouse (ou toque) no gráfico para ver cada mês.
                    }
                  </div>
                  <svg class="tl__svg" [attr.viewBox]="'0 0 ' + ch.w + ' ' + ch.h" preserveAspectRatio="none"
                       role="img" aria-label="Quantidade de empréstimos ativos por mês" (mouseleave)="tlHover.set(-1)">
                    @for (t of ch.yTicks; track t.v) {
                      <line class="tl__grid" [attr.x1]="ch.padL" [attr.x2]="ch.w - ch.padR" [attr.y1]="t.y" [attr.y2]="t.y" />
                      <text class="tl__ylab" [attr.x]="ch.padL - 6" [attr.y]="t.y + 3">{{ t.label }}</text>
                    }
                    <path class="tl__area" [attr.d]="ch.area" />
                    <path class="tl__line" [attr.d]="ch.past" />
                    <path class="tl__line tl__line--future" [attr.d]="ch.future" />
                    <line class="tl__today" [attr.x1]="ch.todayX" [attr.x2]="ch.todayX" [attr.y1]="ch.padT - 8" [attr.y2]="ch.h - ch.padB" />
                    <text class="tl__todaylab" [attr.x]="ch.todayX" [attr.y]="ch.padT - 11">hoje</text>
                    @for (m of ch.markers; track m.key) {
                      <circle [attr.cx]="m.x" [attr.cy]="m.y" [attr.r]="m.paid ? 6 : 4"
                              [class.tl__dot--paid]="m.paid" class="tl__dot"><title>{{ m.title }}</title></circle>
                      @if (m.paid) { <text class="tl__check" [attr.x]="m.x" [attr.y]="m.y + 3">✓</text> }
                    }
                    @for (xl of ch.xLabels; track xl.x) {
                      <text class="tl__xlab" [attr.x]="xl.x" [attr.y]="ch.h - 8">{{ xl.label }}</text>
                    }
                    @if (ch.hoverX !== null) {
                      <line class="tl__cursor" [attr.x1]="ch.hoverX" [attr.x2]="ch.hoverX" [attr.y1]="ch.padT" [attr.y2]="ch.h - ch.padB" />
                    }
                    @for (b of ch.bands; track b.i) {
                      <rect class="tl__band" [attr.x]="b.x" [attr.y]="0" [attr.width]="b.w" [attr.height]="ch.h"
                            (mouseenter)="tlHover.set(b.i)" (click)="tlHover.set(b.i)" />
                    }
                  </svg>
                  <div class="tl__legend">
                    <span><i class="lg lg--line"></i> até hoje</span>
                    <span><i class="lg lg--dash"></i> previsão pagando só as parcelas</span>
                    <span><i class="lg lg--paid">✓</i> quitado por você</span>
                    <span><i class="lg lg--end"></i> última parcela prevista</span>
                  </div>
                }
              </div>
            }

            <!-- ── Simulador de alívio: quitar alguns empréstimos agora ── -->
            <div class="panel rl">
              <div class="rl__head">
                <div>
                  <h3>🧮 Quanto alivia quitar?</h3>
                  <p>Marque os empréstimos que você pensa em quitar e veja quanto a sua parcela mensal diminui.</p>
                </div>
                <div class="rl__tools">
                  <label for="rl-budget">Tenho para quitar</label>
                  <input id="rl-budget" type="text" inputmode="decimal" appMoneyMask class="input input--sm"
                         [ngModel]="reliefBudget()" (ngModelChange)="reliefBudget.set(+$event || 0)" name="rl-budget" />
                  <button type="button" class="btn btn--outline btn--sm" (click)="pickBestRelief()"
                          [disabled]="!reliefBudget()">Escolher para mim</button>
                  @if (reliefIds().length) {
                    <button type="button" class="btn btn--ghost btn--sm" (click)="reliefIds.set([])">Limpar</button>
                  }
                </div>
              </div>
              @if (reliefNote()) { <p class="rl__note">{{ reliefNote() }}</p> }

              <div class="rl__grid">
                @for (d of reliefDebts(); track d.id) {
                  <button type="button" class="rl-tile" [class.rl-tile--on]="isRelief(d.id)"
                          (click)="toggleRelief(d.id)" [attr.aria-pressed]="isRelief(d.id)">
                    <span class="rl-tile__check">{{ isRelief(d.id) ? '✓' : '' }}</span>
                    <span class="rl-tile__name">{{ d.name }}</span>
                    <span class="rl-tile__pmt">{{ d.monthly_payment | currency:'BRL':'symbol':'1.2-2':'pt-BR' }}<small>/mês</small></span>
                    <span class="rl-tile__bal">Para quitar: {{ d.remaining_balance | currency:'BRL':'symbol':'1.2-2':'pt-BR' }}</span>
                    <span class="rl-tile__ratio" [class.rl-tile__ratio--top]="d.id === bestRatioId()">
                      {{ per1000(d) | currency:'BRL':'symbol':'1.0-0':'pt-BR' }}/mês a cada R$ 1.000
                    </span>
                  </button>
                }
              </div>

              @if (relief(); as r) {
                @if (r.count > 0) {
                  <div class="rl-sum">
                    <div class="rl-sum__main">
                      <span class="rl-sum__l">Alívio por mês</span>
                      <span class="rl-sum__v">{{ r.relief | currency:'BRL':'symbol':'1.2-2':'pt-BR' }}</span>
                      <span class="rl-sum__s">{{ r.reliefShare * 100 | number:'1.0-0' }}% das suas parcelas</span>
                    </div>
                    <div class="rl-sum__cell">
                      <span class="rl-sum__l">Parcelas passam a ser</span>
                      <span class="rl-sum__v2">{{ r.monthlyAfter | currency:'BRL':'symbol':'1.2-2':'pt-BR' }}/mês</span>
                      <span class="rl-sum__s">hoje: {{ r.monthlyBefore | currency:'BRL':'symbol':'1.2-2':'pt-BR' }}/mês</span>
                      <div class="rl-bar"><div class="rl-bar__fill" [style.width.%]="r.reliefShare * 100"></div></div>
                    </div>
                    <div class="rl-sum__cell">
                      <span class="rl-sum__l">Para quitar {{ r.count === 1 ? 'este' : 'estes ' + r.count }}</span>
                      <span class="rl-sum__v2">{{ r.payoff | currency:'BRL':'symbol':'1.2-2':'pt-BR' }}</span>
                      <span class="rl-sum__s">o alívio devolve esse valor em {{ months2text(ceil(r.paybackMonths)) }}</span>
                    </div>
                    <div class="rl-sum__cell">
                      <span class="rl-sum__l">Juros que deixa de pagar</span>
                      <span class="rl-sum__v2">{{ r.interestAvoided === null ? '—' : (r.interestAvoided | currency:'BRL':'symbol':'1.0-0':'pt-BR') }}</span>
                      <span class="rl-sum__s">até o fim dos contratos</span>
                    </div>
                  </div>
                } @else {
                  <p class="rl__empty">Toque em um ou mais empréstimos para somar.</p>
                }
              }
              <small class="rl__foot">Valores para quitar hoje: calculados pelo contrato quando ele tem data da 1ª parcela
                e total de parcelas; senão, o saldo do cadastro. Confirme o valor de quitação com o banco.</small>
            </div>

              <div class="panel">
                <div class="atable-head">
                  <h3>📋 Ordem de quitação</h3>
                  <span class="atable-sum">
                    {{ totals().balance | currency:'BRL':'symbol':'1.2-2':'pt-BR' }} em dívidas ·
                    {{ totals().interest | currency:'BRL':'symbol':'1.2-2':'pt-BR' }} de juros por mês
                  </span>
                </div>
                <div class="atable-scroll atable-scroll--auto">
                  <table class="atable ov-order">
                    <thead>
                      <tr>
                        <th>#</th>
                        <th>Dívida</th>
                        <th>Taxa</th>
                        <th>Saldo hoje</th>
                        <th>Juros/mês</th>
                        <th>Parcela</th>
                        <th>Quitação no plano</th>
                        <th></th>
                      </tr>
                    </thead>
                    <tbody>
                      @for (d of fp.order; track d.id; let i = $index) {
                        <tr [class.ov-order__focus]="i === 0" (click)="selectById(d.id)" title="Ver detalhe">
                          <td>{{ i + 1 }}</td>
                          <td class="due">{{ d.name }} @if (i === 0) { <span class="ov-pill">foco</span> }</td>
                          <td class="red">{{ (d.monthly_rate * 100) | number:'1.2-2' }}%</td>
                          <td>{{ d.remaining_balance | currency:'BRL':'symbol':'1.0-0':'pt-BR' }}</td>
                          <td class="red">{{ d.remaining_balance * d.monthly_rate | currency:'BRL':'symbol':'1.0-0':'pt-BR' }}</td>
                          <td>{{ d.monthly_payment | currency:'BRL':'symbol':'1.0-0':'pt-BR' }}</td>
                          <td class="green">{{ dueLabel(fp.planPaidOffAt[d.id]) }}</td>
                          <td><button type="button" class="btn btn--pay btn--xs" (click)="$event.stopPropagation(); openPayoffById(d.id)">✓ Quitar</button></td>
                        </tr>
                      }
                    </tbody>
                  </table>
                </div>
                <small>Método avalanche: o dinheiro extra vai sempre para a dívida de juros mais altos, a ordem que
                  menos paga juros no total. Projeção sem reajustes; confirme os valores com o banco antes de amortizar.</small>
              </div>
            } @else if (fp.issues.length) {
              <p class="sim-hint">Corrija as dívidas acima para ver qual delas atacar primeiro.</p>
            }
          }

          <!-- O agente recebe focus="debt": o backend anexa as dívidas em
               detalhe e as ordens de quitação já calculadas em Go. -->
          <app-finance-agent-panel
            title="Pergunte sobre suas dívidas"
            subtitle="Ele vê saldo, juros e parcela de cada dívida sua."
            icon="🎯"
            focus="debt"
            [showDownload]="false"
            placeholder="Ex: qual dívida eu quito primeiro?"
            [suggestions]="debtSuggestions"
            disclaimer="Analiso ordem de quitação e custo de juros. Não recomendo investimentos específicos." />
        }

        @if (!loading() && allDebts().length === 0) {
          <div class="welcome">
            <div class="welcome__icon">📊</div>
            <h2>Estratégia de Quitação de Dívidas</h2>
            <p>Cadastre suas dívidas longas (financiamento, consórcio, consignado) e simule quanto você economiza pagando parcelas maiores — ou se é melhor investir a diferença.</p>
            <button class="btn btn--primary" (click)="openForm()">Cadastrar primeira dívida</button>
          </div>
        }

        @if (tab() === 'detail' && selected(); as d) {
          @if (d.paid_off_at) {
            <div class="detail">
              <div class="detail__head">
                <div>
                  <span class="type-badge">{{ typeLabel(d.type) }}</span>
                  <h1>{{ d.name }}</h1>
                </div>
                <div class="detail__actions">
                  <button class="btn btn--outline btn--sm" (click)="undoPayoff(d)">Desfazer quitação</button>
                  <button class="btn btn--danger btn--sm" (click)="remove(d)">Excluir</button>
                </div>
              </div>
              <div class="paid-banner">
                <span class="paid-banner__icon">✅</span>
                <div>
                  <strong>Quitada em {{ d.paid_off_at | date:'dd/MM/yyyy' }}</strong>
                  <p>
                    Valor pago na quitação: {{ d.paid_off_amount | currency:'BRL':'symbol':'1.2-2':'pt-BR' }}.
                    São {{ d.monthly_payment | currency:'BRL':'symbol':'1.2-2':'pt-BR' }} a menos por mês em parcelas.
                    Ela não entra mais no saldo, no plano nem no simulador, e fica na linha do tempo como quitada.
                  </p>
                </div>
              </div>
            </div>
          } @else {
          <div class="detail">

            <!-- Header -->
            <div class="detail__head">
              <div>
                <span class="type-badge">{{ typeLabel(d.type) }}</span>
                <h1>{{ d.name }}</h1>
              </div>
              <div class="detail__actions">
                <button class="btn btn--pay btn--sm" (click)="openPayoff(d)">✓ Quitar</button>
                <button class="btn btn--outline btn--sm" (click)="openForm(d)">Editar</button>
                <button class="btn btn--danger btn--sm" (click)="remove(d)">Excluir</button>
              </div>
            </div>

            <!-- Summary cards -->
            <div class="summary-row">
              <div class="scard">
                @if (d.balance_calculated) {
                  <span class="scard__l">Saldo para quitar hoje</span>
                  <span class="scard__v">{{ d.remaining_balance | currency:'BRL':'symbol':'1.2-2':'pt-BR' }}</span>
                  <span class="scard__sub">{{ d.installments_paid }} de {{ d.total_installments }} parcelas pagas
                    @if (d.next_due_date) { · próxima em {{ d.next_due_date | date:'dd/MM/yyyy' }} }</span>
                } @else {
                  <span class="scard__l">Saldo (digitado)</span>
                  <span class="scard__v">{{ d.remaining_balance | currency:'BRL':'symbol':'1.2-2':'pt-BR' }}</span>
                  <a class="scard__sub scard__link" (click)="openForm(d)">Informe a data da 1ª parcela para atualizar sozinho</a>
                }
              </div>
              <div class="scard">
                <span class="scard__l">Taxa Mensal</span>
                <span class="scard__v {{ rateClass(d) }}">{{ (d.monthly_rate * 100) | number:'1.2-2' }}% a.m.</span>
                <span class="scard__sub">{{ (annualRate(d) * 100) | number:'1.2-2' }}% a.a.</span>
              </div>
              <div class="scard">
                <span class="scard__l">Parcela Atual</span>
                <span class="scard__v">{{ d.monthly_payment | currency:'BRL':'symbol':'1.2-2':'pt-BR' }}</span>
              </div>
              <div class="scard">
                <span class="scard__l">Término Atual</span>
                <span class="scard__v">{{ months2text(currentMonths()) }}</span>
              </div>
              <div class="scard">
                <span class="scard__l">Total de Juros</span>
                <span class="scard__v scard__v--red">{{ currentInterest() | currency:'BRL':'symbol':'1.2-2':'pt-BR' }}</span>
              </div>
            </div>

            <!-- Simulator -->
            <div class="panel sim-panel">
              <h3>🔢 Simulador de Amortização Acelerada</h3>
              <div class="sim-controls">
                <div class="sim-field">
                  <label>Parcela simulada</label>
                  <input type="text" inputmode="decimal" appMoneyMask [(ngModel)]="simPayment" name="simPayment" class="input" />
                </div>
                <div class="sim-field">
                  <label>Benchmark de investimento (% a.m.)</label>
                  <input type="number" [(ngModel)]="benchmarkRate" step="0.01" class="input input--sm" />
                  <span class="hint">Selic ≈ 0.84% a.m.</span>
                </div>
              </div>

              @if (simPayment > d.monthly_payment) {
                <div class="sim-results">
                  <div class="sim-item sim-item--good">
                    <span class="sim-label">Novo prazo</span>
                    <span class="sim-val">{{ months2text(simMonths()) }}</span>
                    <span class="sim-delta">−{{ months2text(currentMonths() - simMonths()) }} a menos</span>
                  </div>
                  <div class="sim-item sim-item--good">
                    <span class="sim-label">Juros economizados</span>
                    <span class="sim-val">{{ interestSaved() | currency:'BRL':'symbol':'1.2-2':'pt-BR' }}</span>
                  </div>
                  <div class="sim-item" [class.sim-item--good]="!investBetter()" [class.sim-item--neutral]="investBetter()">
                    <span class="sim-label">Se investir a diferença*</span>
                    <span class="sim-val">{{ investGain() | currency:'BRL':'symbol':'1.2-2':'pt-BR' }}</span>
                    <span class="sim-delta">Rendimento em {{ months2text(simMonths()) }}</span>
                  </div>
                </div>
              } @else {
                <p class="sim-hint">Aumente a parcela acima do valor atual para ver o impacto.</p>
              }
            </div>

            <!-- Strategy -->
            <div class="panel strategy-panel">
              <h3>🤖 Estratégia Recomendada</h3>
              @for (tip of strategy(); track tip.title) {
                <div class="tip" [class.tip--pay]="tip.action==='pay'"
                     [class.tip--invest]="tip.action==='invest'"
                     [class.tip--neutral]="tip.action==='neutral'">
                  <span class="tip__icon">{{ tip.icon }}</span>
                  <div>
                    <strong>{{ tip.title }}</strong>
                    <p>{{ tip.body }}</p>
                  </div>
                </div>
              }
            </div>

            <!-- Amortization table -->
            <div class="panel">
              <div class="atable-head">
                <h3>📅 Próximas Parcelas — Comparativo</h3>
                @if (amortTotals().count > 0) {
                  <span class="atable-sum">
                    {{ amortTotals().count }} parcelas · quitação em <strong>{{ amortTotals().lastLabel }}</strong>
                  </span>
                }
              </div>

              @if (amortRows().length === 0) {
                <p class="sim-hint">⚠️ A parcela atual não cobre nem os juros do mês, então a dívida não amortiza. Revise o valor da parcela ou a taxa.</p>
              } @else {
                <div class="atable-scroll">
                  <table class="atable">
                    <thead>
                      <tr>
                        <th>#</th>
                        <th>Vencimento</th>
                        <th>Parcela atual</th>
                        <th>Juros</th>
                        <th>Amort.</th>
                        <th>Saldo atual</th>
                        <th class="pv-col" title="Quanto custa hoje eliminar só esta parcela, descontados os juros que ainda não correram">
                          Quitar hoje
                        </th>
                        <th class="pv-col" title="Quanto custa hoje quitar desta parcela até a última">
                          Daqui até o fim
                        </th>
                        @if (simPayment > d.monthly_payment) {
                          <th class="sim-col">Saldo simulado</th>
                        }
                      </tr>
                    </thead>
                    <tbody>
                      @for (row of amortRows(); track row.month) {
                        <tr [class.year-start]="row.month > 1 && row.dueLabel.startsWith('jan/')">
                          <td>{{ row.month }}</td>
                          <td class="due">{{ row.dueLabel }}</td>
                          <td>{{ row.payment | currency:'BRL':'symbol':'1.0-0':'pt-BR' }}</td>
                          <td class="red">{{ row.interest | currency:'BRL':'symbol':'1.0-0':'pt-BR' }}</td>
                          <td class="green">{{ row.amort | currency:'BRL':'symbol':'1.0-0':'pt-BR' }}</td>
                          <td>{{ row.balance | currency:'BRL':'symbol':'1.0-0':'pt-BR' }}</td>
                          <td class="pv-col pv">{{ row.pv | currency:'BRL':'symbol':'1.0-0':'pt-BR' }}</td>
                          <td class="pv-col pv-end">{{ row.pvToEnd | currency:'BRL':'symbol':'1.0-0':'pt-BR' }}</td>
                          @if (simPayment > d.monthly_payment) {
                            <td class="sim-col green">
                              {{ simAmortRows()[row.month - 1]
                                  ? (simAmortRows()[row.month - 1].balance | currency:'BRL':'symbol':'1.0-0':'pt-BR')
                                  : 'quitado' }}
                            </td>
                          }
                        </tr>
                      }
                    </tbody>
                    <tfoot>
                      <tr>
                        <td colspan="2"><strong>Total</strong></td>
                        <td><strong>{{ amortTotals().paid | currency:'BRL':'symbol':'1.0-0':'pt-BR' }}</strong></td>
                        <td class="red"><strong>{{ amortTotals().interest | currency:'BRL':'symbol':'1.0-0':'pt-BR' }}</strong></td>
                        <td></td>
                        <td class="pv-col"></td>
                        <td class="pv-col pv-end">
                          <strong>{{ amortTotals().pvAll | currency:'BRL':'symbol':'1.0-0':'pt-BR' }}</strong>
                        </td>
                        @if (simPayment > d.monthly_payment) { <td class="sim-col"></td> }
                      </tr>
                    </tfoot>
                  </table>
                </div>

                <div class="pv-note">
                  <strong>💡 Como usar "Quitar hoje":</strong>
                  é o valor presente da parcela — quanto custa hoje eliminá-la, já sem os juros que ainda não correram.
                  Role até o fim, escolha de quais parcelas quer se livrar e use <em>Daqui até o fim</em> para saber
                  quanto custa quitar daquele ponto em diante. Ao negociar, peça
                  <strong>amortização com redução de prazo</strong> (abatendo as últimas parcelas) e o desconto dos
                  juros não incorridos, previsto no art. 52 §2º do CDC. O banco pode cobrar de forma diferente da
                  projeção — confirme o valor no extrato de quitação antes de pagar.
                </div>
              }

              @if (simPayment > d.monthly_payment) {
                <small>* Rendimento calculado reinvestindo {{ simPayment - d.monthly_payment | currency:'BRL':'symbol':'1.2-2':'pt-BR' }}/mês ao benchmark configurado</small>
              }
            </div>

          </div>
          }
        }
      </main>
    </div>

    <!-- ── Modal de quitação ─────────────────────────────────────────── -->
    @if (payoffDebt(); as pd) {
      <div class="overlay" appDismissOnBackdrop (backdropDismiss)="payoffDebt.set(null)">
        <div class="modal modal--sm">
          <h2>✓ Quitar {{ pd.name }}</h2>
          <p class="po__lead">Registre que você quitou este empréstimo. Ele sai do saldo, do plano e do simulador,
            e fica no histórico como quitado. Dá para desfazer depois.</p>
          <div class="mform-row">
            <div class="fg">
              <label for="po-date">Data da quitação</label>
              <input id="po-date" type="date" class="input" [max]="todayISO" [(ngModel)]="payoffDate" name="po-date" />
            </div>
            <div class="fg">
              <label for="po-amt">Valor pago</label>
              <input id="po-amt" type="text" inputmode="decimal" appMoneyMask class="input" [(ngModel)]="payoffAmount" name="po-amt" />
            </div>
          </div>
          <div class="po__gain">
            <div><span>Parcela que deixa de pagar</span><strong>{{ pd.monthly_payment | currency:'BRL':'symbol':'1.2-2':'pt-BR' }}/mês</strong></div>
            @if (payoffInterestAvoided(pd) !== null) {
              <div><span>Juros que deixa de pagar</span><strong>{{ payoffInterestAvoided(pd) | currency:'BRL':'symbol':'1.2-2':'pt-BR' }}</strong></div>
            }
          </div>
          <div class="mform-actions">
            <button type="button" class="btn btn--ghost" (click)="payoffDebt.set(null)">Cancelar</button>
            <button type="button" class="btn btn--pay" [disabled]="!payoffDate || payoffSaving()" (click)="confirmPayoff()">
              {{ payoffSaving() ? 'Salvando…' : 'Confirmar quitação' }}
            </button>
          </div>
        </div>
      </div>
    }

    <!-- ── Modal form ────────────────────────────────────────────────── -->
    @if (showForm()) {
      <div class="overlay" appDismissOnBackdrop (backdropDismiss)="closeForm()">
        <div class="modal">
          <h2>{{ editingDebt() ? 'Editar Dívida' : 'Nova Dívida' }}</h2>
          <form (ngSubmit)="save()" class="mform">
            <div class="mform-row">
              <div class="fg">
                <label>Nome *</label>
                <input [(ngModel)]="form.name" name="name" required class="input"
                       placeholder="Ex: Financiamento Caixa" />
              </div>
              <div class="fg fg--sm">
                <label>Tipo *</label>
                <select [(ngModel)]="form.type" name="type" class="input">
                  @for (t of typeOptions; track t.value) {
                    <option [value]="t.value">{{ t.label }}</option>
                  }
                </select>
              </div>
            </div>
            <div class="mform-contract">
              <div class="mform-row">
                <div class="fg">
                  <label>Data da 1ª parcela</label>
                  <input [(ngModel)]="form.first_due_date" name="first_due_date" type="date" class="input" />
                </div>
                <div class="fg">
                  <label>Total de parcelas do contrato</label>
                  <input [(ngModel)]="form.total_installments" name="total_installments"
                         type="number" min="1" class="input" placeholder="Ex: 36" />
                </div>
              </div>
              <small>{{ contractHint() }}</small>
            </div>
            <div class="mform-row">
              <div class="fg">
                <label>Saldo devedor atual {{ hasContract() ? '(opcional)' : '*' }}</label>
                <input [(ngModel)]="form.remaining_balance" name="remaining_balance"
                       type="text" inputmode="decimal" appMoneyMask [required]="!hasContract()" class="input" (ngModelChange)="recalcMonths()" />
              </div>
              <div class="fg">
                <label>Valor original</label>
                <input [(ngModel)]="form.original_amount" name="original_amount"
                       type="text" inputmode="decimal" appMoneyMask class="input" placeholder="Opcional" />
              </div>
            </div>
            <div class="mform-row">
              <div class="fg">
                <label>Taxa de juros (% a.m.) *</label>
                <input [(ngModel)]="form.monthly_rate_pct" name="rate"
                       type="number" step="0.01" required class="input"
                       (ngModelChange)="recalcMonths()" placeholder="Ex: 1.99" />
              </div>
              <div class="fg">
                <label>Parcela mensal atual *</label>
                <input [(ngModel)]="form.monthly_payment" name="payment"
                       type="text" inputmode="decimal" appMoneyMask required class="input" (ngModelChange)="recalcMonths()" />
              </div>
            </div>
            <div class="mform-row">
              <div class="fg">
                <label>Parcelas restantes</label>
                <input [(ngModel)]="form.remaining_months" name="months"
                       type="number" class="input" />
                <small>{{ calcMonthsHint() }}</small>
              </div>
              <div class="fg">
                <label>Sistema de amortização</label>
                <select [(ngModel)]="form.system" name="system" class="input">
                  <option value="price">Price (parcela fixa)</option>
                  <option value="sac">SAC (amortização constante)</option>
                </select>
              </div>
            </div>
            <div class="fg">
              <label>Observações</label>
              <textarea [(ngModel)]="form.notes" name="notes" class="input input--ta"
                        placeholder="Banco, condições especiais, etc."></textarea>
            </div>
            <div class="mform-actions">
              <button type="button" class="btn btn--ghost" (click)="closeForm()">Cancelar</button>
              <button type="submit" class="btn btn--primary" [disabled]="saving()">
                {{ saving() ? 'Salvando...' : 'Salvar' }}
              </button>
            </div>
          </form>
        </div>
      </div>
    }
    }

    <app-confirm-modal
      [visible]="!!confirmItem()"
      [message]="confirmItem() ? confirmItem()!.msg : ''"
      (confirmed)="doDelete()"
      (cancelled)="confirmItem.set(null)">
    </app-confirm-modal>
  `,
  styles: [`
    .upsell-card {
      background: #fff; border-radius: .75rem; padding: 3rem 2rem; text-align: center;
      box-shadow: 0 1px 4px rgba(0,0,0,.07); max-width: 480px; margin: 2rem auto;
    }
    .upsell-icon { font-size: 2.5rem; margin-bottom: .75rem; }
    .upsell-card h2 { margin: 0 0 .5rem; font-size: 1.2rem; color: #111; }
    .upsell-card p { color: #6b7280; font-size: .9rem; line-height: 1.5; margin-bottom: 1.5rem; }
    .upsell-card .btn--primary { display: inline-block; text-decoration: none; padding: .55rem 1.2rem; border-radius: .375rem; background: #2e7736; color: #fff; font-weight: 600; font-size: .85rem; }
    .ds-page { display: grid; grid-template-columns: 280px 1fr; min-height: calc(100vh - 52px); gap: 0; margin: -1.5rem -2rem; }

    /* Sidebar */
    .sidebar { background: #fff; border-right: 1px solid #e5e7eb; padding: 1.25rem; overflow-y: auto; }
    .sidebar__head { display: flex; justify-content: space-between; align-items: center; margin-bottom: 1rem; }
    .sidebar__head h2 { font-size: 1rem; font-weight: 700; margin: 0; }
    .debt-card { padding: .75rem; border-radius: .375rem; border: 1px solid #e5e7eb; margin-bottom: .5rem; cursor: pointer; transition: border-color .15s, box-shadow .15s; }
    .debt-card:hover { border-color: #2e7736; }
    .debt-card--active { border-color: #2e7736; box-shadow: 0 0 0 2px rgba(46,119,54,.15); background: #f0fdf4; }
    .debt-card__type { font-size: .68rem; color: #9ca3af; margin-bottom: .15rem; }
    .debt-card__name { font-size: .875rem; font-weight: 600; color: #111; }
    .debt-card__balance { display: flex; justify-content: space-between; font-size: .82rem; margin-top: .25rem; }
    .debt-card__rate { color: #6b7280; font-size: .72rem; }
    .debt-card__bar { height: 3px; background: #f3f4f6; border-radius: 9999px; margin-top: .35rem; }
    .debt-card__bar-fill { height: 100%; border-radius: 9999px; transition: width .3s; }
    .debt-card__bar-fill.high { background: #ef4444; }
    .debt-card__bar-fill.mid  { background: #f59e0b; }
    .debt-card__bar-fill.low  { background: #22c55e; }
    .empty-sidebar { color: #9ca3af; font-size: .82rem; text-align: center; padding: 2rem .5rem; }
    .empty-sidebar p { margin: .25rem 0; }

    /* Tabs */
    .tabs { display: flex; gap: .25rem; border-bottom: 1px solid #e5e7eb; margin-bottom: 1.25rem; }
    .tab { background: none; border: none; border-bottom: 2px solid transparent; padding: .6rem 1rem; margin-bottom: -1px;
           font-size: .875rem; font-weight: 600; color: #6b7280; cursor: pointer; max-width: 280px;
           overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .tab:hover { color: #111; }
    .tab--active { color: #2e7736; border-bottom-color: #2e7736; }

    /* Visão Geral */
    .ov-hero { background: #fff; border-radius: .75rem; box-shadow: 0 1px 3px rgba(0,0,0,.07);
               border-left: 5px solid #dc2626; padding: 1.5rem 1.75rem; margin-bottom: 1.25rem; }
    .ov-hero__kicker { font-size: .75rem; font-weight: 700; color: #dc2626; text-transform: uppercase; letter-spacing: .05em; }
    .ov-hero__name { font-size: 1.6rem; font-weight: 800; color: #111; margin: .25rem 0 .5rem; }
    .ov-hero__why { font-size: .95rem; color: #374151; line-height: 1.55; margin: 0 0 1.1rem; }
    .ov-hero__why strong { color: #dc2626; }
    .ov-extra { display: flex; align-items: center; gap: .75rem; flex-wrap: wrap; margin-bottom: 1rem; }
    .ov-extra label { font-size: .85rem; font-weight: 600; color: #374151; }
    .input--md { max-width: 180px; }
    .ov-stats { display: grid; grid-template-columns: 1fr 1fr; gap: .875rem; margin-bottom: 1rem; }
    .ov-plan { border: 1px solid #e5e7eb; border-radius: .5rem; padding: .875rem 1rem; margin-bottom: 1rem; }
    .ov-plan__head { display: flex; justify-content: space-between; gap: 1rem; flex-wrap: wrap; font-size: .85rem; color: #374151; margin-bottom: .5rem; }
    .ov-plan__head strong { color: #16a34a; }
    .ov-plan__parts { list-style: none; margin: 0 0 .5rem; padding: 0; }
    .ov-plan__parts li { display: flex; justify-content: space-between; gap: 1rem; font-size: .8rem; color: #6b7280; padding: .2rem 0; border-top: 1px dashed #f0f0f0; }
    .ov-plan__parts li span:last-child { font-weight: 600; color: #374151; white-space: nowrap; }
    .ov-plan__end { margin: 0; font-size: .78rem; color: #6b7280; }
    .ov-stat { display: flex; flex-direction: column; gap: .15rem; padding: .9rem 1rem; border-radius: .5rem; background: #f9fafb; }
    .ov-stat--main { background: #f0fdf4; border: 1px solid #bbf7d0; }
    .ov-stat__l { font-size: .7rem; color: #6b7280; text-transform: uppercase; letter-spacing: .04em; }
    .ov-stat__v { font-size: 1.35rem; font-weight: 800; color: #111; }
    .ov-stat--main .ov-stat__v { color: #16a34a; font-size: 1.6rem; }
    .ov-stat__s { font-size: .75rem; color: #6b7280; }
    .ov-how { font-size: .85rem; color: #374151; line-height: 1.55; margin: 0 0 .5rem; }
    .ov-compare { font-size: .8rem; color: #6b7280; margin: .5rem 0 0; }
    .ov-issue { display: flex; gap: .875rem; align-items: flex-start; background: #fffbeb; border: 1px solid #fde68a;
                border-radius: .5rem; padding: .875rem 1rem; margin-bottom: 1rem; }
    .ov-issue__icon { font-size: 1.3rem; }
    .ov-issue > div { flex: 1; }
    .ov-issue strong { display: block; font-size: .9rem; color: #111; margin-bottom: .2rem; }
    .ov-issue p { margin: 0; font-size: .82rem; color: #4b5563; line-height: 1.5; }
    .ov-issue p strong { display: inline; }
    .ov-order tbody tr { cursor: pointer; }
    .ov-order tbody tr:hover td { background: #f9fafb; }
    .ov-order__focus td { background: #fef2f2; font-weight: 600; }
    .ov-pill { font-size: .65rem; background: #dc2626; color: #fff; padding: .1rem .45rem; border-radius: 9999px; margin-left: .35rem; vertical-align: middle; }
    .atable-scroll--auto { max-height: none; }
    .ov-order th:nth-child(2) { text-align: left; }

    .debt-card__paid { font-size: .68rem; color: #16a34a; margin-top: .15rem; }
    .debt-card__paid--stale { color: #9ca3af; }
    .scard__link { cursor: pointer; color: #2e7736; text-decoration: underline; }
    .ov-stale { display: flex; gap: .75rem; background: #eff6ff; border: 1px solid #bfdbfe; border-radius: .5rem;
                padding: .8rem 1rem; margin-bottom: 1rem; font-size: .82rem; color: #1e3a8a; line-height: 1.5; }
    .ov-stale p { margin: 0; }
    .mform-contract { background: #f9fafb; border-radius: .5rem; padding: .75rem .875rem .6rem; margin-bottom: .875rem; }
    .mform-contract small { font-size: .72rem; color: #6b7280; }

    /* Quitação */
    .btn--pay { background: #16a34a; color: #fff; border: 1px solid #16a34a; font-weight: 600; }
    .btn--pay:hover:not(:disabled) { background: #15803d; }
    .btn--pay:disabled { opacity: .6; cursor: default; }
    .btn--xs { padding: .2rem .55rem; font-size: .72rem; border-radius: .35rem; white-space: nowrap; }
    .paid-head { font-size: .72rem; font-weight: 700; color: #16a34a; text-transform: uppercase; letter-spacing: .05em; margin: 1rem 0 .4rem; }
    .debt-card--paidoff { opacity: .75; background: #f0fdf4; border-color: #bbf7d0; }
    .debt-card--paidoff .debt-card__name { color: #166534; }
    .paid-banner { display: flex; gap: .9rem; background: #f0fdf4; border: 1px solid #bbf7d0; border-radius: .6rem; padding: 1rem 1.2rem; }
    .paid-banner__icon { font-size: 1.6rem; }
    .paid-banner strong { font-size: 1rem; color: #166534; }
    .paid-banner p { margin: .3rem 0 0; font-size: .85rem; color: #374151; line-height: 1.5; }
    .modal--sm { max-width: 480px; }
    .po__lead { font-size: .83rem; color: #6b7280; margin: -.25rem 0 1rem; line-height: 1.5; }
    .po__gain { display: flex; gap: .75rem; margin: .25rem 0 1rem; }
    .po__gain > div { flex: 1; background: #f0fdf4; border-radius: .5rem; padding: .6rem .75rem; display: flex; flex-direction: column; gap: .15rem; }
    .po__gain span { font-size: .68rem; color: #166534; text-transform: uppercase; letter-spacing: .04em; }
    .po__gain strong { font-size: 1rem; color: #14532d; }
    .ov-hero--done { border-left-color: #16a34a; }
    .ov-hero--done .ov-hero__kicker { color: #16a34a; }

    /* Linha do tempo */
    .tl__head { display: flex; justify-content: space-between; align-items: flex-start; gap: 1rem; flex-wrap: wrap; margin-bottom: .5rem; }
    .tl__head h3 { margin: 0 0 .2rem; }
    .tl__head p { margin: 0; font-size: .82rem; color: #4b5563; }
    .seg { display: inline-flex; border: 1px solid #d1d5db; border-radius: .45rem; overflow: hidden; }
    .seg button { background: #fff; border: none; padding: .35rem .7rem; font-size: .75rem; color: #4b5563; cursor: pointer; }
    .seg button + button { border-left: 1px solid #d1d5db; }
    .seg .seg--on { background: #2e7736; color: #fff; font-weight: 600; }
    .tl__info { min-height: 1.4rem; font-size: .78rem; color: #374151; margin: .25rem 0 .25rem; }
    .tl__ev { margin-left: .4rem; padding: .05rem .4rem; border-radius: 9999px; background: #f3f4f6; color: #4b5563; font-size: .72rem; }
    .tl__ev--paid { background: #dcfce7; color: #166534; font-weight: 600; }
    .tl__svg { width: 100%; height: 230px; display: block; overflow: visible; }
    .tl__grid { stroke: #f0f0f0; stroke-width: 1; }
    .tl__ylab { font-size: 10px; fill: #9ca3af; text-anchor: end; }
    .tl__xlab { font-size: 10px; fill: #9ca3af; text-anchor: middle; }
    .tl__area { fill: rgba(46,119,54,.08); }
    .tl__line { fill: none; stroke: #2e7736; stroke-width: 2.5; stroke-linejoin: round; }
    .tl__line--future { stroke-dasharray: 6 4; stroke-width: 2; }
    .tl__today { stroke: #dc2626; stroke-width: 1.2; stroke-dasharray: 3 3; }
    .tl__todaylab { font-size: 10px; fill: #dc2626; text-anchor: middle; font-weight: 700; }
    .tl__dot { fill: #fff; stroke: #6b7280; stroke-width: 1.5; }
    .tl__dot--paid { fill: #16a34a; stroke: #fff; stroke-width: 2; }
    .tl__check { font-size: 9px; fill: #fff; text-anchor: middle; font-weight: 800; pointer-events: none; }
    .tl__cursor { stroke: #9ca3af; stroke-width: 1; }
    .tl__band { fill: transparent; cursor: crosshair; }
    .tl__legend { display: flex; gap: 1rem; flex-wrap: wrap; font-size: .72rem; color: #6b7280; margin-top: .35rem; }
    .lg { display: inline-block; vertical-align: middle; margin-right: .25rem; }
    .lg--line { width: 18px; height: 0; border-top: 2.5px solid #2e7736; }
    .lg--dash { width: 18px; height: 0; border-top: 2px dashed #2e7736; }
    .lg--paid { width: 13px; height: 13px; border-radius: 50%; background: #16a34a; color: #fff; font-size: 8px; text-align: center; line-height: 13px; font-style: normal; font-weight: 800; }
    .lg--end { width: 9px; height: 9px; border-radius: 50%; border: 1.5px solid #6b7280; background: #fff; }

    /* Simulador de alívio */
    .rl__head { display: flex; justify-content: space-between; align-items: flex-end; gap: 1rem; flex-wrap: wrap; margin-bottom: .875rem; }
    .rl__head h3 { margin: 0 0 .2rem; }
    .rl__head p { margin: 0; font-size: .82rem; color: #6b7280; }
    .rl__tools { display: flex; align-items: center; gap: .5rem; flex-wrap: wrap; }
    .rl__tools label { font-size: .78rem; font-weight: 600; color: #374151; }
    .rl__tools .input--sm { width: 150px; }
    .rl__note { font-size: .78rem; color: #2e7736; margin: -.4rem 0 .75rem; }
    .rl__grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(190px, 1fr)); gap: .6rem; margin-bottom: 1rem; }
    .rl-tile { position: relative; display: flex; flex-direction: column; align-items: flex-start; gap: .15rem; text-align: left;
               background: #fff; border: 1.5px solid #e5e7eb; border-radius: .6rem; padding: .7rem .8rem .65rem; cursor: pointer;
               transition: border-color .12s, background .12s, box-shadow .12s; font: inherit; }
    .rl-tile:hover { border-color: #86efac; }
    .rl-tile--on { border-color: #16a34a; background: #f0fdf4; box-shadow: 0 0 0 3px rgba(22,163,74,.12); }
    .rl-tile__check { position: absolute; top: .55rem; right: .6rem; width: 1.15rem; height: 1.15rem; border-radius: .3rem;
                      border: 1.5px solid #d1d5db; font-size: .75rem; line-height: 1rem; text-align: center; color: #fff; font-weight: 800; }
    .rl-tile--on .rl-tile__check { background: #16a34a; border-color: #16a34a; }
    .rl-tile__name { font-size: .82rem; font-weight: 600; color: #111; padding-right: 1.5rem; }
    .rl-tile__pmt { font-size: 1.15rem; font-weight: 800; color: #111; }
    .rl-tile__pmt small { display: inline; font-size: .7rem; font-weight: 500; color: #6b7280; margin-left: .15rem; }
    .rl-tile__bal { font-size: .72rem; color: #6b7280; }
    .rl-tile__ratio { font-size: .68rem; color: #6b7280; margin-top: .2rem; padding: .1rem .4rem; border-radius: 9999px; background: #f3f4f6; }
    .rl-tile__ratio--top { background: #dcfce7; color: #166534; font-weight: 600; }
    .rl-sum { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 1rem; background: #14532d; color: #fff;
              border-radius: .6rem; padding: .9rem 1rem; margin-bottom: .6rem; }
    .rl-sum__main, .rl-sum__cell { display: flex; flex-direction: column; gap: .15rem; min-width: 0; }
    .rl-sum__l { font-size: .65rem; text-transform: uppercase; letter-spacing: .05em; color: #bbf7d0; }
    .rl-sum__v { font-size: 1.45rem; font-weight: 800; color: #4ade80; white-space: nowrap; }
    .rl-sum__v2 { font-size: 1.05rem; font-weight: 700; color: #fff; white-space: nowrap; }
    .rl-sum__s { font-size: .72rem; color: #d1fae5; }
    .rl-bar { height: 6px; border-radius: 9999px; background: rgba(255,255,255,.2); overflow: hidden; margin-top: .3rem; }
    .rl-bar__fill { height: 100%; background: #4ade80; border-radius: 9999px; }
    .rl__empty { font-size: .85rem; color: #6b7280; text-align: center; padding: .9rem; border: 1px dashed #d1d5db; border-radius: .6rem; margin: 0 0 .6rem; }
    .rl__foot { font-size: .7rem; color: #9ca3af; }

    /* Main */
    .ds-main { background: #f4f6f8; padding: 1.5rem; overflow-y: auto; }
    .welcome { text-align: center; max-width: 540px; margin: 4rem auto; }
    .welcome__icon { font-size: 3rem; margin-bottom: 1rem; }
    .welcome h2 { font-size: 1.375rem; margin-bottom: .75rem; }
    .welcome p { color: #6b7280; margin-bottom: 1.5rem; }

    /* Detail */
    .detail__head { display: flex; justify-content: space-between; align-items: flex-start; margin-bottom: 1.25rem; flex-wrap: wrap; gap: .75rem; }
    .detail__head h1 { font-size: 1.375rem; font-weight: 700; color: #111; margin: .25rem 0 0; }
    .detail__actions { display: flex; gap: .5rem; }
    .type-badge { font-size: .72rem; background: #dcfce7; color: #166534; padding: .2rem .6rem; border-radius: 9999px; }

    /* Summary row */
    .summary-row { display: flex; gap: .75rem; flex-wrap: wrap; margin-bottom: 1.25rem; }
    .scard { background: #fff; border-radius: .5rem; padding: .875rem 1rem; box-shadow: 0 1px 3px rgba(0,0,0,.07); min-width: 130px; display: flex; flex-direction: column; gap: .1rem; flex: 1; }
    .scard__l { font-size: .7rem; color: #9ca3af; text-transform: uppercase; letter-spacing: .04em; }
    .scard__v { font-size: 1.05rem; font-weight: 700; color: #111; }
    .scard__v--red { color: #dc2626; }
    .scard__sub { font-size: .7rem; color: #6b7280; }
    .rate-high { color: #dc2626 !important; }
    .rate-mid  { color: #f59e0b !important; }
    .rate-low  { color: #16a34a !important; }

    /* Panels */
    .panel { background: #fff; border-radius: .5rem; box-shadow: 0 1px 3px rgba(0,0,0,.07); padding: 1.25rem 1.5rem; margin-bottom: 1.25rem; }
    .panel h3 { font-size: 1rem; font-weight: 700; margin: 0 0 1rem; color: #111; }

    /* Simulator */
    .sim-controls { display: flex; gap: 1rem; flex-wrap: wrap; margin-bottom: 1rem; align-items: flex-end; }
    .sim-field { display: flex; flex-direction: column; gap: .25rem; }
    .sim-field label { font-size: .8rem; font-weight: 500; color: #374151; }
    .hint { font-size: .7rem; color: #9ca3af; margin-top: .1rem; }
    .sim-results { display: grid; grid-template-columns: repeat(3, 1fr); gap: 1rem; }
    .sim-item { padding: .875rem; border-radius: .375rem; background: #f9fafb; display: flex; flex-direction: column; gap: .1rem; }
    .sim-item--good { background: #f0fdf4; border: 1px solid #bbf7d0; }
    .sim-item--neutral { background: #fffbeb; border: 1px solid #fde68a; }
    .sim-label { font-size: .7rem; color: #6b7280; text-transform: uppercase; }
    .sim-val { font-size: 1.1rem; font-weight: 700; color: #111; }
    .sim-delta { font-size: .72rem; color: #16a34a; }
    .sim-hint { color: #9ca3af; font-size: .875rem; margin: 0; }

    /* Strategy tips */
    .tip { display: flex; gap: .875rem; padding: .875rem; border-radius: .375rem; margin-bottom: .5rem; }
    .tip--pay     { background: #f0fdf4; border-left: 4px solid #22c55e; }
    .tip--invest  { background: #eff6ff; border-left: 4px solid #3b82f6; }
    .tip--neutral { background: #fffbeb; border-left: 4px solid #f59e0b; }
    .tip__icon { font-size: 1.5rem; flex-shrink: 0; }
    .tip strong { display: block; font-size: .9rem; margin-bottom: .2rem; color: #111; }
    .tip p { margin: 0; font-size: .8rem; color: #4b5563; line-height: 1.5; }

    /* Amortization table */
    .atable-head { display: flex; justify-content: space-between; align-items: baseline; gap: 1rem; flex-wrap: wrap; margin-bottom: 1rem; }
    .atable-head h3 { margin: 0; }
    .atable-sum { font-size: .78rem; color: #6b7280; }
    .atable-sum strong { color: #16a34a; }
    /* Rola a projeção inteira mantendo o cabeçalho visível */
    .atable-scroll { max-height: 460px; overflow-y: auto; border: 1px solid #f3f4f6; border-radius: .375rem; }
    .atable { width: 100%; border-collapse: collapse; font-size: .8rem; }
    .atable thead th { position: sticky; top: 0; z-index: 1; }
    .atable tfoot td { position: sticky; bottom: 0; background: #f9fafb; border-top: 2px solid #e5e7eb; }
    .atable .due { text-align: left; color: #374151; font-weight: 600; white-space: nowrap; }
    .atable .pv-col { background: #f5f3ff; }
    .atable th.pv-col { background: #ede9fe; color: #6d28d9; }
    .atable .pv { color: #7c3aed; font-weight: 600; }
    .atable .pv-end { color: #6d28d9; font-weight: 700; }
    .pv-note {
      margin-top: .875rem; padding: .75rem .9rem; border-radius: .375rem;
      background: #f5f3ff; border-left: 3px solid #7c3aed;
      font-size: .78rem; color: #4b5563; line-height: 1.6;
    }
    .pv-note strong { color: #5b21b6; }
    .atable .year-start td { border-top: 2px solid #e5e7eb; }
    .atable th { background: #f9fafb; padding: .5rem .75rem; text-align: right; color: #6b7280; font-size: .72rem; text-transform: uppercase; border-bottom: 1px solid #e5e7eb; }
    .atable th:first-child { text-align: left; }
    .atable td { padding: .45rem .75rem; border-top: 1px solid #f3f4f6; text-align: right; }
    .atable td:first-child { text-align: left; color: #6b7280; }
    .red { color: #dc2626; }
    .green { color: #16a34a; }
    .sim-col { background: #f0fdf4; }
    small { display: block; margin-top: .75rem; color: #9ca3af; font-size: .72rem; }

    /* Buttons */
    .btn { padding: .4rem .875rem; border-radius: .375rem; border: none; cursor: pointer; font-size: .82rem; font-weight: 500; transition: opacity .15s; }
    .btn:disabled { opacity: .6; cursor: not-allowed; }
    .btn--primary { background: #2e7736; color: #fff; }
    .btn--outline { background: #fff; border: 1px solid #d1d5db; color: #374151; }
    .btn--danger  { background: #fee2e2; color: #dc2626; border: 1px solid #fca5a5; }
    .btn--ghost   { background: none; color: #6b7280; }
    .btn--sm { padding: .25rem .65rem; font-size: .78rem; }

    /* Modal */
    .overlay { position: fixed; inset: 0; background: rgba(0,0,0,.4); z-index: 1000; display: flex; align-items: center; justify-content: center; }
    .modal { background: #fff; border-radius: .5rem; padding: 1.5rem; width: 90%; max-width: 640px; max-height: 90vh; overflow-y: auto; box-shadow: 0 20px 60px rgba(0,0,0,.2); }
    .modal h2 { margin: 0 0 1.25rem; font-size: 1.125rem; }
    .mform { display: flex; flex-direction: column; gap: .875rem; }
    .mform-row { display: flex; gap: .875rem; flex-wrap: wrap; }
    .fg { display: flex; flex-direction: column; gap: .25rem; flex: 1; min-width: 160px; }
    .fg--sm { max-width: 200px; }
    .fg label { font-size: .8rem; font-weight: 500; color: #374151; }
    .fg small { font-size: .7rem; color: #2e7736; min-height: 1rem; }
    .input { padding: .45rem .75rem; border: 1px solid #d1d5db; border-radius: .375rem; font-size: .875rem; width: 100%; box-sizing: border-box; }
    .input--sm { max-width: 130px; }
    .input--ta { resize: vertical; min-height: 64px; }
    .mform-actions { display: flex; justify-content: flex-end; gap: .75rem; padding-top: .5rem; border-top: 1px solid #f3f4f6; }

    @media (max-width: 768px) {
      .ds-page { grid-template-columns: 1fr; }
      .sidebar { border-right: none; border-bottom: 1px solid #e5e7eb; max-height: 220px; }
      .sim-results { grid-template-columns: 1fr; }
      .summary-row { flex-direction: column; }
      .ov-stats { grid-template-columns: 1fr; }
      .rl-sum { grid-template-columns: 1fr 1fr; }
    }
    /* ══ DARK THEME ════════════════════════════════════════════════ */
    :host-context([data-theme="dark"]) .sidebar { background: #161c28 !important; border-color: #232d42 !important; }
    :host-context([data-theme="dark"]) .ds-main { background: #0d1117 !important; }
    :host-context([data-theme="dark"]) .upsell-card,
    :host-context([data-theme="dark"]) .scard,
    :host-context([data-theme="dark"]) .panel { background: #161c28 !important; }
    :host-context([data-theme="dark"]) .upsell-card h2,
    :host-context([data-theme="dark"]) .panel h3,
    :host-context([data-theme="dark"]) .scard__v,
    :host-context([data-theme="dark"]) .detail__head h1 { color: #e2e8f5 !important; }
    :host-context([data-theme="dark"]) .scard__l { color: #8393ad !important; }
    :host-context([data-theme="dark"]) .debt-card { background: #1e2638 !important; border-color: #232d42 !important; }
    :host-context([data-theme="dark"]) .debt-card.active,
    :host-context([data-theme="dark"]) .debt-card:hover { border-color: #4ade80 !important; }
    :host-context([data-theme="dark"]) .debt-card__name { color: #e2e8f5 !important; }
    :host-context([data-theme="dark"]) .debt-card__bar { background: #232d42 !important; }
    :host-context([data-theme="dark"]) .sim-item { background: #1e2638 !important; }
    :host-context([data-theme="dark"]) .sim-item--neutral { background: rgba(245,158,11,.1) !important; border-color: rgba(245,158,11,.3) !important; }
    :host-context([data-theme="dark"]) .sim-val { color: #e2e8f5 !important; }
    :host-context([data-theme="dark"]) .tip { border-color: #232d42 !important; }
    :host-context([data-theme="dark"]) .tip--neutral { background: rgba(245,158,11,.08) !important; border-left-color: #f59e0b !important; }
    :host-context([data-theme="dark"]) .tip strong { color: #e2e8f5 !important; }
    :host-context([data-theme="dark"]) .atable th { background: #1e2638 !important; border-color: #232d42 !important; color: #8393ad !important; }
    :host-context([data-theme="dark"]) .atable td { border-color: #232d42 !important; color: #c5cdd9 !important; }
    :host-context([data-theme="dark"]) .atable-scroll { border-color: #232d42 !important; }
    :host-context([data-theme="dark"]) .atable tfoot td { background: #1e2638 !important; border-color: #232d42 !important; color: #e2e8f5 !important; }
    :host-context([data-theme="dark"]) .atable .due { color: #e2e8f5 !important; }
    :host-context([data-theme="dark"]) .atable .year-start td { border-top-color: #374151 !important; }
    :host-context([data-theme="dark"]) .atable-sum { color: #8393ad !important; }
    :host-context([data-theme="dark"]) .atable-sum strong { color: #4ade80 !important; }
    :host-context([data-theme="dark"]) .atable .pv-col { background: rgba(124,58,237,.10) !important; }
    :host-context([data-theme="dark"]) .atable th.pv-col { background: rgba(124,58,237,.18) !important; color: #c4b5fd !important; }
    :host-context([data-theme="dark"]) .atable .pv,
    :host-context([data-theme="dark"]) .atable .pv-end { color: #c4b5fd !important; }
    :host-context([data-theme="dark"]) .pv-note { background: rgba(124,58,237,.10) !important; color: #8393ad !important; }
    :host-context([data-theme="dark"]) .pv-note strong { color: #c4b5fd !important; }
    :host-context([data-theme="dark"]) .btn--outline { background: #1e2638 !important; border-color: #232d42 !important; color: #c5cdd9 !important; }
    :host-context([data-theme="dark"]) .modal { background: #161c28 !important; }
    :host-context([data-theme="dark"]) input,
    :host-context([data-theme="dark"]) select { background: #1e2638 !important; border-color: #232d42 !important; color: #e2e8f5 !important; }

  
    /* ══ DARK THEME (auto) ══ */
    :host-context([data-theme="dark"]) .upsell-card p { color: #8393ad !important; }
    :host-context([data-theme="dark"]) .debt-card__type { color: #8393ad !important; }
    :host-context([data-theme="dark"]) .debt-card__rate { color: #8393ad !important; }
    :host-context([data-theme="dark"]) .empty-sidebar { color: #8393ad !important; }
    :host-context([data-theme="dark"]) .welcome p { color: #8393ad !important; }
    :host-context([data-theme="dark"]) .scard__sub { color: #8393ad !important; }
    :host-context([data-theme="dark"]) .sim-field label { color: #e2e8f5 !important; }
    :host-context([data-theme="dark"]) .hint { color: #8393ad !important; }
    :host-context([data-theme="dark"]) .sim-label { color: #8393ad !important; }
    :host-context([data-theme="dark"]) .sim-hint { color: #8393ad !important; }
    :host-context([data-theme="dark"]) .btn--ghost { color: #8393ad !important; }
    :host-context([data-theme="dark"]) .fg label { color: #e2e8f5 !important; }
    :host-context([data-theme="dark"]) .input { border-color: #232d42 !important; }
    :host-context([data-theme="dark"]) .mform-actions { border-top-color: #232d42 !important; }
    :host-context([data-theme="dark"]) .tabs { border-bottom-color: #232d42 !important; }
    :host-context([data-theme="dark"]) .tab { color: #8393ad !important; }
    :host-context([data-theme="dark"]) .tab--active { color: #4ade80 !important; border-bottom-color: #4ade80 !important; }
    :host-context([data-theme="dark"]) .ov-hero { background: #161c28 !important; }
    :host-context([data-theme="dark"]) .ov-hero__name,
    :host-context([data-theme="dark"]) .ov-stat__v,
    :host-context([data-theme="dark"]) .ov-issue strong { color: #e2e8f5 !important; }
    :host-context([data-theme="dark"]) .ov-hero__why,
    :host-context([data-theme="dark"]) .ov-how,
    :host-context([data-theme="dark"]) .ov-extra label { color: #c5cdd9 !important; }
    :host-context([data-theme="dark"]) .ov-compare,
    :host-context([data-theme="dark"]) .ov-stat__l,
    :host-context([data-theme="dark"]) .ov-stat__s,
    :host-context([data-theme="dark"]) .ov-issue p { color: #8393ad !important; }
    :host-context([data-theme="dark"]) .ov-stat { background: #1e2638 !important; }
    :host-context([data-theme="dark"]) .ov-stat--main { background: rgba(34,197,94,.10) !important; border-color: rgba(34,197,94,.3) !important; }
    :host-context([data-theme="dark"]) .ov-stat--main .ov-stat__v { color: #4ade80 !important; }
    :host-context([data-theme="dark"]) .ov-issue { background: rgba(245,158,11,.08) !important; border-color: rgba(245,158,11,.3) !important; }
    :host-context([data-theme="dark"]) .ov-order__focus td { background: rgba(220,38,38,.12) !important; }
    :host-context([data-theme="dark"]) .ov-order tbody tr:hover td { background: #1e2638 !important; }
    :host-context([data-theme="dark"]) .ov-plan { border-color: #232d42 !important; }
    :host-context([data-theme="dark"]) .debt-card--paidoff { background: rgba(34,197,94,.08) !important; border-color: rgba(34,197,94,.3) !important; }
    :host-context([data-theme="dark"]) .debt-card--paidoff .debt-card__name,
    :host-context([data-theme="dark"]) .paid-banner strong { color: #86efac !important; }
    :host-context([data-theme="dark"]) .paid-banner { background: rgba(34,197,94,.08) !important; border-color: rgba(34,197,94,.3) !important; }
    :host-context([data-theme="dark"]) .paid-banner p,
    :host-context([data-theme="dark"]) .tl__head p,
    :host-context([data-theme="dark"]) .tl__info { color: #c5cdd9 !important; }
    :host-context([data-theme="dark"]) .po__gain > div { background: rgba(34,197,94,.10) !important; }
    :host-context([data-theme="dark"]) .po__gain span { color: #86efac !important; }
    :host-context([data-theme="dark"]) .po__gain strong { color: #e2e8f5 !important; }
    :host-context([data-theme="dark"]) .seg { border-color: #2a3550 !important; }
    :host-context([data-theme="dark"]) .seg button { background: #161c28 !important; color: #8393ad !important; border-color: #2a3550 !important; }
    :host-context([data-theme="dark"]) .seg .seg--on { background: #2e7736 !important; color: #fff !important; }
    :host-context([data-theme="dark"]) .tl__grid { stroke: #232d42 !important; }
    :host-context([data-theme="dark"]) .tl__line { stroke: #4ade80 !important; }
    :host-context([data-theme="dark"]) .tl__area { fill: rgba(74,222,128,.08) !important; }
    :host-context([data-theme="dark"]) .tl__dot { fill: #161c28 !important; stroke: #8393ad !important; }
    :host-context([data-theme="dark"]) .tl__ev { background: #1e2638 !important; color: #8393ad !important; }
    :host-context([data-theme="dark"]) .tl__ev--paid { background: rgba(34,197,94,.15) !important; color: #86efac !important; }
    :host-context([data-theme="dark"]) .rl-tile { background: #161c28 !important; border-color: #2a3550 !important; }
    :host-context([data-theme="dark"]) .rl-tile--on { background: rgba(34,197,94,.10) !important; border-color: #22c55e !important; }
    :host-context([data-theme="dark"]) .rl-tile__name,
    :host-context([data-theme="dark"]) .rl-tile__pmt { color: #e2e8f5 !important; }
    :host-context([data-theme="dark"]) .rl-tile__ratio { background: #1e2638 !important; color: #8393ad !important; }
    :host-context([data-theme="dark"]) .rl-tile__ratio--top { background: rgba(34,197,94,.15) !important; color: #86efac !important; }
    :host-context([data-theme="dark"]) .rl__head p,
    :host-context([data-theme="dark"]) .rl__empty { color: #8393ad !important; border-color: #2a3550 !important; }
    :host-context([data-theme="dark"]) .rl__tools label { color: #c5cdd9 !important; }
    :host-context([data-theme="dark"]) .ov-stale { background: rgba(59,130,246,.10) !important; border-color: rgba(59,130,246,.3) !important; color: #bfdbfe !important; }
    :host-context([data-theme="dark"]) .mform-contract { background: #1e2638 !important; }
    :host-context([data-theme="dark"]) .mform-contract small { color: #8393ad !important; }
    :host-context([data-theme="dark"]) .debt-card__paid { color: #4ade80 !important; }
    :host-context([data-theme="dark"]) .debt-card__paid--stale { color: #5d6b84 !important; }
    :host-context([data-theme="dark"]) .ov-plan__head,
    :host-context([data-theme="dark"]) .ov-plan__parts li span:last-child { color: #c5cdd9 !important; }
    :host-context([data-theme="dark"]) .ov-plan__parts li { border-top-color: #232d42 !important; color: #8393ad !important; }
    :host-context([data-theme="dark"]) .ov-plan__end { color: #8393ad !important; }
    :host-context([data-theme="dark"]) .ov-plan__head strong { color: #4ade80 !important; }
  `]
})
export class DebtStrategyComponent implements OnInit {
  private api   = inject(ApiService);
  private toast = inject(ToastService);
  plan = inject(PlanService);

  readonly debtSuggestions = [
    'Qual dívida eu devo quitar primeiro?',
    'Quanto estou pagando de juros por mês?',
    'Vale mais a pena amortizar ou investir a diferença?',
    'Em quanto tempo consigo ficar sem dívidas?',
  ];

  loading     = signal(true);
  /** Todas as dívidas, inclusive as quitadas. */
  allDebts    = signal<Debt[]>([]);
  /** Só as ativas: tudo que calcula saldo, plano e alívio usa esta lista. */
  debts       = computed(() => this.allDebts().filter(d => !d.paid_off_at));
  paidDebts   = computed(() => this.allDebts().filter(d => !!d.paid_off_at)
                  .sort((a, b) => (b.paid_off_at ?? '').localeCompare(a.paid_off_at ?? '')));
  selected    = signal<Debt | null>(null);
  showForm    = signal(false);
  saving      = signal(false);
  editingDebt = signal<Debt | null>(null);

  /** Aba aberta: a Visão Geral é a primeira coisa que aparece. */
  tab           = signal<'overview' | 'detail'>('overview');
  /** Valor extra por mês que o usuário pode colocar nas dívidas. */
  extraPayment  = signal(0);
  private extraTouched = false;

  simPayment    = 0;
  benchmarkRate = 0.84; // Selic mensal padrão %

  form: any = this.emptyForm();

  typeOptions = [
    { value: 'mortgage',      label: '🏠 Financiamento Imobiliário' },
    { value: 'car',           label: '🚗 Financiamento Veículo' },
    { value: 'consorcio',     label: '🤝 Consórcio' },
    { value: 'consignado',    label: '💼 Consignado' },
    { value: 'personal_loan', label: '💳 Empréstimo Pessoal' },
    { value: 'other',         label: '📄 Outro' },
  ];

  // ── Computed ────────────────────────────────────────────────────────
  /** Contrato Price com data e total: prazo e juros restantes saem dele, exatos. */
  private fromContract(d: Debt): boolean {
    return !!d.balance_calculated && d.system !== 'sac' && d.remaining_months > 0;
  }
  currentMonths = computed(() => {
    const d = this.selected(); if (!d) return 0;
    if (this.fromContract(d)) return d.remaining_months;
    return calcMonths(d.remaining_balance, d.monthly_rate, d.monthly_payment);
  });
  currentInterest = computed(() => {
    const d = this.selected(); if (!d) return 0;
    // Pagando até o fim: parcelas que faltam − valor para quitar hoje.
    if (this.fromContract(d)) return Math.max(0, d.remaining_months * d.monthly_payment - d.remaining_balance);
    return calcInterestTotal(d.remaining_balance, d.monthly_rate, d.monthly_payment);
  });
  simMonths = computed(() => {
    const d = this.selected(); if (!d) return 0;
    return calcMonths(d.remaining_balance, d.monthly_rate, this.simPayment || d.monthly_payment);
  });
  interestSaved = computed(() => {
    const d = this.selected(); if (!d) return 0;
    return Math.max(0, this.currentInterest() -
      calcInterestTotal(d.remaining_balance, d.monthly_rate, this.simPayment || d.monthly_payment));
  });
  investGain = computed(() => {
    const d = this.selected(); if (!d) return 0;
    const extra = (this.simPayment || d.monthly_payment) - d.monthly_payment;
    if (extra <= 0) return 0;
    return fv(extra, this.benchmarkRate / 100, this.simMonths());
  });
  investBetter = computed(() => this.investGain() > this.interestSaved());

  amortRows = computed(() => {
    const d = this.selected(); if (!d) return [];
    return amortTable(d.remaining_balance, d.monthly_rate, d.monthly_payment);
  });
  simAmortRows = computed(() => {
    const d = this.selected(); if (!d || !this.simPayment || this.simPayment <= d.monthly_payment) return [];
    return amortTable(d.remaining_balance, d.monthly_rate, this.simPayment);
  });

  /** Totais da projeção completa, para o rodapé da tabela. */
  amortTotals = computed(() => {
    const rows = this.amortRows();
    return {
      count: rows.length,
      paid: rows.reduce((s, r) => s + r.payment, 0),
      interest: rows.reduce((s, r) => s + r.interest, 0),
      // Soma dos valores presentes = custo de quitar tudo hoje (≈ saldo devedor).
      pvAll: rows.length ? rows[0].pvToEnd : 0,
      lastLabel: rows.length ? rows[rows.length - 1].dueLabel : '—',
    };
  });

  focusPlan = computed(() => buildFocusPlan(this.debts(), this.extraPayment()));

  // ── Quitação ─────────────────────────────────────────────────────────
  payoffDebt   = signal<Debt | null>(null);
  payoffSaving = signal(false);
  payoffDate   = '';
  payoffAmount: number | null = null;
  readonly todayISO = new Date().toLocaleDateString('sv-SE'); // AAAA-MM-DD no fuso local

  openPayoff(d: Debt) {
    this.payoffDate = this.todayISO;
    this.payoffAmount = Math.round(d.remaining_balance * 100) / 100;
    this.payoffDebt.set(d);
  }
  openPayoffById(id: string) {
    const d = this.allDebts().find(x => x.id === id);
    if (d) this.openPayoff(d);
  }
  payoffInterestAvoided(d: Debt): number | null {
    const j = this.remainingInterestOf(d);
    return Number.isFinite(j) ? j : null;
  }
  confirmPayoff() {
    const d = this.payoffDebt();
    if (!d || !this.payoffDate) return;
    this.payoffSaving.set(true);
    this.api.post(`/debts/${d.id}/payoff`, { date: this.payoffDate, amount: +(this.payoffAmount ?? 0) || 0 }).subscribe({
      next: () => {
        this.payoffSaving.set(false);
        this.payoffDebt.set(null);
        this.reliefIds.update(ids => ids.filter(x => x !== d.id));
        this.toast.success(`${d.name} quitada! ${d.monthly_payment.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })}/mês a menos.`);
        this.selected.set(null);
        this.tab.set('overview');
        this.load();
      },
      error: (e: any) => {
        this.payoffSaving.set(false);
        this.toast.error(e?.error?.error ?? 'Não foi possível registrar a quitação.');
      },
    });
  }
  undoPayoff(d: Debt) {
    this.api.delete(`/debts/${d.id}/payoff`).subscribe(() => {
      this.toast.success(`Quitação de ${d.name} desfeita`);
      this.load();
    });
  }

  // ── Linha do tempo ───────────────────────────────────────────────────
  tlMetric = signal<'count' | 'monthly'>('count');
  tlHover  = signal(-1);

  totalMonthly = computed(() => this.debts().reduce((s, d) => s + d.monthly_payment, 0));

  /** Último mês com parcela de cada dívida, ou da quitação. */
  private endOf(d: Debt): string | null {
    if (d.paid_off_at) return d.paid_off_at;
    if (d.first_due_date && d.total_installments) return addMonthsISO(d.first_due_date, d.total_installments - 1);
    const n = d.remaining_months > 0 ? d.remaining_months : calcMonths(d.remaining_balance, d.monthly_rate, d.monthly_payment);
    if (n >= 9999) return null;
    return addMonthsISO(new Date(), n); // parcela 1 = próximo mês
  }

  timeline = computed(() => {
    const items: TimelineDebt[] = this.allDebts().map(d => ({
      id: d.id, name: d.name, monthly_payment: d.monthly_payment,
      // Contrato: o empréstimo existe desde o mês anterior à 1ª parcela.
      start: d.first_due_date ? addMonthsISO(d.first_due_date, -1) : (d.created_at ? d.created_at.slice(0, 10) : null),
      end: this.endOf(d),
      paidOff: !!d.paid_off_at,
    }));
    return loanTimeline(items, new Date());
  });

  lastEnd = computed(() => {
    const ends = this.debts().map(d => this.endOf(d));
    if (!ends.length || ends.some(e => e === null)) return '';
    const last = ends.sort().at(-1)!;
    const [y, m] = last.split('-').map(Number);
    return `${['jan','fev','mar','abr','mai','jun','jul','ago','set','out','nov','dez'][m - 1]}/${y}`;
  });

  tlChart = computed(() => {
    const pts = this.timeline();
    const metric = this.tlMetric();
    const w = 760, h = 230, padL = metric === 'count' ? 28 : 62, padR = 14, padT = 26, padB = 26;
    const n = pts.length;
    const val = (i: number) => metric === 'count' ? pts[i].count : pts[i].monthly;
    const rawMax = Math.max(1, ...pts.map((_, i) => val(i)));
    const step = metric === 'count' ? Math.max(1, Math.ceil(rawMax / 5)) : niceStep(rawMax / 4);
    const max = Math.ceil(rawMax / step) * step;
    const x = (i: number) => padL + (i * (w - padL - padR)) / Math.max(1, n - 1);
    const y = (v: number) => padT + (1 - v / max) * (h - padT - padB);
    const todayIdx = Math.max(0, pts.findIndex(p => p.isToday));

    // Degraus: o valor do mês vale até o mês seguinte.
    const stepPath = (from: number, to: number) => {
      let d = `M${x(from)},${y(val(from))}`;
      for (let i = from + 1; i <= to; i++) d += ` H${x(i)} V${y(val(i))}`;
      return d;
    };
    const past = stepPath(0, todayIdx);
    const future = stepPath(todayIdx, n - 1);
    const area = stepPath(0, n - 1) + ` V${y(0)} H${x(0)} Z`;

    const yTicks = [];
    for (let v = 0; v <= max + 1e-9; v += step) {
      yTicks.push({ v, y: y(v), label: metric === 'count' ? String(v) : brlShort(v) });
    }
    const every = Math.max(1, Math.ceil(n / 9));
    const xLabels = pts.map((p, i) => ({ i, x: x(i), label: p.label }))
      .filter(l => l.i % every === 0 && Math.abs(l.i - todayIdx) >= Math.ceil(every / 2));
    const markers = pts.flatMap((p, i) => p.events.map((e, k) => ({
      key: `${p.key}-${k}`, x: x(i), y: y(val(i)) - (e.kind === 'paid' ? 0 : 0),
      paid: e.kind === 'paid',
      title: `${p.label}: ${e.kind === 'paid' ? 'quitado' : 'última parcela'} — ${e.name}`,
    })));
    const bw = (w - padL - padR) / Math.max(1, n - 1);
    const bands = pts.map((_, i) => ({ i, x: x(i) - bw / 2, w: bw }));
    const hi = this.tlHover();
    return {
      w, h, padL, padR, padT, padB, past, future, area, yTicks, xLabels, markers, bands,
      todayX: x(todayIdx),
      hover: hi >= 0 && hi < n ? pts[hi] : null,
      hoverX: hi >= 0 && hi < n ? x(hi) : null,
    };
  });

  // ── Simulador de alívio ──────────────────────────────────────────────
  reliefIds    = signal<string[]>([]);
  reliefBudget = signal(0);
  reliefNote   = signal('');

  reliefDebts = computed<ReliefDebt[]>(() =>
    this.debts()
      .filter(d => d.remaining_balance > 0)
      .map(d => ({
        id: d.id, name: d.name,
        remaining_balance: d.remaining_balance,
        monthly_payment: d.monthly_payment,
        remaining_interest: this.remainingInterestOf(d),
      }))
      .sort((a, b) => b.monthly_payment - a.monthly_payment));

  relief = computed(() => reliefSummary(this.reliefDebts(), new Set(this.reliefIds())));

  /** Empréstimo que dá mais alívio por real usado na quitação. */
  bestRatioId = computed(() => {
    const ds = this.reliefDebts();
    return ds.length > 1 ? [...ds].sort((a, b) => reliefPer1000(b) - reliefPer1000(a))[0].id : '';
  });

  isRelief(id: string) { return this.reliefIds().includes(id); }
  toggleRelief(id: string) {
    this.reliefNote.set('');
    this.reliefIds.update(ids => ids.includes(id) ? ids.filter(x => x !== id) : [...ids, id]);
  }
  per1000(d: ReliefDebt) { return reliefPer1000(d); }
  ceil(n: number) { return Math.ceil(n); }

  pickBestRelief() {
    const budget = this.reliefBudget();
    const ids = bestReliefWithin(this.reliefDebts(), budget);
    this.reliefIds.set(ids);
    this.reliefNote.set(ids.length
      ? 'Selecionei a combinação que mais reduz a parcela mensal sem passar do valor informado.'
      : 'Nenhum empréstimo cabe nesse valor. O menor para quitar hoje é ' +
        Math.min(...this.reliefDebts().map(d => d.remaining_balance))
          .toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' }) + '.');
  }

  /** Juros que ainda seriam pagos até o fim, pagando só a parcela. */
  private remainingInterestOf(d: Debt): number {
    if (d.balance_calculated && d.system !== 'sac' && d.remaining_months > 0) {
      return Math.max(0, d.remaining_months * d.monthly_payment - d.remaining_balance);
    }
    return calcInterestTotal(d.remaining_balance, d.monthly_rate, d.monthly_payment);
  }

  totals = computed(() => {
    const ds = this.debts().filter(d => d.remaining_balance > 0);
    return {
      balance:  ds.reduce((s, d) => s + d.remaining_balance, 0),
      interest: ds.reduce((s, d) => s + d.remaining_balance * d.monthly_rate, 0),
    };
  });

  strategy = computed(() => {
    const d = this.selected(); if (!d) return [];
    const r = d.monthly_rate;
    const bench = this.benchmarkRate / 100;
    const tips: { icon: string; title: string; body: string; action: 'pay' | 'invest' | 'neutral' }[] = [];
    const fmt = (v: number) => v.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });

    if (r > 0.02) {
      tips.push({ icon: '🚨', action: 'pay',
        title: 'Taxa muito alta — prioridade máxima',
        body: `Sua taxa de ${(r*100).toFixed(2)}% a.m. (≈${(this.annualRate(d)*100).toFixed(1)}% a.a.) supera qualquer investimento conservador. Quite essa dívida o mais rápido possível antes de investir qualquer valor.` });
    } else if (r > 0.015) {
      tips.push({ icon: '⚠️', action: 'pay',
        title: 'Taxa alta — amortize com prioridade',
        body: `${(r*100).toFixed(2)}% a.m. está acima do CDI. Cada real extra na parcela rende mais do que em renda fixa. Considere aportes mensais para reduzir o saldo devedor.` });
    } else if (r > bench) {
      tips.push({ icon: '📈', action: 'pay',
        title: 'Compensa amortizar mais rápido',
        body: `Sua taxa (${(r*100).toFixed(2)}% a.m.) supera o benchmark configurado (${this.benchmarkRate.toFixed(2)}% a.m.). Pagar parcelas maiores economiza mais do que renderia investindo a diferença.` });
    } else {
      tips.push({ icon: '💰', action: 'invest',
        title: 'Pode valer mais investir a diferença',
        body: `Sua taxa (${(r*100).toFixed(2)}% a.m.) está abaixo do benchmark (${this.benchmarkRate.toFixed(2)}% a.m.). Matematicamente, investir o valor extra pode render mais do que reduzir o prazo da dívida.` });
    }

    if (this.simPayment > d.monthly_payment) {
      const saved = this.interestSaved();
      const gain  = this.investGain();
      const extra = this.simPayment - d.monthly_payment;
      if (saved > gain) {
        tips.push({ icon: '✅', action: 'pay',
          title: `Pagar R$ ${extra.toFixed(0)} a mais vale mais`,
          body: `Economiza ${fmt(saved)} em juros vs. ${fmt(gain)} de rendimento investindo. Diferença de ${fmt(saved - gain)} a favor de quitar mais rápido.` });
      } else {
        tips.push({ icon: '📊', action: 'invest',
          title: `Investir os R$ ${extra.toFixed(0)} extras rende mais`,
          body: `Rendimento projetado de ${fmt(gain)} vs. ${fmt(saved)} economizados em juros. Diferença de ${fmt(gain - saved)} a favor do investimento.` });
      }
    }

    if (this.currentMonths() > 120 && this.currentMonths() < 9999) {
      tips.push({ icon: '📅', action: 'neutral',
        title: 'Dívida de longo prazo — revise periodicamente',
        body: `Com ${months2text(this.currentMonths())} restantes, renegociar a taxa periodicamente pode economizar mais do que amortizações extras. Verifique se há portabilidade de crédito disponível.` });
    }

    return tips;
  });

  // ── Lifecycle ────────────────────────────────────────────────────────
  ngOnInit() {
    if (this.plan.loaded()) {
      if (this.plan.isPremium()) this.load();
      else this.loading.set(false);
    } else {
      this.api.get<any>('/plan').subscribe(r => {
        this.plan.plan.set(r.plan ?? 'free');
        this.plan.features.set(r.features ?? []);
        this.plan.loaded.set(true);
        if (this.plan.isPremium()) this.load();
        else this.loading.set(false);
      });
    }
  }

  load() {
    this.api.get<any>('/debts').subscribe(r => {
      const debts: Debt[] = r.data ?? [];
      this.allDebts.set(debts);
      // A dívida selecionada é recarregada para refletir uma edição.
      const sel = this.selected();
      if (sel) this.selected.set(debts.find(d => d.id === sel.id) ?? null);
      if (!this.extraTouched) this.extraPayment.set(suggestedExtra(debts));
      this.loading.set(false);
    });
  }

  select(d: Debt) {
    this.selected.set(d);
    this.simPayment = d.monthly_payment;
    this.tab.set('detail');
  }

  selectById(id: string) {
    const d = this.allDebts().find(x => x.id === id);
    if (d) this.select(d);
  }

  editById(id: string) {
    const d = this.allDebts().find(x => x.id === id);
    if (d) this.openForm(d);
  }

  /** Aba de detalhe sem dívida escolhida abre a que está em foco. */
  openDetail() {
    if (!this.selected()) {
      const first = this.focusPlan().focus ?? this.debts()[0];
      if (first) { this.selectById(first.id); return; }
    }
    this.tab.set('detail');
  }

  // ── Form ─────────────────────────────────────────────────────────────
  emptyForm() {
    return {
      name: '', type: 'personal_loan', system: 'price',
      original_amount: null, remaining_balance: null,
      monthly_rate_pct: null, monthly_payment: null,
      remaining_months: null, notes: '',
      first_due_date: '', total_installments: null,
    };
  }

  hasContract(): boolean {
    return !!this.form.first_due_date && +this.form.total_installments > 0;
  }

  /** Quantas parcelas já venceram até hoje (inclusive), pelo dia da 1ª. */
  private paidSoFar(first: string, total: number): number {
    const [y, m, d] = first.split('-').map(Number);
    const today = new Date(); today.setHours(0, 0, 0, 0);
    let paid = 0;
    while (paid < total) {
      const due = new Date(y, m - 1 + paid, 1);
      due.setDate(Math.min(d, new Date(due.getFullYear(), due.getMonth() + 1, 0).getDate()));
      if (due > today) break;
      paid++;
    }
    return paid;
  }

  contractHint(): string {
    if (!this.hasContract()) {
      return 'Com a data da 1ª parcela e o total de parcelas, o saldo para quitar hoje é calculado sozinho e ' +
             'diminui a cada parcela paga. Sem eles, vale o saldo digitado abaixo.';
    }
    const total = +this.form.total_installments;
    const paid = this.paidSoFar(this.form.first_due_date, total);
    return `${paid} de ${total} parcelas já venceram; faltam ${total - paid}. ` +
           'O saldo para quitar hoje é calculado com a taxa e a parcela informadas.';
  }

  staleDebts = computed(() => this.debts().filter(d => !d.balance_calculated && d.remaining_balance > 0));
  staleNames = computed(() => this.staleDebts().map(d => d.name).join(', '));

  openForm(d?: Debt) {
    if (d) {
      this.editingDebt.set(d);
      // O saldo do formulário é o digitado (stored_balance), não o calculado
      // para hoje — senão salvar sem mudar nada congelaria o valor de hoje.
      this.form = {
        ...d,
        remaining_balance: d.stored_balance ?? d.remaining_balance,
        monthly_rate_pct: +(d.monthly_rate * 100).toFixed(4),
        first_due_date: d.first_due_date ?? '',
        total_installments: d.total_installments || null,
      };
    } else {
      this.editingDebt.set(null);
      this.form = this.emptyForm();
    }
    this.showForm.set(true);
  }
  closeForm() { this.showForm.set(false); this.editingDebt.set(null); }

  recalcMonths() {
    const b = +this.form.remaining_balance;
    const r = +this.form.monthly_rate_pct / 100;
    const p = +this.form.monthly_payment;
    if (b > 0 && r > 0 && p > 0) {
      const n = calcMonths(b, r, p);
      if (n < 9999) this.form.remaining_months = n;
    }
  }
  calcMonthsHint(): string {
    const b = +this.form.remaining_balance, r = +this.form.monthly_rate_pct / 100, p = +this.form.monthly_payment;
    if (!b || !r || !p) return '';
    const n = calcMonths(b, r, p);
    return n >= 9999 ? '⚠️ Parcela insuficiente para quitar' : `Calculado: ${months2text(n)}`;
  }

  save() {
    this.saving.set(true);
    const payload = {
      ...this.form,
      monthly_rate:      +this.form.monthly_rate_pct / 100,
      original_amount:   +this.form.original_amount || +this.form.remaining_balance,
      remaining_balance: +this.form.remaining_balance || +this.form.original_amount || 0,
      monthly_payment:   +this.form.monthly_payment,
      remaining_months:  +this.form.remaining_months || 0,
      first_due_date:    this.hasContract() ? this.form.first_due_date : '',
      total_installments: this.hasContract() ? +this.form.total_installments : 0,
    };
    delete payload.monthly_rate_pct;
    for (const k of ['balance_calculated', 'stored_balance', 'installments_paid', 'next_due_date', 'id', 'created_at']) {
      delete payload[k];
    }

    const req = this.editingDebt()
      ? this.api.put<any>(`/debts/${this.editingDebt()!.id}`, payload)
      : this.api.post<any>('/debts', payload);

    req.subscribe({
      next: () => {
        this.toast.success('Dívida salva!');
        this.closeForm();
        this.load();
        this.saving.set(false);
      },
      error: err => {
        this.toast.error(err.error?.error ?? 'Erro ao salvar');
        this.saving.set(false);
      }
    });
  }

  confirmItem = signal<{ msg: string; action: () => void } | null>(null);

  remove(d: Debt) {
    this.confirmItem.set({ msg: `Tem certeza que deseja excluir a dívida <strong>${d.name}</strong>?`, action: () => {
      this.api.delete(`/debts/${d.id}`).subscribe(() => {
        this.toast.success('Dívida excluída');
        if (this.selected()?.id === d.id) this.selected.set(null);
        this.load();
      });
    }});
  }

  doDelete() {
    const item = this.confirmItem();
    this.confirmItem.set(null);
    item?.action();
  }

  setExtra(v: any) {
    this.extraTouched = true;
    this.extraPayment.set(Math.max(0, +v || 0));
  }

  // ── Helpers ──────────────────────────────────────────────────────────
  annualRateOf(r: number) { return Math.pow(1 + r, 12) - 1; }
  /** Mês/ano da parcela n a partir de hoje (n = 0 → este mês). */
  dueLabel(n: number | undefined) {
    if (!n || n >= 600) return '—';
    return dueDateFor(n).label;
  }
  typeLabel(t: string) { return TYPES[t] ?? t; }
  annualRate(d: Debt)  { return Math.pow(1 + d.monthly_rate, 12) - 1; }
  rateClass(d: Debt)   { return d.monthly_rate > 0.015 ? 'rate-high' : d.monthly_rate > 0.005 ? 'rate-mid' : 'rate-low'; }
  debtProgress(d: Debt) {
    if (!d.original_amount) return 50;
    return Math.min(100, (1 - d.remaining_balance / d.original_amount) * 100);
  }
  months2text = months2text;
}
