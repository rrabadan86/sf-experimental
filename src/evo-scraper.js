const puppeteer = require('puppeteer-extra');
const StealthPlugin = require('puppeteer-extra-plugin-stealth');
const config = require('./config');

// Ativa o plugin stealth para evitar detecção Cloudflare
puppeteer.use(StealthPlugin());

/**
 * Formata a data de amanhã como DD/MM/YYYY
 */
function getTomorrowDateStr() {
  const d = new Date();
  d.setDate(d.getDate() + 1);
  const dd = String(d.getDate()).padStart(2, '0');
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const yyyy = d.getFullYear();
  return `${dd}/${mm}/${yyyy}`;
}

/**
 * Compara horários no formato HH:MM
 * Retorna true se time >= minTime e time <= maxTime
 */
function isTimeInRange(time, minTime, maxTime) {
  if (!time) return false;
  const normalize = (t) => {
    const parts = t.split(':');
    return parseInt(parts[0]) * 60 + parseInt(parts[1]);
  };
  const t = normalize(time);
  const min = normalize(minTime);
  const max = normalize(maxTime);
  return t >= min && t <= max;
}

class EvoScraper {
  constructor() {
    this.browser = null;
    this.page = null;
  }

  /**
   * Inicializa o browser com stealth mode
   */
  async init() {
    console.log('🌐 Iniciando browser (stealth mode)...');
    this.browser = await puppeteer.launch({
      headless: 'new',
      args: [
        '--no-sandbox',
        '--disable-setuid-sandbox',
        '--disable-dev-shm-usage',
        '--disable-blink-features=AutomationControlled',
        '--window-size=1366,900',
      ],
      defaultViewport: { width: 1366, height: 900 },
    });
    this.page = await this.browser.newPage();

    // User-Agent real de Chrome no Windows
    await this.page.setUserAgent(
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
    );

    // Timeout padrão
    this.page.setDefaultTimeout(30000);
    this.page.setDefaultNavigationTimeout(30000);
  }

  /**
   * Faz login no EVO
   */
  async login() {
    const loginUrl = `${config.evo.url}/${config.evo.loginPath}`;
    console.log(`🔐 Fazendo login em ${loginUrl}...`);

    await this.page.goto(loginUrl, { waitUntil: 'networkidle2', timeout: 45000 });

    // Aguarda possível challenge do Cloudflare (até 10s)
    await this.sleep(5000);

    // Verifica se passou pelo Cloudflare
    const pageContent = await this.page.content();
    if (pageContent.includes('you have been blocked') || pageContent.includes('Cloudflare')) {
      console.log('⚠️  Cloudflare detectado, aguardando resolução...');
      await this.sleep(10000);
    }

    // Debug screenshot
    await this.page.screenshot({ path: 'debug-login.png' });

    // Aguarda os inputs de login — tenta vários seletores
    const inputSelectors = [
      'input#usuario',
      'input[type="email"]',
      'input[type="text"]',
      'input[placeholder*="mail"]',
      'input[placeholder*="usuário"]',
      'input[placeholder*="usuario"]',
    ];

    let emailSelector = null;
    for (const sel of inputSelectors) {
      try {
        await this.page.waitForSelector(sel, { timeout: 5000 });
        emailSelector = sel;
        console.log(`✅ Campo de email encontrado: ${sel}`);
        break;
      } catch (e) { /* continue */ }
    }

    if (!emailSelector) {
      // Lista todos os inputs para debug
      const inputs = await this.page.evaluate(() => {
        return Array.from(document.querySelectorAll('input')).map(i => ({
          id: i.id, name: i.name, type: i.type,
          placeholder: i.placeholder, tag: i.tagName,
        }));
      });
      console.log('📋 Inputs na página:', JSON.stringify(inputs, null, 2));
      throw new Error('Campo de email não encontrado na página de login');
    }

    // Preenche email
    await this.page.click(emailSelector, { clickCount: 3 });
    await this.page.type(emailSelector, config.evo.email, { delay: 80 });

    // Encontra e preenche senha
    const passwordSelectors = ['input#senha', 'input[type="password"]'];
    let passwordSelector = null;
    for (const sel of passwordSelectors) {
      try {
        await this.page.waitForSelector(sel, { timeout: 3000 });
        passwordSelector = sel;
        break;
      } catch (e) { /* continue */ }
    }

    if (!passwordSelector) {
      throw new Error('Campo de senha não encontrado');
    }

    await this.page.click(passwordSelector, { clickCount: 3 });
    await this.page.type(passwordSelector, config.evo.password, { delay: 80 });

    // Clica no botão ENTRAR
    const btnClicked = await this.page.evaluate(() => {
      const buttons = document.querySelectorAll('button');
      for (const btn of buttons) {
        const text = btn.textContent?.trim()?.toUpperCase();
        if (text && (text.includes('ENTRAR') || text.includes('LOGIN') || text.includes('ACESSAR'))) {
          btn.click();
          return true;
        }
      }
      // Fallback: botão primary
      const primary = document.querySelector('button.primary, button[type="submit"]');
      if (primary) { primary.click(); return true; }
      return false;
    });

    if (!btnClicked) {
      throw new Error('Botão de login não encontrado');
    }

    console.log('⏳ Aguardando login...');

    // Aguarda navegação para dashboard
    await this.page.waitForFunction(
      () => window.location.hash.includes('/inicio/') || window.location.hash.includes('/app/'),
      { timeout: 30000 }
    );

    await this.sleep(3000);
    console.log('✅ Login realizado com sucesso!');
  }

  /**
   * Navega para a página de aulas experimentais
   */
  async navigateToExperimental() {
    const url = `${config.evo.url}/${config.evo.experimentalPath}`;
    console.log(`📋 Navegando para aulas experimentais...`);

    await this.page.goto(url, { waitUntil: 'networkidle2' });
    await this.sleep(4000);
  }

  /**
   * Altera o filtro de data para uma data específica.
   * Fluxo:
   *  1. Clica no chip "Agendamentos: Hoje"
   *  2. Clica em "Período personalizado" (mat-list-item)
   *  3. Clica no input "Selecionar data" (input#mat-input-0) para abrir calendário
   *  4. Clica no dia alvo 2x (data início + data fim)
   *  5. Clica em "APLICAR"
   */
  async changeDateFilter(dateStr) {
    console.log(`📅 Alterando filtro de data para: ${dateStr}...`);

    // Parse da data DD/MM/YYYY ou DD/MM/YY
    const parts = dateStr.split('/');
    const targetDay = parseInt(parts[0]);
    const targetMonth = parseInt(parts[1]) - 1; // 0-indexed
    let targetYear = parseInt(parts[2]);
    if (targetYear < 100) targetYear += 2000; // normaliza ano de 2 dígitos (26 → 2026)

    try {
      // 1. Clica no chip "Agendamentos" usando coordenada direta
      //    (componentes customizados do EVO não respondem a el.click())
      const chipEl = await this.page.$('evo-filter-date, [class*="filter-date"]');
      if (chipEl) {
        await chipEl.click();
      } else {
        // Fallback: clica pela posição do texto "Agendamentos"
        const chip = await this.page.evaluateHandle(() => {
          const spans = document.querySelectorAll('span');
          for (const s of spans) {
            if (s.textContent?.trim().includes('Hoje') && s.offsetWidth > 0 && s.offsetHeight > 0) {
              return s;
            }
          }
          return null;
        });
        if (chip.asElement()) {
          await chip.click();
        } else {
          console.log('⚠️  Chip "Agendamentos" não encontrado');
          return;
        }
      }

      await this.sleep(2000);
      console.log('   ✓ Chip clicado');

      // 2. Clica em "Período personalizado" — busca em TODOS os elementos visíveis
      const periodoClicked = await this.page.evaluate(() => {
        // Tenta primeiro no overlay do CDK
        const overlay = document.querySelector('.cdk-overlay-container');
        const containers = overlay ? [overlay, document] : [document];
        for (const container of containers) {
          const all = container.querySelectorAll('*');
          for (const el of all) {
            const text = el.textContent?.trim();
            if (text && (text === 'Período personalizado' || text === 'Periodo personalizado') &&
                el.offsetWidth > 0 && el.offsetHeight > 0) {
              el.click();
              return true;
            }
          }
        }
        return false;
      });

      if (!periodoClicked) {
        console.log('⚠️  "Período personalizado" não encontrado');
        return;
      }

      await this.sleep(1000);
      console.log('   ✓ Período personalizado selecionado');

      // 3. Clica no input de data para abrir o calendário
      const inputClicked = await this.page.evaluate(() => {
        // Tenta pelo ID específico primeiro
        const input = document.querySelector('input#mat-input-0, input.input-date-picker-range');
        if (input && input.offsetWidth > 0) {
          input.click();
          input.focus();
          return true;
        }
        // Fallback: qualquer input com placeholder "Selecionar data"
        const inputs = document.querySelectorAll('input');
        for (const inp of inputs) {
          if ((inp.placeholder || '').toLowerCase().includes('selecionar') && inp.offsetWidth > 0) {
            inp.click();
            inp.focus();
            return true;
          }
        }
        return false;
      });

      if (!inputClicked) {
        console.log('⚠️  Input de data não encontrado');
        return;
      }

      await this.sleep(1500);
      console.log('   ✓ Calendário aberto');

      // 4. Navega até o mês/ano correto se necessário
      await this.navigateCalendarToMonth(targetMonth, targetYear);

      // 5. Clica no dia alvo — PRIMEIRA VEZ (data início)
      await this.clickCalendarDay(targetDay);
      await this.sleep(1000);
      console.log(`   ✓ Data início: dia ${targetDay}`);

      // 6. Clica no dia alvo — SEGUNDA VEZ (data fim)
      await this.clickCalendarDay(targetDay);
      await this.sleep(1000);
      console.log(`   ✓ Data fim: dia ${targetDay}`);

      // 7. Clica no botão "APLICAR"
      const applied = await this.page.evaluate(() => {
        const btn = document.querySelector('button.menu-multiselect-button-component');
        if (btn && btn.offsetWidth > 0) { btn.click(); return true; }
        // Fallback: busca pelo texto
        const buttons = document.querySelectorAll('button');
        for (const b of buttons) {
          if (b.textContent?.trim().toUpperCase() === 'APLICAR' && b.offsetWidth > 0) {
            b.click();
            return true;
          }
        }
        return false;
      });

      if (applied) {
        console.log('   ✓ Filtro APLICADO!');
      } else {
        console.log('⚠️  Botão APLICAR não encontrado');
      }

      await this.sleep(3000);
      await this.page.screenshot({ path: 'debug-filter-applied.png' });

    } catch (error) {
      console.error('⚠️  Erro ao alterar filtro de data:', error.message);
    }
  }

  /**
   * Navega o calendário Material até o mês/ano alvo
   */
  async navigateCalendarToMonth(targetMonth, targetYear) {
    const maxAttempts = 12;
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      // Verifica o mês/ano atual exibido no calendário
      const calendarInfo = await this.page.evaluate(() => {
        // Material calendar exibe o mês no header (ex: "ABR 2026")
        const periodBtn = document.querySelector('.mat-calendar-period-button, [class*="calendar"] [class*="period"]');
        if (periodBtn) return periodBtn.textContent?.trim();

        // Fallback: procura qualquer texto de mês no calendário
        const headers = document.querySelectorAll('[class*="calendar"] th, [class*="calendar"] [class*="header"]');
        for (const h of headers) {
          const text = h.textContent?.trim();
          if (text && text.match(/[A-Za-zÇçÃã]{3,}\s*\d{4}/)) return text;
        }
        return null;
      });

      if (!calendarInfo) {
        console.log('   ℹ️  Header do calendário não encontrado, continuando...');
        break;
      }

      // Parse do mês exibido
      const meses = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'];
      const calText = calendarInfo.toLowerCase();
      let currentMonth = -1;
      let currentYear = -1;

      for (let i = 0; i < meses.length; i++) {
        if (calText.includes(meses[i])) {
          currentMonth = i;
          break;
        }
      }
      const yearMatch = calText.match(/\d{4}/);
      if (yearMatch) currentYear = parseInt(yearMatch[0]);

      if (currentMonth === targetMonth && currentYear === targetYear) {
        console.log(`   ✓ Calendário no mês correto: ${calendarInfo}`);
        break;
      }

      // Preciso avançar ou retroceder
      const currentTotal = currentYear * 12 + currentMonth;
      const targetTotal = targetYear * 12 + targetMonth;

      if (targetTotal > currentTotal) {
        // Avança — clica seta para frente
        await this.page.evaluate(() => {
          const nextBtn = document.querySelector('.mat-calendar-next-button, [class*="calendar"] [class*="next"]');
          if (nextBtn) nextBtn.click();
        });
      } else {
        // Retrocede — clica seta para trás
        await this.page.evaluate(() => {
          const prevBtn = document.querySelector('.mat-calendar-previous-button, [class*="calendar"] [class*="previous"]');
          if (prevBtn) prevBtn.click();
        });
      }

      await this.sleep(500);
    }
  }

  /**
   * Clica em um dia específico no calendário Material
   */
  async clickCalendarDay(dayNumber) {
    const clicked = await this.page.evaluate((day) => {
      // Material calendar: cada dia é um td com class mat-calendar-body-cell
      const cells = document.querySelectorAll(
        '.mat-calendar-body-cell, td[class*="calendar"] button, [class*="calendar"] td'
      );

      for (const cell of cells) {
        const text = cell.textContent?.trim();
        // Verifica se o texto é exatamente o dia (não um dia de outro mês)
        if (text === String(day) && cell.offsetWidth > 0 && cell.offsetHeight > 0) {
          // Verifica se não está desabilitado
          const isDisabled = cell.getAttribute('aria-disabled') === 'true' ||
                            cell.classList.contains('mat-calendar-body-disabled');
          if (!isDisabled) {
            // Clica no botão dentro da célula se existir
            const btn = cell.querySelector('button, div[class*="content"]');
            if (btn) {
              btn.click();
            } else {
              cell.click();
            }
            return true;
          }
        }
      }

      // Fallback: tenta encontrar pelo aria-label ou data attribute
      const allBtns = document.querySelectorAll('button, td');
      for (const btn of allBtns) {
        const ariaLabel = btn.getAttribute('aria-label') || '';
        if (ariaLabel.includes(String(day)) && btn.offsetWidth > 0) {
          btn.click();
          return true;
        }
      }

      return false;
    }, dayNumber);

    if (!clicked) {
      console.log(`   ⚠️  Dia ${dayNumber} não encontrado no calendário`);
    }
  }

  /**
   * Extrai a lista de aulas experimentais da tabela
   */
  async extractClassList() {
    console.log('📊 Extraindo lista de aulas experimentais...');

    // Screenshot para debug
    await this.page.screenshot({ path: 'debug-table.png' });

    const classes = await this.page.evaluate(() => {
      const rows = document.querySelectorAll('table tbody tr, tr.mat-row, tr[class*="row"]');
      const data = [];

      rows.forEach((row) => {
        const cells = row.querySelectorAll('td, td.mat-cell');
        if (cells.length < 3) return;

        const cellTexts = Array.from(cells).map(c => c.textContent?.trim() || '');

        let id = '';
        let name = '';
        let activity = '';
        let time = '';
        let professor = '';
        let date = '';

        for (let i = 0; i < cellTexts.length; i++) {
          const text = cellTexts[i];

          // ID + Nome (ex: "431770P  Martina Final 5000")
          const idMatch = text.match(/^(\d+\w*)\s+(.*)/s);
          if (idMatch && !id) {
            id = idMatch[1].trim();
            name = idMatch[2].trim();
            continue;
          }

          // Horário (HH:MM)
          const timeMatch = text.match(/^(\d{1,2}:\d{2})$/);
          if (timeMatch && !time) {
            time = timeMatch[1];
            continue;
          }

          // Data (DD/MM/YYYY)
          const dateMatch = text.match(/(\d{2}\/\d{2}\/\d{4})/);
          if (dateMatch && !date) {
            date = dateMatch[1];
            continue;
          }

          // Atividade
          if (!activity && text.length > 0 && text.length < 30 && !text.match(/^\d/) &&
              text !== '-' && text !== 'Recepção' && !text.includes('/')) {
            activity = text;
          }
        }

        // Professor
        for (let i = 0; i < cellTexts.length; i++) {
          const text = cellTexts[i];
          if (text && text !== id && text !== name && text !== activity &&
              text !== time && text !== date && text !== '-' &&
              !text.match(/^\d/) && text !== 'Recepção' && text.length > 3) {
            if (!professor) professor = text;
          }
        }

        // Status (Presença, Falta, Confirmado, Pendente, Cancelado, etc.)
        const statusKeywords = ['presença', 'falta', 'confirmado', 'cancelado', 'pendente', 'agendado', 'realizado'];
        let status = '';
        for (const text of cellTexts) {
          const lower = (text || '').toLowerCase().trim();
          if (statusKeywords.some(s => lower === s || lower.startsWith(s))) {
            status = text.trim();
            break;
          }
        }

        if (name) {
          data.push({ id, name, activity, time, professor, date, status });
        }
      });

      return data;
    });

    console.log(`   Encontradas ${classes.length} aula(s) experimental(is)`);
    return classes;
  }

  /**
   * Abre o detalhe de um aluno e extrai o telefone
   */
  async getStudentPhone(studentName) {
    console.log(`   📱 Buscando telefone de: ${studentName}...`);

    try {
      // Clica no nome do aluno
      const clicked = await this.page.evaluate((name) => {
        const elements = document.querySelectorAll('a, span, td');
        for (const el of elements) {
          if (el.textContent?.trim().includes(name) && el.offsetWidth > 0) {
            const innerLink = el.querySelector('a');
            if (innerLink) { innerLink.click(); return true; }
            el.click();
            return true;
          }
        }
        return false;
      }, studentName);

      if (!clicked) {
        console.log(`   ⚠️  Link do aluno "${studentName}" não encontrado`);
        return null;
      }

      await this.sleep(3000);

      // Extrai telefone do painel de detalhes
      const phone = await this.page.evaluate(() => {
        const allElements = document.querySelectorAll('*');
        for (const el of allElements) {
          const text = el.textContent?.trim();
          if (text === 'Celular' && el.offsetWidth > 0) {
            const parent = el.parentElement;
            if (parent) {
              const cleaned = parent.textContent.replace('Celular', '').trim();
              const match = cleaned.match(/[\d\s\(\)\-\+]+/);
              if (match && match[0].replace(/\D/g, '').length >= 10) {
                return match[0].replace(/\D/g, '');
              }
            }
            let next = el.nextElementSibling;
            if (next) {
              const match = next.textContent?.trim().match(/[\d\s\(\)\-\+]+/);
              if (match && match[0].replace(/\D/g, '').length >= 10) {
                return match[0].replace(/\D/g, '');
              }
            }
          }
        }

        // Fallback: busca 10-11 dígitos no side panel
        const body = document.body.textContent || '';
        const matches = body.match(/Celular[\s\S]*?(\d{10,11})/);
        if (matches) return matches[1];

        return null;
      });

      await this.closeDetailPanel();

      if (phone) {
        console.log(`   ✅ Telefone encontrado: ${phone}`);
      } else {
        console.log(`   ⚠️  Telefone não encontrado para ${studentName}`);
      }

      return phone;
    } catch (error) {
      console.error(`   ❌ Erro ao buscar telefone de ${studentName}:`, error.message);
      await this.closeDetailPanel();
      return null;
    }
  }

  /**
   * Fecha o painel de detalhes
   */
  async closeDetailPanel() {
    try {
      const closed = await this.page.evaluate(() => {
        // Procura botão FECHAR ou X
        const elements = document.querySelectorAll('button, a, span, mat-icon');
        for (const el of elements) {
          const text = el.textContent?.trim().toLowerCase();
          if ((text === 'close' || text === 'x' || text === '✕' || text === 'fechar' || text === '×') &&
              el.offsetWidth > 0) {
            el.click();
            return true;
          }
        }
        const icons = document.querySelectorAll('[class*="close"], [aria-label*="close"], [aria-label*="fechar"]');
        for (const icon of icons) {
          if (icon.offsetWidth > 0) { icon.click(); return true; }
        }
        return false;
      });

      if (!closed) {
        await this.page.keyboard.press('Escape');
      }
      await this.sleep(1000);
    } catch (error) {
      try { await this.page.keyboard.press('Escape'); } catch (e) { /* ignore */ }
      await this.sleep(500);
    }
  }

  /**
   * Busca aulas experimentais para HOJE (após 12h)
   */
  async getTodayAfternoonClasses() {
    console.log('\n═══════════════════════════════════════');
    console.log('🌅 Buscando aulas experimentais de HOJE (após 12h)');
    console.log('═══════════════════════════════════════\n');

    await this.navigateToExperimental();
    const allClasses = await this.extractClassList();

    const filtered = allClasses.filter(c =>
      isTimeInRange(c.time, config.filters.morning.minTime, config.filters.morning.maxTime)
    );

    console.log(`\n   📋 ${filtered.length} aula(s) após 12h de ${allClasses.length} total`);
    return await this.enrichWithPhones(filtered);
  }

  /**
   * Busca aulas experimentais para AMANHÃ (até 11:30)
   */
  async getTomorrowMorningClasses() {
    const tomorrowStr = getTomorrowDateStr();
    console.log('\n═══════════════════════════════════════');
    console.log(`🌙 Buscando aulas experimentais de AMANHÃ (${tomorrowStr}, até 11:30)`);
    console.log('═══════════════════════════════════════\n');

    await this.navigateToExperimental();
    await this.changeDateFilter(tomorrowStr);
    await this.sleep(2000);

    const allClasses = await this.extractClassList();

    const filtered = allClasses.filter(c =>
      isTimeInRange(c.time, config.filters.afternoon.minTime, config.filters.afternoon.maxTime)
    );

    console.log(`\n   📋 ${filtered.length} aula(s) até 11:30 de ${allClasses.length} total`);
    return await this.enrichWithPhones(filtered);
  }

  /**
   * Enriquece a lista de aulas com os telefones dos alunos
   */
  async enrichWithPhones(classes) {
    const enriched = [];
    for (const cls of classes) {
      const phone = await this.getStudentPhone(cls.name);
      enriched.push({ ...cls, phone: phone || 'N/A' });
      await this.sleep(1000);
    }
    return enriched;
  }

  /**
   * Retorna a data de ontem no formato DD/MM/YYYY
   */
  getYesterdayDateStr() {
    const d = new Date();
    d.setDate(d.getDate() - 1);
    const dd = String(d.getDate()).padStart(2, '0');
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    return `${dd}/${mm}/${d.getFullYear()}`;
  }

  /**
   * Busca aulas de ontem filtradas por STATUS = Presença.
   * timeFilter: 'morning' (antes das 12h), 'afternoon' (a partir das 12h), 'all'
   */
  async getYesterdayPresenceClasses(timeFilter = 'all', dataOverride = null) {
    const yesterdayStr = dataOverride || this.getYesterdayDateStr();

    console.log('\n═══════════════════════════════════════');
    console.log(`🎯 Follow-up: aulas de ontem (${yesterdayStr}) com Presença`);
    console.log('═══════════════════════════════════════\n');

    await this.navigateToExperimental();
    await this.changeDateFilter(yesterdayStr);
    await this.sleep(3000);

    const allClasses = await this.extractClassList();
    console.log(`   Total de aulas: ${allClasses.length}`);

    const comPresenca = allClasses.filter(c =>
      (c.status || '').toLowerCase().includes('presen')
    );
    console.log(`   Com Presença: ${comPresenca.length}`);

    let filtered;
    if (timeFilter === 'morning') {
      filtered = comPresenca.filter(c => isTimeInRange(c.time, '00:00', '11:59'));
      console.log(`   Manhã (até 11:59): ${filtered.length}`);
    } else if (timeFilter === 'afternoon') {
      filtered = comPresenca.filter(c => isTimeInRange(c.time, '12:00', '23:59'));
      console.log(`   Tarde (a partir 12h): ${filtered.length}`);
    } else {
      filtered = comPresenca;
    }

    if (filtered.length === 0) return [];
    return await this.enrichWithPhones(filtered);
  }

  sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
  }

  async close() {
    if (this.browser) {
      console.log('🔒 Fechando browser...');
      await this.browser.close();
      this.browser = null;
      this.page = null;
    }
  }
}

module.exports = EvoScraper;
