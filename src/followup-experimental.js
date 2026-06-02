require('dotenv').config({ path: require('path').resolve(__dirname, '..', '.env') });
const puppeteer = require('puppeteer-extra');
const StealthPlugin = require('puppeteer-extra-plugin-stealth');
const fs = require('fs');
const path = require('path');
const config = require('./config');
const EvoScraper = require('./evo-scraper');

puppeteer.use(StealthPlugin());

const CDP_URL = 'http://127.0.0.1:9222';
const EDGE_PATHS = [
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  `${process.env.LOCALAPPDATA}\\Microsoft\\Edge\\Application\\msedge.exe`,
];
const EDGE_USER_DATA = `${process.env.LOCALAPPDATA}\\Microsoft\\Edge\\User Data`;
const EDGE_PROFILE = 'Profile 1'; // SlimFit
const { execSync } = require('child_process');

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

/**
 * Resolve o caminho do arquivo de áudio para uma professora.
 * Busca por qualquer extensão de áudio (.mp3, .ogg, .m4a, etc.)
 */
function getAudioPath(professorStr) {
  if (!professorStr) return null;

  const firstName = professorStr.trim().split(/\s+/)[0]
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, ''); // remove acentos para matching

  const audioPrefix = config.audio.map[firstName];
  if (!audioPrefix) {
    console.log(`   ⚠️  Professora "${professorStr}" sem áudio mapeado`);
    return null;
  }

  const audioDir = config.audio.dir;

  // Tenta com extensões comuns
  const extensions = ['.mp3', '.ogg', '.m4a', '.aac', '.wav', '.opus', '.oga'];
  for (const ext of extensions) {
    const filePath = path.join(audioDir, audioPrefix + ext);
    if (fs.existsSync(filePath)) return filePath;
  }

  // Busca case-insensitive na pasta (arquivos podem ter extensão diferente)
  try {
    const files = fs.readdirSync(audioDir);
    for (const file of files) {
      if (file.toLowerCase().startsWith(audioPrefix.toLowerCase())) {
        return path.join(audioDir, file);
      }
    }
  } catch (e) {
    console.log(`   ⚠️  Pasta de áudio não acessível: ${audioDir}`);
  }

  return null;
}

/**
 * Conecta ao Edge SlimFit (Profile 1, porta 9222).
 * Abre o Edge se não estiver rodando.
 */
async function connectEdgeWhatsApp() {
  let browser = null;

  // Sempre fecha o Edge antes de abrir com porta de debug
  // (Edge não aceita conexão remota se foi aberto sem --remote-debugging-port)
  console.log('🔄 Fechando Edge existente...');
  try { execSync('taskkill /F /IM msedge.exe', { stdio: 'ignore' }); } catch (ex) { /* nenhum Edge aberto */ }
  await sleep(3000);

  console.log(`📱 Abrindo Edge com perfil ${EDGE_PROFILE}...`);
  let edgePath = null;
  for (const p of EDGE_PATHS) { if (fs.existsSync(p)) { edgePath = p; break; } }
  if (!edgePath) throw new Error('Microsoft Edge não encontrado');

  const { spawn } = require('child_process');
  const child = spawn(edgePath, [
    '--remote-debugging-port=9222',
    `--user-data-dir=${EDGE_USER_DATA}`,
    `--profile-directory=${EDGE_PROFILE}`,
    '--no-first-run', '--no-default-browser-check',
  ], { detached: true, stdio: 'ignore' });
  child.unref();
  await sleep(6000);

  for (let i = 0; i < 5; i++) {
    try { browser = await puppeteer.connect({ browserURL: CDP_URL, defaultViewport: null }); break; }
    catch (err) { await sleep(3000); }
  }

  if (!browser) throw new Error('Não foi possível conectar ao Edge');

  const pages = await browser.pages();
  let page = pages.find(p => p.url().includes('web.whatsapp.com')) || null;

  if (!page) {
    page = await browser.newPage();
    await page.goto('https://web.whatsapp.com', { waitUntil: 'networkidle2', timeout: 60000 });
  }

  console.log('⏳ Aguardando WhatsApp Web...');
  await page.waitForFunction(
    () => document.querySelector('[data-testid="chat-list"]') || document.querySelector('#pane-side'),
    { timeout: 60000 }
  );
  await sleep(2000);
  console.log('✅ WhatsApp pronto!\n');

  return { browser, page };
}

/**
 * Envia o arquivo de áudio na conversa atual (assumindo que o chat já está aberto).
 */
async function _findAudioInput(page) {
  const inputs = await page.$$('input[type="file"]');
  for (const inp of inputs) {
    const accept = await page.evaluate(el => (el.getAttribute('accept') || '').toLowerCase(), inp);
    if (accept.includes('audio')) {
      console.log(`   🎯 Input de áudio localizado (accept="${accept}")`);
      return inp;
    }
  }
  return null;
}

async function sendAudioFile(page, audioPath) {
  // Abre o menu de anexo clicando no botão com coordenadas reais (page.mouse = eventos React-compatíveis)
  const attachCoords = await page.evaluate(() => {
    const selectors = [
      '[data-testid="attach-menu-plus"]',
      '[data-icon="attach-menu-plus"]',
      '[data-icon="plus"]',
      '[aria-label="Anexar"]',
      '[aria-label="Attach"]',
      '[title="Anexar"]',
      'button[title="Attach"]',
      '[data-testid="attach"]',
      'span[data-testid="clip"]',
    ];
    for (const sel of selectors) {
      const el = document.querySelector(sel);
      if (el && el.offsetWidth > 0) {
        const r = el.getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2, sel };
      }
    }
    return null;
  });

  if (!attachCoords) {
    // Diagnóstico: lista todos os data-icon e data-testid visíveis na toolbar
    const diag = await page.evaluate(() => {
      const els = document.querySelectorAll('[data-icon], [data-testid], [aria-label]');
      return Array.from(els)
        .filter(el => el.offsetWidth > 0 && el.offsetHeight > 0)
        .map(el => ({
          tag: el.tagName,
          icon: el.getAttribute('data-icon'),
          testid: el.getAttribute('data-testid'),
          label: el.getAttribute('aria-label'),
          title: el.getAttribute('title'),
        }))
        .filter(x => x.icon || x.testid || x.label)
        .slice(0, 30);
    });
    console.log('   🔎 Elementos visíveis na página:', JSON.stringify(diag, null, 2));
    throw new Error('Botão de anexo não encontrado');
  }
  console.log(`   📎 Abrindo menu via: ${attachCoords.sel}`);
  await page.mouse.click(attachCoords.x, attachCoords.y);
  await sleep(1200);

  // Diagnóstico
  const acceptList = await page.evaluate(() =>
    Array.from(document.querySelectorAll('input[type="file"]'))
      .map(el => el.getAttribute('accept') || '(vazio)')
  );
  console.log(`   🔎 Inputs após abrir menu: ${JSON.stringify(acceptList)}`);

  let fileInput = await _findAudioInput(page);

  if (!fileInput) {
    // O input de áudio só aparece no DOM quando o item "Áudio" do menu é clicado.
    // Usamos Promise.all([page.waitForFileChooser(), clique]) para habilitar o intercept
    // CDP ANTES do clique — assim o diálogo nativo do Windows é interceptado e nunca abre.
    console.log('   ↪️  Localizando item "Áudio" no menu...');

    const audioItemCoords = await page.evaluate(() => {
      // Tenta seletores data-testid/icon primeiro
      const directSelectors = [
        '[data-testid="mi-attach-audio"]',
        '[data-testid="attach-audio"]',
        '[data-icon="audio"]',
      ];
      for (const sel of directSelectors) {
        const el = document.querySelector(sel);
        if (el) {
          const r = el.getBoundingClientRect();
          if (r.width > 0 && r.height > 0) return { x: r.left + r.width / 2, y: r.top + r.height / 2, sel };
        }
      }
      // Fallback por texto
      const all = document.querySelectorAll('li, [role="listitem"], [role="menuitem"], div, span');
      for (const el of all) {
        if (/^[Áá]udio$|^Audio$/i.test((el.textContent || '').trim()) && el.offsetWidth > 0 && el.offsetHeight > 0) {
          const r = el.getBoundingClientRect();
          if (r.width > 0 && r.height > 0) return { x: r.left + r.width / 2, y: r.top + r.height / 2, sel: 'text:Áudio' };
        }
      }
      return null;
    });

    if (audioItemCoords) {
      console.log(`   🖱️  Item Áudio encontrado: ${audioItemCoords.sel} — interceptando diálogo...`);
      try {
        // waitForFileChooser habilita Page.setInterceptFileChooserDialog no CDP ANTES do clique
        const [fileChooser] = await Promise.all([
          page.waitForFileChooser({ timeout: 6000 }),
          page.mouse.click(audioItemCoords.x, audioItemCoords.y),
        ]);
        console.log('   📂 Diálogo interceptado — enviando arquivo sem abrir janela...');
        await fileChooser.accept([audioPath]);
        await sleep(6000);
        fileInput = 'via-filechooser';
      } catch (e) {
        console.log(`   ⚠️  Intercept falhou (${e.message}) — tentando via input no DOM...`);
        await sleep(1200);
        fileInput = await _findAudioInput(page);
      }
    } else {
      console.log('   ⚠️  Item "Áudio" não encontrado no menu');
    }
  }

  if (fileInput !== 'via-filechooser') {
    // NÃO usa o input de documento como fallback — isso enviaria como arquivo.
    if (!fileInput) {
      throw new Error('Input de áudio (accept="audio/*") não encontrado — abortando para não enviar como arquivo');
    }
    await fileInput.uploadFile(audioPath);
    await sleep(6000); // aguarda upload e preview carregar
  }

  // Aguarda o botão de enviar aparecer no preview de mídia
  // (botão diferente do botão de enviar do chat principal)
  try {
    await page.waitForFunction(() => {
      const selectors = [
        '[data-testid="media-caption-send-button"]',
        '[data-testid="send"]',
        'span[data-icon="send"]',
        '[aria-label="Enviar"]',
        '[aria-label="Send"]',
      ];
      for (const sel of selectors) {
        const el = document.querySelector(sel);
        if (el && el.offsetWidth > 0 && el.offsetHeight > 0) return true;
      }
      return false;
    }, { timeout: 15000 });
  } catch (e) {
    // timeout — tenta mesmo assim
  }
  await sleep(1000);

  // Clica no botão de enviar do preview de mídia
  const sent = await page.evaluate(() => {
    const selectors = [
      '[data-testid="media-caption-send-button"]',
      '[data-testid="send"]',
      'span[data-icon="send"]',
      '[aria-label="Enviar"]',
      '[aria-label="Send"]',
    ];
    for (const sel of selectors) {
      const el = document.querySelector(sel);
      if (el && el.offsetWidth > 0 && el.offsetHeight > 0) {
        // Clica no elemento e no pai para garantir
        el.click();
        if (el.parentElement) el.parentElement.click();
        return sel;
      }
    }
    return null;
  });

  if (sent) {
    console.log(`   🖱️  Botão clicado: ${sent}`);
  } else {
    // Fallback: Enter
    await page.keyboard.press('Enter');
  }
  await sleep(4000);
}

/**
 * Envia texto + áudio para um número.
 */
async function sendFollowupMessage(page, phoneNumber, text, audioPath) {
  let number = phoneNumber.replace(/\D/g, '');
  if (!number.startsWith('55')) number = '55' + number;

  // Envia o texto via URL
  await page.goto(
    `https://web.whatsapp.com/send?phone=${number}&text=${encodeURIComponent(text)}`,
    { waitUntil: 'networkidle2', timeout: 30000 }
  );
  await sleep(3000);

  const temErro = await page.evaluate(() => {
    const body = document.body.textContent || '';
    return body.includes('número de telefone inválido') || body.includes('invalid phone');
  });
  if (temErro) {
    console.log(`   ⚠️  Número inválido: ${number}`);
    return false;
  }

  await page.waitForFunction(
    () => document.querySelector('[data-testid="send"], [aria-label="Enviar"]'),
    { timeout: 15000 }
  );
  await sleep(1500);
  await page.evaluate(() => {
    const btn = document.querySelector('[data-testid="send"], [aria-label="Enviar"]');
    if (btn) btn.click();
  });
  await sleep(4000);
  console.log('   ✅ Texto enviado');

  // Envia áudio se disponível
  if (audioPath) {
    if (fs.existsSync(audioPath)) {
      try {
        await sendAudioFile(page, audioPath);
        console.log(`   ✅ Áudio enviado: ${path.basename(audioPath)}`);
      } catch (err) {
        console.log(`   ⚠️  Falha no áudio: ${err.message}`);
      }
    } else {
      console.log(`   ⚠️  Arquivo de áudio não encontrado: ${audioPath}`);
    }
  }

  return true;
}

/**
 * Executa o job de follow-up para um período (morning | afternoon | all).
 */
async function runFollowup(periodoFiltro, dataOverride = null) {
  const periodoLabel = periodoFiltro === 'morning'
    ? 'Manhã (ontem antes das 12h)'
    : periodoFiltro === 'afternoon'
    ? 'Tarde (ontem após 12h)'
    : 'Todos';

  console.log('\n╔════════════════════════════════════════════════════╗');
  console.log('║  🎯 Follow-up Experimentais — SlimFit Setor Bueno ║');
  console.log('╚════════════════════════════════════════════════════╝');
  console.log(`   Período: ${periodoLabel}\n`);

  // 1. Busca aulas de ontem com Presença
  const scraper = new EvoScraper();
  let alunos = [];
  try {
    await scraper.init();
    await scraper.login();
    alunos = await scraper.getYesterdayPresenceClasses(periodoFiltro, dataOverride);
  } finally {
    await scraper.close();
  }

  if (alunos.length === 0) {
    console.log('\n✅ Nenhum aluno com Presença encontrado para o período.\n');
    return;
  }

  console.log(`\n📋 ${alunos.length} aluno(s) para follow-up:\n`);
  alunos.forEach((a, i) => {
    const audio = getAudioPath(a.professor);
    console.log(`  ${i + 1}. ${a.name}`);
    console.log(`     Horário: ${a.time} | Prof: ${a.professor || '?'} | Tel: ${a.phone}`);
    console.log(`     Áudio: ${audio ? path.basename(audio) : '(não mapeado)'}`);
  });
  console.log('');

  // 2. Conecta WhatsApp e envia
  const { browser, page } = await connectEdgeWhatsApp();
  let enviadas = 0, falhas = 0, puladas = 0;

  try {
    for (const aluno of alunos) {
      if (!aluno.phone || aluno.phone === 'N/A') {
        console.log(`⏭️  ${aluno.name}: sem telefone`);
        puladas++;
        continue;
      }

      const nomeProfessora = (aluno.professor || '').trim().split(/\s+/)[0] || 'a professora';
      const texto = config.messageFollowup(nomeProfessora);
      const audioPath = getAudioPath(aluno.professor);

      console.log(`\n📨 Enviando para ${aluno.name} (${aluno.phone})...`);

      try {
        const ok = await sendFollowupMessage(page, aluno.phone, texto, audioPath);
        if (ok) enviadas++; else falhas++;
      } catch (err) {
        console.log(`   ❌ Erro: ${err.message}`);
        falhas++;
      }

      await sleep(12000); // pausa entre mensagens
    }
  } finally {
    browser.disconnect();
  }

  console.log(`\n✅ Follow-up concluído — Enviadas: ${enviadas} | Falhas: ${falhas} | Puladas: ${puladas}\n`);
}

// Exporta para o scheduler
async function runFollowupMorning() { return runFollowup('morning'); }
async function runFollowupAfternoon() { return runFollowup('afternoon'); }

module.exports = { runFollowupMorning, runFollowupAfternoon };

// Execução direta via CLI:
//   node src/followup-experimental.js [--periodo=manha|tarde|todos] [--data=DD/MM/YYYY]
if (require.main === module) {
  const argPeriodo = process.argv.find(a => a.startsWith('--periodo='));
  const argData   = process.argv.find(a => a.startsWith('--data='));
  const periodo = argPeriodo ? argPeriodo.split('=')[1] : 'todos';
  const data    = argData    ? argData.split('=')[1]    : null;
  const periodoMap = { manha: 'morning', tarde: 'afternoon', todos: 'all' };

  runFollowup(periodoMap[periodo] || 'all', data)
    .catch(err => { console.error('\n❌ Erro fatal:', err.message); process.exit(1); });
}
