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

  // Mensagem de follow-up pós aula experimental
  messageFollowup: (nomeProfessora) =>
    `Oie! Tudo bem?\n\nSegue áudio que a professora ${nomeProfessora} fez sobre a sua aula experimental! =)\n\nSei que a primeira aula sempre é mais difícil, principalmente por ser uma metodologia nova!\n\nMas agora que você já deu o primeiro passo 👏, o que acha de vir para mais uma aula e darmos andamento da sua matrícula?\n\nTe aguardo!!! 🥰`,

  // Áudios de follow-up (pasta e mapeamento professora → arquivo)
  audio: {
    dir: process.env.AUDIO_DIR || 'G:\\Meu Drive\\2. Empresas\\2. SlimFit\\WPP',
    map: {
      taynara: 'A-Tay-Pós',
      luiza:   'A-Luiza-Pós',
      raissa:  'A-Raissa-Pós',
      beatriz: 'A-Bia-Pós',
      bia:     'A-Bia-Pós',
    },
  },

  // Cron schedules
  schedule: {
    morning:          '30 8 * * 1-6',   // 08:30 seg-sáb (confirmação hoje)
    afternoon:        '30 15 * * 0-5',  // 15:30 dom-sex (confirmação amanhã)
    renewal:          '0 17 * * 1',     // 17:00 toda segunda (renovação contratos)
    followupMorning:  '30 10 * * 1-6',  // 10:30 seg-sáb (follow-up ontem manhã)
    followupAfternoon:'0 16 * * 1-6',   // 16:00 seg-sáb (follow-up ontem tarde)
  },

  // Filtros de horário
  filters: {
    morning: { minTime: '12:00', maxTime: '23:59' },    // Hoje após 12h
    afternoon: { minTime: '00:00', maxTime: '11:30' },   // Amanhã até 11:30
  },
};

module.exports = config;
