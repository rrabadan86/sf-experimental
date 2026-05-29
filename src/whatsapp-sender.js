const puppeteer = require('puppeteer-extra');
const StealthPlugin = require('puppeteer-extra-plugin-stealth');
const { exec } = require('child_process');

puppeteer.use(StealthPlugin());

const CDP_URL = 'http://127.0.0.1:9222';
const EDGE_PATHS = [
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  `${process.env.LOCALAPPDATA}\\Microsoft\\Edge\\Application\\msedge.exe`,
];
const EDGE_USER_DATA = `${process.env.LOCALAPPDATA}\\Microsoft\\Edge\\User Data`;
const EDGE_PROFILE = 'Profile 1'; // SlimFit

class WhatsAppSender {
  constructor() {
    this.browser = null;
    this.page = null;
    this.ready = false;
  }

  /**
   * Conecta ao Edge existente ou abre um novo com depuração remota.
   * Encontra ou abre a aba do WhatsApp Web automaticamente.
   */
  async init() {
    if (this.ready) return;

    // 1. Tenta conectar ao Edge já aberto
    let connected = await this.tryConnect();

    // 2. Se conectou, VERIFICA se é o perfil correto (SlimFit)
    if (connected) {
      const isCorrectProfile = await this.verifyProfile();
      if (!isCorrectProfile) {
        console.log('⚠️  Edge está aberto com perfil ERRADO! Fechando e reabrindo com perfil SlimFit...');
        try { this.browser.disconnect(); } catch (e) { /* ignore */ }
        this.browser = null;
        connected = false;
        // Mata o Edge para reabrir com perfil correto
        await this.killEdge();
      }
    }

    // 3. Se não conseguiu (ou perfil errado), abre o Edge com perfil SlimFit
    if (!connected) {
      console.log('📱 Abrindo Edge com perfil SlimFit...');
      await this.launchEdge();

      // Tenta conectar com retries (Edge pode demorar para iniciar)
      for (let i = 0; i < 5; i++) {
        await this.sleep(3000);
        connected = await this.tryConnect();
        if (connected) break;
        console.log(`   Tentativa ${i + 2} de conexão...`);
      }

      // Verifica perfil novamente após abrir
      if (connected) {
        const isCorrectProfile = await this.verifyProfile();
        if (!isCorrectProfile) {
          throw new Error(`ABORTADO: Edge abriu com perfil errado. Esperado: ${EDGE_PROFILE}. NÃO vou enviar mensagens pelo perfil errado.`);
        }
      }
    }

    if (!connected) {
      throw new Error('Não foi possível conectar ao Edge. Verifique se ele está instalado.');
    }

    // 4. Procura aba do WhatsApp Web já aberta
    const pages = await this.browser.pages();
    this.page = null;

    for (const p of pages) {
      try {
        const url = p.url();
        if (url.includes('web.whatsapp.com')) {
          this.page = p;
          console.log('✅ Aba do WhatsApp Web encontrada!');
          break;
        }
      } catch (e) { /* ignore closed pages */ }
    }

    // 5. Se não encontrou, abre WhatsApp Web automaticamente
    if (!this.page) {
      console.log('📱 Abrindo WhatsApp Web...');
      this.page = await this.browser.newPage();
      await this.page.goto('https://web.whatsapp.com', {
        waitUntil: 'networkidle2',
        timeout: 60000,
      });
    }

    // 6. Aguarda a tela de chats carregar (sinal de que está logado)
    console.log('⏳ Aguardando WhatsApp Web ficar pronto...');

    await this.page.waitForFunction(
      () => {
        return document.querySelector('[data-testid="chat-list"]') ||
               document.querySelector('#pane-side') ||
               document.querySelector('[aria-label="Lista de conversas"]') ||
               document.querySelector('div[data-tab="3"]');
      },
      { timeout: 60000 }
    );

    await this.sleep(2000);
    this.ready = true;
    console.log('✅ WhatsApp Web pronto!\n');
  }

  /**
   * Verifica se o Edge conectado está usando o perfil SlimFit.
   * Usa CDP para checar o profile-directory do browser.
   * NUNCA permite enviar mensagens pelo perfil errado.
   */
  async verifyProfile() {
    try {
      // Método 1: Verificar via edge://version (mais confiável)
      const pages = await this.browser.pages();
      let versionPage = null;
      let createdPage = false;

      // Procura uma aba edge://version já aberta
      for (const p of pages) {
        try {
          if (p.url().includes('edge://version')) {
            versionPage = p;
            break;
          }
        } catch (e) { /* ignore */ }
      }

      // Se não tem, abre uma temporária
      if (!versionPage) {
        versionPage = await this.browser.newPage();
        createdPage = true;
        await versionPage.goto('edge://version', { waitUntil: 'domcontentloaded', timeout: 10000 });
        await this.sleep(1000);
      }

      // Extrai o "Profile Path" da página edge://version
      const profilePath = await versionPage.evaluate(() => {
        const rows = document.querySelectorAll('tr, td, span');
        for (const el of rows) {
          const text = el.textContent || '';
          // Procura a linha "Profile Path" ou "Caminho do perfil"
          if (text.includes('Profile Path') || text.includes('Caminho do perfil') || text.includes('Perfil')) {
            // O valor está no próximo elemento ou na mesma linha
            const match = text.match(/(?:Profile Path|Caminho do perfil)[:\s]*(.*)/i);
            if (match) return match[1].trim();
          }
        }
        // Fallback: procura pelo conteúdo completo
        const bodyText = document.body.innerText;
        const profileMatch = bodyText.match(/(?:Profile Path|Caminho do perfil)\s+(.+?)[\n\r]/i);
        return profileMatch ? profileMatch[1].trim() : null;
      });

      // Fecha a aba temporária
      if (createdPage && versionPage) {
        try { await versionPage.close(); } catch (e) { /* ignore */ }
      }

      if (profilePath) {
        const profileName = profilePath.split(/[\\\/]/).pop();
		const isSlimFit = profileName === EDGE_PROFILE;
        if (isSlimFit) {
          console.log(`✅ Perfil verificado: SlimFit (${EDGE_PROFILE})`);
        } else {
          console.log(`❌ PERFIL ERRADO detectado! Path: ${profilePath}`);
          console.log(`   Esperado: ${EDGE_PROFILE} (SlimFit)`);
        }
        return isSlimFit;
      }

      // Método 2 (fallback): Verificar via CDP Browser.getVersion
      // Se não conseguiu via edge://version, tenta CDP
      console.log('⚠️  Não conseguiu verificar perfil via edge://version, usando fallback CDP...');
      const cdpPages = await this.browser.pages();
      if (cdpPages.length > 0) {
        const client = await cdpPages[0].target().createCDPSession();
        const { userAgent } = await client.send('Browser.getVersion');
        await client.detach();
        // Nota: userAgent não contém perfil, então vamos checar o user-data-dir
        // via args de linha de comando
      }

      // Se nenhum método funcionou, assume que está errado (segurança)
      console.log('⚠️  Não foi possível verificar o perfil. Por segurança, será reaberto.');
      return false;
    } catch (err) {
      console.log(`⚠️  Erro ao verificar perfil: ${err.message}. Por segurança, será reaberto.`);
      return false;
    }
  }

  /**
   * Tenta conectar ao Edge via CDP
   */
  async tryConnect() {
    try {
      this.browser = await puppeteer.connect({
        browserURL: CDP_URL,
        defaultViewport: null,
      });
      console.log('✅ Conectado ao Edge!');
      return true;
    } catch (e) {
      return false;
    }
  }

  /**
   * Mata todos os processos do Edge
   */
  async killEdge() {
    const { execSync } = require('child_process');
    try {
      execSync('taskkill /F /IM msedge.exe', { stdio: 'ignore' });
      console.log('🔪 Edge fechado.');
      await this.sleep(3000);
    } catch (e) {
      // Sem processos do Edge para matar
    }
  }

  /**
   * Abre o Edge com depuração remota, SEMPRE usando o perfil SlimFit.
   * Mata qualquer Edge existente antes para garantir o perfil correto.
   */
  async launchEdge() {
    const fs = require('fs');
    const { spawn } = require('child_process');

    // Encontra o executável do Edge
    let edgePath = null;
    for (const p of EDGE_PATHS) {
      if (fs.existsSync(p)) {
        edgePath = p;
        break;
      }
    }

    if (!edgePath) {
      throw new Error('Microsoft Edge não encontrado.');
    }

    // SEMPRE mata processos do Edge antes de abrir com perfil correto
    await this.killEdge();

    console.log(`🌐 Abrindo Edge (perfil SlimFit - ${EDGE_PROFILE})...`);

    const child = spawn(edgePath, [
      '--remote-debugging-port=9222',
      `--user-data-dir=${EDGE_USER_DATA}`,
      `--profile-directory=${EDGE_PROFILE}`,
      '--no-first-run',
      '--no-default-browser-check',
    ], {
      detached: true,
      stdio: 'ignore',
    });
    child.unref();

    // Aguarda Edge iniciar
    await this.sleep(5000);
  }

  /**
   * Envia uma mensagem via WhatsApp Web
   */
  async sendMessage(phoneNumber, message) {
    if (!this.ready) {
      console.error('❌ WhatsApp Web não está pronto.');
      return false;
    }

    let number = phoneNumber.replace(/\D/g, '');
    if (!number.startsWith('55')) {
      number = '55' + number;
    }

    try {
      const encodedMsg = encodeURIComponent(message);
      const url = `https://web.whatsapp.com/send?phone=${number}&text=${encodedMsg}`;

      console.log(`   📨 Enviando para ${phoneNumber}...`);
      await this.page.goto(url, { waitUntil: 'networkidle2', timeout: 30000 });

      await this.sleep(3000);

      // Verifica erro de número inválido
      const hasError = await this.page.evaluate(() => {
        const body = document.body.textContent || '';
        return body.includes('número de telefone inválido') ||
               body.includes('invalid phone') ||
               body.includes('Phone number shared via url is invalid');
      });

      if (hasError) {
        console.log(`   ⚠️  Número ${number} inválido ou não encontrado`);
        return false;
      }

      // Aguarda botão de enviar
      await this.page.waitForFunction(
        () => {
          return document.querySelector('[data-testid="send"], [aria-label="Enviar"], button[aria-label="Send"]') ||
                 document.querySelector('[data-testid="conversation-compose-box-input"], div[contenteditable="true"][data-tab="10"]');
        },
        { timeout: 15000 }
      );

      await this.sleep(1500);

      // Clica no botão ENVIAR
      const sent = await this.page.evaluate(() => {
        const sendBtn = document.querySelector('[data-testid="send"], [aria-label="Enviar"], button[aria-label="Send"]');
        if (sendBtn) { sendBtn.click(); return true; }
        return false;
      });

      if (!sent) {
        await this.page.keyboard.press('Enter');
      }

      await this.sleep(3000);
      console.log(`   ✅ Mensagem enviada para ${phoneNumber}`);
      return true;
    } catch (error) {
      console.error(`   ❌ Erro ao enviar para ${phoneNumber}:`, error.message);
      return false;
    }
  }

  /**
   * Envia mensagens para uma lista de alunos
   */
  async sendBulkMessages(students, messageBuilder) {
    const results = { sent: 0, failed: 0, skipped: 0, details: [] };

    console.log(`\n📨 Enviando ${students.length} mensagem(ns)...\n`);

    for (const student of students) {
      if (!student.phone || student.phone === 'N/A') {
        console.log(`   ⏭️  ${student.name}: sem telefone, pulando`);
        results.skipped++;
        results.details.push({ name: student.name, status: 'skipped', reason: 'Sem telefone' });
        continue;
      }

      const message = messageBuilder(student.name, student.time);
      const success = await this.sendMessage(student.phone, message);

      if (success) {
        results.sent++;
        results.details.push({ name: student.name, phone: student.phone, status: 'sent' });
      } else {
        results.failed++;
        results.details.push({ name: student.name, phone: student.phone, status: 'failed' });
      }

      // Pausa de 10s entre mensagens (natural)
      await this.sleep(10000);
    }

    return results;
  }

  sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
  }

  /**
   * Desconecta do Edge (NÃO fecha o Edge)
   */
  async close() {
    if (this.browser) {
      console.log('📱 Desconectando do Edge...');
      try {
        this.browser.disconnect();
      } catch (e) { /* ignore */ }
      this.browser = null;
      this.page = null;
      this.ready = false;
    }
  }
}

module.exports = WhatsAppSender;
