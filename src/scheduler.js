const cron = require('node-cron');
const config = require('./config');
const EvoScraper = require('./evo-scraper');
const WhatsAppSender = require('./whatsapp-sender');
const keepAwake = require('./keep-awake');
const { runFollowupMorning, runFollowupAfternoon } = require('./followup-experimental');
const fs = require('fs');
const path = require('path');

// ─── Log com timestamp ─────────────────────────────────────
const LOG_DIR = path.resolve(__dirname, '..', 'logs');

function log(msg) {
  const ts = new Date().toLocaleString('pt-BR', {
    timeZone: 'America/Sao_Paulo',
    day: '2-digit', month: '2-digit', year: 'numeric',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
  });
  const line = `[${ts}] ${msg}`;
  console.log(line);
}

function logError(msg, err) {
  const ts = new Date().toLocaleString('pt-BR', {
    timeZone: 'America/Sao_Paulo',
    day: '2-digit', month: '2-digit', year: 'numeric',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
  });
  const line = `[${ts}] ❌ ${msg}: ${err?.message || err}`;
  console.error(line);
  if (err?.stack) console.error(err.stack);
}

// ─── Helpers ───────────────────────────────────────────────
function formatDate(d) {
  return d.toLocaleString('pt-BR', {
    timeZone: 'America/Sao_Paulo',
    day: '2-digit', month: '2-digit', year: 'numeric',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
  });
}

function printResults(results, jobName) {
  console.log('\n╔═══════════════════════════════════════════╗');
  console.log(`║  📊 Resultado: ${jobName.padEnd(27)}║`);
  console.log('╠═══════════════════════════════════════════╣');
  console.log(`║  ✅ Enviadas:  ${String(results.sent).padEnd(27)}║`);
  console.log(`║  ❌ Falharam:  ${String(results.failed).padEnd(27)}║`);
  console.log(`║  ⏭️  Puladas:   ${String(results.skipped).padEnd(27)}║`);
  console.log('╚═══════════════════════════════════════════╝');

  if (results.details.length > 0) {
    console.log('\nDetalhes:');
    results.details.forEach(d => {
      const icon = d.status === 'sent' ? '✅' : d.status === 'failed' ? '❌' : '⏭️';
      console.log(`  ${icon} ${d.name} ${d.phone ? '(' + d.phone + ')' : ''} - ${d.status} ${d.reason || ''}`);
    });
  }
  console.log('');
}

// ─── Global error handlers ─────────────────────────────────
// These prevent the process from silently dying on unhandled errors
process.on('uncaughtException', (err) => {
  logError('UNCAUGHT EXCEPTION (processo NÃO vai morrer)', err);
});

process.on('unhandledRejection', (reason) => {
  logError('UNHANDLED REJECTION (processo NÃO vai morrer)', reason);
});

// ─── Job lock to prevent overlapping runs ──────────────────
let jobRunning = false;

/**
 * Executa um job com conexão WhatsApp fresca (reconecta a cada execução).
 * Inclui proteção contra execução simultânea e timeout.
 */
async function runJob(jobName, jobFn) {
  if (jobRunning) {
    log(`⚠️  Job ${jobName} ignorado — outro job ainda está em execução`);
    return;
  }

  jobRunning = true;
  const startTime = new Date();
  const whatsapp = new WhatsAppSender();

  // Timeout de segurança: 5 minutos para qualquer job
  const JOB_TIMEOUT = 5 * 60 * 1000;
  let timedOut = false;
  const timeoutHandle = setTimeout(() => {
    timedOut = true;
    logError(`TIMEOUT: Job ${jobName} excedeu ${JOB_TIMEOUT / 1000}s`, new Error('Job timeout'));
  }, JOB_TIMEOUT);

  try {
    await whatsapp.init();
    await jobFn(whatsapp);
    log(`✅ Job ${jobName} concluído com sucesso`);
  } catch (error) {
    logError(`Erro no job ${jobName}`, error);
  } finally {
    clearTimeout(timeoutHandle);
    try { await whatsapp.close(); } catch (e) { /* ignore close errors */ }
    jobRunning = false;
    const elapsed = ((new Date() - startTime) / 1000).toFixed(1);
    log(`⏱️  Job ${jobName} finalizado em ${elapsed}s${timedOut ? ' (TIMEOUT)' : ''}\n`);
  }
}

// ─── Cron job functions ────────────────────────────────────
async function executeMorningJob(whatsapp) {
  const scraper = new EvoScraper();
  try {
    await scraper.init();
    await scraper.login();
    const classes = await scraper.getTodayAfternoonClasses();

    if (classes.length === 0) {
      console.log('\n✨ Nenhuma aula experimental agendada para hoje após 12h.');
      return;
    }

    console.log('\n📋 Aulas encontradas:');
    classes.forEach((c, i) => console.log(`  ${i + 1}. ${c.name} | ${c.time} | Tel: ${c.phone}`));

    const results = await whatsapp.sendBulkMessages(classes, config.messagesToday);
    printResults(results, 'Manhã (hoje)');
  } finally {
    await scraper.close();
  }
}

async function executeAfternoonJob(whatsapp) {
  const scraper = new EvoScraper();
  try {
    await scraper.init();
    await scraper.login();
    const classes = await scraper.getTomorrowMorningClasses();

    if (classes.length === 0) {
      console.log('\n✨ Nenhuma aula experimental agendada para amanhã até 11:30.');
      return;
    }

    console.log('\n📋 Aulas encontradas:');
    classes.forEach((c, i) => console.log(`  ${i + 1}. ${c.name} | ${c.time} | Tel: ${c.phone}`));

    const results = await whatsapp.sendBulkMessages(classes, config.messagesTomorrow);
    printResults(results, 'Tarde (amanhã)');
  } finally {
    await scraper.close();
  }
}

// ─── Missed Cron Detection ─────────────────────────────────
/**
 * Verifica se algum job deveria ter rodado hoje mas foi perdido
 * (ex: processo morreu durante a noite e reiniciou após o horário).
 *
 * Cada job tem um horário previsto e os dias da semana em que roda.
 * Se agora estamos após o horário previsto (com margem de até 8h),
 * e o dia da semana é válido, executa o job imediatamente.
 */
function checkMissedCrons() {
  const now = new Date();
  // Horário atual em São Paulo
  const spNow = new Date(now.toLocaleString('en-US', { timeZone: 'America/Sao_Paulo' }));
  const currentDay = spNow.getDay(); // 0=Dom, 1=Seg, ..., 6=Sáb
  const currentMinutes = spNow.getHours() * 60 + spNow.getMinutes();

  const jobs = [
    {
      name: 'Manhã (hoje)',
      cron: config.schedule.morning,    // '30 8 * * 1-6'
      scheduledMinutes: 8 * 60 + 30,    // 08:30
      validDays: [1, 2, 3, 4, 5, 6],    // seg-sáb
      executor: executeMorningJob,
    },
    {
      name: 'Tarde (amanhã)',
      cron: config.schedule.afternoon,  // '30 15 * * 0-5'
      scheduledMinutes: 15 * 60 + 30,   // 15:30
      validDays: [0, 1, 2, 3, 4, 5],    // dom-sex
      executor: executeAfternoonJob,
    },
  ];

  const MAX_DELAY_MINUTES = 8 * 60; // Executa se atrasou até 8 horas
  const missedJobs = [];

  for (const job of jobs) {
    if (!job.validDays.includes(currentDay)) continue;

    const delay = currentMinutes - job.scheduledMinutes;

    if (delay > 0 && delay <= MAX_DELAY_MINUTES) {
      const delayStr = delay < 60
        ? `${delay}min`
        : `${Math.floor(delay / 60)}h${delay % 60}min`;
      log(`🔎 Job "${job.name}" perdido! Deveria ter rodado há ${delayStr}`);
      missedJobs.push(job);
    }
  }

  return missedJobs;
}

// ─── Main ──────────────────────────────────────────────────
async function main() {
  console.log('╔═══════════════════════════════════════════════════════╗');
  console.log('║  🏋️  Slimfit Setor Bueno - Confirmação Experimental  ║');
  console.log('║  Automação de confirmação via WhatsApp               ║');
  console.log('╚═══════════════════════════════════════════════════════╝\n');

  log('Scheduler iniciando...');

  // ─── Impedir suspensão/hibernação do Windows ──────────────
  keepAwake.enable();

  // Libera keep-awake quando o processo encerrar
  const cleanup = () => {
    keepAwake.disable();
    process.exit(0);
  };
  process.on('SIGINT', cleanup);
  process.on('SIGTERM', cleanup);

  // Testa a conexão com WhatsApp no início
  console.log('🔄 Testando conexão com WhatsApp...');
  const whatsappTest = new WhatsAppSender();
  try {
    await whatsappTest.init();
    console.log('✅ WhatsApp Web OK!\n');
    await whatsappTest.close();
  } catch (err) {
    console.error('⚠️  WhatsApp não disponível agora, mas o scheduler vai tentar nos horários programados.\n');
  }

  // ─── Verifica jobs perdidos antes de agendar ─────────────
  const missedJobs = checkMissedCrons();

  if (missedJobs.length > 0) {
    log(`⚠️  ${missedJobs.length} job(s) perdido(s) detectado(s)! Executando em 30 segundos...`);

    setTimeout(async () => {
      for (const job of missedJobs) {
        log(`🚀 Executando job perdido: "${job.name}"`);
        try {
          await runJob(job.name + ' [RECUPERAÇÃO]', job.executor);
        } catch (err) {
          logError(`Falha ao recuperar job "${job.name}"`, err);
        }
      }
    }, 30 * 1000); // 30s de delay para estabilizar WhatsApp
  } else {
    log('✅ Nenhum job perdido detectado.');
  }

  // Schedule: 08:30 seg-sáb → Aulas de hoje após 12h
  cron.schedule(config.schedule.morning, () => {
    log('⏰ Cron disparado: Job Manhã');
    runJob('Manhã (hoje)', executeMorningJob).catch(err => {
      logError('Falha crítica no job Manhã', err);
    });
  }, { timezone: 'America/Sao_Paulo' });

  log(`📅 Job MANHÃ agendado: ${config.schedule.morning} (08:30 seg-sáb)`);
  console.log('   → Busca aulas de hoje após 12h');

  // Schedule: 16:30 dom-sex → Aulas de amanhã até 11:30
  cron.schedule(config.schedule.afternoon, () => {
    log('⏰ Cron disparado: Job Tarde');
    runJob('Tarde (amanhã)', executeAfternoonJob).catch(err => {
      logError('Falha crítica no job Tarde', err);
    });
  }, { timezone: 'America/Sao_Paulo' });

  log(`📅 Job TARDE agendado: ${config.schedule.afternoon} (15:30 dom-sex)`);
  console.log('   → Busca aulas de amanhã até 11:30');

  // Schedule: 11:00 seg-sáb → Follow-up presença manhã (ontem antes das 12h)
  cron.schedule(config.schedule.followupMorning, () => {
    log('⏰ Cron disparado: Follow-up Manhã');
    if (jobRunning) { log('⚠️  Follow-up Manhã ignorado — outro job em execução'); return; }
    jobRunning = true;
    const start = new Date();
    runFollowupMorning()
      .then(() => log('✅ Follow-up Manhã concluído'))
      .catch(err => logError('Follow-up Manhã', err))
      .finally(() => {
        jobRunning = false;
        log(`⏱️  Follow-up Manhã finalizado em ${((new Date() - start) / 1000).toFixed(1)}s\n`);
      });
  }, { timezone: 'America/Sao_Paulo' });

  log(`📅 Job FOLLOW-UP MANHÃ agendado: ${config.schedule.followupMorning} (10:30 seg-sáb)`);
  console.log('   → Follow-up de ontem (aulas antes das 12h) com Presença');

  // Schedule: 17:00 seg-sáb → Follow-up presença tarde (ontem a partir das 12h)
  cron.schedule(config.schedule.followupAfternoon, () => {
    log('⏰ Cron disparado: Follow-up Tarde');
    if (jobRunning) { log('⚠️  Follow-up Tarde ignorado — outro job em execução'); return; }
    jobRunning = true;
    const start = new Date();
    runFollowupAfternoon()
      .then(() => log('✅ Follow-up Tarde concluído'))
      .catch(err => logError('Follow-up Tarde', err))
      .finally(() => {
        jobRunning = false;
        log(`⏱️  Follow-up Tarde finalizado em ${((new Date() - start) / 1000).toFixed(1)}s\n`);
      });
  }, { timezone: 'America/Sao_Paulo' });

  log(`📅 Job FOLLOW-UP TARDE agendado: ${config.schedule.followupAfternoon} (16:00 seg-sáb)`);
  console.log('   → Follow-up de ontem (aulas a partir das 12h) com Presença');

  // ─── Heartbeat: log a cada 30 minutos para saber que o processo está vivo ───
  const HEARTBEAT_INTERVAL = 30 * 60 * 1000; // 30 min
  setInterval(() => {
    const mem = process.memoryUsage();
    const mbUsed = (mem.heapUsed / 1024 / 1024).toFixed(1);
    log(`💓 Heartbeat — Memória: ${mbUsed}MB | PID: ${process.pid} | Uptime: ${(process.uptime() / 3600).toFixed(1)}h`);
  }, HEARTBEAT_INTERVAL);

  log('✅ Agendador rodando. Pressione Ctrl+C para parar.\n');

  // ─── Keepalive: impede que o event loop fique vazio ──────
  // O setInterval do heartbeat já garante isso, mas por segurança:
  const keepalive = setInterval(() => {}, 60000);
  keepalive.unref(); // Não impede exit se tudo mais parar
}

main().catch(err => {
  logError('Erro fatal no main', err);
  process.exit(1);
});
