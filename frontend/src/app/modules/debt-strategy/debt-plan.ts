/**
 * Plano de quitação pelo método avalanche: todo dinheiro extra vai para a
 * dívida de juros mais altos; quando ela acaba, a parcela dela passa a
 * reforçar a próxima. É a ordem que minimiza o total de juros pagos.
 *
 * Funções puras, sem Angular, para poderem ser testadas isoladamente.
 */

export interface PlanDebt {
  id: string;
  name: string;
  remaining_balance: number;
  monthly_rate: number;
  monthly_payment: number;
  remaining_months: number;
}

export interface DebtIssue {
  debt: PlanDebt;
  /** Juros do mês com o saldo cadastrado. */
  monthlyInterest: number;
  /**
   * O saldo cadastrado é ≈ parcela × parcelas restantes: provavelmente é o
   * "total a pagar" do contrato (com juros futuros) e não o saldo devedor.
   */
  looksLikeTotalToPay: boolean;
}

export interface FocusPlan {
  /** Dívida para onde vai o dinheiro extra agora (maior taxa entre as válidas). */
  focus: PlanDebt | null;
  /** Segunda da fila, para comparar o custo de cada real parado nela. */
  next: PlanDebt | null;
  /** Ordem de ataque: dívidas válidas da maior para a menor taxa. */
  order: PlanDebt[];
  /** Dívidas cuja parcela não cobre os juros: ficam fora da conta. */
  issues: DebtIssue[];
  /** Juros que a dívida em foco cobra neste mês. */
  focusMonthlyInterest: number;
  /** Total de juros até quitar tudo, pagando só as parcelas atuais. */
  baselineInterest: number;
  /** Total de juros seguindo o plano com o valor extra. */
  planInterest: number;
  /** Economia de juros do plano em relação a pagar só as parcelas. */
  interestSaved: number;
  /** Meses até zerar todas as dívidas válidas, sem e com o plano. */
  baselineMonths: number;
  planMonths: number;
  /** Meses até quitar a dívida em foco, sem e com o plano. */
  focusBaselineMonths: number;
  focusPlanMonths: number;
  /** Mês de quitação de cada dívida válida seguindo o plano, por id. */
  planPaidOffAt: Record<string, number>;
  /**
   * Economia só na dívida em foco: juros dela pagando só a parcela, menos os
   * juros dela pagando parcela + extra. É o número que responde "quanto eu
   * economizo nesta dívida".
   */
  focusInterestSaved: number;
  /**
   * Parte da economia do plano que vem só de reaproveitar as parcelas das
   * dívidas quitadas (o plano com extra zero). O resto vem do valor extra.
   */
  rolloverSaved: number;
}

const CAP_MONTHS = 600; // trava de segurança: 50 anos

/** A parcela cobre os juros do mês? Sem isso a dívida nunca diminui. */
export function amortizes(d: PlanDebt): boolean {
  return d.monthly_payment > d.remaining_balance * d.monthly_rate + 0.01;
}

export function looksLikeTotalToPay(d: PlanDebt): boolean {
  if (!d.remaining_months || d.remaining_balance <= 0) return false;
  const total = d.monthly_payment * d.remaining_months;
  return Math.abs(d.remaining_balance - total) / d.remaining_balance < 0.02;
}

interface SimResult {
  totalInterest: number;
  months: number;
  /** Mês em que cada dívida zerou, por id. */
  paidOffAt: Record<string, number>;
}

/**
 * Simula mês a mês. Com rollover=false cada dívida paga só a própria parcela
 * (o cenário de hoje). Com rollover=true o orçamento total (parcelas + extra)
 * é mantido, e o que sobra depois das parcelas mínimas vai para as dívidas na
 * ordem recebida (maior taxa primeiro).
 */
function simulate(debts: PlanDebt[], extra: number, rollover: boolean): SimResult {
  const bal = debts.map(d => d.remaining_balance);
  const budget = debts.reduce((s, d) => s + d.monthly_payment, 0) + extra;
  const paidOffAt: Record<string, number> = {};
  let totalInterest = 0;
  let month = 0;

  while (bal.some(b => b > 0.005) && month < CAP_MONTHS) {
    month++;
    let spent = 0;
    for (let i = 0; i < debts.length; i++) {
      if (bal[i] <= 0.005) continue;
      const interest = bal[i] * debts[i].monthly_rate;
      totalInterest += interest;
      bal[i] += interest;
      const pay = Math.min(debts[i].monthly_payment, bal[i]);
      bal[i] -= pay;
      spent += pay;
    }
    if (rollover) {
      let left = budget - spent;
      for (let i = 0; i < debts.length && left > 0.005; i++) {
        if (bal[i] <= 0.005) continue;
        const pay = Math.min(left, bal[i]);
        bal[i] -= pay;
        left -= pay;
      }
    }
    for (let i = 0; i < debts.length; i++) {
      if (bal[i] <= 0.005 && paidOffAt[debts[i].id] === undefined) {
        bal[i] = 0;
        paidOffAt[debts[i].id] = month;
      }
    }
  }
  return { totalInterest, months: month, paidOffAt };
}

export function buildFocusPlan(debts: PlanDebt[], extra: number): FocusPlan {
  const active = debts.filter(d => d.remaining_balance > 0.005);
  const issues: DebtIssue[] = active
    .filter(d => !amortizes(d))
    .map(d => ({
      debt: d,
      monthlyInterest: d.remaining_balance * d.monthly_rate,
      looksLikeTotalToPay: looksLikeTotalToPay(d),
    }));

  // Maior taxa primeiro; empate → menor saldo (quita antes e libera a parcela).
  const order = active
    .filter(amortizes)
    .sort((a, b) => b.monthly_rate - a.monthly_rate || a.remaining_balance - b.remaining_balance);

  const focus = order[0] ?? null;
  const base = simulate(order, 0, false);
  const plan = simulate(order, Math.max(0, extra), true);
  const rolloverOnly = simulate(order, 0, true);
  const focusSaved = focus
    ? simulate([focus], 0, false).totalInterest - simulate([focus], Math.max(0, extra), true).totalInterest
    : 0;

  return {
    focus,
    next: order[1] ?? null,
    order,
    issues,
    focusMonthlyInterest: focus ? focus.remaining_balance * focus.monthly_rate : 0,
    baselineInterest: base.totalInterest,
    planInterest: plan.totalInterest,
    interestSaved: Math.max(0, base.totalInterest - plan.totalInterest),
    baselineMonths: base.months,
    planMonths: plan.months,
    focusBaselineMonths: focus ? base.paidOffAt[focus.id] ?? CAP_MONTHS : 0,
    focusPlanMonths: focus ? plan.paidOffAt[focus.id] ?? CAP_MONTHS : 0,
    planPaidOffAt: plan.paidOffAt,
    focusInterestSaved: Math.max(0, focusSaved),
    rolloverSaved: Math.max(0, base.totalInterest - rolloverOnly.totalInterest),
  };
}

/** Valor extra sugerido: 10% das parcelas somadas, arredondado a R$ 50 (mín. R$ 100). */
export function suggestedExtra(debts: PlanDebt[]): number {
  const total = debts.reduce((s, d) => s + d.monthly_payment, 0);
  return Math.max(100, Math.round((total * 0.1) / 50) * 50);
}

// ── Simulador de alívio: quitar alguns empréstimos agora ─────────────────

export interface ReliefDebt {
  id: string;
  name: string;
  /** Valor para quitar hoje. */
  remaining_balance: number;
  /** Parcela que deixa de sair todo mês ao quitar. */
  monthly_payment: number;
  /** Juros que ainda seriam pagos até o fim; Infinity quando a parcela não cobre os juros. */
  remaining_interest: number;
}

export interface ReliefSummary {
  count: number;
  /** Quanto é preciso para quitar os selecionados hoje. */
  payoff: number;
  /** Quanto a soma das parcelas mensais cai. */
  relief: number;
  /** Soma das parcelas de todos os empréstimos, antes e depois de quitar. */
  monthlyBefore: number;
  monthlyAfter: number;
  /** Fração da parcela mensal total que deixa de existir (0 a 1). */
  reliefShare: number;
  /** Juros que deixam de ser pagos; null se algum selecionado não tem fim. */
  interestAvoided: number | null;
  /** Meses de alívio para "recuperar" o valor usado na quitação. */
  paybackMonths: number;
}

/** Alívio mensal a cada R$ 1.000 usados para quitar: parcela ÷ saldo × 1.000. */
export function reliefPer1000(d: ReliefDebt): number {
  return d.remaining_balance > 0 ? (d.monthly_payment / d.remaining_balance) * 1000 : 0;
}

export function reliefSummary(debts: ReliefDebt[], selected: ReadonlySet<string>): ReliefSummary {
  const active = debts.filter(d => d.remaining_balance > 0.005);
  const chosen = active.filter(d => selected.has(d.id));
  const payoff = chosen.reduce((s, d) => s + d.remaining_balance, 0);
  const relief = chosen.reduce((s, d) => s + d.monthly_payment, 0);
  const monthlyBefore = active.reduce((s, d) => s + d.monthly_payment, 0);
  const finite = chosen.every(d => Number.isFinite(d.remaining_interest));
  return {
    count: chosen.length,
    payoff,
    relief,
    monthlyBefore,
    monthlyAfter: monthlyBefore - relief,
    reliefShare: monthlyBefore > 0 ? relief / monthlyBefore : 0,
    interestAvoided: finite ? chosen.reduce((s, d) => s + d.remaining_interest, 0) : null,
    paybackMonths: relief > 0 ? payoff / relief : 0,
  };
}

/**
 * Combinação de empréstimos que mais reduz a parcela mensal sem passar do
 * valor disponível. Até 20 empréstimos testa todas as combinações (resposta
 * exata); acima disso, escolhe pelo maior alívio por real. Empate de alívio:
 * a que usa menos dinheiro.
 */
export function bestReliefWithin(debts: ReliefDebt[], budget: number): string[] {
  const items = debts.filter(d => d.remaining_balance > 0.005 && d.remaining_balance <= budget + 0.005);
  if (budget <= 0 || items.length === 0) return [];

  if (items.length <= 20) {
    let best = 0, bestRelief = -1, bestCost = Infinity;
    for (let mask = 1; mask < 1 << items.length; mask++) {
      let cost = 0, relief = 0;
      for (let i = 0; i < items.length; i++) {
        if (mask & (1 << i)) { cost += items[i].remaining_balance; relief += items[i].monthly_payment; }
      }
      if (cost > budget + 0.005) continue;
      if (relief > bestRelief + 0.005 || (Math.abs(relief - bestRelief) <= 0.005 && cost < bestCost)) {
        best = mask; bestRelief = relief; bestCost = cost;
      }
    }
    return items.filter((_, i) => best & (1 << i)).map(d => d.id);
  }

  const ids: string[] = [];
  let left = budget;
  for (const d of [...items].sort((a, b) => reliefPer1000(b) - reliefPer1000(a))) {
    if (d.remaining_balance <= left + 0.005) { ids.push(d.id); left -= d.remaining_balance; }
  }
  return ids;
}

// ── Linha do tempo: quantos empréstimos ativos mês a mês ─────────────────

export interface TimelineDebt {
  id: string;
  name: string;
  monthly_payment: number;
  /** Primeiro mês com o empréstimo (AAAA-MM-DD); null quando não se sabe. */
  start: string | null;
  /** Último mês com parcela, ou mês da quitação; null quando não tem fim. */
  end: string | null;
  paidOff: boolean;
}

export interface TimelineEvent { name: string; kind: 'paid' | 'ends'; }

export interface TimelinePoint {
  /** AAAA-MM */
  key: string;
  label: string;
  count: number;
  monthly: number;
  isPast: boolean;
  isToday: boolean;
  events: TimelineEvent[];
}

const MESES = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'];

/** Índice absoluto do mês (ano × 12 + mês) de uma data AAAA-MM-DD ou Date. */
function monthIndex(d: string | Date): number {
  if (typeof d === 'string') {
    const [y, m] = d.split('-').map(Number);
    return y * 12 + (m - 1);
  }
  return d.getFullYear() * 12 + d.getMonth();
}

/**
 * Pontos mensais da linha do tempo. Um empréstimo conta como ativo do mês de
 * início até o mês da última parcela (ou da quitação), inclusive. Sem início
 * conhecido, conta desde o começo do gráfico; sem fim, até o fim do gráfico.
 * O gráfico começa no primeiro início conhecido (no máximo `maxPast` meses
 * atrás) e termina no último fim (no máximo `maxFuture` meses à frente).
 */
export function loanTimeline(debts: TimelineDebt[], today: Date, maxPast = 24, maxFuture = 120): TimelinePoint[] {
  const now = monthIndex(today);
  if (debts.length === 0) return [];
  const starts = debts.filter(d => d.start).map(d => monthIndex(d.start!));
  const ends = debts.filter(d => d.end).map(d => monthIndex(d.end!));
  const first = Math.max(now - maxPast, Math.min(now, ...starts));
  const hasOpenEnd = debts.some(d => !d.end);
  const last = Math.min(now + maxFuture, Math.max(now, ...ends, hasOpenEnd ? now + 12 : now));

  const points: TimelinePoint[] = [];
  for (let m = first; m <= last; m++) {
    let count = 0, monthly = 0;
    const events: TimelineEvent[] = [];
    for (const d of debts) {
      const s = d.start ? monthIndex(d.start) : -Infinity;
      const e = d.end ? monthIndex(d.end) : Infinity;
      if (m >= s && m <= e) { count++; monthly += d.monthly_payment; }
      if (m === e) events.push({ name: d.name, kind: d.paidOff ? 'paid' : 'ends' });
    }
    const y = Math.floor(m / 12), mo = m % 12;
    points.push({
      key: `${y}-${String(mo + 1).padStart(2, '0')}`,
      label: `${MESES[mo]}/${String(y).slice(2)}`,
      count, monthly, isPast: m < now, isToday: m === now, events,
    });
  }
  return points;
}

/** Soma n meses a uma data AAAA-MM-DD (dia vira 01). */
export function addMonthsISO(d: string | Date, n: number): string {
  const idx = monthIndex(d) + n;
  return `${Math.floor(idx / 12)}-${String((idx % 12) + 1).padStart(2, '0')}-01`;
}
