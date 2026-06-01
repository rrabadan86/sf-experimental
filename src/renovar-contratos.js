require('dotenv').config({ path: require('path').resolve(__dirname, '..', '.env') });
const puppeteer = require('puppeteer-extra');
const StealthPlugin = require('puppeteer-extra-plugin-stealth');
const config = require('./config');

puppeteer.use(StealthPlugin());

const WHATSAPP_EDGE_PROFILE = process.env.SLIMFIT_FINANCEIRO_PROFILE || 'Profile 3';
const API_BASE = 'https://evo-abc-api.w12app.com.br';
const ID_FILIAL = 15;

// Modo simulação por padrão. Use --enviar para realmente enviar.
const MODO_ENVIO = process.argv.includes('--enviar');

function formatarData(val) {
  if (!val) return 'em breve';
  if (/^\d{2}\/\d{2}\/\d{4}$/.test(val)) return val;
  const d = new Date(val);
  if (isNaN(d)) return val;
  return `${String(d.getDate()).padStart(2,'0')}/${String(d.getMonth()+1).padStart(2,'0')}/${d.getFullYear()}`;
}

function buildMessage(primeiroNome, dataVencimento) {
  return `Oi, ${primeiroNome}! Tudo bem? 😊

🥳 Que alegria ter você fazendo parte do SlimFit!

Queria muito saber como você está se sentindo: tá curtindo a metodologia? A unidade tem te atendido direitinho? Tem alguma coisinha que a gente possa melhorar pra deixar seus treinos ainda mais incríveis? 💪

E olha só, o seu plano vai finalizar no dia *${dataVencimento}*, e a gente ia adorar continuar com você firme nesse projeto! ❤️

Uma novidade boa: em 2026 chegamos com novos planos pensados pra se encaixar melhor na rotina das nossas alunas.

Podemos dar andamento na sua renovação? Gostaria de manter o mesmo plano ou aumentar a frequência?

Qualquer dúvida sobre os planos, é só me chamar que eu te explico tudo! 😉`;
}

async function buscarContratosVencendoSemana() {
  console.log('\n═══════════════════════════════════════════════════');
  console.log('📋 Buscando contratos vencendo na semana atual...');
  console.log('═══════════════════════════════════════════════════\n');

  const browser = await puppeteer.launch({
    headless: false,
    args: ['--no-sandbox', '--window-size=1366,900'],
    defaultViewport: { width: 1366, height: 900 },
  });

  const page = await browser.newPage();
  await page.setUserAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36');
  page.setDefaultTimeout(30000);

  // Intercepta respostas: lista da segmentação + dadosPessoais do painel
  let clientesIntercept = [];
  let dadosPessoaisCapturado = null;
  await page.setRequestInterception(true);
  page.on('request', req => { req.continue(); });
  page.on('response', async (res) => {
    const url = res.url();
    try {
      if (url.includes('obter-clientes') && res.status() === 200) {
        const data = JSON.parse(await res.text());
        if (data.retorno?.length > 0) clientesIntercept = data.retorno;
      }
      if (url.includes('/dadosPessoais') && res.status() === 200) {
        dadosPessoaisCapturado = JSON.parse(await res.text());
      }
    } catch (e) {}
  });

  function extrairTelefone(data) {
    if (!data) return null;
    // Array de telefones do EVO: o número fica em "descricao",
    // com descricaoTipoContato = "Celular"/"Telefone" (tipoContato 4 = E-mail)
    if (Array.isArray(data.telefones)) {
      // Prioriza Celular
      const ordenados = [...data.telefones].sort((a, b) => {
        const cel = (x) => /celular/i.test(x.descricaoTipoContato || '') ? 0 : 1;
        return cel(a) - cel(b);
      });
      for (const t of ordenados) {
        const tipo = (t.descricaoTipoContato || '').toLowerCase();
        if (tipo.includes('mail')) continue; // pula e-mail
        const num = String(t.descricao || t.telefone || t.numero || '').replace(/\D/g, '');
        if (num.length >= 10 && num.length <= 11) return num;
      }
    }
    return null;
  }

  try {
    // 1. Login
    console.log('🔐 Fazendo login no EVO...');
    await page.goto(`${config.evo.url}/${config.evo.loginPath}`, { waitUntil: 'networkidle2', timeout: 45000 });
    await sleep(3000);

    await page.waitForSelector('input#usuario, input[type="email"], input[type="text"]', { timeout: 15000 });
    await page.click('input#usuario, input[type="email"], input[type="text"]', { clickCount: 3 });
    await page.type('input#usuario, input[type="email"], input[type="text"]', config.evo.email, { delay: 80 });
    await page.click('input#senha, input[type="password"]', { clickCount: 3 });
    await page.type('input#senha, input[type="password"]', config.evo.password, { delay: 80 });

    await page.evaluate(() => {
      const btns = document.querySelectorAll('button');
      for (const btn of btns) {
        if (['ENTRAR','LOGIN','ACESSAR'].includes(btn.textContent?.trim().toUpperCase())) { btn.click(); return; }
      }
      document.querySelector('button[type="submit"], button.primary')?.click();
    });

    await page.waitForFunction(() => window.location.hash.includes('/inicio/') || window.location.hash.includes('/app/'), { timeout: 30000 });
    await sleep(3000);
    console.log('✅ Login OK\n');

    // 2. Navega e clica no segmento — intercepta a lista via rede
    console.log('📂 Navegando para Segmentação...');
    await page.evaluate(() => { window.location.hash = '#/app/slimfit/15/clientes/segmentacao/clientes'; });
    await sleep(5000);

    console.log('🔍 Clicando no segmento...');
    const segmentoClicado = await page.evaluate(() => {
      const candidates = document.querySelectorAll('a, li, span');
      for (const el of candidates) {
        const text = el.textContent?.trim() || '';
        if (text.toLowerCase().includes('vencimento de contrato semana') && el.offsetWidth > 0 && el.offsetHeight > 0) {
          el.scrollIntoView(); el.click(); return text.substring(0, 80);
        }
      }
      return null;
    });
    if (!segmentoClicado) throw new Error('Segmento não encontrado.');
    console.log(`✅ Segmento: "${segmentoClicado}"`);
    await sleep(6000);

    console.log(`📊 ${clientesIntercept.length} cliente(s) na segmentação\n`);

    // 3. Para cada cliente, abre o painel e intercepta a resposta dadosPessoais do EVO
    const clientesCompletos = [];
    for (const c of clientesIntercept) {
      const id = c.idCliente;
      console.log(`📞 Buscando telefone de: ${c.nome} (ID: ${id})...`);

      dadosPessoaisCapturado = null;

      // Clica no nome da aluna para abrir o painel (que dispara a chamada dadosPessoais)
      const clicou = await page.evaluate((nome) => {
        const alvo = nome.substring(0, 18);
        const els = document.querySelectorAll('table tbody tr a, table tbody tr td, table tbody tr span');
        for (const el of els) {
          if (el.textContent && el.textContent.includes(alvo) && el.offsetWidth > 0) {
            el.click();
            return true;
          }
        }
        const firstRow = document.querySelector('table tbody tr');
        if (firstRow) { firstRow.click(); return true; }
        return false;
      }, c.nome);

      // Aguarda a resposta dadosPessoais ser capturada (até 10s)
      for (let t = 0; t < 20 && !dadosPessoaisCapturado; t++) await sleep(500);

      const telefone = extrairTelefone(dadosPessoaisCapturado);
      if (telefone) {
        console.log(`   📱 ${telefone}`);
      } else if (!clicou) {
        console.log(`   ⚠️  Não consegui clicar no cliente`);
      } else if (!dadosPessoaisCapturado) {
        console.log(`   ⚠️  dadosPessoais não carregou`);
      } else {
        const chaves = Object.keys(dadosPessoaisCapturado)
          .filter(k => /telefone|celular|fone|ddd|contato/i.test(k))
          .map(k => `${k}=${JSON.stringify(dadosPessoaisCapturado[k])}`);
        console.log(`   ⚠️  Telefone não encontrado. Campos: ${chaves.join(' | ') || 'nenhum'}`);
      }

      // Fecha o painel
      await page.keyboard.press('Escape');
      await sleep(1500);

      clientesCompletos.push({
        id,
        nome: c.nome,
        primeiroNome: (c.nome || '').trim().split(/\s+/)[0],
        contrato: c.contrato || '',
        vencimento: formatarData(c.dataVencimento),
        telefone,
      });
    }

    return clientesCompletos;

  } finally {
    await browser.close();
  }
}

async function enviarWhatsApp(clientes) {
  const fs = require('fs');
  const { spawn } = require('child_process');
  const CDP_URL = 'http://127.0.0.1:9223';
  const EDGE_PATHS = [
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    `${process.env.LOCALAPPDATA}\\Microsoft\\Edge\\Application\\msedge.exe`,
  ];
  const EDGE_USER_DATA = `${process.env.LOCALAPPDATA}\\Microsoft\\Edge\\User Data`;
  let browser = null, page = null;

  try {
    try {
      browser = await puppeteer.connect({ browserURL: CDP_URL, defaultViewport: null });
      console.log('✅ Conectado ao Edge (SlimFit Financeiro)!');
     } catch (e) {
      console.log(`📱 Abrindo Edge com perfil SlimFit Financeiro (${WHATSAPP_EDGE_PROFILE})...`);
      let edgePath = null;
      for (const p of EDGE_PATHS) { if (fs.existsSync(p)) { edgePath = p; break; } }
      if (!edgePath) throw new Error('Microsoft Edge não encontrado.');

      // IMPORTANTE: mata qualquer Edge aberto. Senão o novo processo não
      // expõe a porta de debug (Edge usa instância única por User Data).
      console.log('🔪 Fechando instâncias do Edge para liberar a porta de debug...');
      try {
        require('child_process').execSync('taskkill /F /IM msedge.exe', { stdio: 'ignore' });
      } catch (err) { /* nenhum Edge aberto */ }
      await sleep(3000);

      const child = spawn(edgePath, [
        '--remote-debugging-port=9223',
        `--user-data-dir=${EDGE_USER_DATA}`,
        `--profile-directory=${WHATSAPP_EDGE_PROFILE}`,
        '--no-first-run', '--no-default-browser-check',
      ], { detached: true, stdio: 'ignore' });
      child.unref();
      await sleep(6000);
      for (let i = 0; i < 5; i++) {
        try { browser = await puppeteer.connect({ browserURL: CDP_URL, defaultViewport: null }); break; }
        catch (err) { await sleep(3000); }
      }
      if (!browser) throw new Error('Não foi possível conectar ao Edge SlimFit Financeiro.');
    }

    const pages = await browser.pages();
    page = pages.find(p => p.url().includes('web.whatsapp.com')) || null;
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
    console.log('✅ WhatsApp Web pronto!\n');

    const resultados = { enviadas: 0, falhas: 0, puladas: 0 };
    for (const cliente of clientes) {
      if (!cliente.telefone) { console.log(`⏭️  ${cliente.nome}: sem telefone`); resultados.puladas++; continue; }
      const mensagem = buildMessage(cliente.primeiroNome, cliente.vencimento);
      let numero = cliente.telefone.replace(/\D/g, '');
      if (!numero.startsWith('55')) numero = '55' + numero;
      console.log(`📨 Enviando para ${cliente.nome} (${numero})...`);
      try {
        await page.goto(`https://web.whatsapp.com/send?phone=${numero}&text=${encodeURIComponent(mensagem)}`, { waitUntil: 'networkidle2', timeout: 30000 });
        await sleep(3000);
        const temErro = await page.evaluate(() => document.body.textContent.includes('número de telefone inválido') || document.body.textContent.includes('invalid phone'));
        if (temErro) { console.log(`   ⚠️  Número inválido`); resultados.falhas++; continue; }
        await page.waitForFunction(() => document.querySelector('[data-testid="send"]') || document.querySelector('[aria-label="Enviar"]'), { timeout: 15000 });
        await sleep(1500);
        const enviou = await page.evaluate(() => { const btn = document.querySelector('[data-testid="send"], [aria-label="Enviar"]'); if (btn) { btn.click(); return true; } return false; });
        if (!enviou) await page.keyboard.press('Enter');
        await sleep(4000);
        console.log(`   ✅ Enviada!`);
        resultados.enviadas++;
      } catch (err) { console.log(`   ❌ Erro: ${err.message}`); resultados.falhas++; }
      await sleep(10000);
    }
    return resultados;
  } finally {
    if (browser) { try { browser.disconnect(); } catch (e) {} }
  }
}

async function main() {
  console.log('\n╔═══════════════════════════════════════════════════╗');
  console.log('║     RENOVAÇÃO DE CONTRATOS — SlimFit Setor Bueno ║');
  console.log('╚═══════════════════════════════════════════════════╝');
  console.log(MODO_ENVIO ? '🚀 MODO ENVIO ATIVO\n' : '🧪 MODO SIMULAÇÃO (use --enviar para enviar)\n');

  const clientes = await buscarContratosVencendoSemana();

  if (clientes.length === 0) {
    console.log('\n✅ Nenhum contrato vencendo esta semana.');
    return;
  }

  console.log('\n─────────────────────────────────────────────────────');
  clientes.forEach((c, i) => {
    console.log(`${i + 1}. ${c.nome} (ID: ${c.id})`);
    console.log(`   Contrato:   ${c.contrato}`);
    console.log(`   Vencimento: ${c.vencimento}`);
    console.log(`   Telefone:   ${c.telefone || '⚠️ não encontrado'}\n`);
  });
  console.log('─────────────────────────────────────────────────────\n');

  if (!MODO_ENVIO) {
    console.log('🧪 Simulação concluída. Confira os telefones acima.');
    console.log('   Para enviar de verdade: node src/renovar-contratos.js --enviar');
    return;
  }

  const comTelefone = clientes.filter(c => c.telefone);
  if (comTelefone.length === 0) {
    console.log('⚠️  Nenhum cliente com telefone. Nada a enviar.');
    return;
  }

  const resultados = await enviarWhatsApp(clientes);
  console.log(`\n✅ Enviadas: ${resultados.enviadas} | ❌ Falhas: ${resultados.falhas} | ⏭️ Puladas: ${resultados.puladas}\n`);
}

function sleep(ms) { return new Promise(resolve => setTimeout(resolve, ms)); }

main().catch(err => { console.error('\n❌ Erro fatal:', err.message); process.exit(1); });