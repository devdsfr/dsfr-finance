import { Component, OnInit, computed, inject, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { catchError, of } from 'rxjs';
import { ApiService } from '../../core/services/api.service';
import { ToastService } from '../../core/services/toast.service';
import { DismissOnBackdropDirective } from '../../shared/directives/dismiss-on-backdrop.directive';
import { BlankZeroDirective } from '../../shared/directives/blank-zero.directive';
import { MoneyMaskDirective } from '../../shared/directives/money-mask.directive';
import { LetterAdjustmentComponent, adjustmentDue, nextAdjustmentDate } from './letter-adjustment.component';
import {
  Consortium, summarize, simulateBid, compareFixedIncome, simulateGrowth, letterSale, remainingInstallments,
  looksReducedInstallment,
} from './consortium-calc';

type SubTab = 'mine' | 'bid' | 'compare' | 'grow';

interface ChartSeries { name: string; cls: string; values: number[]; dashed?: boolean; }

const MESES = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'];
const INDICES = ['INCC', 'IPCA', 'IGP-M', 'Outro'];

function emptyForm() {
  return {
    id: '', name: '', seller: '', group_code: '', quota_code: '',
    credit_letter_value: null as number | null, installment_count: null as number | null,
    installment_value: null as number | null, first_due_date: '', purchase_date: '',
    generate_installments: true,
    admin_fee_pct: null as number | null, reserve_fund_pct: null as number | null,
    adjustment_index: 'INCC', adjustment_rate_pct: null as number | null,
    group_size: null as number | null, avg_winning_bid_pct: null as number | null,
    max_embedded_bid_pct: null as number | null,
    is_awarded: false, awarded_date: '', notes: '',
  };
}

@Component({
  selector: 'app-consortium',
  standalone: true,
  imports: [CommonModule, FormsModule, DismissOnBackdropDirective, BlankZeroDirective, MoneyMaskDirective, LetterAdjustmentComponent],
  template: `
<div class="cs">
  <!-- ── Sub-abas ── -->
  <div class="sub-tabs" role="tablist">
    <button role="tab" [class.on]="sub() === 'mine'" (click)="sub.set('mine')">🎟️ Meus consórcios</button>
    <button role="tab" [class.on]="sub() === 'bid'" (click)="sub.set('bid')">🎯 Simular lance</button>
    <button role="tab" [class.on]="sub() === 'compare'" (click)="sub.set('compare')">⚖️ Consórcio x Renda fixa</button>
    <button role="tab" [class.on]="sub() === 'grow'" (click)="sub.set('grow')">🌱 Crescer patrimônio</button>
  </div>

  @if (loading()) {
    <div class="panel muted">Carregando consórcios…</div>
  } @else {

  <!-- ══════════════ MEUS CONSÓRCIOS ══════════════ -->
  @if (sub() === 'mine') {
    <div class="head-row">
      <div>
        <h2>Meus consórcios</h2>
        <p class="muted">Cadastre cada cota. As parcelas pagas vêm dos lançamentos marcados como pagos.</p>
      </div>
      <button class="btn btn--primary" (click)="openForm()">+ Cadastrar consórcio</button>
    </div>

    @if (list().length === 0) {
      <div class="panel empty">
        <span class="empty__icon">🎟️</span>
        <p><strong>Nenhum consórcio cadastrado.</strong></p>
        <p class="muted">Cadastre o seu para acompanhar parcelas, simular lances e comparar com renda fixa.</p>
      </div>
    } @else {
      @if (summary(); as s) {
        <div class="kpis">
          <div class="kpi">
            <span class="kpi__l">Consórcios</span>
            <span class="kpi__v">{{ s.count }}</span>
            <span class="kpi__s">{{ s.awarded }} contemplado{{ s.awarded === 1 ? '' : 's' }} · {{ s.waiting }} aguardando</span>
          </div>
          <div class="kpi">
            <span class="kpi__l">Cartas de crédito</span>
            <span class="kpi__v">{{ s.letters | currency:'BRL':'symbol':'1.0-0':'pt-BR' }}</span>
            <span class="kpi__s">{{ s.awardedLetters | currency:'BRL':'symbol':'1.0-0':'pt-BR' }} já liberados</span>
          </div>
          <div class="kpi">
            <span class="kpi__l">Já pago</span>
            <span class="kpi__v kpi__v--green">{{ s.paid | currency:'BRL':'symbol':'1.0-0':'pt-BR' }}</span>
            <span class="kpi__s">falta {{ s.remaining | currency:'BRL':'symbol':'1.0-0':'pt-BR' }}</span>
          </div>
          <div class="kpi">
            <span class="kpi__l">Parcelas por mês</span>
            <span class="kpi__v">{{ s.monthly | currency:'BRL':'symbol':'1.2-2':'pt-BR' }}</span>
            <span class="kpi__s">somando todas as cotas</span>
          </div>
          <div class="kpi">
            <span class="kpi__l">Custo das taxas</span>
            <span class="kpi__v kpi__v--red">{{ s.fees ? (s.fees | currency:'BRL':'symbol':'1.0-0':'pt-BR') : '—' }}</span>
            <span class="kpi__s">{{ s.fees ? 'administração + fundo, em ' + feesCount() + ' de ' + s.count + ' cotas' : 'informe as taxas no cadastro' }}</span>
          </div>
        </div>
      }

      <div class="panel">
        <h3>Progresso de cada cota</h3>
        <div class="bars">
          @for (c of list(); track c.id) {
            <div class="bar">
              <div class="bar__top">
                <span class="bar__name">{{ c.name }}</span>
                <span class="chip" [class.chip--ok]="c.is_awarded">{{ c.is_awarded ? '🎉 Contemplado' : '⏳ Aguardando' }}</span>
              </div>
              <div class="bar__track"><div class="bar__fill" [class.bar__fill--ok]="c.is_awarded"
                   [style.width.%]="pct(c.paid_count, c.installment_count)"></div></div>
              <div class="bar__foot">
                <span>{{ c.paid_count }}/{{ c.installment_count }} parcelas · carta {{ c.credit_letter_value | currency:'BRL':'symbol':'1.0-0':'pt-BR' }}</span>
                <span>{{ c.installment_value | currency:'BRL':'symbol':'1.2-2':'pt-BR' }}/mês · termina {{ endLabel(c) }}</span>
              </div>
            </div>
          }
        </div>
      </div>

      <div class="panel">
        <div class="tbl-scroll">
          <table class="tbl">
            <thead>
              <tr><th>Consórcio</th><th>Administradora</th><th>Carta</th><th>Parcela</th><th>Pagas</th>
                  <th>Taxas</th><th>Situação</th><th></th></tr>
            </thead>
            <tbody>
              @for (c of list(); track c.id) {
                <tr>
                  <td class="strong">{{ c.name }}
                    @if (c.group_code || c.quota_code) { <small class="muted">grupo {{ c.group_code || '—' }} · cota {{ c.quota_code || '—' }}</small> }
                  </td>
                  <td>{{ c.seller || '—' }}</td>
                  <td>{{ c.credit_letter_value | currency:'BRL':'symbol':'1.0-0':'pt-BR' }}</td>
                  <td>{{ c.installment_value | currency:'BRL':'symbol':'1.2-2':'pt-BR' }}
                    @if (reduced(c)) { <small class="warn-chip" title="A soma das parcelas é menor que a carta">parcela reduzida?</small> }</td>
                  <td>{{ c.paid_count }}/{{ c.installment_count }}</td>
                  <td>{{ c.admin_fee_pct || c.reserve_fund_pct ? ((c.admin_fee_pct + c.reserve_fund_pct) | number:'1.0-2') + '%' : '—' }}</td>
                  <td>
                    <span class="chip" [class.chip--ok]="c.is_awarded">{{ c.is_awarded ? 'Contemplado' : 'Aguardando' }}</span>
                    @if (adjDue(c)) {
                      <button class="due-chip" (click)="adjustFor.set(c)" title="Registrar o reajuste anual da carta">📈 reajuste pendente</button>
                    } @else if (nextAdj(c) !== '—') {
                      <small class="adj-next">reajuste {{ nextAdj(c) }}</small>
                    }
                  </td>
                  <td class="actions">
                    <button class="link" (click)="adjustFor.set(c)">Reajustar</button>
                    <button class="link" (click)="goBid(c)">Simular lance</button>
                    <button class="link" (click)="openForm(c)">Editar</button>
                  </td>
                </tr>
              }
            </tbody>
          </table>
        </div>
        @if (dueCount()) {
          <p class="hint">📈 {{ dueCount() === 1 ? '1 cota está' : dueCount() + ' cotas estão' }} com o <strong>reajuste anual da carta</strong> vencido.
            Clique em <strong>Reajustar</strong> e informe o índice do ano (está no extrato da administradora): a carta, a parcela e o
            "falta pagar" ficam certos.</p>
        }
        @if (missingDetails()) {
          <p class="hint">💡 Algumas cotas estão sem taxa de administração, participantes ou lance médio. Clique em
            <strong>Editar</strong> e complete com os dados do extrato da administradora: as simulações ficam mais precisas.</p>
        }
      </div>
    }
  }

  <!-- ══════════════ SIMULAR LANCE ══════════════ -->
  @if (sub() === 'bid') {
    @if (!list().length) {
      <div class="panel empty"><p>Cadastre um consórcio para simular lances.</p>
        <button class="btn btn--primary" (click)="sub.set('mine'); openForm()">+ Cadastrar consórcio</button></div>
    } @else {
      <div class="panel">
        <h2>Simular lance e quando recebo a carta</h2>
        <div class="row">
          <div class="fg fg--grow">
            <label>Consórcio</label>
            <select class="input" [ngModel]="bidId()" (ngModelChange)="selectBid($event)">
              @for (c of list(); track c.id) { <option [value]="c.id">{{ c.name }} — carta {{ c.credit_letter_value | currency:'BRL':'symbol':'1.0-0':'pt-BR' }}</option> }
            </select>
          </div>
          <div class="fg">
            <label>Valor do lance</label>
            <input class="input" type="text" inputmode="decimal" appMoneyMask [ngModel]="bidValue()" (ngModelChange)="bidValue.set(+$event || 0)" />
          </div>
        </div>
        @if (bidConsortium(); as c) {
          <div class="quick">
            <span>Lance de</span>
            @for (p of [10, 20, 30, 40, 50]; track p) {
              <button type="button" class="pill" [class.pill--on]="near(bidValue(), c.credit_letter_value * p / 100)"
                      (click)="bidValue.set(c.credit_letter_value * p / 100)">{{ p }}%</button>
            }
            <span class="muted">da carta</span>
          </div>
        }
        <div class="row">
          <div class="fg">
            <label>Lance embutido (% da carta)</label>
            <input class="input" type="number" min="0" appBlankZero [ngModel]="embeddedPct()" (ngModelChange)="embeddedPct.set(+$event || 0)" />
            <small class="muted">Parte do lance tirada da própria carta{{ bidConsortium()?.max_embedded_bid_pct ? ' (máx. ' + bidConsortium()!.max_embedded_bid_pct + '%)' : '' }}</small>
          </div>
          <div class="fg">
            <label>Lance médio vencedor (% da carta)</label>
            <input class="input" type="number" min="0" appBlankZero [ngModel]="avgBidPct()" (ngModelChange)="avgBidPct.set(+$event || 0)" />
            <small class="muted">Veja no resultado das últimas assembleias</small>
          </div>
          <div class="fg">
            <label>Participantes do grupo</label>
            <input class="input" type="number" min="0" appBlankZero [ngModel]="groupSize()" (ngModelChange)="groupSize.set(+$event || 0)" />
          </div>
          <div class="fg fg--sm">
            <label>Sorteios / assembleia</label>
            <input class="input" type="number" min="1" [ngModel]="draws()" (ngModelChange)="draws.set(+$event || 1)" />
          </div>
        </div>
        <div class="seg">
          <button type="button" [class.on]="bidMode() === 'prazo'" (click)="bidMode.set('prazo')">Lance reduz o prazo</button>
          <button type="button" [class.on]="bidMode() === 'parcela'" (click)="bidMode.set('parcela')">Lance reduz a parcela</button>
        </div>
      </div>

      @if (bid(); as b) {
        @if (bidConsortium()?.is_awarded) {
          <p class="hint hint--box">Este consórcio já foi contemplado. A simulação abaixo mostra o efeito de um lance como amortização do saldo.</p>
        }
        <div class="res-grid">
          <div class="res">
            <span class="res__l">Seu lance</span>
            <span class="res__v">{{ b.bidPct | number:'1.0-1' }}% da carta</span>
            <ul>
              <li>Do seu bolso: <strong>{{ b.ownMoney | currency:'BRL':'symbol':'1.2-2':'pt-BR' }}</strong></li>
              <li>Embutido (sai da carta): {{ b.embedded | currency:'BRL':'symbol':'1.2-2':'pt-BR' }}</li>
              <li>Carta que você recebe: <strong>{{ b.creditNet | currency:'BRL':'symbol':'1.2-2':'pt-BR' }}</strong></li>
            </ul>
            @if (b.bidCapped) { <small class="warn">O lance passou do saldo devedor estimado ({{ b.balance | currency:'BRL':'symbol':'1.0-0':'pt-BR' }}) e foi limitado a ele.</small> }
          </div>

          <div class="res" [class.res--ok]="b.vsAverage?.above" [class.res--warn]="b.vsAverage && !b.vsAverage.above">
            <span class="res__l">Chance com lance</span>
            @if (b.vsAverage; as v) {
              @if (v.above) {
                <span class="res__v">Acima da média ✓</span>
                <p>Seu lance supera o lance médio vencedor ({{ avgBidPct() | number:'1.0-1' }}%). Boa chance de contemplação já na
                  <strong>próxima assembleia ({{ monthLabel(1) }})</strong>, se ninguém der lance maior.</p>
              } @else {
                <span class="res__v">Abaixo da média</span>
                <p>Faltam <strong>{{ v.gapValue | currency:'BRL':'symbol':'1.2-2':'pt-BR' }}</strong> ({{ v.gapPct | number:'1.0-1' }} pontos)
                  para alcançar o lance médio vencedor de {{ avgBidPct() | number:'1.0-1' }}%.</p>
              }
            } @else {
              <span class="res__v">—</span>
              <p>Informe o lance médio vencedor das últimas assembleias para comparar.</p>
            }
          </div>

          <div class="res">
            <span class="res__l">Só por sorteio</span>
            @if (b.pendingParticipants) {
              <span class="res__v">1 chance em {{ round(1 / b.chanceNextDraw) }}</span>
              @if (b.drawMonths50 < b.remaining) {
                <ul>
                  <li>na próxima assembleia ({{ monthLabel(1) }})</li>
                  <li>50% de chance até <strong>{{ monthLabel(b.drawMonths50) }}</strong></li>
                  @if (b.drawMonths80 < b.remaining) { <li>80% de chance até <strong>{{ monthLabel(b.drawMonths80) }}</strong></li> }
                  <li>com certeza até o fim do grupo: {{ monthLabel(b.remaining) }}</li>
                </ul>
              } @else {
                <p>na próxima assembleia ({{ monthLabel(1) }}). Num grupo deste tamanho, a chance de sair <strong>só por sorteio</strong>
                  antes do fim é de <strong>{{ b.drawChanceBeforeEnd * 100 | number:'1.0-0' }}%</strong>. Sem lance, o mais provável é
                  receber perto do fim do grupo ({{ monthLabel(b.remaining) }}).</p>
              }
            } @else {
              <span class="res__v">—</span>
              <p>Informe os participantes do grupo. Sem lance, a carta sai no máximo no fim do grupo ({{ monthLabel(b.remaining) }}).</p>
            }
          </div>

          <div class="res">
            <span class="res__l">Depois do lance</span>
            @if (bidMode() === 'prazo') {
              <span class="res__v">{{ b.monthsSaved }} parcelas a menos</span>
              <p>Sobram {{ b.newCount }} parcelas de {{ bidConsortium()!.installment_value | currency:'BRL':'symbol':'1.2-2':'pt-BR' }};
                termina em <strong>{{ monthLabel(b.newCount) }}</strong> em vez de {{ monthLabel(b.remaining) }}.</p>
            } @else {
              <span class="res__v">{{ b.newInstallment | currency:'BRL':'symbol':'1.2-2':'pt-BR' }}/mês</span>
              <p>A parcela cai de {{ bidConsortium()!.installment_value | currency:'BRL':'symbol':'1.2-2':'pt-BR' }}
                pelo mesmo prazo ({{ b.remaining }} parcelas).</p>
            }
          </div>
        </div>
        <p class="foot-note">Saldo devedor estimado como parcelas restantes × parcela atual ({{ b.balance | currency:'BRL':'symbol':'1.2-2':'pt-BR' }}).
          O sorteio supõe que o grupo contempla todos até o fim do prazo. Confirme as regras de lance e o saldo com a administradora.</p>
      }
    }
  }

  <!-- ══════════════ CONSÓRCIO x RENDA FIXA ══════════════ -->
  @if (sub() === 'compare') {
    <div class="panel">
      <h2>Consórcio x Renda fixa</h2>
      <p class="muted">E se, em vez da parcela do consórcio, você investisse o mesmo valor todo mês?</p>
      <div class="row">
        <div class="fg fg--grow">
          <label>Usar dados de</label>
          <select class="input" [ngModel]="cmpId()" (ngModelChange)="selectCompare($event)">
            <option value="">Simulação livre</option>
            @for (c of list(); track c.id) { <option [value]="c.id">{{ c.name }}</option> }
          </select>
        </div>
        <div class="fg"><label>Carta de crédito</label>
          <input class="input" type="text" inputmode="decimal" appMoneyMask [ngModel]="cmpLetter()" (ngModelChange)="cmpLetter.set(+$event || 0)" /></div>
        <div class="fg"><label>Parcela</label>
          <input class="input" type="text" inputmode="decimal" appMoneyMask [ngModel]="cmpInstallment()" (ngModelChange)="cmpInstallment.set(+$event || 0)" /></div>
      </div>
      <div class="row">
        <div class="fg"><label>Prazo (meses)</label>
          <input class="input" type="number" min="1" [ngModel]="cmpMonths()" (ngModelChange)="cmpMonths.set(+$event || 1)" /></div>
        <div class="fg"><label>Renda fixa (% ao ano)</label>
          <input class="input" type="number" step="0.1" [ngModel]="cmpRate()" (ngModelChange)="cmpRate.set(+$event || 0)" />
          <small class="muted">Use a taxa do CDI de hoje ou a do seu CDB</small></div>
        <div class="fg fg--sm"><label>IR (%)</label>
          <input class="input" type="number" step="0.5" [ngModel]="cmpIr()" (ngModelChange)="cmpIr.set(+$event || 0)" /></div>
        <div class="fg"><label>Reajuste da carta (% ao ano)</label>
          <input class="input" type="number" step="0.1" [ngModel]="cmpAdj()" (ngModelChange)="cmpAdj.set(+$event || 0)" />
          <small class="muted">INCC/IPCA estimado</small></div>
      </div>
    </div>

    @if (compare(); as r) {
      @if (cmpReduced()) {
        <p class="hint hint--box">⚠️ A soma das parcelas ({{ cmpInstallment() * cmpMonths() | currency:'BRL':'symbol':'1.0-0':'pt-BR' }}) é menor que a carta.
          Provavelmente é <strong>parcela reduzida até a contemplação</strong>: depois de contemplado ela sobe. Para comparar direito,
          use a parcela cheia (carta + taxas ÷ prazo), que está no contrato.</p>
      }
      <div class="verdict">
        @if (r.reachMonth !== null && r.reachMonth < cmpMonths()) {
          Investindo a mesma parcela, você junta o valor da carta em <strong>{{ r.reachMonth }} meses ({{ monthLabelFromNow(r.reachMonth) }})</strong>,
          antes do fim do consórcio ({{ cmpMonths() }} meses). O consórcio só compensa se você for contemplado antes disso
          (por lance ou sorteio) ou se precisar do bem logo.
        } @else {
          Investindo a mesma parcela, você <strong>não junta o valor da carta</strong> antes do fim do consórcio.
          Nesse cenário o consórcio é a forma mais rápida de ter o crédito.
        }
      </div>
      <div class="kpis kpis--3">
        <div class="kpi">
          <span class="kpi__l">No consórcio você paga</span>
          <span class="kpi__v">{{ r.consortiumPaid | currency:'BRL':'symbol':'1.0-0':'pt-BR' }}</span>
          <span class="kpi__s">para uma carta de {{ r.letterAtEnd | currency:'BRL':'symbol':'1.0-0':'pt-BR' }}
            @if (r.consortiumCost >= 0) { · custo de {{ r.consortiumCost | currency:'BRL':'symbol':'1.0-0':'pt-BR' }} além da carta }
            @else { · com a parcela atual, não fecha a carta }</span>
        </div>
        <div class="kpi">
          <span class="kpi__l">Investindo, no mesmo prazo</span>
          <span class="kpi__v kpi__v--green">{{ r.investedAtEnd | currency:'BRL':'symbol':'1.0-0':'pt-BR' }}</span>
          <span class="kpi__s">já descontado o IR · {{ r.investedSurplus >= 0 ? 'sobram' : 'faltam' }}
            {{ abs(r.investedSurplus) | currency:'BRL':'symbol':'1.0-0':'pt-BR' }} além da carta</span>
        </div>
        <div class="kpi">
          <span class="kpi__l">Diferença no fim</span>
          <span class="kpi__v" [class.kpi__v--green]="r.investedAtEnd > r.letterAtEnd">
            {{ (r.investedAtEnd - r.letterAtEnd) | currency:'BRL':'symbol':'1.0-0':'pt-BR' }}</span>
          <span class="kpi__s">investido − carta reajustada</span>
        </div>
      </div>
      <div class="panel">
        <h3>Evolução mês a mês</h3>
        <ng-container *ngTemplateOutlet="lineChart; context: { $implicit: compareChart() }" />
      </div>
      <p class="foot-note">Rendimento composto mensal, aportes iguais às parcelas e IR cobrado sobre o ganho no resgate.
        Carta e parcela reajustadas uma vez por ano. Estimativa educativa, não é recomendação de investimento.</p>
    }
  }

  <!-- ══════════════ CRESCER PATRIMÔNIO ══════════════ -->
  @if (sub() === 'grow') {
    <div class="panel grow-hero">
      <h2>🌱 Crescer patrimônio com consórcio</h2>
      <p>O consórcio não rende juros: ele cria patrimônio quando a carta vira um bem que se valoriza ou gera renda.
        Estas são as estratégias mais usadas, com os riscos de cada uma.</p>
    </div>

    <div class="strat-grid">
      <div class="strat">
        <span class="strat__icon">🏠</span>
        <h4>Imóvel para alugar</h4>
        <p>Com a carta contemplada, compre um imóvel e alugue. O aluguel ajuda a pagar a parcela, e o imóvel se valoriza.</p>
        <small>Risco: vacância, manutenção e aluguel abaixo da parcela.</small>
      </div>
      <div class="strat">
        <span class="strat__icon">🪜</span>
        <h4>Escada de consórcios</h4>
        <p>Use a renda do primeiro bem contemplado para pagar a próxima cota. Cada contemplação acelera a seguinte.</p>
        <small>Risco: soma de parcelas alta antes das contemplações.</small>
      </div>
      <div class="strat">
        <span class="strat__icon">💸</span>
        <h4>Venda da carta contemplada</h4>
        <p>Carta contemplada tem procura. O comprador devolve o que você pagou e paga um ágio.</p>
        <small>Risco: ágio incerto; só com administradora que permite transferência.</small>
      </div>
      <div class="strat">
        <span class="strat__icon">🎯</span>
        <h4>Lance embutido para antecipar</h4>
        <p>Use parte da carta como lance para ser contemplado antes e começar a gerar renda mais cedo.</p>
        <small>Risco: a carta que sobra pode não comprar o bem que você quer.</small>
      </div>
    </div>

    <div class="panel">
      <h3>Simulador: carta contemplada vira imóvel de aluguel</h3>
      <div class="row">
        <div class="fg fg--grow">
          <label>Usar dados de</label>
          <select class="input" [ngModel]="growId()" (ngModelChange)="selectGrow($event)">
            <option value="">Simulação livre</option>
            @for (c of list(); track c.id) { <option [value]="c.id">{{ c.name }}</option> }
          </select>
        </div>
        <div class="fg"><label>Carta de crédito</label>
          <input class="input" type="text" inputmode="decimal" appMoneyMask [ngModel]="gLetter()" (ngModelChange)="gLetter.set(+$event || 0)" /></div>
        <div class="fg"><label>Parcela</label>
          <input class="input" type="text" inputmode="decimal" appMoneyMask [ngModel]="gInstallment()" (ngModelChange)="gInstallment.set(+$event || 0)" /></div>
        <div class="fg fg--sm"><label>Parcelas restantes</label>
          <input class="input" type="number" min="1" [ngModel]="gRemaining()" (ngModelChange)="gRemaining.set(+$event || 1)" /></div>
      </div>
      <div class="row">
        <div class="fg"><label>Contempla em (meses)</label>
          <input class="input" type="number" min="1" [ngModel]="gAward()" (ngModelChange)="gAward.set(+$event || 1)" />
          <small class="muted">1 = já na próxima assembleia{{ growDrawHint() }}</small></div>
        <div class="fg"><label>Aluguel (% do valor ao mês)</label>
          <input class="input" type="number" step="0.05" [ngModel]="gRent()" (ngModelChange)="gRent.set(+$event || 0)" />
          <small class="muted">Comum: 0,4% a 0,6%</small></div>
        <div class="fg"><label>Valorização (% ao ano)</label>
          <input class="input" type="number" step="0.5" [ngModel]="gApp()" (ngModelChange)="gApp.set(+$event || 0)" /></div>
        <div class="fg"><label>Reajuste da carta (% ao ano)</label>
          <input class="input" type="number" step="0.5" [ngModel]="gAdj()" (ngModelChange)="gAdj.set(+$event || 0)" /></div>
      </div>
    </div>

    @if (growth(); as g) {
      @if (gReduced()) {
        <p class="hint hint--box">⚠️ A soma das parcelas ({{ gInstallment() * gRemaining() | currency:'BRL':'symbol':'1.0-0':'pt-BR' }}) é menor que a carta:
          provavelmente é <strong>parcela reduzida até a contemplação</strong>. Depois de contemplado ela sobe, e este cenário fica otimista.
          Use a parcela cheia do contrato para uma conta mais realista.</p>
      }
      <div class="kpis">
        <div class="kpi">
          <span class="kpi__l">Imóvel comprado</span>
          <span class="kpi__v">{{ g.letterAtAward | currency:'BRL':'symbol':'1.0-0':'pt-BR' }}</span>
          <span class="kpi__s">em {{ monthLabelFromNow(gAward()) }}</span>
        </div>
        <div class="kpi">
          <span class="kpi__l">Aluguel</span>
          <span class="kpi__v">{{ g.firstRent | currency:'BRL':'symbol':'1.0-0':'pt-BR' }}/mês</span>
          <span class="kpi__s">cobre {{ g.rentCoverage * 100 | number:'1.0-0' }}% da parcela</span>
        </div>
        <div class="kpi">
          <span class="kpi__l">Imóvel no fim, quitado</span>
          <span class="kpi__v kpi__v--green">{{ g.assetAtEnd | currency:'BRL':'symbol':'1.0-0':'pt-BR' }}</span>
          <span class="kpi__s">em {{ monthLabelFromNow(gRemaining()) }}</span>
        </div>
        <div class="kpi">
          <span class="kpi__l">Patrimônio líquido no fim</span>
          <span class="kpi__v" [class.kpi__v--green]="g.netAtEnd > 0">{{ g.netAtEnd | currency:'BRL':'symbol':'1.0-0':'pt-BR' }}</span>
          <span class="kpi__s">imóvel + aluguéis − parcelas pagas</span>
        </div>
        @if (growCompare(); as rf) {
          <div class="kpi">
            <span class="kpi__l">Renda fixa no mesmo prazo</span>
            <span class="kpi__v">{{ rf.investedAtEnd | currency:'BRL':'symbol':'1.0-0':'pt-BR' }}</span>
            <span class="kpi__s">investindo as mesmas parcelas a {{ cmpRate() }}% a.a. (− IR) · ganho de
              {{ (rf.investedAtEnd - rf.consortiumPaid) | currency:'BRL':'symbol':'1.0-0':'pt-BR' }}</span>
          </div>
        }
      </div>
      <div class="verdict">
        @if (growCompare(); as rf) {
          @if (g.netAtEnd > rf.investedAtEnd - rf.consortiumPaid) {
            Nesse cenário, a estratégia do imóvel gera <strong>{{ (g.netAtEnd - (rf.investedAtEnd - rf.consortiumPaid)) | currency:'BRL':'symbol':'1.0-0':'pt-BR' }} a mais</strong>
            de patrimônio que investir as parcelas em renda fixa.
          } @else {
            Nesse cenário, <strong>investir as parcelas em renda fixa rende mais</strong> que a estratégia do imóvel. Tente contemplar antes
            (lance) ou um aluguel maior.
          }
        }
      </div>
      <div class="panel">
        <h3>Patrimônio ao longo do tempo</h3>
        <ng-container *ngTemplateOutlet="lineChart; context: { $implicit: growthChart() }" />
      </div>
    }

    @if (awardedList().length) {
      <div class="panel">
        <h3>💸 Quanto vale vender uma carta contemplada</h3>
        <div class="row">
          <div class="fg fg--grow">
            <label>Carta contemplada</label>
            <select class="input" [ngModel]="saleId()" (ngModelChange)="saleId.set($event)">
              @for (c of awardedList(); track c.id) { <option [value]="c.id">{{ c.name }}</option> }
            </select>
          </div>
          <div class="fg"><label>Ágio (% da carta)</label>
            <input class="input" type="number" step="1" [ngModel]="agio()" (ngModelChange)="agio.set(+$event || 0)" /></div>
        </div>
        @if (sale(); as s) {
          <p class="sale">Você receberia <strong>{{ s.receive | currency:'BRL':'symbol':'1.2-2':'pt-BR' }}</strong>:
            o que já pagou de volta mais <strong>{{ s.profit | currency:'BRL':'symbol':'1.2-2':'pt-BR' }}</strong> de ágio.</p>
        }
      </div>
    }
    <p class="foot-note">Simulações educativas com valores constantes de aluguel e valorização. Não consideram IR sobre aluguel,
      vacância, ITBI, escritura e manutenção. Não é recomendação de investimento.</p>
  }
  }
</div>

<!-- ── Gráfico de linhas reutilizável ── -->
<ng-template #lineChart let-ch>
  @if (ch) {
    <div class="ch__info">
      @if (ch.hover !== null) {
        <strong>{{ ch.labels[ch.hover] }}</strong>:
        @for (s of ch.series; track s.name) {
          <span class="ch__val"><i class="sw" [class]="'sw ' + s.cls"></i>{{ s.name }}: {{ s.values[ch.hover] | currency:'BRL':'symbol':'1.0-0':'pt-BR' }}</span>
        }
      } @else {
        <span class="muted">Passe o mouse no gráfico para ver cada mês.</span>
      }
    </div>
    <svg class="ch" [attr.viewBox]="'0 0 ' + ch.w + ' ' + ch.h" preserveAspectRatio="none" (mouseleave)="chartHover.set(-1)">
      @for (t of ch.yTicks; track t.y) {
        <line class="ch__grid" [attr.x1]="ch.padL" [attr.x2]="ch.w - ch.padR" [attr.y1]="t.y" [attr.y2]="t.y" />
        <text class="ch__ylab" [attr.x]="ch.padL - 6" [attr.y]="t.y + 3">{{ t.label }}</text>
      }
      @for (s of ch.paths; track s.name) {
        <path [attr.d]="s.d" [class]="'ch__line ' + s.cls" [class.ch__line--dash]="s.dashed" />
      }
      @for (x of ch.xLabels; track x.x) {
        <text class="ch__xlab" [attr.x]="x.x" [attr.y]="ch.h - 6">{{ x.label }}</text>
      }
      @if (ch.hover !== null) {
        <line class="ch__cursor" [attr.x1]="ch.hoverX" [attr.x2]="ch.hoverX" [attr.y1]="ch.padT" [attr.y2]="ch.h - ch.padB" />
      }
      @for (b of ch.bands; track b.i) {
        <rect class="ch__band" [attr.x]="b.x" y="0" [attr.width]="b.w" [attr.height]="ch.h" (mouseenter)="chartHover.set(b.i)" (click)="chartHover.set(b.i)" />
      }
    </svg>
    <div class="ch__legend">
      @for (s of ch.series; track s.name) { <span><i [class]="'sw ' + s.cls" [class.sw--dash]="s.dashed"></i>{{ s.name }}</span> }
    </div>
  }
</ng-template>

@if (adjustFor(); as af) {
  <app-letter-adjustment [c]="af" (closed)="adjustFor.set(null)" (saved)="adjustFor.set(null); load()" />
}

<!-- ── Modal de cadastro ── -->
@if (formOpen()) {
  <div class="overlay" appDismissOnBackdrop (backdropDismiss)="formOpen.set(false)">
    <div class="modal">
      <h2>{{ form.id ? 'Editar consórcio' : 'Cadastrar consórcio' }}</h2>
      <div class="row">
        <div class="fg fg--grow"><label>Nome *</label>
          <input class="input" [(ngModel)]="form.name" placeholder="Ex: Imóvel — Porto Seguro" /></div>
        <div class="fg"><label>Administradora</label><input class="input" [(ngModel)]="form.seller" /></div>
      </div>
      <div class="row">
        <div class="fg"><label>Grupo</label><input class="input" [(ngModel)]="form.group_code" /></div>
        <div class="fg"><label>Cota</label><input class="input" [(ngModel)]="form.quota_code" /></div>
        <div class="fg"><label>Data da adesão</label><input class="input" type="date" [(ngModel)]="form.purchase_date" /></div>
      </div>

      <h4 class="sec">Plano</h4>
      <div class="row">
        <div class="fg"><label>Carta de crédito *</label>
          <input class="input" type="text" inputmode="decimal" appMoneyMask [(ngModel)]="form.credit_letter_value" /></div>
        <div class="fg"><label>Prazo (meses) *</label>
          <input class="input" type="number" min="1" appBlankZero [(ngModel)]="form.installment_count" [disabled]="!!form.id" /></div>
        <div class="fg"><label>Parcela *</label>
          <input class="input" type="text" inputmode="decimal" appMoneyMask [(ngModel)]="form.installment_value" [disabled]="!!form.id" /></div>
        <div class="fg"><label>1ª parcela</label>
          <input class="input" type="date" [(ngModel)]="form.first_due_date" [disabled]="!!form.id" /></div>
      </div>
      @if (!form.id) {
        <label class="check"><input type="checkbox" [(ngModel)]="form.generate_installments" />
          <span>Gerar as parcelas como contas a pagar (aparecem em Compromissos e Previsão)</span></label>
      } @else {
        <p class="hint">Prazo e parcela não mudam aqui porque as parcelas já foram geradas como lançamentos.</p>
      }

      <h4 class="sec">Custos e reajuste <small class="muted">(estão no contrato ou no extrato)</small></h4>
      <div class="row">
        <div class="fg"><label>Taxa de administração total (%)</label>
          <input class="input" type="number" step="0.01" min="0" appBlankZero [(ngModel)]="form.admin_fee_pct" placeholder="Ex: 18" /></div>
        <div class="fg"><label>Fundo de reserva (%)</label>
          <input class="input" type="number" step="0.01" min="0" appBlankZero [(ngModel)]="form.reserve_fund_pct" placeholder="Ex: 2" /></div>
        <div class="fg fg--sm"><label>Índice</label>
          <select class="input" [(ngModel)]="form.adjustment_index">
            @for (i of indices; track i) { <option [value]="i">{{ i }}</option> }
          </select></div>
        <div class="fg"><label>Reajuste estimado (% ao ano)</label>
          <input class="input" type="number" step="0.1" appBlankZero [(ngModel)]="form.adjustment_rate_pct" placeholder="Ex: 5" /></div>
      </div>

      <h4 class="sec">Grupo e lances <small class="muted">(para simular a contemplação)</small></h4>
      <div class="row">
        <div class="fg"><label>Participantes do grupo</label>
          <input class="input" type="number" min="0" appBlankZero [(ngModel)]="form.group_size" /></div>
        <div class="fg"><label>Lance médio vencedor (%)</label>
          <input class="input" type="number" step="0.1" min="0" appBlankZero [(ngModel)]="form.avg_winning_bid_pct" /></div>
        <div class="fg"><label>Lance embutido máximo (%)</label>
          <input class="input" type="number" step="0.1" min="0" appBlankZero [(ngModel)]="form.max_embedded_bid_pct" /></div>
      </div>

      <label class="check"><input type="checkbox" [(ngModel)]="form.is_awarded" /><span>🎉 Já fui contemplado</span></label>
      @if (form.is_awarded) {
        <div class="row"><div class="fg fg--sm2"><label>Data da contemplação</label>
          <input class="input" type="date" [(ngModel)]="form.awarded_date" /></div></div>
      }
      <div class="fg"><label>Observações</label><textarea class="input" rows="2" [(ngModel)]="form.notes"></textarea></div>

      <div class="foot">
        <button class="btn btn--ghost" (click)="formOpen.set(false)">Cancelar</button>
        <button class="btn btn--primary" [disabled]="!canSave() || saving()" (click)="save()">{{ saving() ? 'Salvando…' : 'Salvar' }}</button>
      </div>
    </div>
  </div>
}
`,
  styles: [`
    :host { display: block; }
    .sub-tabs { display: flex; gap: .4rem; flex-wrap: wrap; margin-bottom: 1.2rem; }
    .sub-tabs button { background: #fff; border: 1px solid #e5e7eb; border-radius: 9999px; padding: .45rem .95rem;
      font-size: .82rem; font-weight: 600; color: #4b5563; cursor: pointer; }
    .sub-tabs button:hover { border-color: #86efac; color: #166534; }
    .sub-tabs button.on { background: #2e7736; border-color: #2e7736; color: #fff; }
    .panel { background: #fff; border-radius: .75rem; box-shadow: 0 1px 3px rgba(0,0,0,.07); padding: 1.2rem 1.4rem; margin-bottom: 1rem; }
    h2 { font-size: 1.1rem; margin: 0 0 .3rem; color: #111; }
    h3 { font-size: .95rem; margin: 0 0 .8rem; color: #111; }
    .muted { color: #6b7280; font-size: .8rem; }
    .head-row { display: flex; justify-content: space-between; align-items: flex-end; gap: 1rem; flex-wrap: wrap; margin-bottom: 1rem; }
    .head-row p { margin: 0; }
    .empty { text-align: center; padding: 2.2rem 1rem; }
    .empty__icon { font-size: 2.2rem; display: block; margin-bottom: .4rem; }
    .empty p { margin: .25rem 0 .8rem; }

    .kpis { display: grid; grid-template-columns: repeat(auto-fit, minmax(170px, 1fr)); gap: .75rem; margin-bottom: 1rem; }
    .kpis--3 { grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); }
    .kpi { background: #fff; border-radius: .75rem; box-shadow: 0 1px 3px rgba(0,0,0,.07); padding: .9rem 1rem;
      display: flex; flex-direction: column; gap: .2rem; }
    .kpi__l { font-size: .68rem; text-transform: uppercase; letter-spacing: .05em; color: #6b7280; }
    .kpi__v { font-size: 1.25rem; font-weight: 800; color: #111; }
    .kpi__v--green { color: #16a34a; } .kpi__v--red { color: #dc2626; }
    .kpi__s { font-size: .74rem; color: #6b7280; }

    .bars { display: flex; flex-direction: column; gap: .9rem; }
    .bar__top { display: flex; justify-content: space-between; align-items: center; gap: .5rem; margin-bottom: .3rem; }
    .bar__name { font-weight: 600; font-size: .88rem; color: #111; }
    .bar__track { height: 9px; background: #f3f4f6; border-radius: 9999px; overflow: hidden; }
    .bar__fill { height: 100%; background: #f59e0b; border-radius: 9999px; min-width: 3px; }
    .bar__fill--ok { background: #16a34a; }
    .bar__foot { display: flex; justify-content: space-between; gap: .5rem; flex-wrap: wrap; font-size: .74rem; color: #6b7280; margin-top: .25rem; }
    .chip { font-size: .7rem; padding: .12rem .5rem; border-radius: 9999px; background: #fef3c7; color: #92400e; white-space: nowrap; }
    .chip--ok { background: #dcfce7; color: #166534; }

    .tbl-scroll { overflow-x: auto; }
    .tbl { width: 100%; border-collapse: collapse; font-size: .82rem; }
    .tbl th { text-align: left; font-size: .7rem; text-transform: uppercase; color: #6b7280; padding: .5rem; border-bottom: 1px solid #e5e7eb; white-space: nowrap; }
    .tbl td { padding: .6rem .5rem; border-bottom: 1px solid #f3f4f6; color: #374151; white-space: nowrap; }
    .tbl td.strong { font-weight: 600; color: #111; }
    .tbl td small { display: block; font-weight: 400; }
    .actions { text-align: right; }
    td .adj-next { display: block; font-size: .66rem; color: #9ca3af; margin-top: .15rem; }
    .due-chip { display: block; margin-top: .2rem; background: #fef3c7; color: #92400e; border: 1px solid #fde68a; border-radius: 9999px; font-size: .7rem; font-weight: 600; padding: .1rem .5rem; cursor: pointer; }
    .warn-chip { display: inline-block !important; margin-top: .15rem; font-size: .66rem; color: #92400e; background: #fef3c7; border-radius: 9999px; padding: 0 .4rem; }
    .link { background: none; border: none; color: #2e7736; font-weight: 600; font-size: .78rem; cursor: pointer; padding: 0 .3rem; }
    .hint { font-size: .78rem; color: #6b7280; margin: .8rem 0 0; line-height: 1.5; }
    .hint--box { background: #f5f3ff; border-left: 3px solid #8b5cf6; border-radius: .35rem; padding: .7rem .85rem; margin-bottom: 1rem; color: #4b5563; }

    .row { display: flex; flex-wrap: wrap; gap: .8rem; margin-bottom: .6rem; }
    .fg { display: flex; flex-direction: column; gap: .25rem; min-width: 140px; flex: 1; }
    .fg--grow { flex: 2.5; min-width: 220px; } .fg--sm { max-width: 130px; } .fg--sm2 { max-width: 220px; }
    .fg label { font-size: .74rem; font-weight: 600; color: #374151; }
    .fg small { font-size: .7rem; }
    .input { padding: .45rem .7rem; border: 1px solid #d1d5db; border-radius: .35rem; font-size: .85rem; width: 100%; background: #fff; color: #111; }
    .input:disabled { background: #f3f4f6; color: #6b7280; }
    .quick { display: flex; align-items: center; gap: .4rem; flex-wrap: wrap; font-size: .8rem; color: #374151; margin: -.1rem 0 .8rem; }
    .pill { border: 1px solid #d1d5db; background: #fff; border-radius: 9999px; padding: .15rem .6rem; font-size: .75rem; cursor: pointer; color: #374151; }
    .pill--on { background: #2e7736; border-color: #2e7736; color: #fff; }
    .seg { display: inline-flex; border: 1px solid #d1d5db; border-radius: .45rem; overflow: hidden; margin-top: .3rem; }
    .seg button { background: #fff; border: none; padding: .4rem .8rem; font-size: .78rem; color: #4b5563; cursor: pointer; }
    .seg button + button { border-left: 1px solid #d1d5db; }
    .seg button.on { background: #2e7736; color: #fff; font-weight: 600; }

    .res-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(240px, 1fr)); gap: .8rem; margin-bottom: .6rem; }
    .res { background: #fff; border-radius: .75rem; box-shadow: 0 1px 3px rgba(0,0,0,.07); padding: 1rem 1.1rem; border-top: 4px solid #d1d5db; }
    .res--ok { border-top-color: #16a34a; } .res--warn { border-top-color: #f59e0b; }
    .res__l { display: block; font-size: .68rem; text-transform: uppercase; letter-spacing: .05em; color: #6b7280; }
    .res__v { display: block; font-size: 1.2rem; font-weight: 800; color: #111; margin: .2rem 0 .4rem; }
    .res p, .res ul { margin: 0; font-size: .8rem; color: #374151; line-height: 1.55; }
    .res ul { padding-left: 1rem; }
    .warn { display: block; color: #b45309; font-size: .72rem; margin-top: .4rem; }
    .foot-note { font-size: .72rem; color: #9ca3af; margin: .2rem 0 1rem; line-height: 1.5; }

    .verdict { background: #f0fdf4; border: 1px solid #bbf7d0; border-radius: .6rem; padding: .85rem 1rem; font-size: .86rem;
      color: #14532d; line-height: 1.55; margin-bottom: 1rem; }

    .grow-hero p { margin: .3rem 0 0; font-size: .86rem; color: #374151; line-height: 1.55; }
    .strat-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: .8rem; margin-bottom: 1rem; }
    .strat { background: #fff; border-radius: .75rem; box-shadow: 0 1px 3px rgba(0,0,0,.07); padding: 1rem 1.1rem; }
    .strat__icon { font-size: 1.5rem; }
    .strat h4 { margin: .3rem 0 .3rem; font-size: .92rem; color: #111; }
    .strat p { margin: 0 0 .5rem; font-size: .8rem; color: #374151; line-height: 1.5; }
    .strat small { font-size: .72rem; color: #b45309; }
    .sale { font-size: .88rem; color: #374151; margin: .3rem 0 0; }

    .ch__info { min-height: 1.4rem; font-size: .78rem; color: #374151; margin-bottom: .2rem; }
    .ch__val { margin-left: .6rem; white-space: nowrap; }
    .ch { width: 100%; height: 240px; display: block; overflow: visible; }
    .ch__grid { stroke: #f0f0f0; }
    .ch__ylab { font-size: 10px; fill: #9ca3af; text-anchor: end; }
    .ch__xlab { font-size: 10px; fill: #9ca3af; text-anchor: middle; }
    .ch__line { fill: none; stroke-width: 2.4; stroke-linejoin: round; }
    .ch__line--dash { stroke-dasharray: 6 4; }
    .ch__cursor { stroke: #9ca3af; }
    .ch__band { fill: transparent; cursor: crosshair; }
    .ch__legend { display: flex; gap: 1rem; flex-wrap: wrap; font-size: .74rem; color: #6b7280; margin-top: .3rem; }
    .sw { display: inline-block; width: 16px; height: 0; border-top: 3px solid; vertical-align: middle; margin-right: .3rem; }
    .sw--dash { border-top-style: dashed; }
    .c-green { stroke: #16a34a; border-color: #16a34a; }
    .c-blue  { stroke: #2563eb; border-color: #2563eb; }
    .c-red   { stroke: #dc2626; border-color: #dc2626; }
    .c-amber { stroke: #d97706; border-color: #d97706; }
    .c-gray  { stroke: #6b7280; border-color: #6b7280; }

    .overlay { position: fixed; inset: 0; background: rgba(0,0,0,.45); z-index: 700; display: flex; align-items: center; justify-content: center; padding: 1rem; }
    .modal { background: #fff; border-radius: .75rem; padding: 1.5rem; width: 100%; max-width: 760px; max-height: 92vh; overflow-y: auto; }
    .modal h2 { margin-bottom: 1rem; }
    .sec { font-size: .8rem; text-transform: uppercase; letter-spacing: .05em; color: #2e7736; margin: 1rem 0 .5rem; }
    .check { display: flex; align-items: center; gap: .45rem; font-size: .84rem; color: #374151; margin: .4rem 0; cursor: pointer; }
    .foot { display: flex; justify-content: flex-end; gap: .6rem; margin-top: 1rem; }
    .btn { border-radius: .4rem; padding: .5rem 1.1rem; font-size: .85rem; font-weight: 600; cursor: pointer; }
    .btn--primary { background: #2e7736; color: #fff; border: none; }
    .btn--primary:disabled { opacity: .45; cursor: default; }
    .btn--ghost { background: none; border: 1px solid #d1d5db; color: #374151; }

    @media (max-width: 700px) { .panel { padding: 1rem; } }

    /* ══ DARK ══ */
    :host-context([data-theme="dark"]) .panel,
    :host-context([data-theme="dark"]) .kpi,
    :host-context([data-theme="dark"]) .res,
    :host-context([data-theme="dark"]) .strat,
    :host-context([data-theme="dark"]) .modal { background: #161c28 !important; }
    :host-context([data-theme="dark"]) h2, :host-context([data-theme="dark"]) h3, :host-context([data-theme="dark"]) h4,
    :host-context([data-theme="dark"]) .kpi__v, :host-context([data-theme="dark"]) .res__v,
    :host-context([data-theme="dark"]) .bar__name, :host-context([data-theme="dark"]) .tbl td.strong { color: #e2e8f5 !important; }
    :host-context([data-theme="dark"]) .kpi__v--green { color: #4ade80 !important; }
    :host-context([data-theme="dark"]) .kpi__v--red { color: #f87171 !important; }
    :host-context([data-theme="dark"]) .res p, :host-context([data-theme="dark"]) .res ul, :host-context([data-theme="dark"]) .strat p,
    :host-context([data-theme="dark"]) .tbl td, :host-context([data-theme="dark"]) .fg label, :host-context([data-theme="dark"]) .check,
    :host-context([data-theme="dark"]) .grow-hero p, :host-context([data-theme="dark"]) .sale, :host-context([data-theme="dark"]) .quick,
    :host-context([data-theme="dark"]) .ch__info { color: #c5cdd9 !important; }
    :host-context([data-theme="dark"]) .muted, :host-context([data-theme="dark"]) .kpi__l, :host-context([data-theme="dark"]) .kpi__s,
    :host-context([data-theme="dark"]) .res__l, :host-context([data-theme="dark"]) .bar__foot, :host-context([data-theme="dark"]) .tbl th,
    :host-context([data-theme="dark"]) .hint { color: #8393ad !important; }
    :host-context([data-theme="dark"]) .input { background: #1e2638 !important; border-color: #2a3550 !important; color: #e2e8f5 !important; }
    :host-context([data-theme="dark"]) .input:disabled { background: #161c28 !important; color: #8393ad !important; }
    :host-context([data-theme="dark"]) .sub-tabs button { background: #161c28 !important; border-color: #2a3550 !important; color: #8393ad !important; }
    :host-context([data-theme="dark"]) .sub-tabs button.on { background: #2e7736 !important; border-color: #2e7736 !important; color: #fff !important; }
    :host-context([data-theme="dark"]) .bar__track { background: #232d42 !important; }
    :host-context([data-theme="dark"]) .tbl th, :host-context([data-theme="dark"]) .tbl td { border-color: #232d42 !important; }
    :host-context([data-theme="dark"]) .verdict { background: rgba(34,197,94,.08) !important; border-color: rgba(34,197,94,.3) !important; color: #bbf7d0 !important; }
    :host-context([data-theme="dark"]) .hint--box { background: rgba(139,92,246,.12) !important; color: #c5cdd9 !important; }
    :host-context([data-theme="dark"]) .pill, :host-context([data-theme="dark"]) .seg button { background: #1e2638 !important; border-color: #2a3550 !important; color: #c5cdd9 !important; }
    :host-context([data-theme="dark"]) .pill--on, :host-context([data-theme="dark"]) .seg button.on { background: #2e7736 !important; color: #fff !important; }
    :host-context([data-theme="dark"]) .ch__grid { stroke: #232d42 !important; }
    :host-context([data-theme="dark"]) .link { color: #4ade80 !important; }
    :host-context([data-theme="dark"]) .btn--ghost { border-color: #2a3550 !important; color: #c5cdd9 !important; }
  `],
})
export class ConsortiumComponent implements OnInit {
  private api = inject(ApiService);
  private toast = inject(ToastService);

  readonly indices = INDICES;

  sub     = signal<SubTab>('mine');
  all     = signal<any[]>([]);
  loading = signal(true);
  saving  = signal(false);
  formOpen = signal(false);
  form = emptyForm();

  /** Só os consórcios, com os campos numéricos garantidos. */
  list = computed<Consortium[]>(() => this.all()
    .filter(a => a.type === 'consorcio')
    .map(a => ({
      ...a,
      admin_fee_pct: +a.admin_fee_pct || 0, reserve_fund_pct: +a.reserve_fund_pct || 0,
      adjustment_rate_pct: +a.adjustment_rate_pct || 0, group_size: +a.group_size || 0,
      avg_winning_bid_pct: +a.avg_winning_bid_pct || 0, max_embedded_bid_pct: +a.max_embedded_bid_pct || 0,
      adjustment_index: a.adjustment_index ?? '', group_code: a.group_code ?? '', quota_code: a.quota_code ?? '',
    })));
  summary = computed(() => summarize(this.list()));
  adjustFor = signal<Consortium | null>(null);
  dueCount = computed(() => this.list().filter(c => adjustmentDue(c as any)).length);
  adjDue(c: Consortium) { return adjustmentDue(c as any); }
  nextAdj(c: Consortium) {
    const d = nextAdjustmentDate(c as any);
    return d ? `próximo em ${MESES[d.getMonth()]}/${d.getFullYear()}` : '—';
  }
  feesCount = computed(() => this.list().filter(c => c.admin_fee_pct || c.reserve_fund_pct).length);
  missingDetails = computed(() => this.list().some(c => !c.admin_fee_pct || !c.group_size || !c.avg_winning_bid_pct));
  awardedList = computed(() => this.list().filter(c => c.is_awarded));

  ngOnInit() { this.load(); }

  load() {
    this.loading.set(true);
    this.api.get<any>('/assets').pipe(catchError(() => of({ data: [] }))).subscribe(r => {
      this.all.set(r.data ?? []);
      this.loading.set(false);
      const first = this.list()[0];
      if (first && !this.bidId()) this.selectBid(first.id);
      if (!this.saleId() && this.awardedList()[0]) this.saleId.set(this.awardedList()[0].id);
    });
  }

  // ── Cadastro ─────────────────────────────────────────────────────────
  openForm(c?: Consortium) {
    this.form = emptyForm();
    if (c) {
      const a = c as any;
      Object.assign(this.form, {
        id: c.id, name: c.name, seller: c.seller ?? '', group_code: c.group_code, quota_code: c.quota_code,
        credit_letter_value: c.credit_letter_value, installment_count: c.installment_count,
        installment_value: c.installment_value, first_due_date: c.first_due_date ?? '', purchase_date: a.purchase_date ?? '',
        admin_fee_pct: c.admin_fee_pct || null, reserve_fund_pct: c.reserve_fund_pct || null,
        adjustment_index: c.adjustment_index || 'INCC', adjustment_rate_pct: c.adjustment_rate_pct || null,
        group_size: c.group_size || null, avg_winning_bid_pct: c.avg_winning_bid_pct || null,
        max_embedded_bid_pct: c.max_embedded_bid_pct || null,
        is_awarded: c.is_awarded, awarded_date: c.awarded_date ?? '', notes: a.notes ?? '',
      });
    }
    this.formOpen.set(true);
  }

  canSave() {
    const f = this.form;
    return !!f.name && +(f.credit_letter_value ?? 0) > 0 && +(f.installment_count ?? 0) > 0 && +(f.installment_value ?? 0) > 0;
  }

  save() {
    if (!this.canSave()) return;
    const f = this.form;
    const details = {
      admin_fee_pct: +(f.admin_fee_pct ?? 0) || 0, reserve_fund_pct: +(f.reserve_fund_pct ?? 0) || 0,
      adjustment_index: f.adjustment_index === 'Outro' ? '' : f.adjustment_index,
      adjustment_rate_pct: +(f.adjustment_rate_pct ?? 0) || 0, group_code: f.group_code, quota_code: f.quota_code,
      group_size: +(f.group_size ?? 0) || 0, avg_winning_bid_pct: +(f.avg_winning_bid_pct ?? 0) || 0,
      max_embedded_bid_pct: +(f.max_embedded_bid_pct ?? 0) || 0,
    };
    const base = {
      name: f.name, type: 'consorcio', seller: f.seller || null, notes: f.notes,
      credit_letter_value: +(f.credit_letter_value ?? 0), is_awarded: f.is_awarded,
      awarded_date: f.is_awarded && f.awarded_date ? f.awarded_date : null,
      purchase_date: f.purchase_date || null, ...details,
    };
    this.saving.set(true);
    let req;
    if (f.id) {
      // PUT grava o registro inteiro: parte do que já existe e troca só o que o formulário edita.
      const cur = this.all().find(a => a.id === f.id) ?? {};
      req = this.api.put<any>(`/assets/${f.id}`, {
        ...cur, ...base,
        wallet_name: cur.wallet_name || 'Principal', area_unit: cur.area_unit || 'm2',
        purchase_value: cur.purchase_value ?? 0, market_value: cur.market_value ?? 0,
      });
    } else {
      req = this.api.post<any>('/assets', {
        ...base,
        installment_count: +(f.installment_count ?? 0), installment_value: +(f.installment_value ?? 0),
        first_due_date: f.first_due_date || null,
        generate_installments: f.generate_installments && !!f.first_due_date,
      });
    }
    req.pipe(catchError(() => of(null))).subscribe(res => {
      this.saving.set(false);
      if (!res) { this.toast.error('Não foi possível salvar o consórcio.'); return; }
      const n = res.installments_created ?? 0;
      this.toast.success(f.id ? 'Consórcio atualizado.' : n ? `Consórcio salvo e ${n} parcelas geradas.` : 'Consórcio salvo.');
      this.formOpen.set(false);
      this.load();
    });
  }

  // ── Simular lance ────────────────────────────────────────────────────
  bidId       = signal('');
  bidValue    = signal(0);
  embeddedPct = signal(0);
  avgBidPct   = signal(0);
  groupSize   = signal(0);
  draws       = signal(1);
  bidMode     = signal<'prazo' | 'parcela'>('prazo');

  bidConsortium = computed(() => this.list().find(c => c.id === this.bidId()) ?? null);

  selectBid(id: string) {
    this.bidId.set(id);
    const c = this.list().find(x => x.id === id);
    if (!c) return;
    this.avgBidPct.set(c.avg_winning_bid_pct);
    this.groupSize.set(c.group_size);
    this.embeddedPct.set(0);
    this.bidValue.set(Math.round(c.credit_letter_value * (c.avg_winning_bid_pct || 20) / 100));
  }
  goBid(c: Consortium) { this.selectBid(c.id); this.sub.set('bid'); }

  bid = computed(() => {
    const c = this.bidConsortium();
    if (!c) return null;
    return simulateBid(c, {
      bid: this.bidValue(), embeddedPct: this.embeddedPct(), mode: this.bidMode(),
      avgWinningBidPct: this.avgBidPct(), groupSize: this.groupSize(), drawsPerMonth: Math.max(1, this.draws()),
    });
  });

  /** Mês da assembleia n (1 = próxima), a partir do próximo vencimento da cota. */
  monthLabel(n: number) {
    const c = this.bidConsortium();
    const base = c?.next_due_date ? new Date(c.next_due_date + 'T12:00:00') : new Date();
    if (!c?.next_due_date) base.setMonth(base.getMonth() + 1);
    const d = new Date(base.getFullYear(), base.getMonth() + Math.max(0, n - 1), 1);
    return `${MESES[d.getMonth()]}/${d.getFullYear()}`;
  }
  monthLabelFromNow(n: number) {
    const now = new Date();
    const d = new Date(now.getFullYear(), now.getMonth() + n, 1);
    return `${MESES[d.getMonth()]}/${d.getFullYear()}`;
  }
  endLabel(c: Consortium) {
    const n = remainingInstallments(c);
    if (n === 0) return 'quitado';
    const base = c.next_due_date ? new Date(c.next_due_date + 'T12:00:00') : new Date();
    const d = new Date(base.getFullYear(), base.getMonth() + n - 1, 1);
    return `${MESES[d.getMonth()]}/${d.getFullYear()}`;
  }

  // ── Consórcio x Renda fixa ───────────────────────────────────────────
  cmpId          = signal('');
  cmpLetter      = signal(100000);
  cmpInstallment = signal(1200);
  cmpMonths      = signal(100);
  cmpRate        = signal(12);
  cmpIr          = signal(15);
  cmpAdj         = signal(5);

  selectCompare(id: string) {
    this.cmpId.set(id);
    const c = this.list().find(x => x.id === id);
    if (!c) return;
    this.cmpLetter.set(c.credit_letter_value);
    this.cmpInstallment.set(c.installment_value);
    this.cmpMonths.set(Math.max(1, remainingInstallments(c) || c.installment_count));
    if (c.adjustment_rate_pct) this.cmpAdj.set(c.adjustment_rate_pct);
  }

  cmpReduced = computed(() => looksReducedInstallment({
    credit_letter_value: this.cmpLetter(), installment_value: this.cmpInstallment(), installment_count: this.cmpMonths(),
  }));

  compare = computed(() => {
    if (this.cmpLetter() <= 0 || this.cmpInstallment() <= 0) return null;
    return compareFixedIncome({
      letter: this.cmpLetter(), installment: this.cmpInstallment(), months: Math.max(1, Math.min(600, this.cmpMonths())),
      adjustmentPctYear: this.cmpAdj(), ratePctYear: this.cmpRate(), irPct: this.cmpIr(),
    });
  });

  compareChart = computed(() => {
    const r = this.compare();
    if (!r) return null;
    return this.buildChart([
      { name: 'Investindo (líquido)', cls: 'c-green', values: r.series.map(p => p.invested) },
      { name: 'Carta reajustada', cls: 'c-blue', values: r.series.map(p => p.letter), dashed: true },
      { name: 'Pago no consórcio', cls: 'c-red', values: r.series.map(p => p.consortiumPaid) },
    ], r.series.map(p => this.monthLabelFromNow(p.month)));
  });

  // ── Crescer patrimônio ───────────────────────────────────────────────
  growId       = signal('');
  gLetter      = signal(300000);
  gInstallment = signal(1800);
  gRemaining   = signal(180);
  gAward       = signal(12);
  gRent        = signal(0.5);
  gApp         = signal(5);
  gAdj         = signal(5);

  selectGrow(id: string) {
    this.growId.set(id);
    const c = this.list().find(x => x.id === id);
    if (!c) return;
    this.gLetter.set(c.credit_letter_value);
    this.gInstallment.set(c.installment_value);
    const rem = Math.max(1, remainingInstallments(c) || c.installment_count);
    this.gRemaining.set(rem);
    if (c.adjustment_rate_pct) this.gAdj.set(c.adjustment_rate_pct);
    // Contemplado: compra já. Senão, um cenário de 12 meses (ex.: com lance), que a pessoa ajusta.
    this.gAward.set(c.is_awarded ? 1 : Math.min(12, rem));
  }

  /** Mediana do sorteio para a cota escolhida, como referência ao lado do campo. */
  growDrawHint = computed(() => {
    const c = this.list().find(x => x.id === this.growId());
    if (!c || c.is_awarded || !c.group_size) return '';
    const b = simulateBid(c, { bid: 0, embeddedPct: 0, mode: 'prazo', avgWinningBidPct: 0, groupSize: c.group_size, drawsPerMonth: 1 });
    return b.drawMonths50 < b.remaining ? ` · só por sorteio, metade das chances até o mês ${b.drawMonths50}` : ' · só por sorteio, perto do fim do grupo';
  });

  gReduced = computed(() => looksReducedInstallment({
    credit_letter_value: this.gLetter(), installment_value: this.gInstallment(), installment_count: this.gRemaining(),
  }));

  growth = computed(() => {
    if (this.gLetter() <= 0 || this.gInstallment() <= 0) return null;
    return simulateGrowth({
      letter: this.gLetter(), installment: this.gInstallment(), remaining: Math.max(1, Math.min(600, this.gRemaining())),
      monthsToAward: this.gAward(), rentPctMonth: this.gRent(), appreciationPctYear: this.gApp(), adjustmentPctYear: this.gAdj(),
    });
  });

  /** Mesmas parcelas investidas em renda fixa pelo mesmo prazo, para comparar. */
  growCompare = computed(() => {
    if (this.gLetter() <= 0 || this.gInstallment() <= 0) return null;
    return compareFixedIncome({
      letter: this.gLetter(), installment: this.gInstallment(), months: Math.max(1, Math.min(600, this.gRemaining())),
      adjustmentPctYear: this.gAdj(), ratePctYear: this.cmpRate(), irPct: this.cmpIr(),
    });
  });

  growthChart = computed(() => {
    const g = this.growth();
    if (!g) return null;
    return this.buildChart([
      { name: 'Patrimônio líquido', cls: 'c-green', values: g.series.map(p => p.net) },
      { name: 'Cota / imóvel', cls: 'c-blue', values: g.series.map(p => p.assetValue) },
      { name: 'Saldo devedor', cls: 'c-red', values: g.series.map(p => p.debt), dashed: true },
    ], g.series.map(p => this.monthLabelFromNow(p.month)));
  });

  saleId = signal('');
  agio   = signal(10);
  sale = computed(() => {
    const c = this.awardedList().find(x => x.id === this.saleId());
    return c ? letterSale(c, this.agio()) : null;
  });

  // ── Gráfico ──────────────────────────────────────────────────────────
  chartHover = signal(-1);

  private buildChart(series: ChartSeries[], labels: string[]) {
    const n = labels.length;
    if (n < 2) return null;
    const w = 760, h = 240, padL = 64, padR = 12, padT = 12, padB = 24;
    const all = series.flatMap(s => s.values);
    const minV = Math.min(0, ...all);
    const maxV = Math.max(1, ...all);
    const step = niceStep((maxV - minV) / 4);
    const lo = Math.floor(minV / step) * step, hi = Math.ceil(maxV / step) * step;
    const x = (i: number) => padL + (i * (w - padL - padR)) / (n - 1);
    const y = (v: number) => padT + (1 - (v - lo) / (hi - lo || 1)) * (h - padT - padB);
    const paths = series.map(s => ({
      name: s.name, cls: s.cls, dashed: !!s.dashed,
      d: s.values.map((v, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(' '),
    }));
    const yTicks = [];
    for (let v = lo; v <= hi + 1e-6; v += step) yTicks.push({ y: y(v), label: brlShort(v) });
    const every = Math.max(1, Math.ceil(n / 8));
    const xLabels = labels.map((l, i) => ({ i, x: x(i), label: l })).filter(l => l.i % every === 0);
    const bw = (w - padL - padR) / (n - 1);
    const bands = labels.map((_, i) => ({ i, x: x(i) - bw / 2, w: bw }));
    const hv = this.chartHover();
    const hover = hv >= 0 && hv < n ? hv : null;
    return { w, h, padL, padR, padT, padB, series, labels, paths, yTicks, xLabels, bands,
             hover, hoverX: hover !== null ? x(hover) : 0 };
  }

  // ── auxiliares de template ───────────────────────────────────────────
  reduced(c: Consortium) { return looksReducedInstallment(c); }
  pct(a: number, b: number) { return b > 0 ? Math.min(100, (a / b) * 100) : 0; }
  near(a: number, b: number) { return Math.abs(a - b) < 0.5; }
  round(n: number) { return Math.round(n); }
  abs(n: number) { return Math.abs(n); }
}

function niceStep(raw: number): number {
  const p = Math.pow(10, Math.floor(Math.log10(Math.max(raw, 1))));
  const f = raw / p;
  return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10) * p;
}
function brlShort(v: number): string {
  const a = Math.abs(v);
  const s = a >= 1e6 ? `${(a / 1e6).toLocaleString('pt-BR', { maximumFractionDigits: 1 })} mi`
          : a >= 1000 ? `${(a / 1000).toLocaleString('pt-BR', { maximumFractionDigits: 0 })} mil`
          : `${Math.round(a)}`;
  return `${v < 0 ? '−' : ''}R$ ${s}`;
}
