/**
 * Cálculos da aba Consórcios. Funções puras, sem Angular, para serem
 * testadas isoladamente. Percentuais de entrada em % (18 = 18%).
 *
 * Tudo aqui é estimativa: o saldo devedor de um consórcio é um percentual do
 * fundo comum que muda com o reajuste da carta, e a contemplação depende das
 * regras e do histórico do grupo. Os resultados servem para comparar
 * cenários, não substituem o extrato da administradora.
 */

export interface Consortium {
  id: string;
  name: string;
  seller?: string;
  credit_letter_value: number;
  installment_count: number;
  installment_value: number;
  paid_count: number;
  paid_value: number;
  remaining_value: number;
  is_awarded: boolean;
  awarded_date?: string | null;
  first_due_date?: string | null;
  next_due_date?: string | null;
  admin_fee_pct: number;
  reserve_fund_pct: number;
  adjustment_index: string;
  adjustment_rate_pct: number;
  group_code: string;
  quota_code: string;
  group_size: number;
  avg_winning_bid_pct: number;
  max_embedded_bid_pct: number;
}

// ── Painel ───────────────────────────────────────────────────────────────

export interface ConsortiumSummary {
  count: number;
  awarded: number;
  waiting: number;
  /** Soma das cartas de crédito. */
  letters: number;
  awardedLetters: number;
  paid: number;
  remaining: number;
  /** Soma das parcelas dos consórcios que ainda têm parcela a pagar. */
  monthly: number;
  /** Custo estimado: taxa de administração + fundo de reserva, em R$. */
  fees: number;
}

/**
 * A soma das parcelas não cobre a carta: quase sempre é plano com parcela
 * reduzida até a contemplação (a parcela sobe depois de contemplado).
 */
export function looksReducedInstallment(c: Pick<Consortium, 'credit_letter_value' | 'installment_value' | 'installment_count'>): boolean {
  return c.installment_count > 0 && c.installment_value * c.installment_count < c.credit_letter_value * 0.98;
}

export function remainingInstallments(c: Consortium): number {
  return Math.max(0, c.installment_count - c.paid_count);
}

export function summarize(list: Consortium[]): ConsortiumSummary {
  return {
    count: list.length,
    awarded: list.filter(c => c.is_awarded).length,
    waiting: list.filter(c => !c.is_awarded).length,
    letters: list.reduce((s, c) => s + c.credit_letter_value, 0),
    awardedLetters: list.filter(c => c.is_awarded).reduce((s, c) => s + c.credit_letter_value, 0),
    paid: list.reduce((s, c) => s + c.paid_value, 0),
    remaining: list.reduce((s, c) => s + c.remaining_value, 0),
    monthly: list.filter(c => remainingInstallments(c) > 0).reduce((s, c) => s + c.installment_value, 0),
    fees: list.reduce((s, c) => s + c.credit_letter_value * (c.admin_fee_pct + c.reserve_fund_pct) / 100, 0),
  };
}

// ── Lance e sorteio ──────────────────────────────────────────────────────

export interface BidInput {
  /** Valor total do lance (próprio + embutido). */
  bid: number;
  /** Parte do lance tirada da própria carta, em % da carta. */
  embeddedPct: number;
  /** O que o lance reduz depois de contemplado. */
  mode: 'prazo' | 'parcela';
  /** Lance médio vencedor nas últimas assembleias, em % da carta (0 = não sei). */
  avgWinningBidPct: number;
  /** Participantes do grupo (0 = não sei). */
  groupSize: number;
  /** Contemplações por sorteio por assembleia (normalmente 1). */
  drawsPerMonth: number;
}

export interface BidResult {
  remaining: number;
  /** Saldo devedor estimado: parcelas restantes × parcela atual. */
  balance: number;
  bid: number;
  bidPct: number;
  /** O lance passou do saldo devedor e foi limitado a ele. */
  bidCapped: boolean;
  embedded: number;
  ownMoney: number;
  /** Crédito que sobra para usar depois do lance embutido. */
  creditNet: number;
  newBalance: number;
  /** Modo prazo: parcelas que sobram e quantas deixam de existir. */
  newCount: number;
  monthsSaved: number;
  /** Modo parcela: nova parcela, mesmo prazo. */
  newInstallment: number;
  /** Comparação com o lance médio vencedor; null quando não informado. */
  vsAverage: { above: boolean; gapValue: number; gapPct: number } | null;
  /** Sorteio: participantes ainda não contemplados (estimativa). */
  pendingParticipants: number;
  chanceNextDraw: number;
  /** Assembleias até ter 50% e 80% de chance de sair por sorteio. */
  drawMonths50: number;
  drawMonths80: number;
  /** Chance de sair por sorteio antes da última assembleia (0 a 1). */
  drawChanceBeforeEnd: number;
}

/**
 * Participantes ainda não contemplados: o grupo contempla gente todo mês, e
 * no fim todos recebem. Sem o número exato, estima pela fração do prazo que
 * ainda falta.
 */
export function pendingParticipants(c: Consortium, groupSize: number): number {
  if (groupSize <= 0 || c.installment_count <= 0) return 0;
  return Math.max(1, Math.round(groupSize * remainingInstallments(c) / c.installment_count));
}

/**
 * Contemplações por assembleia para o grupo terminar no prazo: todos os
 * pendentes recebem até a última parcela. Nunca menos que os sorteios.
 */
export function contemplationsPerMonth(pending: number, draws: number, remaining: number): number {
  return remaining > 0 ? Math.max(draws, pending / remaining) : draws;
}

/**
 * Assembleias até a chance acumulada de sair por sorteio passar de `target`.
 * A cada assembleia `draws` saem por sorteio, e o grupo encolhe no ritmo de
 * contemplationsPerMonth (sorteio + lance). Nunca passa do número de
 * parcelas restantes: até o fim do grupo, todos são contemplados.
 */
export function drawMonthsFor(pending: number, draws: number, remaining: number, target: number): number {
  if (pending <= 0 || draws <= 0) return remaining;
  const shrink = contemplationsPerMonth(pending, draws, remaining);
  let notYet = 1;
  for (let m = 1; m <= remaining; m++) {
    const left = pending - (m - 1) * shrink;
    if (left <= draws) return m;
    notYet *= 1 - draws / left;
    if (1 - notYet >= target) return m;
  }
  return remaining;
}

/** Chance acumulada de sair por sorteio nas primeiras `months` assembleias. */
export function drawChanceWithin(pending: number, draws: number, remaining: number, months: number): number {
  if (pending <= 0 || draws <= 0) return 0;
  const shrink = contemplationsPerMonth(pending, draws, remaining);
  let notYet = 1;
  for (let m = 1; m <= Math.min(months, remaining); m++) {
    const left = pending - (m - 1) * shrink;
    if (left <= draws) return 1;
    notYet *= 1 - draws / left;
  }
  return 1 - notYet;
}

export function simulateBid(c: Consortium, input: BidInput): BidResult {
  const remaining = remainingInstallments(c);
  const balance = c.installment_value * remaining;
  const letter = c.credit_letter_value;
  const bidCapped = input.bid > balance;
  const bid = Math.max(0, Math.min(input.bid, balance));
  const embeddedPct = Math.max(0, Math.min(input.embeddedPct,
    c.max_embedded_bid_pct > 0 ? c.max_embedded_bid_pct : 100));
  const embedded = Math.min(bid, letter * embeddedPct / 100);
  const newBalance = balance - bid;

  const newCount = c.installment_value > 0 ? Math.ceil(newBalance / c.installment_value - 1e-9) : 0;
  const pending = pendingParticipants(c, input.groupSize);
  const bidPct = letter > 0 ? (bid / letter) * 100 : 0;

  return {
    remaining, balance, bid, bidPct, bidCapped,
    embedded, ownMoney: bid - embedded, creditNet: letter - embedded,
    newBalance,
    newCount, monthsSaved: remaining - newCount,
    newInstallment: remaining > 0 ? newBalance / remaining : 0,
    vsAverage: input.avgWinningBidPct > 0 ? {
      above: bidPct >= input.avgWinningBidPct,
      gapPct: Math.max(0, input.avgWinningBidPct - bidPct),
      gapValue: Math.max(0, (input.avgWinningBidPct - bidPct) / 100 * letter),
    } : null,
    pendingParticipants: pending,
    chanceNextDraw: pending > 0 ? Math.min(1, input.drawsPerMonth / pending) : 0,
    drawMonths50: drawMonthsFor(pending, input.drawsPerMonth, remaining, 0.5),
    drawMonths80: drawMonthsFor(pending, input.drawsPerMonth, remaining, 0.8),
    drawChanceBeforeEnd: drawChanceWithin(pending, input.drawsPerMonth, remaining, remaining - 1),
  };
}

// ── Consórcio x renda fixa ───────────────────────────────────────────────

export interface FixedIncomeInput {
  letter: number;
  installment: number;
  months: number;
  /** Reajuste anual da carta e da parcela (INCC/IPCA), % ao ano. */
  adjustmentPctYear: number;
  /** Rendimento bruto da renda fixa, % ao ano (ex.: CDI). */
  ratePctYear: number;
  /** IR sobre o rendimento no resgate, % (15 acima de 2 anos). */
  irPct: number;
}

export interface FixedIncomePoint {
  month: number;
  letter: number;
  /** Total pago no consórcio até o mês. */
  consortiumPaid: number;
  /** Saldo líquido de IR investindo as mesmas parcelas. */
  invested: number;
}

export interface FixedIncomeResult {
  series: FixedIncomePoint[];
  /** Mês em que o investimento alcança a carta reajustada; null se não alcança em 50 anos. */
  reachMonth: number | null;
  letterAtEnd: number;
  consortiumPaid: number;
  /** Quanto o consórcio custa além da carta: pago − carta no fim. */
  consortiumCost: number;
  investedAtEnd: number;
  /** Investindo, quanto sobra além da carta no fim do prazo do consórcio. */
  investedSurplus: number;
}

/** Fator de reajuste no mês k (1 = primeiro): reajusta uma vez a cada 12 meses. */
function adjFactor(k: number, pctYear: number): number {
  return Math.pow(1 + pctYear / 100, Math.floor((k - 1) / 12));
}

export function compareFixedIncome(input: FixedIncomeInput): FixedIncomeResult {
  const i = Math.pow(1 + input.ratePctYear / 100, 1 / 12) - 1;
  const ir = input.irPct / 100;
  const horizon = Math.max(input.months, 1);
  const series: FixedIncomePoint[] = [];
  let bal = 0, contrib = 0, paid = 0;
  let reachMonth: number | null = null;
  let atEnd: FixedIncomePoint | null = null;

  for (let k = 1; k <= 600; k++) {
    const f = adjFactor(k, input.adjustmentPctYear);
    const parcel = input.installment * f;
    const letter = input.letter * f;
    bal = bal * (1 + i) + parcel;
    contrib += parcel;
    if (k <= input.months) paid += parcel;
    const net = bal - Math.max(0, bal - contrib) * ir;
    const point = { month: k, letter, consortiumPaid: paid, invested: net };
    if (k <= horizon) series.push(point);
    if (k === horizon) atEnd = point;
    if (reachMonth === null && net >= letter) reachMonth = k;
    if (k >= horizon && reachMonth !== null) break;
  }
  const end = atEnd ?? series[series.length - 1];
  return {
    series,
    reachMonth,
    letterAtEnd: end.letter,
    consortiumPaid: paid,
    consortiumCost: paid - end.letter,
    investedAtEnd: end.invested,
    investedSurplus: end.invested - end.letter,
  };
}

// ── Crescer patrimônio: carta contemplada vira imóvel de aluguel ─────────

export interface GrowthInput {
  letter: number;
  installment: number;
  /** Parcelas que faltam pagar. */
  remaining: number;
  /** Assembleias até contemplar (1 = já na próxima). */
  monthsToAward: number;
  /** Aluguel mensal, % do valor do imóvel (0,5 = 0,5% ao mês). */
  rentPctMonth: number;
  /** Valorização do imóvel, % ao ano. */
  appreciationPctYear: number;
  /** Reajuste da carta e da parcela, % ao ano. */
  adjustmentPctYear: number;
}

export interface GrowthPoint {
  month: number;
  /** Antes da contemplação, a cota (o que já foi pago); depois, o imóvel. */
  assetValue: number;
  /** Saldo devedor estimado depois de contemplado: parcelas restantes × parcela do mês. */
  debt: number;
  /** Caixa acumulado: aluguéis recebidos − parcelas pagas. */
  cash: number;
  /** Patrimônio líquido: imóvel − saldo devedor + caixa acumulado. */
  net: number;
}

export interface GrowthResult {
  series: GrowthPoint[];
  /** Carta (reajustada) no mês da contemplação, usada para comprar o imóvel. */
  letterAtAward: number;
  /** Aluguel do 1º mês após a compra e quanto da parcela ele cobre (0 a 1+). */
  firstRent: number;
  rentCoverage: number;
  totalPaid: number;
  totalRent: number;
  /** Imóvel no fim do prazo, já quitado. */
  assetAtEnd: number;
  netAtEnd: number;
}

export function simulateGrowth(g: GrowthInput): GrowthResult {
  const months = Math.max(1, g.remaining);
  const award = Math.max(1, Math.min(g.monthsToAward, months));
  const app = Math.pow(1 + g.appreciationPctYear / 100, 1 / 12) - 1;
  const series: GrowthPoint[] = [];
  let asset = 0, cash = 0, paid = 0, rentSum = 0, letterAtAward = 0, firstRent = 0, coverage = 0;

  for (let k = 1; k <= months; k++) {
    const f = adjFactor(k, g.adjustmentPctYear);
    const parcel = g.installment * f;
    if (k === award) {
      letterAtAward = g.letter * f;
      asset = letterAtAward;
    } else if (k > award) {
      asset *= 1 + app;
    }
    let rent = 0;
    if (k > award) {
      rent = asset * g.rentPctMonth / 100;
      if (k === award + 1) { firstRent = rent; coverage = parcel > 0 ? rent / parcel : 0; }
    }
    paid += parcel;
    rentSum += rent;
    cash += rent - parcel;
    // Antes de contemplar não há bem nem dívida: a cota vale o que já foi pago.
    const before = k < award;
    const value = before ? paid : asset;
    const debt = before ? 0 : (months - k) * parcel;
    series.push({ month: k, assetValue: value, debt, cash, net: value - debt + cash });
  }
  // Contemplado na última parcela: não há mês seguinte para aluguel.
  if (award === months) {
    firstRent = asset * g.rentPctMonth / 100;
    coverage = 0;
  }
  const last = series[series.length - 1];
  return {
    series, letterAtAward, firstRent, rentCoverage: coverage,
    totalPaid: paid, totalRent: rentSum, assetAtEnd: last.assetValue, netAtEnd: last.net,
  };
}

/** Venda da carta contemplada: o comprador devolve o que foi pago e paga o ágio. */
export function letterSale(c: Consortium, agioPct: number): { receive: number; profit: number } {
  const profit = c.credit_letter_value * agioPct / 100;
  return { receive: c.paid_value + profit, profit };
}
