require('dotenv').config({ path: require('path').resolve(__dirname, '..', '.env') });

const config = {
  evo: {
    url: process.env.EVO_URL || 'https://slimfit.w12app.com.br',
    email: process.env.EVO_EMAIL,
    password: process.env.EVO_PASSWORD,
    loginPath: process.env.EVO_LOGIN_PATH || '#/acesso/slimfit/autenticacao',
    experimentalPath: process.env.EVO_EXPERIMENTAL_PATH || '#/app/slimfit/15/gerencial/aula-experimental',
  },

  puppeteer: {
    headless: process.env.HEADLESS !== 'false',
  },

  // Mensagem para aulas de HOJE (enviada às 08:30)
  messagesToday: (nome, horario) =>
    `Olá, ${nome}! 😊\n\nTudo bem? Aqui é do Studio Slimfit Setor Bueno!\n\nEstamos mandando essa mensagem para confirmar a sua aula experimental de logo mais que está agendada para hoje às ${horario}.\n\nPode confirmar sua presença? Estamos te esperando! 💪`,

  // Mensagem para aulas de AMANHÃ (enviada às 16:30)
  messagesTomorrow: (nome, horario) =>
    `Olá, ${nome}! 😊\n\nTudo bem? Aqui é do Studio Slimfit Setor Bueno!\n\nEstamos mandando essa mensagem para confirmar a sua aula experimental que está agendada para amanhã às ${horario}.\n\nPode confirmar sua presença? Estamos te esperando! 💪`,

  // Cron schedules
  schedule: {
    morning: '30 8 * * 1-6',    // 08:30 seg-sáb (aulas de hoje)
    afternoon: '30 16 * * 0-5', // 16:30 dom-sex (aulas de amanhã)
  },

  // Filtros de horário
  filters: {
    morning: { minTime: '12:00', maxTime: '23:59' },    // Hoje após 12h
    afternoon: { minTime: '00:00', maxTime: '11:30' },   // Amanhã até 11:30
  },
};

module.exports = config;
