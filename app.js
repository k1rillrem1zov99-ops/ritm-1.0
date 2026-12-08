/* Ритм — интерактивный PWA-прототип.
   Библиотек и сборки нет. Данные хранятся в localStorage. Единственный сетевой
   запрос — необязательный вызов локальной Ollama на 127.0.0.1:11434. */
(() => {
  'use strict';

  const STORAGE_KEY = 'ritm-assistant-state-v1';
  const AUTH_KEY = 'ritm-cloud-session-v1';
  const VALID_VIEWS = ['today', 'calendar', 'tasks', 'goals', 'business', 'assistant'];
  const VIEW_META = {
    today: { eyebrow: 'МОЙ ДЕНЬ', title: 'Сегодня', subtitle: '' },
    calendar: { eyebrow: 'МОЁ ВРЕМЯ', title: 'Календарь', subtitle: 'Внутренний календарь: встречи, события и задачи с датой.' },
    tasks: { eyebrow: 'МОИ ДЕЛА', title: 'Задачи', subtitle: 'Выберите главное и двигайтесь без лишней суеты.' },
    goals: { eyebrow: 'МОЙ РОСТ', title: 'Цели и привычки', subtitle: 'Большие цели складываются из маленьких регулярных шагов.' },
    business: { eyebrow: 'МОЯ РАБОТА', title: 'Бизнес', subtitle: 'Рабочие приоритеты, встречи и заготовки для общения.' },
    assistant: { eyebrow: 'ДИАЛОГ', title: 'Личный ассистент', subtitle: 'Команды, вопросы и действия с подтверждением. Локальный AI включается в настройках.' }
  };
  const PRIORITY_LABELS = { high: 'Высокий', medium: 'Средний', low: 'Низкий' };
  const CATEGORY_LABELS = { business: 'Бизнес', personal: 'Личное' };
  const GOAL_CATEGORY_LABELS = { growth: 'Личный рост', business: 'Бизнес', health: 'Здоровье' };
  const AI_ENDPOINT = 'http://127.0.0.1:11434';
  const AI_DEFAULT_MODEL = 'qwen2.5:3b';
  const AI_SCHEMA = {
    type: 'object',
    properties: {
      action: {
        type: 'string',
        enum: ['none', 'create_task', 'create_event', 'complete_task', 'delete_task', 'delete_event', 'move_event']
      },
      targetId: { type: 'string' },
      title: { type: 'string' },
      date: { type: 'string' },
      time: { type: 'string' },
      start: { type: 'string' },
      end: { type: 'string' },
      category: { type: 'string', enum: ['business', 'personal'] },
      priority: { type: 'string', enum: ['low', 'medium', 'high'] },
      reply: { type: 'string' }
    },
    required: ['action', 'targetId', 'title', 'date', 'time', 'start', 'end', 'category', 'priority', 'reply']
  };

  const $ = selector => document.querySelector(selector);
  const $$ = selector => Array.from(document.querySelectorAll(selector));

  let freshState = false;
  let state = loadState();
  let selectedDate = todayKey();
  let calendarCursor = firstOfMonth(fromDateKey(selectedDate));
  let deferredInstallPrompt = null;
  let assistantTyping = false;
  let pendingAssistantAction = null;
  let editingTaskId = null;
  let editingEventId = null;
  let editingGoalId = null;
  let pendingDelete = null;
  let pendingImport = null;
  let aiLookup = { tasks: [], events: [] };
  let syncTimer = null;
  let syncApplying = false;
  let cloudTimer = null;
  let pendingImportToast = null;
  let toastTimer = null;
  let storageWarningShown = false;

  function todayKey() {
    return toDateKey(new Date());
  }

  function toDateKey(date) {
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
  }

  function fromDateKey(key) {
    const parts = String(key).split('-').map(Number);
    if (parts.length !== 3 || parts.some(Number.isNaN)) return new Date();
    return new Date(parts[0], parts[1] - 1, parts[2], 12, 0, 0);
  }

  function shiftDate(key, days) {
    const date = fromDateKey(key);
    date.setDate(date.getDate() + days);
    return toDateKey(date);
  }

  function firstOfMonth(date) {
    return new Date(date.getFullYear(), date.getMonth(), 1, 12);
  }

  function currentTime() {
    const now = new Date();
    return `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
  }

  function capitalize(text) {
    return text ? text.charAt(0).toUpperCase() + text.slice(1) : '';
  }

  function formatDate(key, options = { day: 'numeric', month: 'long' }) {
    return new Intl.DateTimeFormat('ru-RU', options).format(fromDateKey(key));
  }

  function formatShortDate(key) {
    const today = todayKey();
    if (key === today) return 'Сегодня';
    if (key === shiftDate(today, 1)) return 'Завтра';
    if (key === shiftDate(today, -1)) return 'Вчера';
    const date = fromDateKey(key);
    const options = { day: 'numeric', month: 'short' };
    if (date.getFullYear() !== new Date().getFullYear()) options.year = 'numeric';
    return formatDate(key, options).replace('.', '');
  }

  function plural(number, forms) {
    const value = Math.abs(number) % 100;
    const last = value % 10;
    if (value > 10 && value < 20) return forms[2];
    if (last > 1 && last < 5) return forms[1];
    if (last === 1) return forms[0];
    return forms[2];
  }

  function uid(prefix) {
    if (window.crypto && typeof window.crypto.randomUUID === 'function') {
      return `${prefix}-${window.crypto.randomUUID()}`;
    }
    return `${prefix}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  }

  function escapeHTML(value) {
    return String(value ?? '').replace(/[&<>'"]/g, character => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;'
    })[character]);
  }

  function cleanText(value, maxLength = 120) {
    return String(value ?? '').trim().slice(0, maxLength);
  }

  function createDemoState() {
    const today = todayKey();
    const tomorrow = shiftDate(today, 1);
    const yesterday = shiftDate(today, -1);
    const yearEnd = `${new Date().getFullYear()}-12-31`;

    return {
      version: 1,
      profile: { name: '', morning: '08:30', evening: '20:30' },
      ui: { bannerDismissed: false, theme: 'light', design: 'ritm', lastLight: 'ritm' },
      ai: { enabled: false, model: AI_DEFAULT_MODEL },
      sync: { url: 'http://127.0.0.1:8081', enabled: false },
      cloud: { url: '', key: '' },
      updatedAt: new Date().toISOString(),
      tasks: [
        { id: 'demo-task-1', title: 'Подготовить повестку встречи с командой', date: today, time: '10:30', category: 'business', priority: 'high', done: false },
        { id: 'demo-task-2', title: 'Позвонить клиенту и подтвердить договорённости', date: today, time: '14:30', category: 'business', priority: 'medium', done: false },
        { id: 'demo-task-3', title: 'Прочитать 20 страниц книги', date: today, time: '19:30', category: 'personal', priority: 'low', done: false },
        { id: 'demo-task-4', title: 'Записать три идеи для развития проекта', date: tomorrow, time: '09:30', category: 'business', priority: 'medium', done: false },
        { id: 'demo-task-5', title: 'Собрать документы для встречи', date: today, time: '', category: 'business', priority: 'medium', done: true },
        { id: 'demo-task-6', title: 'Запланировать тренировку на неделю', date: tomorrow, time: '18:00', category: 'personal', priority: 'low', done: false }
      ],
      events: [
        { id: 'demo-event-1', title: 'Планирование недели', date: today, start: '09:30', end: '10:00', category: 'personal', location: 'Спокойное место' },
        { id: 'demo-event-2', title: 'Встреча с командой', date: today, start: '11:00', end: '12:00', category: 'business', location: 'Онлайн' },
        { id: 'demo-event-3', title: 'Прогулка без телефона', date: today, start: '18:30', end: '19:00', category: 'personal', location: 'Парк' },
        { id: 'demo-event-4', title: 'Обзор рабочих целей', date: tomorrow, start: '10:00', end: '10:45', category: 'business', location: 'Кабинет' },
        { id: 'demo-event-5', title: 'Время для обучения', date: shiftDate(today, 3), start: '17:00', end: '17:45', category: 'personal', location: '' }
      ],
      goals: [
        { id: 'demo-goal-1', title: 'Прочитать 12 книг за год', target: 12, current: 4, unit: 'книг', step: 1, category: 'growth', deadline: yearEnd },
        { id: 'demo-goal-2', title: 'Выстроить устойчивую систему привычек', target: 30, current: 18, unit: 'дней', step: 1, category: 'health', deadline: shiftDate(today, 30) },
        { id: 'demo-goal-3', title: 'Провести полезные деловые встречи', target: 20, current: 8, unit: 'встреч', step: 1, category: 'business', deadline: yearEnd }
      ],
      habits: [
        { id: 'demo-habit-1', title: 'Стакан воды после пробуждения', emoji: '💧', completedDates: [today, yesterday, shiftDate(today, -2)] },
        { id: 'demo-habit-2', title: '30 минут движения', emoji: '🚶', completedDates: [yesterday, shiftDate(today, -2), shiftDate(today, -3)] },
        { id: 'demo-habit-3', title: '20 минут обучения', emoji: '📚', completedDates: [today, yesterday] },
        { id: 'demo-habit-4', title: 'Вечерняя рефлексия', emoji: '✍️', completedDates: [yesterday] }
      ],
      chat: [
        { id: 'demo-message-1', role: 'assistant', text: 'Здравствуйте! Я помогу собрать ваш день, показать приоритеты и прогресс целей.\n\nНапишите задачу или встречу обычным текстом — я покажу карточку, и запись появится только после подтверждения. Настоящий AI можно включить в настройках: он работает локально, на этом компьютере.' }
      ]
    };
  }

  function loadState() {
    const demo = createDemoState();
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) {
        freshState = true;
        return demo;
      }
      const saved = JSON.parse(raw);
      if (!saved || saved.version !== 1) return demo;
      return {
        ...demo,
        ...saved,
        profile: { ...demo.profile, ...(saved.profile || {}) },
        ui: {
          ...demo.ui,
          ...(saved.ui || {}),
          theme: saved.ui && saved.ui.theme === 'dark' ? 'dark' : 'light',
          design: saved.ui && typeof saved.ui.design === 'string' ? saved.ui.design : 'ritm',
          lastLight: saved.ui && typeof saved.ui.lastLight === 'string' ? saved.ui.lastLight : 'ritm'
        },
        ai: { ...demo.ai, ...(saved.ai || {}) },
        sync: { ...demo.sync, ...(saved.sync || {}) },
        cloud: { ...demo.cloud, ...(saved.cloud || {}) },
        updatedAt: typeof saved.updatedAt === 'string' ? saved.updatedAt : demo.updatedAt,
        tasks: Array.isArray(saved.tasks) ? saved.tasks : demo.tasks,
        events: Array.isArray(saved.events) ? saved.events : demo.events,
        goals: Array.isArray(saved.goals) ? saved.goals : demo.goals,
        habits: Array.isArray(saved.habits) ? saved.habits : demo.habits,
        chat: Array.isArray(saved.chat) && saved.chat.length ? saved.chat.slice(-50) : demo.chat
      };
    } catch (error) {
      console.warn('Не удалось прочитать локальные данные:', error);
      return demo;
    }
  }

  function saveState() {
    state.updatedAt = new Date().toISOString();
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch (error) {
      console.warn('Не удалось сохранить локальные данные:', error);
      if (!storageWarningShown) {
        showToast('Браузер не разрешил сохранить данные. Скачайте резервную копию в настройках.');
        storageWarningShown = true;
      }
    }
    scheduleSyncPush();
    scheduleCloudPush();
  }

  function showToast(message) {
    const toast = $('#toast');
    if (!toast) return;
    clearTimeout(toastTimer);
    toast.textContent = message;
    toast.classList.add('show');
    toastTimer = setTimeout(() => toast.classList.remove('show'), 3800);
  }

  function emptyState(icon, title, text) {
    return `<div class="empty-state"><svg><use href="#icon-${icon}"></use></svg><strong>${escapeHTML(title)}</strong><p>${escapeHTML(text)}</p></div>`;
  }

  function metricCard(icon, value, label, color = '') {
    return `<div class="metric-card"><span class="metric-icon ${color}"><svg><use href="#icon-${icon}"></use></svg></span><div><strong class="metric-value">${escapeHTML(value)}</strong><span class="metric-label">${escapeHTML(label)}</span></div></div>`;
  }

  function sortedTasks(tasks) {
    const priorityOrder = { high: 0, medium: 1, low: 2 };
    return [...tasks].sort((a, b) => {
      if (Boolean(a.done) !== Boolean(b.done)) return a.done ? 1 : -1;
      const dateCompare = String(a.date).localeCompare(String(b.date));
      if (dateCompare) return dateCompare;
      const timeCompare = String(a.time || '99:99').localeCompare(String(b.time || '99:99'));
      if (timeCompare) return timeCompare;
      return (priorityOrder[a.priority] ?? 1) - (priorityOrder[b.priority] ?? 1);
    });
  }

  function sortedEvents(events) {
    return [...events].sort((a, b) => `${a.date} ${a.start}`.localeCompare(`${b.date} ${b.start}`));
  }

  function rowActions(type, id, title) {
    const nouns = { task: 'задачу', event: 'событие', goal: 'цель' };
    const noun = nouns[type] || 'запись';
    return `<div class="row-actions">
      <button class="row-action" type="button" data-action="edit-${type}" data-id="${escapeHTML(id)}" aria-label="Редактировать ${noun}: ${escapeHTML(title)}" title="Редактировать"><svg><use href="#icon-pencil"></use></svg></button>
      <button class="row-action danger" type="button" data-action="delete-${type}" data-id="${escapeHTML(id)}" aria-label="Удалить ${noun}: ${escapeHTML(title)}" title="Удалить"><svg><use href="#icon-trash"></use></svg></button>
    </div>`;
  }

  function taskTemplate(task, detailed = false) {
    const overdue = !task.done && task.date < todayKey();
    const showDate = detailed || task.date !== todayKey();
    const category = CATEGORY_LABELS[task.category] || 'Личное';
    const priority = PRIORITY_LABELS[task.priority] || 'Средний';
    return `<div class="task-row ${task.done ? 'done' : ''} ${overdue ? 'overdue' : ''}">
      <button class="task-check" type="button" data-action="toggle-task" data-id="${escapeHTML(task.id)}" aria-pressed="${task.done ? 'true' : 'false'}" aria-label="${task.done ? 'Вернуть задачу в работу' : 'Отметить задачу выполненной'}: ${escapeHTML(task.title)}"><svg><use href="#icon-check"></use></svg></button>
      <div class="task-content"><span class="task-title">${escapeHTML(task.title)}</span><div class="task-meta">
        ${showDate ? `<span class="task-date-label"><svg><use href="#icon-calendar"></use></svg>${overdue ? 'Просрочено · ' : ''}${escapeHTML(formatShortDate(task.date))}</span>` : ''}
        ${task.time ? `<span><svg><use href="#icon-clock"></use></svg>${escapeHTML(task.time)}</span>` : ''}
        <span class="priority-label ${escapeHTML(task.priority)}">${escapeHTML(priority)}</span>
        <span class="category-label ${escapeHTML(task.category)}">${escapeHTML(category)}</span>
      </div></div>
      ${rowActions('task', task.id, task.title)}
    </div>`;
  }

  function eventTemplate(event) {
    return `<div class="event-row"><time class="event-time">${escapeHTML(event.start)}</time><span class="event-marker ${escapeHTML(event.category)}"></span><div class="event-content"><strong>${escapeHTML(event.title)}</strong><small><svg><use href="#icon-clock"></use></svg>${escapeHTML(event.start)}–${escapeHTML(event.end)}${event.location ? ` · ${escapeHTML(event.location)}` : ''}</small><span class="event-category ${escapeHTML(event.category)}">${escapeHTML(CATEGORY_LABELS[event.category] || 'Личное')}</span>${rowActions('event', event.id, event.title)}</div></div>`;
  }

  function agendaEventTemplate(event) {
    return `<div class="agenda-item"><time>${escapeHTML(event.start)}</time><div><strong>${escapeHTML(event.title)}</strong><small>${escapeHTML(event.start)}–${escapeHTML(event.end)}${event.location ? ` · ${escapeHTML(event.location)}` : ''}</small>${rowActions('event', event.id, event.title)}</div></div>`;
  }

  function agendaTaskTemplate(task) {
    return `<div class="agenda-item task-agenda"><time>${escapeHTML(task.time || 'День')}</time><div><strong>${task.done ? '✓ ' : ''}${escapeHTML(task.title)}</strong><small>Задача · ${escapeHTML(PRIORITY_LABELS[task.priority] || 'Средний')} приоритет</small>${rowActions('task', task.id, task.title)}</div></div>`;
  }

  function habitStreak(habit) {
    const dates = Array.isArray(habit.completedDates) ? habit.completedDates : [];
    const today = todayKey();
    let offset = dates.includes(today) ? 0 : -1;
    let streak = 0;
    while (dates.includes(shiftDate(today, offset))) {
      streak += 1;
      offset -= 1;
    }
    return streak;
  }

  function isHabitDoneToday(habit) {
    return Array.isArray(habit.completedDates) && habit.completedDates.includes(todayKey());
  }

  function dayProgress() {
    const today = todayKey();
    const tasks = state.tasks.filter(task => task.date === today);
    const completedTasks = tasks.filter(task => task.done).length;
    const completedHabits = state.habits.filter(isHabitDoneToday).length;
    const total = tasks.length + state.habits.length;
    return total ? Math.round(((completedTasks + completedHabits) / total) * 100) : 0;
  }

  function nextEvent(events = state.events) {
    const today = todayKey();
    const time = currentTime();
    return sortedEvents(events.filter(event => event.date > today || (event.date === today && event.end >= time)))[0] || null;
  }

  const DESIGNS = ['ritm', 'sand', 'lavender', 'graphite'];
  const DESIGN_LABELS = { ritm: 'Природа', sand: 'Тёплый песок', lavender: 'Лаванда', graphite: 'Графит' };
  const THEME_COLORS = { ritm: '#183d35', sand: '#5b3d2a', lavender: '#453d6b', graphite: '#101b17' };

  function currentDesign() {
    const design = state.ui.design;
    if (DESIGNS.includes(design)) return design;
    return state.ui.theme === 'dark' ? 'graphite' : 'ritm';
  }

  function applyTheme() {
    const design = currentDesign();
    const theme = design === 'graphite' ? 'dark' : 'light';
    state.ui.design = design;
    state.ui.theme = theme;
    if (design !== 'graphite') state.ui.lastLight = design;
    document.documentElement.dataset.theme = theme;
    document.documentElement.dataset.design = design;
    document.documentElement.style.colorScheme = theme;
    document.querySelector('meta[name="theme-color"]').setAttribute('content', THEME_COLORS[design] || THEME_COLORS.ritm);

    const dark = theme === 'dark';
    $$('[data-theme-icon]').forEach(icon => {
      icon.setAttribute('href', dark ? '#icon-sun' : '#icon-moon');
    });
    $$('.theme-toggle').forEach(button => {
      const label = dark ? 'Включить светлое оформление' : 'Включить тёмное оформление';
      button.setAttribute('aria-label', label);
      button.setAttribute('title', label);
      button.setAttribute('aria-pressed', String(dark));
    });
    $$('.design-choice').forEach(button => {
      const active = button.dataset.design === design;
      button.classList.toggle('active', active);
      button.setAttribute('aria-pressed', String(active));
    });
  }

  function setDesign(design, notify = true) {
    if (!DESIGNS.includes(design)) return;
    state.ui.design = design;
    applyTheme();
    saveState();
    if (notify) showToast(`Оформление «${DESIGN_LABELS[design]}» включено.`);
  }

  function toggleTheme() {
    setDesign(currentDesign() === 'graphite' ? (state.ui.lastLight || 'ritm') : 'graphite');
  }

  function renderProfile() {
    const name = cleanText(state.profile.name, 40);
    const initial = name ? name.charAt(0).toUpperCase() : 'Р';
    $('#sidebar-name').textContent = name || 'Ваш профиль';
    $('#sidebar-avatar').textContent = initial;
    const openTasks = state.tasks.filter(task => !task.done).length;
    $('#side-tasks-count').textContent = openTasks ? String(openTasks) : '';
  }

  function renderToday() {
    const today = todayKey();
    const hour = new Date().getHours();
    let greeting = 'Добрый вечер';
    if (hour >= 5 && hour < 12) greeting = 'Доброе утро';
    else if (hour >= 12 && hour < 18) greeting = 'Добрый день';
    else if (hour < 5) greeting = 'Доброй ночи';
    const name = cleanText(state.profile.name, 40);
    $('#today-greeting').textContent = `${greeting}${name ? `, ${name}` : ''}!`;

    const todaysTasks = sortedTasks(state.tasks.filter(task => task.date === today));
    const openTasks = todaysTasks.filter(task => !task.done);
    const events = sortedEvents(state.events.filter(event => event.date === today));
    const focusTask = openTasks.find(task => task.priority === 'high') || openTasks[0];
    $('#today-focus-text').textContent = focusTask
      ? `Главный шаг: ${focusTask.title}. Начните с него, а остальное распределите вокруг встреч.`
      : 'Список обязательных дел на сегодня чист. Можно уделить время целям и спокойно спланировать следующий шаг.';

    const progress = dayProgress();
    $('#day-progress-value').textContent = `${progress}%`;
    $('.progress-ring').style.setProperty('--progress', `${progress * 3.6}deg`);
    $('#day-progress').setAttribute('aria-label', `Прогресс дня: ${progress} процентов`);

    const completedHabits = state.habits.filter(isHabitDoneToday).length;
    $('#today-metrics').innerHTML = [
      metricCard('tasks', String(openTasks.length), plural(openTasks.length, ['задача на сегодня', 'задачи на сегодня', 'задач на сегодня'])),
      metricCard('calendar', String(events.length), plural(events.length, ['событие', 'события', 'событий']), 'blue'),
      metricCard('target', `${completedHabits}/${state.habits.length}`, 'привычек выполнено', 'orange'),
      metricCard('sparkles', `${progress}%`, 'прогресс дня')
    ].join('');

    $('#today-events').innerHTML = events.length
      ? events.map(eventTemplate).join('')
      : emptyState('calendar', 'Сегодня без событий', 'Добавьте встречу через кнопку «Добавить» сверху.');
    $('#today-tasks').innerHTML = todaysTasks.length
      ? todaysTasks.map(task => taskTemplate(task)).join('')
      : emptyState('tasks', 'Задач на сегодня нет', 'Добавьте одно важное дело или наслаждайтесь свободным временем.');
    $('#today-briefing').textContent = buildBriefingText();

    $('#today-habits').innerHTML = state.habits.length
      ? state.habits.map(habit => `<div class="habit-mini"><span class="habit-emoji">${escapeHTML(habit.emoji || '✓')}</span><span>${escapeHTML(habit.title)}</span><button class="habit-toggle ${isHabitDoneToday(habit) ? 'completed' : ''}" type="button" data-action="toggle-habit" data-id="${escapeHTML(habit.id)}" aria-pressed="${isHabitDoneToday(habit)}" aria-label="Отметить привычку: ${escapeHTML(habit.title)}"><svg><use href="#icon-check"></use></svg></button></div>`).join('')
      : emptyState('target', 'Привычек пока нет', 'Они появятся здесь после следующего этапа настройки.');
  }

  function buildBriefingText() {
    const today = todayKey();
    const openTasks = sortedTasks(state.tasks.filter(task => task.date === today && !task.done));
    const events = sortedEvents(state.events.filter(event => event.date === today));
    const next = nextEvent();
    const parts = [];
    if (openTasks.length) {
      parts.push(`Перед вами ${openTasks.length} ${plural(openTasks.length, ['незавершённая задача', 'незавершённые задачи', 'незавершённых задач'])}. Первым делом: «${openTasks[0].title}».`);
    } else {
      parts.push('Все сегодняшние задачи выполнены. Это хороший момент для спокойного завершения дня.');
    }
    if (next) parts.push(`${next.date === today ? 'Ближайшее событие' : 'Следующее событие'}: «${next.title}», ${formatShortDate(next.date).toLowerCase()} в ${next.start}.`);
    else if (!events.length) parts.push('В календаре пока свободно — можно выделить время на важную цель.');
    return parts.join(' ');
  }

  function renderCalendar() {
    const year = calendarCursor.getFullYear();
    const month = calendarCursor.getMonth();
    $('#calendar-month-title').textContent = capitalize(formatDate(toDateKey(calendarCursor), { month: 'long', year: 'numeric' }));
    const first = new Date(year, month, 1, 12);
    const mondayOffset = (first.getDay() + 6) % 7;
    const start = new Date(year, month, 1 - mondayOffset, 12);
    const cells = [];

    for (let index = 0; index < 42; index += 1) {
      const date = new Date(start);
      date.setDate(start.getDate() + index);
      const key = toDateKey(date);
      const events = state.events.filter(event => event.date === key);
      const classes = [
        'calendar-day',
        date.getMonth() !== month ? 'other-month' : '',
        key === todayKey() ? 'today' : '',
        key === selectedDate ? 'selected' : ''
      ].filter(Boolean).join(' ');
      const dots = events.slice(0, 4).map(event => `<i class="day-event-dot ${escapeHTML(event.category)}"></i>`).join('');
      cells.push(`<button class="${classes}" type="button" data-action="select-date" data-date="${key}" aria-pressed="${key === selectedDate}" aria-label="${escapeHTML(formatDate(key, { day: 'numeric', month: 'long', year: 'numeric' }))}${events.length ? `, событий: ${events.length}` : ''}"><span class="day-number">${date.getDate()}</span><span class="day-events">${dots}${events.length > 4 ? `<small class="more-events">+${events.length - 4}</small>` : ''}</span></button>`);
    }
    $('#calendar-grid').innerHTML = cells.join('');

    const dateLabel = selectedDate === todayKey() ? `Сегодня, ${formatDate(selectedDate)}` : formatDate(selectedDate, { weekday: 'short', day: 'numeric', month: 'long' });
    $('#selected-date-title').textContent = capitalize(dateLabel);
    const events = sortedEvents(state.events.filter(event => event.date === selectedDate));
    const tasks = sortedTasks(state.tasks.filter(task => task.date === selectedDate));
    const agenda = [
      ...events.map(item => ({ type: 'event', time: item.start, item })),
      ...tasks.map(item => ({ type: 'task', time: item.time || '23:59', item }))
    ].sort((a, b) => a.time.localeCompare(b.time));
    $('#selected-date-agenda').innerHTML = agenda.length
      ? agenda.map(entry => entry.type === 'event' ? agendaEventTemplate(entry.item) : agendaTaskTemplate(entry.item)).join('')
      : emptyState('calendar', 'На этот день планов нет', 'Нажмите «плюс», чтобы добавить событие.');
  }

  function renderTasks() {
    const filter = $('#task-filter').value;
    const category = $('#task-category-filter').value;
    const today = todayKey();
    let tasks = sortedTasks(state.tasks);
    if (filter === 'today') tasks = tasks.filter(task => task.date === today && !task.done);
    if (filter === 'upcoming') tasks = tasks.filter(task => task.date >= today && !task.done);
    if (filter === 'completed') tasks = tasks.filter(task => task.done);
    if (category !== 'all') tasks = tasks.filter(task => task.category === category);

    const open = state.tasks.filter(task => !task.done);
    const overdue = open.filter(task => task.date < today).length;
    const dueToday = open.filter(task => task.date === today).length;
    const completed = state.tasks.filter(task => task.done).length;
    $('#task-metrics').innerHTML = [
      metricCard('tasks', String(open.length), plural(open.length, ['активная задача', 'активные задачи', 'активных задач'])),
      metricCard('clock', String(dueToday), plural(dueToday, ['на сегодня', 'на сегодня', 'на сегодня']), 'blue'),
      metricCard('bell', String(overdue), plural(overdue, ['просрочена', 'просрочено', 'просрочено']), 'orange'),
      metricCard('check', String(completed), plural(completed, ['выполнена', 'выполнено', 'выполнено']))
    ].join('');
    $('#all-tasks').innerHTML = tasks.length
      ? tasks.map(task => taskTemplate(task, true)).join('')
      : emptyState('tasks', 'Здесь пока пусто', 'Измените фильтр или добавьте новую задачу.');
  }

  function goalProgress(goal) {
    const target = Number(goal.target) || 1;
    return Math.max(0, Math.min(100, Math.round((Number(goal.current || 0) / target) * 100)));
  }

  function renderGoals() {
    const active = state.goals.filter(goal => goalProgress(goal) < 100);
    const average = state.goals.length
      ? Math.round(state.goals.reduce((sum, goal) => sum + goalProgress(goal), 0) / state.goals.length)
      : 0;
    const habitsDone = state.habits.filter(isHabitDoneToday).length;
    const bestStreak = state.habits.reduce((best, habit) => Math.max(best, habitStreak(habit)), 0);
    $('#goal-metrics').innerHTML = [
      metricCard('target', String(active.length), plural(active.length, ['активная цель', 'активные цели', 'активных целей'])),
      metricCard('sparkles', `${average}%`, 'средний прогресс', 'blue'),
      metricCard('check', `${habitsDone}/${state.habits.length}`, 'привычек сегодня', 'orange'),
      metricCard('calendar', String(bestStreak), plural(bestStreak, ['день лучшей серии', 'дня лучшей серии', 'дней лучшей серии']))
    ].join('');

    $('#goals-grid').innerHTML = state.goals.length ? state.goals.map(goal => {
      const progress = goalProgress(goal);
      const complete = progress >= 100;
      const category = GOAL_CATEGORY_LABELS[goal.category] || 'Личный рост';
      return `<article class="goal-card ${escapeHTML(goal.category)}"><div class="goal-top"><span class="goal-icon"><svg><use href="#icon-target"></use></svg></span><span class="goal-category">${escapeHTML(category)}</span>${rowActions('goal', goal.id, goal.title)}</div><h3>${escapeHTML(goal.title)}</h3><div class="goal-values"><strong>${escapeHTML(goal.current || 0)} <small>/ ${escapeHTML(goal.target)} ${escapeHTML(goal.unit)}</small></strong><span>${progress}%</span></div><div class="progress-track" aria-label="Прогресс цели ${progress}%"><div class="progress-fill" style="width:${progress}%"></div></div><p class="goal-deadline">${goal.deadline ? `Срок: ${escapeHTML(formatShortDate(goal.deadline))}` : 'Срок не ограничен'}</p>${complete ? '<div class="goal-complete"><svg><use href="#icon-check"></use></svg>Цель достигнута!</div>' : `<button class="button secondary small" type="button" data-action="goal-progress" data-id="${escapeHTML(goal.id)}"><svg><use href="#icon-plus"></use></svg>Добавить шаг</button>`}</article>`;
    }).join('') : emptyState('target', 'Добавьте первую цель', 'Сформулируйте измеримый результат, чтобы видеть движение вперёд.');

    $('#all-habits').innerHTML = state.habits.length ? state.habits.map(habit => {
      const done = isHabitDoneToday(habit);
      const streak = habitStreak(habit);
      return `<div class="habit-row ${done ? 'completed' : ''}"><span class="habit-emoji">${escapeHTML(habit.emoji || '✓')}</span><div class="habit-info"><strong>${escapeHTML(habit.title)}</strong><small>${streak ? `Серия: ${streak} ${plural(streak, ['день', 'дня', 'дней'])}` : 'Начните новую серию сегодня'}</small></div><button class="row-action danger" type="button" data-action="delete-habit" data-id="${escapeHTML(habit.id)}" aria-label="Удалить привычку: ${escapeHTML(habit.title)}" title="Удалить"><svg><use href="#icon-trash"></use></svg></button><button class="habit-toggle ${done ? 'completed' : ''}" type="button" data-action="toggle-habit" data-id="${escapeHTML(habit.id)}" aria-pressed="${done}" aria-label="${done ? 'Снять отметку' : 'Отметить выполненной'}: ${escapeHTML(habit.title)}"><svg><use href="#icon-check"></use></svg></button></div>`;
    }).join('') : emptyState('check', 'Привычек пока нет', 'Нажмите «Добавить» в заголовке, чтобы создать свою привычку.');
  }

  function renderBusiness() {
    const tasks = sortedTasks(state.tasks.filter(task => task.category === 'business' && !task.done));
    const today = todayKey();
    const time = currentTime();
    const events = sortedEvents(state.events.filter(event => event.category === 'business' && (event.date > today || (event.date === today && event.end >= time))));
    $('#business-summary').textContent = tasks.length
      ? `В работе ${tasks.length} ${plural(tasks.length, ['задача', 'задачи', 'задач'])}. Сфокусируйтесь на «${tasks[0].title}» — это поможет продвинуть день без переключений.`
      : 'Активных рабочих задач нет. Можно спокойно подготовиться к встречам или определить следующий приоритет.';
    $('#business-tasks').innerHTML = tasks.length
      ? tasks.slice(0, 6).map(task => taskTemplate(task, true)).join('')
      : emptyState('briefcase', 'Рабочих задач нет', 'Добавьте первую задачу кнопкой «плюс».');
    $('#business-events').innerHTML = events.length
      ? events.slice(0, 5).map(event => `<div><small class="upcoming-date">${escapeHTML(formatShortDate(event.date))}</small>${agendaEventTemplate(event)}</div>`).join('')
      : emptyState('calendar', 'Предстоящих встреч нет', 'Добавьте рабочую встречу кнопкой «плюс».');
  }

  function renderChat() {
    const container = $('#chat-messages');
    const initial = cleanText(state.profile.name, 40).charAt(0).toUpperCase() || 'Я';
    const messages = state.chat.map(message => {
      const role = message.role === 'user' ? 'user' : 'assistant';
      const avatar = role === 'user' ? escapeHTML(initial) : '<svg><use href="#icon-logo"></use></svg>';
      return `<div class="message ${role}"><span class="message-avatar">${avatar}</span><div class="message-bubble">${escapeHTML(message.text).replace(/\n/g, '<br>')}</div></div>`;
    }).join('');
    const typing = assistantTyping ? '<div class="message assistant"><span class="message-avatar"><svg><use href="#icon-logo"></use></svg></span><div class="message-bubble"><span class="typing-dots" aria-label="Ассистент печатает"><i></i><i></i><i></i></span></div></div>' : '';
    const pending = pendingAssistantAction ? assistantActionTemplate(pendingAssistantAction) : '';
    container.innerHTML = messages + typing + pending;
    requestAnimationFrame(() => { container.scrollTop = container.scrollHeight; });
    $('#chat-send').disabled = assistantTyping;
    $('#chat-input').disabled = assistantTyping;
  }

  function buildDayPlan() {
    const today = todayKey();
    const events = sortedEvents(state.events.filter(event => event.date === today));
    const tasks = sortedTasks(state.tasks.filter(task => task.date === today && !task.done));
    const lines = ['Вот спокойный план на сегодня:'];
    if (events.length) {
      lines.push('', 'Незыблемые точки в расписании:');
      events.forEach(event => lines.push(`• ${event.start} — ${event.title}`));
    }
    if (tasks.length) {
      lines.push('', 'Порядок задач:');
      tasks.slice(0, 5).forEach((task, index) => lines.push(`${index + 1}. ${task.title}${task.time ? ` — к ${task.time}` : ''}`));
    }
    if (!events.length && !tasks.length) lines.push('', 'На сегодня ничего не запланировано. Предлагаю выбрать одну цель и сделать к ней небольшой шаг.');
    const undoneHabits = state.habits.filter(habit => !isHabitDoneToday(habit));
    if (undoneHabits.length) lines.push('', `Для личного роста оставьте место привычке: «${undoneHabits[0].title}».`);
    lines.push('', 'Совет: не заполняйте всё свободное время. Оставьте 10–15 минут запаса между делами.');
    return lines.join('\n');
  }

  function buildImportantToday() {
    const today = todayKey();
    const tasks = sortedTasks(state.tasks.filter(task => task.date === today && !task.done));
    const events = sortedEvents(state.events.filter(event => event.date === today));
    if (!tasks.length && !events.length) return 'Сегодня список пуст. Это хороший день для одного шага к долгосрочной цели. Могу показать ваши цели и привычки.';
    const lines = ['Главное на сегодня:'];
    if (tasks[0]) lines.push(`• Первый приоритет: ${tasks[0].title}.`);
    if (events[0]) lines.push(`• Ближайшая точка в календаре: ${events[0].title} в ${events[0].start}.`);
    if (tasks.length > 1) lines.push(`• После этого остаётся ${tasks.length - 1} ${plural(tasks.length - 1, ['задача', 'задачи', 'задач'])}.`);
    lines.push('', 'Если сил мало, выполните только первый пункт — это уже движение вперёд.');
    return lines.join('\n');
  }

  function buildGoalsReply() {
    if (!state.goals.length) return 'Целей пока нет. Добавьте первую в разделе «Цели и привычки»: выберите измеримый результат и небольшой шаг.';
    const lines = ['Ваш прогресс сейчас:'];
    state.goals.forEach(goal => lines.push(`• ${goal.title}: ${goal.current || 0} из ${goal.target} ${goal.unit} (${goalProgress(goal)}%).`));
    const nextGoal = [...state.goals].sort((a, b) => goalProgress(b) - goalProgress(a))[0];
    const undone = state.habits.filter(habit => !isHabitDoneToday(habit));
    lines.push('', `Ближе всего к завершению цель «${nextGoal.title}». Небольшой регулярный шаг поможет сохранить темп.`);
    if (undone.length) lines.push(`На сегодня ещё не отмечена привычка «${undone[0].title}».`);
    return lines.join('\n');
  }

  function buildMeetingReply() {
    const event = nextEvent(state.events.filter(item => item.category === 'business'));
    const lines = [];
    if (event) lines.push(`Ближайшая рабочая встреча: «${event.title}», ${formatShortDate(event.date).toLowerCase()} в ${event.start}.`, '');
    lines.push('Основа подготовки:', '1. Запишите желаемый результат встречи одной фразой.', '2. Выберите не больше трёх вопросов для обсуждения.', '3. Проверьте прошлые договорённости и цифры.', '4. В конце зафиксируйте: кто, что и до какой даты делает.');
    return lines.join('\n');
  }

  function buildLetterReply() {
    return ['Вот нейтральная основа письма после встречи:', '', 'Здравствуйте, [Имя]!', '', 'Спасибо за встречу и содержательное обсуждение. Кратко фиксирую наши договорённости:', '', '• [Первый пункт и ответственный];', '• [Второй пункт и срок];', '• [Следующий шаг].', '', 'Если я что-то упустил, пожалуйста, дополните. Со своей стороны я [действие] до [срок].', '', 'С уважением,', '[Ваше имя]', '', 'Перед отправкой замените подписи в скобках и проверьте договорённости.'].join('\n');
  }

  function buildBusinessReply() {
    const tasks = sortedTasks(state.tasks.filter(task => task.category === 'business' && !task.done));
    if (!tasks.length) return 'Активных рабочих задач нет. Предлагаю определить один результат, который к концу недели даст бизнесу больше всего пользы, и разбить его на три небольших действия.';
    return [`Предлагаю такой порядок рабочих приоритетов:`, '', ...tasks.slice(0, 3).map((task, index) => `${index + 1}. ${task.title}`), '', 'Сначала закройте первый пункт, затем переключайтесь на следующий. Остальные дела не должны конкурировать за внимание одновременно.'].join('\n');
  }

  function buildWeekReply() {
    const today = todayKey();
    const end = shiftDate(today, 7);
    const tasks = sortedTasks(state.tasks.filter(task => !task.done && task.date >= today && task.date <= end));
    const events = sortedEvents(state.events.filter(event => event.date >= today && event.date <= end));
    const lines = [`На ближайшие семь дней: ${tasks.length} ${plural(tasks.length, ['задача', 'задачи', 'задач'])} и ${events.length} ${plural(events.length, ['событие', 'события', 'событий'])}.`];
    if (events.length) {
      lines.push('', 'События:');
      events.slice(0, 5).forEach(event => lines.push(`• ${formatShortDate(event.date)}, ${event.start} — ${event.title}`));
    }
    if (tasks.length) {
      lines.push('', 'Первые задачи:');
      tasks.slice(0, 5).forEach(task => lines.push(`• ${formatShortDate(task.date)} — ${task.title}`));
    }
    if (!tasks.length && !events.length) lines.push('', 'Пока всё свободно. Начните с одного рабочего результата и одного шага для личного роста.');
    return lines.join('\n');
  }

  function buildDemoReply(text) {
    const query = text.toLowerCase();
    if (/письм|клиент.*напис|напис.*клиент/.test(query)) return buildLetterReply();
    if (/встреч|переговор/.test(query)) return buildMeetingReply();
    if (/цел|привыч|прогресс|личн.*рост/.test(query)) return buildGoalsReply();
    if (/недел/.test(query)) return buildWeekReply();
    if (/бизнес|рабоч.*приоритет|рабочий план/.test(query)) return buildBusinessReply();
    if (/важн|приоритет/.test(query)) return buildImportantToday();
    if (/план|день|сегодня|расписан/.test(query)) return buildDayPlan();
    return 'В демо-режиме я умею собирать план дня и недели, показывать важные задачи, прогресс целей, помогать подготовиться к встрече и давать основу письма клиенту.\n\nПопробуйте: «Составь мой план на сегодня» или «Как мои цели и привычки?».';
  }

  function padTime(hours, minutes) {
    const value = Number(hours);
    const rest = minutes === undefined || minutes === '' ? 0 : Number(minutes);
    if (!Number.isFinite(value) || !Number.isFinite(rest) || value < 0 || value > 23 || rest < 0 || rest > 59) return '';
    return `${String(value).padStart(2, '0')}:${String(rest).padStart(2, '0')}`;
  }

  function addMinutesToTime(time, minutes) {
    const parts = String(time).split(':').map(Number);
    if (parts.length !== 2 || parts.some(Number.isNaN)) return '';
    const total = parts[0] * 60 + parts[1] + Number(minutes);
    if (total >= 24 * 60) return '23:59';
    return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
  }

  function parseAssistantCommand(text) {
    let rest = String(text || '').trim().replace(/[.!?]+$/, '');
    if (!rest) return null;

    const introMatch = rest.match(/^(?:пожалуйста[,\s]+)?(?:добавь|добавить|создай|создать|запиши|записать|поставь|поставить|напомни|напомнить|запланируй|запланировать|назначь|назначить)\s+(?:мне\s+)?(.+)$/i);
    const directMatch = rest.match(/^(?:новая\s+)?(?:задача|встреча|событие)[:\s,-]+(.+)$/i);
    if (introMatch) rest = introMatch[1];
    else if (directMatch) rest = directMatch[1];
    else return null;

    let category = '';
    const categoryMatch = rest.match(/(?:^|\s)(рабоч(?:ую|ая|ее|ий)|личн(?:ую|ая|ое|ый))\s+(?:задач[уаи]?|дело)?/i);
    if (categoryMatch) {
      category = categoryMatch[1].toLowerCase().startsWith('рабоч') ? 'business' : 'personal';
      rest = rest.replace(categoryMatch[0], ' ');
    }

    let kind = 'task';
    let titlePrefix = '';
    const eventMatch = rest.match(/^(встреч[уа]?|событие|звонок|созвон|мероприятие)(?:\s+|$)(.*)$/i);
    if (eventMatch) {
      kind = 'event';
      const noun = eventMatch[1].toLowerCase();
      if (noun.startsWith('встреч')) titlePrefix = 'Встреча';
      else if (noun.startsWith('звон') || noun.startsWith('созвон')) titlePrefix = 'Звонок';
      rest = eventMatch[2] || '';
    } else {
      rest = rest.replace(/(?:^|\s)задач[уаи]?\s+/i, ' ');
    }

    let date = todayKey();
    if (/послезавтра/i.test(rest)) {
      date = shiftDate(todayKey(), 2);
      rest = rest.replace(/послезавтра/ig, ' ');
    } else if (/завтра/i.test(rest)) {
      date = shiftDate(todayKey(), 1);
      rest = rest.replace(/завтра/ig, ' ');
    } else if (/сегодня/i.test(rest)) {
      date = todayKey();
      rest = rest.replace(/сегодня/ig, ' ');
    } else {
      const dateMatch = rest.match(/\b(\d{1,2})[./](\d{1,2})(?:[./](\d{2,4}))?\b/);
      if (dateMatch) {
        const day = Number(dateMatch[1]);
        const month = Number(dateMatch[2]);
        let year = dateMatch[3] ? Number(dateMatch[3]) : new Date().getFullYear();
        if (year < 100) year += 2000;
        const candidate = new Date(year, month - 1, day, 12);
        if (candidate.getDate() === day && candidate.getMonth() === month - 1) {
          const key = toDateKey(candidate);
          if (key >= todayKey()) {
            date = key;
            rest = rest.replace(dateMatch[0], ' ');
          }
        }
      }
    }

    let start = '';
    let end = '';
    const rangeMatch = rest.match(/(?:^|\s)с\s+(\d{1,2})(?::(\d{2}))?\s+до\s+(\d{1,2})(?::(\d{2}))?(?=\s|$)/i);
    if (rangeMatch) {
      start = padTime(rangeMatch[1], rangeMatch[2]);
      end = padTime(rangeMatch[3], rangeMatch[4]);
      rest = rest.replace(rangeMatch[0], ' ');
    } else {
      const colonMatch = rest.match(/\b(\d{1,2}):(\d{2})\b/);
      if (colonMatch) {
        start = padTime(colonMatch[1], colonMatch[2]);
        rest = rest.replace(colonMatch[0], ' ');
      } else {
        const hourMatch = rest.match(/(?:^|\s)в\s+(\d{1,2})(?:\s*(?:час(?:а|ов)?|утра|дня|вечера|ночи))?(?=\s|$)/i);
        if (hourMatch) {
          start = padTime(hourMatch[1], 0);
          rest = rest.replace(hourMatch[0], ' ');
        }
      }
    }
    if (kind === 'event') {
      if (!start) start = '10:00';
      if (!end) end = addMinutesToTime(start, 60);
    }

    let priority = 'medium';
    if (/(?:^|\s)(?:высокий|высокая|высокое)\s+приоритет(?=\s|$)/i.test(rest)) {
      priority = 'high';
      rest = rest.replace(/(?:^|\s)(?:высокий|высокая|высокое)\s+приоритет/ig, ' ');
    } else if (/(?:^|\s)(?:низкий|низкая|низкое)\s+приоритет(?=\s|$)/i.test(rest)) {
      priority = 'low';
      rest = rest.replace(/(?:^|\s)(?:низкий|низкая|низкое)\s+приоритет/ig, ' ');
    } else if (/(?:^|\s)срочно(?=\s|$)/i.test(rest)) {
      priority = 'high';
      rest = rest.replace(/(?:^|\s)срочно/ig, ' ');
    }

    if (!category) {
      category = /(?:клиент|отч[её]т|встреч|созвон|презентац|договор|команд|проект|бизнес|сделк|заказчик)/i.test(rest)
        ? 'business'
        : 'personal';
    }

    const cleaned = rest
      .replace(/\s+/g, ' ')
      .replace(/\s+([,.;:!?])/g, '$1')
      .replace(/\s+(?:в|на|к|до|со?|во?)\s*$/i, '')
      .replace(/^[\s,.;:—-]+|[\s,.;:—-]+$/g, '')
      .trim();
    let title = kind === 'event'
      ? (cleaned ? `${titlePrefix ? `${titlePrefix} ` : ''}${cleaned}` : (titlePrefix || 'Событие'))
      : cleaned;
    title = capitalize(title).slice(0, 120);
    if (!title || title.length < 2) return null;

    return { kind, title, date, time: start, start, end, category, priority };
  }

  function assistantActionTemplate(action) {
    const kind = action.kind;
    const meta = [`<span>${escapeHTML(formatShortDate(action.date))}</span>`];
    let kicker = 'ПРОВЕРЬТЕ ПЕРЕД СОЗДАНИЕМ';
    let note = 'Пока вы не подтвердите, запись не сохранится.';
    let button = 'Создать';
    let danger = false;

    if (kind === 'task' || kind === 'event') {
      const isEvent = kind === 'event';
      const timeLabel = isEvent ? `${action.start}–${action.end}` : action.time;
      if (timeLabel) meta.push(`<span>${escapeHTML(timeLabel)}</span>`);
      meta.push(`<span>${escapeHTML(CATEGORY_LABELS[action.category] || 'Личное')}</span>`);
      if (!isEvent) meta.push(`<span>${escapeHTML(PRIORITY_LABELS[action.priority] || 'Средний')} приоритет</span>`);
      button = isEvent ? 'Создать событие' : 'Создать задачу';
    } else if (kind === 'complete_task') {
      if (action.time) meta.push(`<span>${escapeHTML(action.time)}</span>`);
      kicker = 'ПРОВЕРЬТЕ ПЕРЕД ОТМЕТКОЙ';
      note = 'Задача станет выполненной только после подтверждения.';
      button = 'Отметить выполненной';
    } else if (kind === 'delete_task' || kind === 'delete_event') {
      if (kind === 'delete_event') meta.push(`<span>${escapeHTML(`${action.start}–${action.end}`)}</span>`);
      else if (action.time) meta.push(`<span>${escapeHTML(action.time)}</span>`);
      kicker = 'ПРОВЕРЬТЕ ПЕРЕД УДАЛЕНИЕМ';
      note = 'Запись удалится с этого устройства. Отменить это действие нельзя.';
      button = 'Удалить';
      danger = true;
    } else if (kind === 'move_event') {
      meta.push(`<span>${escapeHTML(`${action.start}–${action.end}`)}</span>`);
      meta.push(`<span>Было: ${escapeHTML(`${action.prevStart}–${action.prevEnd}`)}</span>`);
      kicker = 'ПРОВЕРЬТЕ ПЕРЕД ПЕРЕНОСОМ';
      note = 'Время изменится только после подтверждения.';
      button = 'Перенести';
    }

    return `<div class="assistant-action" role="group" aria-label="Предпросмотр действия">
      <span class="section-kicker">${kicker}</span>
      <h3>${escapeHTML(action.title)}</h3>
      <div class="assistant-action-meta">${meta.join('')}</div>
      <p class="assistant-action-note">${note}</p>
      <div class="assistant-action-buttons">
        <button class="button ${danger ? 'danger' : 'accent'}" type="button" data-action="confirm-assistant-action">${button}</button>
        <button class="button ghost" type="button" data-action="cancel-assistant-action">Отмена</button>
      </div>
    </div>`;
  }

  function confirmAssistantAction() {
    const action = pendingAssistantAction;
    if (!action) return;
    const isEvent = action.kind === 'event';
    let message = '';
    let toast = '';

    if (action.kind === 'delete_task' || action.kind === 'delete_event') {
      if (action.kind === 'delete_task') {
        state.tasks = state.tasks.filter(task => task.id !== action.id);
      } else {
        state.events = state.events.filter(event => event.id !== action.id);
      }
      message = `Готово — запись «${action.title}» удалена.`;
      toast = 'Запись удалена ассистентом.';
    } else if (action.kind === 'complete_task') {
      const task = state.tasks.find(item => item.id === action.id);
      if (task) task.done = true;
      message = `Готово — задача «${action.title}» отмечена выполненной.`;
      toast = 'Задача отмечена выполненной.';
    } else if (action.kind === 'move_event') {
      const event = state.events.find(item => item.id === action.id);
      if (event) {
        event.date = action.date;
        event.start = action.start;
        event.end = action.end;
      }
      message = `Готово — событие «${action.title}» перенесено на ${formatShortDate(action.date).toLowerCase()}, ${action.start}–${action.end}.`;
      toast = 'Время события изменено.';
    } else if (isEvent) {
      state.events.push({
        id: uid('event'),
        title: action.title,
        date: action.date,
        start: action.start,
        end: action.end,
        category: action.category,
        location: ''
      });
      message = `Готово — событие «${action.title}» добавлено на ${formatShortDate(action.date).toLowerCase()}, ${action.start}–${action.end}.`;
      toast = 'Событие создано ассистентом.';
    } else {
      state.tasks.push({
        id: uid('task'),
        title: action.title,
        date: action.date,
        time: action.time,
        category: action.category,
        priority: action.priority,
        done: false
      });
      message = `Готово — задача «${action.title}» создана на ${formatShortDate(action.date).toLowerCase()}${action.time ? ` в ${action.time}` : ''}.`;
      toast = 'Задача создана ассистентом.';
    }

    pendingAssistantAction = null;
    state.chat.push({ id: uid('message'), role: 'assistant', text: message });
    state.chat = state.chat.slice(-50);
    saveState();
    renderAll();
    showToast(toast);
  }

  function cancelAssistantAction() {
    if (!pendingAssistantAction) return;
    pendingAssistantAction = null;
    state.chat.push({
      id: uid('message'),
      role: 'assistant',
      text: 'Хорошо, ничего не создавал. Можете изменить формулировку — я покажу новую карточку.'
    });
    state.chat = state.chat.slice(-50);
    saveState();
    renderAll();
    showToast('Действие отменено.');
  }

  function aiSettings() {
    if (!state.ai || typeof state.ai !== 'object') state.ai = { enabled: false, model: AI_DEFAULT_MODEL };
    if (typeof state.ai.enabled !== 'boolean') state.ai.enabled = false;
    if (!state.ai.model || typeof state.ai.model !== 'string') state.ai.model = AI_DEFAULT_MODEL;
    return state.ai;
  }

  function normalizeTime(value, fallback = '') {
    const match = String(value || '').trim().match(/^(\d{1,2}):(\d{2})$/);
    if (!match) return fallback;
    return padTime(match[1], match[2]) || fallback;
  }

  function aiStatusText(mode = 'idle') {
    const ai = aiSettings();
    if (!ai.enabled && mode !== 'ok') {
      return 'AI выключен. Включите переключатель ниже, чтобы свободный текст обрабатывала модель на этом компьютере.';
    }
    if (mode === 'checking') return 'Проверяем связь с Ollama…';
    if (mode === 'ok') return `Ollama отвечает, модель «${ai.model}» выбрана.`;
    if (mode === 'empty') return 'Ollama работает, но моделей нет. Скачайте модель командой «ollama pull qwen2.5:3b».';
    if (mode === 'error') return 'Ollama не отвечает. Запустите её и нажмите «Проверить».';
    return 'Проверка ещё не выполнялась. Нажмите «Проверить».';
  }

  async function fetchWithTimeout(url, options = {}, timeoutMs = 6000) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      return await fetch(url, { ...options, signal: controller.signal });
    } finally {
      clearTimeout(timer);
    }
  }

  function fillAIModelOptions(models) {
    const list = $('#ai-model-options');
    if (!list) return;
    list.innerHTML = models.map(name => `<option value="${escapeHTML(name)}"></option>`).join('');
  }

  function aiBase() {
    const sync = syncSettings();
    return sync.enabled && syncBaseUrl() ? syncBaseUrl() : '';
  }

  async function checkAI(options = {}) {
    const statusEl = $('#ai-status');
    if (statusEl) statusEl.textContent = aiStatusText('checking');
    try {
      const url = aiBase() ? `${aiBase()}/api/ai/tags` : `${AI_ENDPOINT}/api/tags`;
      const response = await fetchWithTimeout(url, { headers: syncHeaders() }, options.timeoutMs || 8000);
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const data = await response.json();
      const models = (data.models || [])
        .map(item => item.name || item.model)
        .filter(Boolean)
        .sort();
      fillAIModelOptions(models);
      if (statusEl) statusEl.textContent = models.length ? aiStatusText('ok') : aiStatusText('empty');
      return { ok: true, models };
    } catch (error) {
      console.warn('Ollama недоступна:', error && error.message);
      if (statusEl) statusEl.textContent = aiStatusText('error');
      return { ok: false, models: [], error };
    }
  }

  function buildAIRequest(message) {
    const today = todayKey();
    const tomorrow = shiftDate(today, 1);
    const weekday = new Intl.DateTimeFormat('ru-RU', { weekday: 'long' }).format(new Date());
    aiLookup = { tasks: [], events: [] };
    const tasks = state.tasks
      .filter(task => !task.done && (task.date === today || task.date === tomorrow))
      .slice(0, 12)
      .map((task, index) => {
        aiLookup.tasks.push(task.id);
        return `[${index + 1}] ${task.date === today ? 'сегодня' : 'завтра'}, ${task.title}${task.time ? ` в ${task.time}` : ''}`;
      });
    const events = state.events
      .filter(event => event.date === today || event.date === tomorrow)
      .slice(0, 12)
      .map((event, index) => {
        aiLookup.events.push(event.id);
        return `[${index + 1}] ${event.date === today ? 'сегодня' : 'завтра'}, ${event.start}—${event.end} ${event.title}`;
      });
    const context = [
      `Сегодня ${today} (${weekday}), время сейчас ${new Date().toTimeString().slice(0, 5)}.`,
      tasks.length ? `Задачи (номер в скобках — это targetId):\n${tasks.join('\n')}` : 'Задач нет.',
      events.length ? `События (номер в скобках — это targetId):\n${events.join('\n')}` : 'Событий нет.'
    ].join('\n');

    const system = [
      'Ты — помощник «Ритм» в личном приложении. Отвечай по-русски, коротко и по делу, обращайся к пользователю на «вы».',
      'Всегда заполняй все поля JSON. Пустая строка — если значение неизвестно.',
      'Правила:',
      '1. Создавай запись (create_task, create_event) только если пользователь явно просит добавить, запланировать или напомнить.',
      '2. Отмечай выполненной (complete_task) или удаляй (delete_task, delete_event) только когда пользователь прямо об этом просит и запись есть в контексте.',
      '3. Для complete_task, delete_task и delete_event верни в targetId только номер записи из квадратных скобок контекста — например "2". Не копируй название целиком.',
      '4. Для move_event верни в targetId номер события из контекста, новую дату date и новые start и end.',
      '5. Если подходящей записи в контексте нет или просьба неоднозначна, верни action "none" и коротко уточни в reply.',
      '6. Если пользователь не просит изменить записи: action = "none", поля пустые, а в reply дай полезный ответ до 3 предложений. Если спрашивают про план, день или задачи — назови конкретные задачи и события из контекста.',
      '7. date всегда в формате ГГГГ-ММ-ДД; относительные даты («завтра», «в пятницу») считай от сегодняшней даты.',
      '8. title — короткое название без даты и времени, например «Встреча с клиентом» или «Купить продукты».',
      '9. Для встречи указывай start и end; если конец не назван, прибавь 60 минут. Время в формате ЧЧ:ММ.',
      '10. Для задачи время пиши в поле time (не в start), например «11:00». Если время не названо, оставь пустую строку.',
      '11. category = "business", если речь о работе, клиенте, команде, коллегах, партнёре, проекте, отчёте или деньгах; иначе "personal".',
      '12. priority = "high" только при явной срочности, иначе "medium" или "low".',
      '13. В reply — по-русски, без markdown. Не утверждай, что запись уже создана, изменена или удалена: это подтверждает пользователь.',
      'Пример: «Добавь встречу с клиентом завтра в 15:00» → action "create_event", title «Встреча с клиентом», start "15:00", end "16:00", category "business".',
      'Пример: «Отметь задачу позвонить клиенту выполненной» → action "complete_task", targetId "2".'
    ].join('\n');

    return [
      { role: 'system', content: system },
      { role: 'user', content: `${context}\n\nЗапрос пользователя: ${message}` }
    ];
  }

  function parseAIResult(raw) {
    const content = String(raw || '');
    const start = content.indexOf('{');
    const finish = content.lastIndexOf('}');
    if (start === -1 || finish <= start) return { action: null, reply: '' };
    let data = null;
    try {
      data = JSON.parse(content.slice(start, finish + 1));
    } catch (error) {
      console.warn('Модель вернула не JSON:', error && error.message);
      return { action: null, reply: '' };
    }
    const reply = cleanText(data.reply, 800);
    const type = String(data.action || 'none');
    const known = ['create_task', 'create_event', 'complete_task', 'delete_task', 'delete_event', 'move_event'];
    if (!known.includes(type)) return { action: null, reply };

    const resolveTarget = isTask => {
      const raw = cleanText(data.targetId, 80);
      const pool = isTask ? state.tasks : state.events;
      const lookup = isTask ? aiLookup.tasks : aiLookup.events;
      if (raw) {
        const byId = pool.find(item => item.id === raw);
        if (byId) return byId;
        const digits = raw.replace(/\D+/g, '');
        const index = digits ? Number(digits) : 0;
        if (index >= 1 && index <= lookup.length) {
          const byIndex = pool.find(item => item.id === lookup[index - 1]);
          if (byIndex) return byIndex;
        }
      }
      const wanted = cleanText(data.title, 120).toLowerCase().replace(/[«»"]/g, '');
      if (wanted.length >= 3) {
        return pool.find(item => item.title.toLowerCase().includes(wanted)) ||
          pool.find(item => wanted.includes(item.title.toLowerCase())) ||
          null;
      }
      return null;
    };

    const task = (type === 'complete_task' || type === 'delete_task') ? resolveTarget(true) : null;
    const event = (type === 'delete_event' || type === 'move_event') ? resolveTarget(false) : null;

    if ((type === 'complete_task' || type === 'delete_task') && !task) {
      return { action: null, reply: reply || 'Не нашёл такую задачу. Уточните название.' };
    }
    if ((type === 'delete_event' || type === 'move_event') && !event) {
      return { action: null, reply: reply || 'Не нашёл такое событие. Уточните название.' };
    }

    const rawDate = String(data.date || '');
    let date = /^\d{4}-\d{2}-\d{2}$/.test(rawDate) ? rawDate : todayKey();
    if (date < todayKey()) date = todayKey();

    const category = data.category === 'business' ? 'business' : 'personal';
    const priority = ['low', 'medium', 'high'].includes(data.priority) ? data.priority : 'medium';

    if (type === 'complete_task') {
      return {
        action: { kind: 'complete_task', id: task.id, title: task.title, date: task.date, time: task.time || '' },
        reply
      };
    }

    if (type === 'delete_task') {
      return {
        action: { kind: 'delete_task', id: task.id, title: task.title, date: task.date, time: task.time || '' },
        reply
      };
    }

    if (type === 'delete_event') {
      return {
        action: { kind: 'delete_event', id: event.id, title: event.title, date: event.date, start: event.start, end: event.end },
        reply
      };
    }

    if (type === 'move_event') {
      const start = normalizeTime(data.start, event.start);
      let end = normalizeTime(data.end, addMinutesToTime(start, 60));
      if (!end || end <= start) end = addMinutesToTime(start, 60);
      return {
        action: {
          kind: 'move_event',
          id: event.id,
          title: event.title,
          date,
          start,
          end,
          prevStart: event.start,
          prevEnd: event.end
        },
        reply
      };
    }

    const title = cleanText(data.title, 120);
    if (title.length < 2) return { action: null, reply };

    if (type === 'create_event') {
      const start = normalizeTime(data.start, normalizeTime(data.time, '10:00'));
      let end = normalizeTime(data.end, addMinutesToTime(start, 60));
      if (!end || end <= start) end = addMinutesToTime(start, 60);
      return { action: { kind: 'event', title, date, start, end, time: start, category, priority }, reply };
    }

    return {
      action: {
        kind: 'task',
        title,
        date,
        time: normalizeTime(data.time, normalizeTime(data.start, '')),
        start: '',
        end: '',
        category,
        priority
      },
      reply
    };
  }

  async function askLocalAI(message) {
    const model = aiSettings().model || AI_DEFAULT_MODEL;
    const url = aiBase() ? `${aiBase()}/api/ai/chat` : `${AI_ENDPOINT}/api/chat`;
    const response = await fetchWithTimeout(url, {
      method: 'POST',
      headers: syncHeaders(),
      body: JSON.stringify({
        model,
        stream: false,
        format: AI_SCHEMA,
        options: { temperature: 0.2, num_predict: 400 },
        messages: buildAIRequest(message)
      })
    }, 130000);
    if (!response.ok) {
      throw new Error(response.status === 404 ? 'модель не найдена' : `HTTP ${response.status}`);
    }
    const data = await response.json();
    return parseAIResult(data && data.message ? data.message.content : '');
  }

  function describeAIError(error) {
    if (error && error.name === 'AbortError') {
      return 'Локальная модель не ответила за две минуты. Возможно, она слишком большая для этого компьютера — попробуйте модель поменьше.';
    }
    if (error && /модель не найдена/.test(String(error.message))) {
      return 'Ollama не нашла выбранную модель. Откройте настройки и нажмите «Проверить», затем скачайте модель командой «ollama pull имя-модели».';
    }
    return 'Локальный AI не ответил. Проверьте, что Ollama запущена, а модель скачана. Пока я разбираю команды по правилам.';
  }

  async function sendAssistantMessage(text) {
    const message = cleanText(text, 1000);
    if (!message || assistantTyping) return;
    state.chat.push({ id: uid('message'), role: 'user', text: message });
    state.chat = state.chat.slice(-50);
    assistantTyping = true;
    $('#chat-input').value = '';
    resizeChatInput();
    saveState();
    renderChat();

    try {
      const useAI = aiSettings().enabled;
      let action = null;
      let aiReply = '';
      let aiError = null;

      if (useAI) {
        try {
          const result = await askLocalAI(message);
          action = result.action;
          aiReply = result.reply;
        } catch (error) {
          aiError = error;
          console.warn('Локальный AI недоступен:', error && error.message);
        }
      }

      if (!action) action = parseAssistantCommand(message);

      let reply = '';
      if (action) {
        pendingAssistantAction = action;
        reply = aiError
          ? 'Локальный AI не ответил, поэтому я разобрал команду по правилам. Проверьте карточку ниже: запись сохранится только после подтверждения.'
          : 'Я понял команду так. Проверьте карточку ниже: запись сохранится только после подтверждения.';
      } else if (aiReply) {
        reply = aiReply;
      } else if (aiError) {
        reply = describeAIError(aiError);
      } else if (!useAI) {
        reply = buildDemoReply(message);
      } else {
        reply = 'Не понял запрос. Сформулируйте иначе, например: «Добавь задачу позвонить клиенту завтра в 15:00».';
      }

      state.chat.push({ id: uid('message'), role: 'assistant', text: reply });
      state.chat = state.chat.slice(-50);
    } catch (error) {
      console.warn('Ошибка обработки сообщения:', error);
      state.chat.push({ id: uid('message'), role: 'assistant', text: 'Что-то пошло не так при обработке сообщения. Попробуйте ещё раз.' });
      state.chat = state.chat.slice(-50);
    } finally {
      assistantTyping = false;
      saveState();
      renderChat();
    }
  }

  function updateNotificationBadge() {
    const today = todayKey();
    const count = state.tasks.filter(task => !task.done && task.date <= today).length;
    const badge = $('#notification-count');
    badge.hidden = count === 0;
    badge.textContent = count > 9 ? '9+' : String(count);
    $('#mobile-notification-dot').hidden = count === 0;
  }

  function renderBriefingDialog() {
    const today = todayKey();
    const tasks = sortedTasks(state.tasks.filter(task => task.date === today && !task.done));
    const events = sortedEvents(state.events.filter(event => event.date === today));
    const habits = state.habits.filter(habit => !isHabitDoneToday(habit));
    $('#briefing-title').textContent = `Сводка · ${formatDate(today)}`;
    const taskList = tasks.length
      ? `<ul>${tasks.slice(0, 5).map(task => `<li>${escapeHTML(task.title)}${task.time ? ` — ${escapeHTML(task.time)}` : ''}</li>`).join('')}</ul>`
      : '<p>Все задачи на сегодня выполнены.</p>';
    const eventList = events.length
      ? `<ul>${events.map(event => `<li>${escapeHTML(event.start)} · ${escapeHTML(event.title)}</li>`).join('')}</ul>`
      : '<p>Событий в календаре нет.</p>';
    $('#notification-briefing').innerHTML = `<section class="briefing-block accent"><h3>Главная мысль</h3><p>${escapeHTML(buildBriefingText())}</p></section><section class="briefing-block"><h3>Задачи</h3>${taskList}</section><section class="briefing-block"><h3>Расписание</h3>${eventList}</section><section class="briefing-block"><h3>Личный рост</h3><p>${habits.length ? `Сегодня можно ещё отметить: ${escapeHTML(habits.map(habit => habit.title).join(', '))}.` : 'Все привычки на сегодня отмечены. Отличный результат!'}</p></section><p class="field-hint">Утренняя сводка настроена на ${escapeHTML(state.profile.morning)}, вечерний отчёт — на ${escapeHTML(state.profile.evening)}. Автоматическая отправка появится после подключения серверной части.</p>`;
  }

  function renderAll() {
    renderProfile();
    renderToday();
    renderCalendar();
    renderTasks();
    renderGoals();
    renderBusiness();
    renderChat();
    updateNotificationBadge();
    $('#demo-banner').hidden = Boolean(state.ui.bannerDismissed);
  }

  function setView(view) {
    const safeView = VALID_VIEWS.includes(view) ? view : 'today';
    VALID_VIEWS.forEach(name => { $(`#view-${name}`).hidden = name !== safeView; });
    $$('[data-nav]').forEach(button => button.classList.toggle('active', button.dataset.nav === safeView));
    const meta = VIEW_META[safeView];
    $('#page-eyebrow').textContent = meta.eyebrow;
    $('#page-title').textContent = meta.title;
    $('#page-subtitle').textContent = safeView === 'today'
      ? capitalize(formatDate(todayKey(), { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }))
      : meta.subtitle;
    document.title = `${meta.title} — Ритм`;
    window.scrollTo(0, 0);
    if (safeView === 'assistant') renderChat();
  }

  function navigate(view) {
    const safeView = VALID_VIEWS.includes(view) ? view : 'today';
    if (location.hash === `#${safeView}`) setView(safeView);
    else location.hash = safeView;
  }

  function closeDialogs() {
    $$('dialog[open]').forEach(dialog => dialog.close());
  }

  function openDialog(id) {
    closeDialogs();
    const dialog = $(`#${id}`);
    if (dialog && typeof dialog.showModal === 'function') dialog.showModal();
  }

  function openTaskDialog(category = 'business', date = todayKey()) {
    editingTaskId = null;
    $('#task-form').reset();
    $('#task-date').value = date;
    $('#task-category').value = category;
    $('#task-priority').value = 'medium';
    $('#task-dialog-kicker').textContent = 'НОВОЕ ДЕЛО';
    $('#task-dialog-title').textContent = 'Добавить задачу';
    $('#task-submit').textContent = 'Добавить задачу';
    openDialog('task-dialog');
    setTimeout(() => $('#task-title').focus(), 50);
  }

  function openTaskEditor(task) {
    editingTaskId = task.id;
    $('#task-form').reset();
    $('#task-title').value = task.title;
    $('#task-date').value = task.date;
    $('#task-time').value = task.time || '';
    $('#task-category').value = task.category;
    $('#task-priority').value = task.priority;
    $('#task-dialog-kicker').textContent = 'ИЗМЕНЕНИЕ ДЕЛА';
    $('#task-dialog-title').textContent = 'Редактировать задачу';
    $('#task-submit').textContent = 'Сохранить';
    openDialog('task-dialog');
    setTimeout(() => $('#task-title').focus(), 50);
  }

  function openEventDialog(category = 'business', date = selectedDate || todayKey()) {
    editingEventId = null;
    $('#event-form').reset();
    $('#event-date').value = date;
    $('#event-category').value = category;
    $('#event-start').value = '10:00';
    $('#event-end').value = '11:00';
    $('#event-form-error').hidden = true;
    $('#event-dialog-kicker').textContent = 'НОВОЕ СОБЫТИЕ';
    $('#event-dialog-title').textContent = 'Добавить в календарь';
    $('#event-submit').textContent = 'Добавить событие';
    openDialog('event-dialog');
    setTimeout(() => $('#event-title').focus(), 50);
  }

  function openEventEditor(event) {
    editingEventId = event.id;
    $('#event-form').reset();
    $('#event-title').value = event.title;
    $('#event-date').value = event.date;
    $('#event-location').value = event.location || '';
    $('#event-start').value = event.start;
    $('#event-end').value = event.end;
    $('#event-category').value = event.category;
    $('#event-form-error').hidden = true;
    $('#event-dialog-kicker').textContent = 'ИЗМЕНЕНИЕ СОБЫТИЯ';
    $('#event-dialog-title').textContent = 'Редактировать событие';
    $('#event-submit').textContent = 'Сохранить';
    openDialog('event-dialog');
    setTimeout(() => $('#event-title').focus(), 50);
  }

  function requestDelete(type, id) {
    const sources = { task: state.tasks, event: state.events, goal: state.goals, habit: state.habits };
    const titles = { task: 'Удалить задачу?', event: 'Удалить событие?', goal: 'Удалить цель?', habit: 'Удалить привычку?' };
    const item = (sources[type] || []).find(entry => entry.id === id);
    if (!item) return;
    pendingImport = null;
    pendingDelete = { type, id };
    $('#confirm-title').textContent = titles[type] || 'Удалить запись?';
    $('#confirm-text').textContent = `Запись «${item.title}» будет удалена с этого устройства. Отменить это действие нельзя.`;
    $('#confirm-ok').textContent = 'Удалить';
    openDialog('confirm-dialog');
  }

  function confirmDelete() {
    if (!pendingDelete) return;
    if (pendingDelete.type === 'task') {
      state.tasks = state.tasks.filter(task => task.id !== pendingDelete.id);
    } else if (pendingDelete.type === 'event') {
      state.events = state.events.filter(event => event.id !== pendingDelete.id);
    } else if (pendingDelete.type === 'goal') {
      state.goals = state.goals.filter(goal => goal.id !== pendingDelete.id);
    } else {
      state.habits = state.habits.filter(habit => habit.id !== pendingDelete.id);
    }
    pendingDelete = null;
    $('#confirm-dialog').close();
    saveState();
    renderAll();
    showToast('Запись удалена.');
  }

  function openGoalDialog() {
    editingGoalId = null;
    $('#goal-form').reset();
    $('#goal-dialog-kicker').textContent = 'НОВАЯ ЦЕЛЬ';
    $('#goal-dialog-title').textContent = 'Чего вы хотите достичь?';
    $('#goal-submit').textContent = 'Создать цель';
    openDialog('goal-dialog');
    setTimeout(() => $('#goal-title').focus(), 50);
  }

  function openGoalEditor(goal) {
    editingGoalId = goal.id;
    $('#goal-form').reset();
    $('#goal-title').value = goal.title;
    $('#goal-target').value = goal.target;
    $('#goal-unit').value = goal.unit;
    $('#goal-category').value = goal.category;
    $('#goal-deadline').value = goal.deadline || '';
    $('#goal-dialog-kicker').textContent = 'ИЗМЕНЕНИЕ ЦЕЛИ';
    $('#goal-dialog-title').textContent = 'Редактировать цель';
    $('#goal-submit').textContent = 'Сохранить';
    openDialog('goal-dialog');
    setTimeout(() => $('#goal-title').focus(), 50);
  }

  function openHabitDialog() {
    $('#habit-form').reset();
    openDialog('habit-dialog');
    setTimeout(() => $('#habit-title').focus(), 50);
  }

  function withTimeout(promise, milliseconds, message) {
    let timer;
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => {
        const error = new Error(message);
        error.name = 'TimeoutError';
        reject(error);
      }, milliseconds);
    });
    return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
  }

  function notificationStatusText() {
    if (!('Notification' in window)) return 'Этот браузер не поддерживает системные уведомления.';
    if (location.protocol === 'file:') return 'Для проверки откройте приложение через локальный сервер или HTTPS.';
    if (Notification.permission === 'granted') return 'Разрешение выдано. Напоминания работают, пока приложение открыто; для фоновой доставки нужна серверная часть.';
    if (Notification.permission === 'denied') return 'Уведомления заблокированы. Разрешите их в настройках сайта в браузере.';
    return 'Разрешение ещё не запрошено. Нажмите «Проверить».';
  }

  function updateInstallStatus() {
    const status = $('#install-status');
    if (!status) return;
    if (deferredInstallPrompt) status.textContent = 'Браузер готов предложить установку на это устройство.';
    else if (/iphone|ipad|ipod/i.test(navigator.userAgent)) status.textContent = 'На iPhone: Safari → «Поделиться» → «На экран «Домой»». Сначала опубликуйте приложение по HTTPS.';
    else status.textContent = 'Установка доступна после публикации по HTTPS в поддерживаемом браузере.';
  }

  function syncSettings() {
    if (!state.sync || typeof state.sync !== 'object') state.sync = { url: 'http://127.0.0.1:8081', enabled: false, token: '' };
    if (!state.sync.url || typeof state.sync.url !== 'string') state.sync.url = 'http://127.0.0.1:8081';
    if (typeof state.sync.enabled !== 'boolean') state.sync.enabled = false;
    if (typeof state.sync.token !== 'string') state.sync.token = '';
    const local = location.hostname === '127.0.0.1' || location.hostname === 'localhost';
    if (!local && (state.sync.url === 'http://127.0.0.1:8081' || !state.sync.url)) {
      // Телефон или чужой адрес: сервер тот же, откуда открыто приложение.
      state.sync.url = location.origin;
    }
    return state.sync;
  }

  function syncBaseUrl() {
    return String(syncSettings().url || '').trim().replace(/\/+$/, '');
  }

  function syncStatusText(mode = 'idle') {
    if (mode === 'checking') return 'Проверяем сервер…';
    if (mode === 'off') return 'Сервер не отвечает. Запустите server/ritm_server.py на компьютере и проверьте адрес.';
    if (mode === 'ok') return 'Сервер отвечает. Можно синхронизировать.';
    if (mode === 'sending') return 'Отправляем данные…';
    if (mode === 'saved') return 'Данные отправлены на сервер.';
    return syncSettings().enabled ? 'Автосинхронизация включена.' : 'Автосинхронизация выключена.';
  }

  function syncHeaders() {
    const headers = { 'Content-Type': 'application/json' };
    const token = syncSettings().token;
    if (token) headers['X-Ritm-Token'] = token;
    return headers;
  }

  function formatSyncTime(value) {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return 'неизвестное время';
    return date.toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
  }

  async function checkSyncServer() {
    const status = $('#sync-status');
    if (status) status.textContent = syncStatusText('checking');
    try {
      const response = await fetchWithTimeout(`${syncBaseUrl()}/api/health`, { headers: syncHeaders() }, 6000);
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const data = await response.json();
      if (status) status.textContent = syncStatusText('ok');
      return { ok: true, data };
    } catch (error) {
      console.warn('Сервер синхронизации недоступен:', error && error.message);
      if (status) status.textContent = syncStatusText('off');
      return { ok: false, error };
    }
  }

  async function pushState(manual = false) {
    if (!syncBaseUrl()) return { ok: false };
    const status = $('#sync-status');
    if (manual && status) status.textContent = syncStatusText('sending');
    try {
      const response = await fetchWithTimeout(`${syncBaseUrl()}/api/state`, {
        method: 'PUT',
        headers: syncHeaders(),
        body: JSON.stringify(state)
      }, 12000);
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      if (status) status.textContent = syncStatusText('saved');
      if (manual) showToast('Данные отправлены на сервер.');
      return { ok: true };
    } catch (error) {
      console.warn('Отправка на сервер не удалась:', error && error.message);
      if (status) status.textContent = syncStatusText('off');
      if (manual) showToast('Сервер не ответил. Проверьте адрес и запущен ли он.');
      return { ok: false, error };
    }
  }

  async function pullState(manual = false, autoApply = false) {
    if (!syncBaseUrl()) return { ok: false };
    const status = $('#sync-status');
    if (manual && status) status.textContent = 'Сверяем данные с сервером…';
    try {
      const response = await fetchWithTimeout(`${syncBaseUrl()}/api/state`, { cache: 'no-store', headers: syncHeaders() }, 12000);
      if (response.status === 204) {
        if (manual) {
          await pushState(true);
          showToast('На сервере пока нет данных — отправил ваши.');
        }
        return { ok: true, empty: true };
      }
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const remote = await response.json();
      if (!remote || remote.version !== 1) throw new Error('Неизвестный формат данных');
      if (autoApply && freshState) {
        // Первый запуск на новом устройстве: берём данные сервера как есть.
        applyStateData(remote);
        if (status) status.textContent = syncStatusText('saved');
        showToast('Данные загружены с сервера.');
        return { ok: true, applied: true };
      }
      const localTime = String(state.updatedAt || '');
      const remoteTime = String(remote.updatedAt || '');
      if (remoteTime <= localTime) {
        if (manual) {
          await pushState(true);
          if (status) status.textContent = syncStatusText('saved');
        }
        return { ok: true, same: true };
      }
      if (!manual && autoApply) {
        // Новое устройство: забираем данные сервера без диалога.
        applyStateData(remote);
        if (status) status.textContent = syncStatusText('saved');
        showToast('Данные загружены с сервера.');
        return { ok: true, newer: true, applied: true };
      }
      if (!manual) {
        showToast('На сервере есть более новые данные. Откройте настройки и нажмите «Синхронизировать».');
        if (status) status.textContent = 'На сервере есть более новые данные.';
        return { ok: true, newer: true };
      }
      pendingDelete = null;
      pendingImport = remote;
      pendingImportToast = 'Данные загружены с сервера.';
      $('#confirm-title').textContent = 'Загрузить данные с сервера?';
      $('#confirm-text').textContent = `Копия на сервере новее вашей (${formatSyncTime(remoteTime)}). Задачи, события, цели и привычки будут заменены.`;
      $('#confirm-ok').textContent = 'Загрузить';
      if (status) status.textContent = syncStatusText();
      openDialog('confirm-dialog');
      return { ok: true, newer: true, asked: true };
    } catch (error) {
      console.warn('Загрузка с сервера не удалась:', error && error.message);
      if (status) status.textContent = syncStatusText('off');
      if (manual) showToast('Сервер не ответил. Проверьте адрес и запущен ли он.');
      return { ok: false, error };
    }
  }

  function scheduleSyncPush() {
    if (syncApplying) return;
    if (!syncSettings().enabled) return;
    clearTimeout(syncTimer);
    syncTimer = setTimeout(() => { pushState(false); }, 1500);
  }

  async function startSync() {
    const sync = syncSettings();
    if (!sync.enabled) {
      if (syncBaseUrl() !== location.origin) return;
      try {
        const response = await fetchWithTimeout(`${syncBaseUrl()}/api/health`, {}, 3000);
        if (!response.ok) return;
        sync.enabled = true;
        syncApplying = true;
        saveState();
        syncApplying = false;
      } catch (error) {
        return;
      }
    }
    pullState(false, true);
    tellServiceWorkerSyncUrl();
  }

  async function tellServiceWorkerSyncUrl() {
    if (!('serviceWorker' in navigator)) return;
    const registration = await navigator.serviceWorker.ready.catch(() => null);
    if (!registration) return;
    const target = registration.active || navigator.serviceWorker.controller;
    if (target) target.postMessage({ type: 'sync-url', url: syncBaseUrl() });
  }

  // --- Аккаунт и облако (Supabase) ---
  function cloudSettings() {
    if (!state.cloud || typeof state.cloud !== 'object') state.cloud = { url: '', key: '' };
    if (typeof state.cloud.url !== 'string') state.cloud.url = '';
    if (typeof state.cloud.key !== 'string') state.cloud.key = '';
    return state.cloud;
  }

  function cloudBase() {
    return String(cloudSettings().url || '').trim().replace(/\/+$/, '');
  }

  function loadSession() {
    try {
      return JSON.parse(localStorage.getItem(AUTH_KEY) || 'null');
    } catch (error) {
      return null;
    }
  }

  function saveSession(session) {
    if (session) localStorage.setItem(AUTH_KEY, JSON.stringify(session));
    else localStorage.removeItem(AUTH_KEY);
  }

  function cloudStatusText() {
    const config = cloudSettings();
    const session = loadSession();
    if (!config.url || !config.key) return 'Укажите адрес проекта и публичный ключ Supabase.';
    if (!session) return 'Вход не выполнен. Данные остаются на этом устройстве.';
    return `Вы вошли как ${session.email || 'аккаунт'}. Изменения уходят в облако.`;
  }

  async function cloudAuth(path, body) {
    const config = cloudSettings();
    if (!cloudBase() || !config.key) throw new Error('Сначала укажите адрес проекта и ключ Supabase.');
    const response = await fetchWithTimeout(`${cloudBase()}/auth/v1/${path}`, {
      method: 'POST',
      headers: { apikey: config.key, 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    }, 20000);
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      throw new Error(data.error_description || data.msg || data.message || `HTTP ${response.status}`);
    }
    return data;
  }

  function storeSession(data) {
    const session = {
      access_token: data.access_token,
      refresh_token: data.refresh_token,
      expires_at: Date.now() + (Number(data.expires_in) || 3600) * 1000,
      user_id: data.user ? data.user.id : null,
      email: data.user ? data.user.email : ''
    };
    saveSession(session);
    return session;
  }

  async function cloudSignUp(email, password) {
    try {
      const data = await cloudAuth('signup', { email, password });
      if (data.access_token) {
        storeSession(data);
        return { ok: true, session: true };
      }
      return { ok: true, confirm: true };
    } catch (error) {
      const status = $('#cloud-status');
      if (status) status.textContent = `Ошибка регистрации: ${error.message}`;
      throw error;
    }
  }

  async function cloudSignIn(email, password) {
    try {
      const data = await cloudAuth('token?grant_type=password', { email, password });
      storeSession(data);
      return { ok: true };
    } catch (error) {
      const status = $('#cloud-status');
      if (status) status.textContent = `Ошибка входа: ${error.message}`;
      throw error;
    }
  }

  function cloudSignOut() {
    saveSession(null);
    refreshCloudStatus();
  }

  async function cloudRecover(email) {
    await cloudAuth('recover', { email });
  }

  async function saveNewPassword(password) {
    const session = loadSession();
    const config = cloudSettings();
    if (!session || !session.access_token) throw new Error('ссылка устарела, запросите письмо заново');
    if (!cloudBase() || !config.key) throw new Error('сначала укажите адрес и ключ проекта');
    const response = await fetchWithTimeout(`${cloudBase()}/auth/v1/user`, {
      method: 'PUT',
      headers: {
        apikey: config.key,
        Authorization: `Bearer ${session.access_token}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ password })
    }, 20000);
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.msg || data.error_description || `HTTP ${response.status}`);
    try {
      const profile = await fetchWithTimeout(`${cloudBase()}/auth/v1/user`, {
        headers: { apikey: config.key, Authorization: `Bearer ${session.access_token}` }
      }, 15000);
      if (profile.ok) {
        const user = await profile.json();
        saveSession({ ...session, user_id: user.id, email: user.email });
      }
    } catch (error) {
      // Профиль не обязателен: пароль уже сохранён.
    }
  }

  function handleRecoveryLink() {
    const raw = location.hash.startsWith('#') ? location.hash.slice(1) : '';
    if (!raw || !raw.includes('access_token')) return;
    const params = new URLSearchParams(raw);
    if (params.get('type') !== 'recovery') return;
    const token = params.get('access_token');
    if (!token) return;
    saveSession({
      access_token: token,
      refresh_token: params.get('refresh_token') || '',
      expires_at: Date.now() + 3600 * 1000,
      user_id: null,
      email: ''
    });
    history.replaceState(null, '', location.pathname + location.search);
    openDialog('password-dialog');
    setTimeout(() => $('#new-password').focus(), 150);
  }

  async function ensureSession() {
    let session = loadSession();
    if (!session || !session.access_token) return null;
    if (session.expires_at && Date.now() > session.expires_at - 60000 && session.refresh_token) {
      try {
        const data = await cloudAuth('token?grant_type=refresh_token', { refresh_token: session.refresh_token });
        session = storeSession(data);
      } catch (error) {
        saveSession(null);
        return null;
      }
    }
    return session;
  }

  async function cloudHeaders() {
    const session = await ensureSession();
    if (!session) throw new Error('Нужно войти в аккаунт.');
    return {
      url: cloudBase(),
      session,
      headers: {
        apikey: cloudSettings().key,
        Authorization: `Bearer ${session.access_token}`,
        'Content-Type': 'application/json'
      }
    };
  }

  async function cloudPull(manual = false, autoApply = false) {
    const status = $('#cloud-status');
    if (status) status.textContent = 'Сверяем данные с аккаунтом…';
    try {
      const { url, headers, session } = await cloudHeaders();
      const response = await fetchWithTimeout(
        `${url}/rest/v1/ritm_state?select=state&user_id=eq.${session.user_id}`,
        { headers, cache: 'no-store' },
        15000
      );
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const rows = await response.json();
      if (!Array.isArray(rows) || !rows.length) {
        await cloudPush(manual);
        return { ok: true, empty: true };
      }
      const remote = rows[0].state;
      if (!remote || remote.version !== 1) throw new Error('Неизвестный формат данных');
      if (autoApply && freshState) {
        applyStateData(remote);
        showToast('Данные загружены из аккаунта.');
        return { ok: true, applied: true };
      }
      const localTime = String(state.updatedAt || '');
      const remoteTime = String(remote.updatedAt || '');
      if (remoteTime <= localTime) {
        if (manual) await cloudPush(true);
        return { ok: true, same: true };
      }
      if (!manual) {
        showToast('В аккаунте есть более новые данные. Нажмите «Синхронизировать» в настройках.');
        return { ok: true, newer: true };
      }
      pendingDelete = null;
      pendingImport = remote;
      pendingImportToast = 'Данные загружены из аккаунта.';
      $('#confirm-title').textContent = 'Загрузить данные из аккаунта?';
      $('#confirm-text').textContent = `В аккаунте копия новее вашей (${formatSyncTime(remoteTime)}). Задачи, события, цели и привычки будут заменены.`;
      $('#confirm-ok').textContent = 'Загрузить';
      openDialog('confirm-dialog');
      return { ok: true, newer: true, asked: true };
    } catch (error) {
      console.warn('Облако недоступно:', error && error.message);
      if (status) status.textContent = `Облако: ${error.message}`;
      if (manual) showToast(`Не удалось синхронизировать: ${error.message}`);
      return { ok: false, error };
    } finally {
      if (status && !pendingImport) status.textContent = cloudStatusText();
    }
  }

  async function cloudPush(manual = false) {
    try {
      const { url, headers, session } = await cloudHeaders();
      const body = JSON.stringify([{ user_id: session.user_id, state, updated_at: new Date().toISOString() }]);
      const response = await fetchWithTimeout(`${url}/rest/v1/ritm_state?on_conflict=user_id`, {
        method: 'POST',
        headers: { ...headers, Prefer: 'resolution=merge-duplicates,return=minimal' },
        body
      }, 20000);
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      if (manual) showToast('Данные сохранены в аккаунте.');
      return { ok: true };
    } catch (error) {
      console.warn('Сохранение в облако не удалось:', error && error.message);
      if (manual) showToast(`Не удалось сохранить: ${error.message}`);
      return { ok: false, error };
    }
  }

  function scheduleCloudPush() {
    if (syncApplying) return;
    if (!loadSession()) return;
    clearTimeout(cloudTimer);
    cloudTimer = setTimeout(() => { cloudPush(false); }, 2000);
  }

  async function startCloud() {
    if (!loadSession() || !cloudBase()) return;
    await cloudPull(false, true);
    refreshCloudStatus();
  }

  function refreshCloudStatus() {
    const status = $('#cloud-status');
    if (!status) return;
    status.textContent = cloudStatusText();
    const session = loadSession();
    const signout = $('#cloud-signout');
    if (signout) signout.hidden = !session;
    const sync = $('#cloud-sync');
    if (sync) sync.hidden = !session;
  }

  function pushSupported() {
    return 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
  }

  function pushAllowedHere() {
    return location.protocol === 'https:' || location.hostname === '127.0.0.1' || location.hostname === 'localhost';
  }

  function urlBase64ToUint8Array(value) {
    const padding = '='.repeat((4 - (value.length % 4)) % 4);
    const base64 = (value + padding).replace(/-/g, '+').replace(/_/g, '/');
    const raw = atob(base64);
    return Uint8Array.from(raw, character => character.charCodeAt(0));
  }

  async function currentPushSubscription() {
    if (!pushSupported()) return null;
    const registration = await navigator.serviceWorker.ready.catch(() => null);
    if (!registration) return null;
    return registration.pushManager.getSubscription();
  }

  async function refreshPushStatus() {
    const status = $('#push-status');
    const button = $('#push-toggle');
    if (!status || !button) return;
    button.hidden = false;
    if (!pushSupported()) {
      status.textContent = 'Этот браузер не поддерживает push-уведомления.';
      button.hidden = true;
      return;
    }
    if (!pushAllowedHere()) {
      status.textContent = 'Напоминания работают по HTTPS или на адресе 127.0.0.1.';
      button.hidden = true;
      return;
    }
    const subscription = await currentPushSubscription();
    button.dataset.mode = subscription ? 'off' : 'on';
    button.textContent = subscription ? 'Отключить' : 'Включить';
    if (subscription) {
      status.textContent = 'Включены: напоминания придут, даже если приложение закрыто.';
    } else if (Notification.permission === 'denied') {
      status.textContent = 'Уведомления запрещены в настройках сайта.';
      button.hidden = true;
    } else {
      status.textContent = 'Выключены. Нужен запущенный сервер синхронизации.';
    }
  }

  async function enablePush() {
    if (!pushAllowedHere()) {
      showToast('Откройте приложение по HTTPS или на 127.0.0.1.');
      return;
    }
    const permission = await Notification.requestPermission();
    if (permission !== 'granted') {
      showToast('Разрешение не выдано. Его можно включить в настройках сайта.');
      return;
    }
    const keyResponse = await fetchWithTimeout(`${syncBaseUrl()}/api/push/key`, { headers: syncHeaders(), cache: 'no-store' }, 8000);
    if (!keyResponse.ok) {
      showToast('Сервер не отдал ключ push. Проверьте, что сервер запущен.');
      return;
    }
    const { key } = await keyResponse.json();
    const registration = await navigator.serviceWorker.ready;
    const subscription = await registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(key)
    });
    const saved = await fetchWithTimeout(`${syncBaseUrl()}/api/push/subscribe`, {
      method: 'POST',
      headers: syncHeaders(),
      body: JSON.stringify(subscription)
    }, 8000);
    if (!saved.ok) {
      showToast('Сервер не принял подписку.');
      return;
    }
    showToast('Напоминания включены.');
    await refreshPushStatus();
  }

  async function disablePush() {
    const subscription = await currentPushSubscription();
    if (subscription) {
      await fetchWithTimeout(`${syncBaseUrl()}/api/push/unsubscribe`, {
        method: 'POST',
        headers: syncHeaders(),
        body: JSON.stringify({ endpoint: subscription.endpoint })
      }, 8000).catch(() => {});
      await subscription.unsubscribe();
    }
    showToast('Напоминания отключены.');
    await refreshPushStatus();
  }

  function openSettings() {
    const ai = aiSettings();
    $('#profile-name').value = state.profile.name || '';
    $('#morning-time').value = state.profile.morning || '08:30';
    $('#evening-time').value = state.profile.evening || '20:30';
    $('#notification-status').textContent = notificationStatusText();
    $('#ai-enabled').checked = ai.enabled;
    $('#ai-model').value = ai.model;
    $('#ai-status').textContent = aiStatusText();
    const sync = syncSettings();
    $('#sync-url').value = sync.url;
    $('#sync-token').value = sync.token || '';
    $('#sync-enabled').checked = sync.enabled;
    $('#sync-status').textContent = syncStatusText();
    const cloud = cloudSettings();
    $('#cloud-url').value = cloud.url || '';
    $('#cloud-key').value = cloud.key || '';
    refreshCloudStatus();
    updateInstallStatus();
    openDialog('settings-dialog');
    refreshPushStatus();
  }

  function openNotifications() {
    renderBriefingDialog();
    openDialog('notifications-dialog');
  }

  function resizeChatInput() {
    const input = $('#chat-input');
    input.style.height = 'auto';
    input.style.height = `${Math.min(input.scrollHeight, 110)}px`;
  }

  async function testNotification() {
    if (!('Notification' in window)) {
      showToast('Этот браузер не поддерживает системные уведомления.');
      return;
    }
    if (location.protocol === 'file:') {
      showToast('Для теста запустите приложение через локальный сервер или HTTPS.');
      return;
    }
    const button = $('#test-notification');
    button.disabled = true;
    $('#notification-status').textContent = 'Запрашиваем разрешение у браузера…';
    try {
      const permission = await withTimeout(
        Notification.requestPermission(),
        8000,
        'Браузер не ответил на запрос разрешения вовремя.'
      );
      $('#notification-status').textContent = notificationStatusText();
      if (permission !== 'granted') {
        showToast('Разрешение не выдано. Его можно изменить в настройках сайта.');
        return;
      }
      const options = {
        body: 'Тестовое уведомление работает. Локальные напоминания включаются, пока приложение открыто.',
        icon: 'icons/icon-192.png',
        badge: 'icons/icon-192.png',
        tag: 'ritm-test-notification'
      };
      if ('serviceWorker' in navigator) {
        const registration = await navigator.serviceWorker.getRegistration();
        if (registration) await registration.showNotification('Ритм · личный ассистент', options);
        else new Notification('Ритм · личный ассистент', options);
      } else {
        new Notification('Ритм · личный ассистент', options);
      }
      showToast('Тестовое уведомление отправлено.');
      startReminders();
    } catch (error) {
      console.warn('Ошибка уведомления:', error);
      if (error.name === 'TimeoutError') {
        $('#notification-status').textContent = 'Браузер не ответил. Проверьте настройки сайта или откройте приложение в обычном Chrome/Edge.';
        showToast('Браузер не ответил на запрос. Попробуйте обычный Chrome или Edge.');
      } else {
        $('#notification-status').textContent = 'Не удалось показать уведомление. Проверьте разрешения браузера.';
        showToast('Не удалось показать уведомление. Проверьте разрешения браузера.');
      }
    } finally {
      button.disabled = false;
    }
  }

  const REMINDER_INTERVAL = 30000;
  let reminderTimer = null;

  function reminderTarget(dateKey, time) {
    const parts = String(time || '').split(':').map(Number);
    if (parts.length !== 2 || parts.some(Number.isNaN)) return null;
    const date = fromDateKey(dateKey);
    date.setHours(parts[0], parts[1], 0, 0);
    return date.getTime();
  }

  function reminderDue(dateKey, time, beforeMs, afterMs) {
    const target = reminderTarget(dateKey, time);
    if (target === null) return false;
    const now = Date.now();
    return now >= target - beforeMs && now <= target + afterMs;
  }

  async function showSystemNotification(title, body, tag) {
    const options = {
      body,
      icon: 'icons/icon-192.png',
      badge: 'icons/icon-192.png',
      tag,
      data: { url: './#today' }
    };
    if ('serviceWorker' in navigator) {
      const registration = await navigator.serviceWorker.ready.catch(() => null);
      if (registration) {
        await registration.showNotification(title, options);
        return;
      }
    }
    new Notification(title, options);
  }

  function markReminderSent(key) {
    if (!Array.isArray(state.ui.notified)) state.ui.notified = [];
    if (!state.ui.notified.includes(key)) state.ui.notified.push(key);
    state.ui.notified = state.ui.notified.slice(-120);
    saveState();
  }

  async function checkReminders() {
    if (!('Notification' in window) || Notification.permission !== 'granted') return;
    const today = todayKey();
    const candidates = [];

    state.tasks
      .filter(task => !task.done && task.date === today && task.time)
      .forEach(task => {
        if (reminderDue(task.date, task.time, 10 * 60000, 60 * 60000)) {
          candidates.push({
            key: `task:${task.id}:${task.date}`,
            title: 'Ритм · задача',
            body: `«${task.title}» — ${task.time}.`,
            tag: `ritm-task-${task.id}`
          });
        }
      });

    state.events
      .filter(event => event.date === today)
      .forEach(event => {
        if (reminderDue(event.date, event.start, 10 * 60000, 5 * 60000)) {
          candidates.push({
            key: `event:${event.id}:${event.date}`,
            title: 'Ритм · встреча',
            body: `«${event.title}» начнётся в ${event.start}.`,
            tag: `ritm-event-${event.id}`
          });
        }
      });

    if (reminderDue(today, state.profile.morning, 0, 60 * 60000)) {
      candidates.push({
        key: `morning:${today}`,
        title: 'Ритм · доброе утро',
        body: 'Утренняя сводка готова. Откройте приложение, чтобы увидеть план дня.',
        tag: `ritm-morning-${today}`
      });
    }
    if (reminderDue(today, state.profile.evening, 0, 60 * 60000)) {
      candidates.push({
        key: `evening:${today}`,
        title: 'Ритм · вечерний отчёт',
        body: 'Пора подвести итоги дня. Откройте «Ритм».',
        tag: `ritm-evening-${today}`
      });
    }

    for (const candidate of candidates) {
      const alreadySent = Array.isArray(state.ui.notified) ? state.ui.notified : [];
      if (alreadySent.includes(candidate.key)) continue;
      try {
        await showSystemNotification(candidate.title, candidate.body, candidate.tag);
        markReminderSent(candidate.key);
      } catch (error) {
        console.warn('Напоминание не отправлено:', error);
        break;
      }
    }
  }

  function startReminders() {
    clearInterval(reminderTimer);
    if (!('Notification' in window) || Notification.permission !== 'granted') return;
    checkReminders();
    reminderTimer = setInterval(checkReminders, REMINDER_INTERVAL);
  }

  async function installApp() {
    if (deferredInstallPrompt) {
      deferredInstallPrompt.prompt();
      const choice = await deferredInstallPrompt.userChoice;
      deferredInstallPrompt = null;
      updateInstallStatus();
      showToast(choice.outcome === 'accepted' ? 'Приложение устанавливается.' : 'Установка отменена.');
      return;
    }
    if (/iphone|ipad|ipod/i.test(navigator.userAgent)) {
      showToast('В Safari откройте «Поделиться» → «На экран «Домой»». Нужен HTTPS-адрес.');
    } else {
      showToast('Для установки опубликуйте приложение по HTTPS и откройте в Chrome или Edge.');
    }
  }

  function exportData() {
    const payload = {
      application: 'Ритм',
      exportedAt: new Date().toISOString(),
      data: state
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `ritm-backup-${todayKey()}.json`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    showToast('Резервная копия скачана. Храните её как файл с личными данными.');
  }

  function readBackup(raw) {
    let parsed;
    try {
      parsed = JSON.parse(String(raw || ''));
    } catch (error) {
      return { error: 'Файл не похож на резервную копию: это не JSON.' };
    }
    const data = parsed && typeof parsed.data === 'object' && parsed.data ? parsed.data : parsed;
    if (!data || data.version !== 1) {
      return { error: 'Это не резервная копия «Ритма» или её версия пока не поддерживается.' };
    }
    const counts = {
      tasks: Array.isArray(data.tasks) ? data.tasks.length : 0,
      events: Array.isArray(data.events) ? data.events.length : 0,
      goals: Array.isArray(data.goals) ? data.goals.length : 0,
      habits: Array.isArray(data.habits) ? data.habits.length : 0
    };
    if (!counts.tasks && !counts.events && !counts.goals && !counts.habits) {
      return { error: 'В файле нет задач, событий, целей или привычек.' };
    }
    return { data, counts };
  }

  function requestImport(file) {
    const reader = new FileReader();
    reader.onload = () => {
      const result = readBackup(reader.result);
      if (result.error) {
        showToast(result.error);
        return;
      }
      pendingDelete = null;
      pendingImport = result.data;
      pendingImportToast = 'Данные восстановлены из резервной копии.';
      const { counts } = result;
      $('#confirm-title').textContent = 'Заменить данные?';
      $('#confirm-text').textContent = `В копии: задач — ${counts.tasks}, событий — ${counts.events}, целей — ${counts.goals}, привычек — ${counts.habits}. Текущие записи на этом устройстве будут заменены.`;
      $('#confirm-ok').textContent = 'Заменить';
      openDialog('confirm-dialog');
    };
    reader.onerror = () => showToast('Не удалось прочитать файл.');
    reader.readAsText(file);
  }

  function safeRecords(list) {
    return Array.isArray(list)
      ? list.filter(item => item && typeof item === 'object' && typeof item.id === 'string' && typeof item.title === 'string')
      : [];
  }

  function applyStateData(data) {
    state.tasks = safeRecords(data.tasks);
    state.events = safeRecords(data.events);
    state.goals = safeRecords(data.goals);
    state.habits = safeRecords(data.habits).map(habit => ({
      ...habit,
      completedDates: Array.isArray(habit.completedDates) ? habit.completedDates.filter(date => typeof date === 'string') : []
    }));
    if (data.profile && typeof data.profile === 'object') {
      state.profile = { ...state.profile, ...data.profile };
    }
    if (Array.isArray(data.chat) && data.chat.length) {
      state.chat = data.chat.filter(message => message && typeof message.text === 'string').slice(-50);
    }
    if (typeof data.updatedAt === 'string') state.updatedAt = data.updatedAt;
    freshState = false;
    syncApplying = true;
    saveState();
    syncApplying = false;
    renderAll();
  }

  function applyImport() {
    const data = pendingImport;
    const toast = pendingImportToast;
    pendingImport = null;
    pendingImportToast = null;
    if (!data) return;
    $('#confirm-dialog').close();
    applyStateData(data);
    showToast(toast || 'Данные восстановлены из резервной копии.');
  }

  document.addEventListener('click', event => {
    const navButton = event.target.closest('[data-nav]');
    if (navButton) {
      closeDialogs();
      navigate(navButton.dataset.nav);
      return;
    }

    const promptButton = event.target.closest('[data-prompt]');
    if (promptButton) {
      const prompt = promptButton.dataset.prompt || '';
      closeDialogs();
      navigate('assistant');
      sendAssistantMessage(prompt);
      return;
    }

    const closeButton = event.target.closest('[data-close-dialog]');
    if (closeButton) {
      const dialog = closeButton.closest('dialog');
      if (dialog) dialog.close();
      if (dialog && dialog.id === 'confirm-dialog') pendingImport = null;
      return;
    }

    const actionButton = event.target.closest('[data-action]');
    if (!actionButton) return;
    const action = actionButton.dataset.action;
    const id = actionButton.dataset.id;

    if (action === 'confirm-assistant-action') confirmAssistantAction();
    if (action === 'cancel-assistant-action') cancelAssistantAction();
    if (action === 'edit-task') {
      const task = state.tasks.find(item => item.id === id);
      if (task) openTaskEditor(task);
      return;
    }
    if (action === 'edit-event') {
      const item = state.events.find(entry => entry.id === id);
      if (item) openEventEditor(item);
      return;
    }
    if (action === 'delete-task') { requestDelete('task', id); return; }
    if (action === 'delete-event') { requestDelete('event', id); return; }
    if (action === 'delete-goal') { requestDelete('goal', id); return; }
    if (action === 'delete-habit') { requestDelete('habit', id); return; }
    if (action === 'edit-goal') {
      const goal = state.goals.find(item => item.id === id);
      if (goal) openGoalEditor(goal);
      return;
    }
    if (action === 'confirm-delete') {
      if (pendingImport) applyImport();
      else confirmDelete();
      return;
    }
    if (action === 'open-quick-add') openDialog('quick-dialog');
    if (action === 'add-task') openTaskDialog('business', todayKey());
    if (action === 'add-business-task') openTaskDialog('business', todayKey());
    if (action === 'add-event') openEventDialog('business', todayKey());
    if (action === 'add-business-event') openEventDialog('business', todayKey());
    if (action === 'add-event-selected') openEventDialog('business', selectedDate);
    if (action === 'add-goal') openGoalDialog();
    if (action === 'add-habit') openHabitDialog();
    if (action === 'open-settings') openSettings();
    if (action === 'open-notifications') openNotifications();
    if (action === 'toggle-theme') toggleTheme();
    if (action === 'set-design') setDesign(actionButton.dataset.design);
    if (action === 'set-theme') setDesign(actionButton.dataset.theme === 'dark' ? 'graphite' : (state.ui.lastLight || 'ritm'));
    if (action === 'dismiss-banner') {
      state.ui.bannerDismissed = true;
      saveState();
      $('#demo-banner').hidden = true;
    }
    if (action === 'ask-day-plan') {
      closeDialogs();
      navigate('assistant');
      sendAssistantMessage('Составь мой план на сегодня');
    }
    if (action === 'toggle-task') {
      const task = state.tasks.find(item => item.id === id);
      if (task) {
        task.done = !task.done;
        saveState();
        renderAll();
        showToast(task.done ? 'Задача выполнена. Отлично!' : 'Задача возвращена в работу.');
      }
    }
    if (action === 'toggle-habit') {
      const habit = state.habits.find(item => item.id === id);
      if (habit) {
        if (!Array.isArray(habit.completedDates)) habit.completedDates = [];
        const today = todayKey();
        habit.completedDates = habit.completedDates.includes(today)
          ? habit.completedDates.filter(date => date !== today)
          : [...habit.completedDates, today];
        saveState();
        renderAll();
      }
    }
    if (action === 'goal-progress') {
      const goal = state.goals.find(item => item.id === id);
      if (goal) {
        const step = Math.max(1, Number(goal.step) || 1);
        goal.current = Math.min(Number(goal.target) || 1, Number(goal.current || 0) + step);
        saveState();
        renderAll();
        showToast(goalProgress(goal) >= 100 ? 'Цель достигнута! Поздравляем!' : 'Шаг добавлен. Прогресс сохранён.');
      }
    }
    if (action === 'select-date') {
      selectedDate = actionButton.dataset.date || todayKey();
      const date = fromDateKey(selectedDate);
      if (date.getMonth() !== calendarCursor.getMonth() || date.getFullYear() !== calendarCursor.getFullYear()) {
        calendarCursor = firstOfMonth(date);
      }
      renderCalendar();
    }
  });

  $$('dialog').forEach(dialog => {
    dialog.addEventListener('click', event => {
      if (event.target === dialog) {
        const rect = dialog.getBoundingClientRect();
        const inside = event.clientX >= rect.left && event.clientX <= rect.right && event.clientY >= rect.top && event.clientY <= rect.bottom;
        if (!inside) dialog.close();
      }
    });
  });

  $('#task-filter').addEventListener('change', renderTasks);
  $('#task-category-filter').addEventListener('change', renderTasks);

  $('#calendar-prev').addEventListener('click', () => {
    calendarCursor = new Date(calendarCursor.getFullYear(), calendarCursor.getMonth() - 1, 1, 12);
    renderCalendar();
  });
  $('#calendar-next').addEventListener('click', () => {
    calendarCursor = new Date(calendarCursor.getFullYear(), calendarCursor.getMonth() + 1, 1, 12);
    renderCalendar();
  });
  $('#calendar-today').addEventListener('click', () => {
    selectedDate = todayKey();
    calendarCursor = firstOfMonth(fromDateKey(selectedDate));
    renderCalendar();
  });

  $('#task-form').addEventListener('submit', event => {
    event.preventDefault();
    const title = cleanText($('#task-title').value);
    if (!title) return;
    const fields = {
      title,
      date: $('#task-date').value || todayKey(),
      time: $('#task-time').value,
      category: $('#task-category').value,
      priority: $('#task-priority').value
    };
    if (editingTaskId) {
      const task = state.tasks.find(item => item.id === editingTaskId);
      if (task) Object.assign(task, fields);
      editingTaskId = null;
      saveState();
      $('#task-dialog').close();
      renderAll();
      showToast('Задача сохранена.');
      return;
    }
    state.tasks.push({ id: uid('task'), ...fields, done: false });
    saveState();
    $('#task-dialog').close();
    renderAll();
    showToast('Задача добавлена.');
  });

  $('#event-form').addEventListener('submit', event => {
    event.preventDefault();
    const title = cleanText($('#event-title').value);
    const start = $('#event-start').value;
    const end = $('#event-end').value;
    if (!title) return;
    if (end <= start) {
      $('#event-form-error').textContent = 'Время окончания должно быть позже времени начала.';
      $('#event-form-error').hidden = false;
      return;
    }
    const fields = {
      title,
      date: $('#event-date').value || todayKey(),
      start,
      end,
      category: $('#event-category').value,
      location: cleanText($('#event-location').value, 100)
    };
    if (editingEventId) {
      const item = state.events.find(entry => entry.id === editingEventId);
      if (item) Object.assign(item, fields);
      editingEventId = null;
      selectedDate = fields.date;
      saveState();
      $('#event-dialog').close();
      renderAll();
      showToast('Событие сохранено.');
      return;
    }
    state.events.push({ id: uid('event'), ...fields });
    selectedDate = fields.date;
    saveState();
    $('#event-dialog').close();
    renderAll();
    showToast('Событие добавлено в календарь.');
  });

  $('#goal-form').addEventListener('submit', event => {
    event.preventDefault();
    const title = cleanText($('#goal-title').value);
    const target = Number($('#goal-target').value);
    const unit = cleanText($('#goal-unit').value, 20);
    if (!title || !unit || !Number.isFinite(target) || target < 1) return;
    const fields = {
      title,
      target: Math.round(target),
      unit,
      category: $('#goal-category').value,
      deadline: $('#goal-deadline').value
    };
    if (editingGoalId) {
      const goal = state.goals.find(item => item.id === editingGoalId);
      if (goal) Object.assign(goal, fields);
      editingGoalId = null;
      saveState();
      $('#goal-dialog').close();
      renderAll();
      showToast('Цель сохранена.');
      return;
    }
    state.goals.push({ id: uid('goal'), ...fields, current: 0, step: 1 });
    saveState();
    $('#goal-dialog').close();
    renderAll();
    showToast('Новая цель создана.');
  });

  $('#habit-form').addEventListener('submit', event => {
    event.preventDefault();
    const title = cleanText($('#habit-title').value, 60);
    if (title.length < 2) return;
    const emoji = cleanText($('#habit-emoji').value, 8) || '✓';
    state.habits.push({
      id: uid('habit'),
      title,
      emoji,
      completedDates: []
    });
    saveState();
    $('#habit-dialog').close();
    renderAll();
    showToast('Привычка добавлена.');
  });

  $('#settings-form').addEventListener('submit', event => {
    event.preventDefault();
    state.profile.name = cleanText($('#profile-name').value, 40);
    state.profile.morning = $('#morning-time').value || '08:30';
    state.profile.evening = $('#evening-time').value || '20:30';
    state.ai = {
      enabled: $('#ai-enabled').checked,
      model: cleanText($('#ai-model').value, 60) || AI_DEFAULT_MODEL
    };
    state.sync = {
      url: cleanText($('#sync-url').value, 200) || 'http://127.0.0.1:8081',
      token: cleanText($('#sync-token').value, 120),
      enabled: $('#sync-enabled').checked
    };
    state.cloud = {
      url: cleanText($('#cloud-url').value, 300),
      key: cleanText($('#cloud-key').value, 300)
    };
    saveState();
    $('#settings-dialog').close();
    renderAll();
    startReminders();
    if (state.ai.enabled) checkAI({ timeoutMs: 5000 });
    if (state.sync.enabled) pullState(false);
    tellServiceWorkerSyncUrl();
    showToast(state.ai.enabled ? 'AI включён: свободный текст обрабатывает локальная модель.' : 'Настройки сохранены на этом устройстве.');
  });

  function setupVoiceInput() {
    const button = $('#chat-mic');
    if (!button) return;
    const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!Recognition) {
      button.hidden = true;
      return;
    }
    button.hidden = false;
    let recognition = null;
    button.addEventListener('click', () => {
      if (recognition) {
        recognition.stop();
        return;
      }
      const input = $('#chat-input');
      const baseText = input.value.trim();
      recognition = new Recognition();
      recognition.lang = 'ru-RU';
      recognition.interimResults = true;
      recognition.continuous = false;
      recognition.onresult = event => {
        let text = '';
        for (let index = event.resultIndex; index < event.results.length; index += 1) {
          text += event.results[index][0].transcript;
        }
        input.value = (baseText ? `${baseText} ` : '') + text.trim();
        resizeChatInput();
      };
      recognition.onerror = () => {
        showToast('Не удалось распознать речь. Проверьте микрофон и разрешение.');
      };
      recognition.onend = () => {
        recognition = null;
        button.classList.remove('recording');
        button.setAttribute('aria-pressed', 'false');
      };
      try {
        recognition.start();
        button.classList.add('recording');
        button.setAttribute('aria-pressed', 'true');
        showToast('Говорите — текст появится в поле.');
      } catch (error) {
        recognition = null;
        console.warn('Голосовой ввод не запустился:', error);
      }
    });
  }

  $('#chat-form').addEventListener('submit', event => {
    event.preventDefault();
    sendAssistantMessage($('#chat-input').value);
  });
  $('#chat-input').addEventListener('input', resizeChatInput);
  $('#chat-input').addEventListener('keydown', event => {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      $('#chat-form').requestSubmit();
    }
  });

  $('#test-notification').addEventListener('click', testNotification);
  $('#test-ai').addEventListener('click', async () => {
    const button = $('#test-ai');
    button.disabled = true;
    try {
      const result = await checkAI({ timeoutMs: 5000 });
      showToast(result.ok
        ? (result.models.length ? `Ollama отвечает. Моделей: ${result.models.length}.` : 'Ollama работает, но моделей пока нет.')
        : 'Ollama не отвечает. Запустите её и повторите проверку.');
    } finally {
      button.disabled = false;
    }
  });
  $('#install-app').addEventListener('click', installApp);
  $('#export-data').addEventListener('click', exportData);
  $('#import-data').addEventListener('click', () => $('#import-file').click());
  $('#import-file').addEventListener('change', event => {
    const file = event.target.files && event.target.files[0];
    event.target.value = '';
    if (file) requestImport(file);
  });
  $('#sync-check').addEventListener('click', async () => {
    const button = $('#sync-check');
    button.disabled = true;
    try {
      const result = await checkSyncServer();
      showToast(result.ok ? 'Сервер синхронизации отвечает.' : 'Сервер не отвечает. Проверьте, что он запущен.');
    } finally {
      button.disabled = false;
    }
  });
  $('#sync-now').addEventListener('click', async () => {
    const button = $('#sync-now');
    button.disabled = true;
    try {
      await pullState(true);
    } finally {
      button.disabled = false;
    }
  });
  $('#cloud-signin').addEventListener('click', async () => {
    const email = cleanText($('#cloud-email').value, 200);
    const password = $('#cloud-password').value;
    if (!email || !password) { showToast('Введите почту и пароль.'); return; }
    state.cloud = { url: cleanText($('#cloud-url').value, 300), key: cleanText($('#cloud-key').value, 300) };
    const button = $('#cloud-signin');
    button.disabled = true;
    try {
      await cloudSignIn(email, password);
      $('#cloud-password').value = '';
      refreshCloudStatus();
      showToast('Вход выполнен. Синхронизирую…');
      await cloudPull(false, true);
    } catch (error) {
      showToast(`Не удалось войти: ${error.message}`);
    } finally {
      button.disabled = false;
    }
  });

  $('#cloud-signup').addEventListener('click', async () => {
    const email = cleanText($('#cloud-email').value, 200);
    const password = $('#cloud-password').value;
    if (!email || !password) { showToast('Введите почту и пароль.'); return; }
    if (password.length < 6) { showToast('Пароль должен быть не короче 6 символов.'); return; }
    state.cloud = { url: cleanText($('#cloud-url').value, 300), key: cleanText($('#cloud-key').value, 300) };
    const button = $('#cloud-signup');
    button.disabled = true;
    try {
      const result = await cloudSignUp(email, password);
      refreshCloudStatus();
      if (result.confirm) {
        showToast('Аккаунт создан. Подтвердите почту и нажмите «Войти».');
      } else {
        $('#cloud-password').value = '';
        showToast('Аккаунт создан, вы вошли.');
        await cloudPull(false, true);
      }
    } catch (error) {
      showToast(`Не удалось создать аккаунт: ${error.message}`);
    } finally {
      button.disabled = false;
    }
  });

  $('#cloud-signout').addEventListener('click', () => {
    cloudSignOut();
    showToast('Вы вышли из аккаунта. Данные остались на этом устройстве.');
  });

  $('#cloud-forgot').addEventListener('click', async () => {
    const email = cleanText($('#cloud-email').value, 200);
    state.cloud = { url: cleanText($('#cloud-url').value, 300), key: cleanText($('#cloud-key').value, 300) };
    const status = $('#cloud-status');
    if (!email) {
      status.textContent = 'Введите почту, на которую зарегистрирован аккаунт.';
      return;
    }
    status.textContent = 'Отправляем письмо для сброса пароля…';
    try {
      await cloudRecover(email);
      status.textContent = 'Письмо отправлено. Откройте ссылку из письма и задайте новый пароль.';
      showToast('Проверьте почту.');
    } catch (error) {
      status.textContent = `Не удалось отправить письмо: ${error.message}`;
    }
  });

  $('#password-form').addEventListener('submit', async event => {
    event.preventDefault();
    const password = $('#new-password').value;
    if (password.length < 6) return;
    const button = event.target.querySelector('button[type="submit"]');
    button.disabled = true;
    try {
      await saveNewPassword(password);
      $('#password-dialog').close();
      $('#new-password').value = '';
      refreshCloudStatus();
      showToast('Пароль обновлён. Теперь входите с новым паролем.');
    } catch (error) {
      showToast(`Не удалось сохранить пароль: ${error.message}`);
    } finally {
      button.disabled = false;
    }
  });

  $('#cloud-check').addEventListener('click', async () => {
    state.cloud = { url: cleanText($('#cloud-url').value, 300), key: cleanText($('#cloud-key').value, 300) };
    const status = $('#cloud-status');
    if (!cloudBase() || !cloudSettings().key) {
      status.textContent = 'Сначала вставьте адрес проекта и ключ.';
      return;
    }
    status.textContent = 'Проверяем связь с Supabase…';
    try {
      const response = await fetchWithTimeout(`${cloudBase()}/auth/v1/settings`, {
        headers: { apikey: cloudSettings().key }
      }, 12000);
      if (response.ok) status.textContent = 'Связь есть, ключ принят. Можно входить.';
      else if (response.status === 401) status.textContent = 'Supabase ответил 401: ключ не подходит. Скопируйте ключ заново.';
      else status.textContent = `Supabase ответил кодом ${response.status}.`;
    } catch (error) {
      status.textContent = `Телефон не может подключиться к Supabase: ${error.message}`;
    }
  });

  $('#cloud-sync').addEventListener('click', async () => {
    const button = $('#cloud-sync');
    button.disabled = true;
    try {
      await cloudPull(true);
    } finally {
      button.disabled = false;
    }
  });

  $('#push-toggle').addEventListener('click', async () => {
    const button = $('#push-toggle');
    button.disabled = true;
    try {
      if (button.dataset.mode === 'off') await disablePush();
      else await enablePush();
    } catch (error) {
      console.warn('Push не включился:', error);
      showToast('Не удалось включить напоминания. Проверьте сервер и разрешения.');
    } finally {
      button.disabled = false;
    }
  });

  window.addEventListener('beforeinstallprompt', event => {
    event.preventDefault();
    deferredInstallPrompt = event;
    updateInstallStatus();
  });
  window.addEventListener('appinstalled', () => {
    deferredInstallPrompt = null;
    showToast('Ритм установлен на устройство.');
  });
  window.addEventListener('hashchange', () => setView(location.hash.slice(1)));

  if ('serviceWorker' in navigator && /^https?:$/.test(location.protocol)) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('sw.js').catch(error => {
        console.warn('Service worker не зарегистрирован:', error);
      });
    });
  }

  applyTheme();
  renderAll();
  handleRecoveryLink();
  setView(location.hash.slice(1) || 'today');
  startReminders();
  startSync();
  startCloud();
  tellServiceWorkerSyncUrl();
  setupVoiceInput();
})();
